import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { errorMessage, HttpError } from './errors.js';
import { extractArchive, jobs, runJob, runProcess } from './installer.js';
import { log } from './logs.js';
import { isWindows, paths } from './paths.js';
import { rcon } from './rconClient.js';
import { server } from './serverManager.js';
import { getSettings } from './settings.js';

/**
 * Backups are ordinary .zip files in <home>/backups, so they can be downloaded and opened
 * anywhere. Each holds the world and player data (server/<identity>) plus plugin configs,
 * data and plugin files for Oxide/Carbon. Automatic backups are pruned to settings.backupKeep.
 * Manual ones are never deleted automatically.
 */
export type BackupReason = 'manual' | 'scheduled' | 'pre-wipe' | 'pre-update' | 'pre-restore';
const REASONS: BackupReason[] = ['manual', 'scheduled', 'pre-wipe', 'pre-update', 'pre-restore'];
export const NAME_RE = /^(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})_([a-z-]+)\.zip$/;

/** 'created' (BackupInfo) after each new backup: off-site upload listens for it. */
export const backupEvents = new EventEmitter();

export const backupsDir = () => path.join(paths.home, 'backups');

export interface BackupInfo {
  name: string;
  reason: BackupReason;
  createdAt: number;
  size: number;
}

export function listBackups(): BackupInfo[] {
  if (!fs.existsSync(backupsDir())) return [];
  return fs
    .readdirSync(backupsDir())
    .map((name) => ({ name, m: NAME_RE.exec(name) }))
    .filter((x): x is { name: string; m: RegExpExecArray } => x.m !== null && REASONS.includes(x.m[2] as BackupReason))
    .map(({ name, m }) => {
      const stat = fs.statSync(path.join(backupsDir(), name));
      return { name, reason: m[2] as BackupReason, createdAt: stat.birthtimeMs || stat.mtimeMs, size: stat.size };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

export function backupPath(name: unknown): string {
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw new HttpError(400, 'Unknown backup.');
  const file = path.join(backupsDir(), name);
  if (!fs.existsSync(file)) throw new HttpError(404, 'That backup no longer exists.');
  return file;
}

/** Folders (relative to the server folder) that go into a backup, if they exist. */
function backupEntries(): string[] {
  const id = getSettings().identity;
  return [
    `server/${id}`,
    'oxide/config',
    'oxide/data',
    'oxide/plugins',
    'carbon/configs',
    'carbon/data',
    'carbon/plugins',
  ].filter((e) => fs.existsSync(path.join(paths.serverDir, e)));
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function dirSize(dir: string): number {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return total;
}

/** Makes a backup. Saves the world first if the server is online. Runs as a job. */
export async function createBackup(reason: BackupReason): Promise<BackupInfo> {
  const entries = backupEntries();
  if (!entries.length) throw new HttpError(400, 'There is nothing to back up yet. Start the server once first.');

  let created: BackupInfo | null = null;
  await runJob('backup', 'Backup', async () => {
    if (server.state === 'online' && rcon.connected) {
      jobs.set('Saving the world', null);
      await rcon.command('server.save', 120_000).catch((err) => log('rustdeck', `server.save failed: ${errorMessage(err)}`));
      await new Promise((r) => setTimeout(r, 3000));
    }

    const needed = entries.reduce((sum, e) => sum + dirSize(path.join(paths.serverDir, e)), 0);
    const stat = await fs.promises.statfs(path.parse(paths.home).root).catch(() => null);
    if (stat && stat.bavail * stat.bsize < needed * 1.1 + 512 * 1024 * 1024) {
      throw new HttpError(507, `Not enough disk space for a backup (needs about ${Math.ceil(needed / 1024 ** 2)} MB).`);
    }

    fs.mkdirSync(backupsDir(), { recursive: true });
    const name = `${stamp()}_${reason}.zip`;
    const file = path.join(backupsDir(), name);
    jobs.set('Creating backup', null);
    // Windows: bsdtar writes real zips (-a picks the format from .zip). Linux: GNU tar can't, so use zip.
    const [exe, args] = isWindows
      ? [path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', file, '-C', paths.serverDir, ...entries]]
      : ['zip', ['-r', '-q', '-y', file, ...entries]];
    const errors: string[] = [];
    const code = await runProcess(exe, args, paths.serverDir, (l) => errors.push(l)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') throw new Error(`${exe} is not installed. On Ubuntu/Debian: sudo apt install zip unzip`);
      throw err;
    });
    // tar exits 1, and zip 18, if a file changed or vanished while being read (e.g. a log). The archive is still usable.
    const usable = isWindows ? code <= 1 : code === 0 || code === 18;
    if (!usable || !fs.existsSync(file)) {
      fs.rmSync(file, { force: true });
      throw new Error(`Creating the zip failed: ${errors.slice(-3).join(' ') || `${path.basename(exe)} exit code ${code}`}`);
    }
    const size = fs.statSync(file).size;
    created = { name, reason, createdAt: Date.now(), size };
    log('rustdeck', `Backup saved: ${name} (${(size / 1024 ** 2).toFixed(1)} MB).`);
    pruneBackups();
  });
  backupEvents.emit('created', created!);
  return created!;
}

/** Keeps the newest `backupKeep` automatic backups. Manual backups are left alone. */
function pruneBackups(): void {
  const keep = getSettings().backupKeep;
  const auto = listBackups().filter((b) => b.reason !== 'manual');
  for (const old of auto.slice(keep)) {
    fs.rmSync(path.join(backupsDir(), old.name), { force: true });
    log('rustdeck', `Removed old backup ${old.name}.`);
  }
}

export function deleteBackup(name: unknown): void {
  fs.rmSync(backupPath(name));
  log('rustdeck', `Deleted backup ${String(name)}.`);
}

/** Replaces the world and plugin data with a backup. The server must be stopped. */
export async function restoreBackup(name: unknown): Promise<void> {
  const file = backupPath(name);
  if (server.running) throw new HttpError(409, 'Stop the server before restoring a backup.');
  // Safety net: the current state can be undone.
  if (backupEntries().length) await createBackup('pre-restore');
  await runJob('backup', 'Restore', async () => {
    jobs.set('Restoring backup', null);
    fs.rmSync(paths.identityDir(getSettings().identity), { recursive: true, force: true });
    await extractArchive(file, paths.serverDir);
    log('rustdeck', `Restored backup ${String(name)}.`);
  });
}
