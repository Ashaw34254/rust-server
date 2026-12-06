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
const NAME_RE = /^(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})_([a-z-]+)\.zip$/;

export const backupsDir = () => path.join(paths.home, 'backups');
const tarExecutable = () => (isWindows ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar');

function allowedBackupRoots(): string[] {
  const id = getSettings().identity;
  return [`server/${id}`, 'oxide/config', 'oxide/data', 'oxide/plugins', 'carbon/configs', 'carbon/data', 'carbon/plugins'];
}

async function listArchiveEntries(file: string): Promise<string[]> {
  const entries: string[] = [];
  const code = await runProcess(tarExecutable(), ['-tf', file], paths.serverDir, (line) => entries.push(line));
  if (code !== 0 || !entries.length) throw new Error(`Could not verify backup ${path.basename(file)}.`);

  const allowed = allowedBackupRoots();
  for (const raw of entries) {
    const entry = raw.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
    const parts = entry.split('/');
    if (
      !entry ||
      entry.startsWith('/') ||
      /^[A-Za-z]:/.test(entry) ||
      parts.some((part) => part === '..') ||
      !allowed.some((root) => entry === root || entry.startsWith(`${root}/`))
    ) {
      throw new Error(`Backup contains an unexpected path: ${raw}`);
    }
  }

  const identityRoot = `server/${getSettings().identity}`;
  if (!entries.some((raw) => {
    const entry = raw.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
    return entry === identityRoot || entry.startsWith(`${identityRoot}/`);
  })) {
    throw new Error(`Backup is missing ${identityRoot}.`);
  }
  return entries;
}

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
    const partial = `${file}.partial.zip`;
    fs.rmSync(partial, { force: true });
    jobs.set('Creating backup', null);
    const errors: string[] = [];
    try {
      const code = await runProcess(tarExecutable(), ['-a', '-c', '-f', partial, '-C', paths.serverDir, ...entries], paths.serverDir, (l) => errors.push(l));
      // tar exits 1 if a file changed while being read (e.g. a log). Verify the archive before using it.
      if (code > 1 || !fs.existsSync(partial)) {
        throw new Error(`Creating the zip failed: ${errors.slice(-3).join(' ') || `tar exit code ${code}`}`);
      }
      await listArchiveEntries(partial);
      fs.renameSync(partial, file);
    } catch (err) {
      fs.rmSync(partial, { force: true });
      throw err;
    }
    const size = fs.statSync(file).size;
    created = { name, reason, createdAt: Date.now(), size };
    log('rustdeck', `Backup saved: ${name} (${(size / 1024 ** 2).toFixed(1)} MB).`);
    pruneBackups();
  });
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
export async function restoreBackup(name: unknown, options: { skipSafetyBackup?: boolean } = {}): Promise<void> {
  const file = backupPath(name);
  if (server.running) throw new HttpError(409, 'Stop the server before restoring a backup.');
  // Safety net: the current state can be undone.
  if (!options.skipSafetyBackup && backupEntries().length) await createBackup('pre-restore');
  await runJob('backup', 'Restore', async () => {
    jobs.set('Restoring backup', null);
    const entries = await listArchiveEntries(file);
    const staging = fs.mkdtempSync(path.join(backupsDir(), '.restore-'));
    const extracted = path.join(staging, 'extracted');
    const previous = path.join(staging, 'previous');
    const roots = allowedBackupRoots().filter((root) => entries.some((raw) => {
      const entry = raw.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
      return entry === root || entry.startsWith(`${root}/`);
    }));
    const installed: string[] = [];
    const moved: Array<{ target: string; previous: string }> = [];
    try {
      await extractArchive(file, extracted);
      for (const root of roots) {
        const relative = root.split('/');
        const source = path.join(extracted, ...relative);
        if (!fs.existsSync(source)) throw new Error(`Backup is missing ${root}.`);
        const target = path.join(paths.serverDir, ...relative);
        const old = path.join(previous, ...relative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (fs.existsSync(target)) {
          fs.mkdirSync(path.dirname(old), { recursive: true });
          fs.renameSync(target, old);
          moved.push({ target, previous: old });
        }
        fs.renameSync(source, target);
        installed.push(target);
      }
      log('rustdeck', `Restored backup ${String(name)}.`);
    } catch (err) {
      const rollbackErrors: string[] = [];
      for (const target of installed.reverse()) {
        try {
          fs.rmSync(target, { recursive: true, force: true });
        } catch (rollbackErr) {
          rollbackErrors.push(errorMessage(rollbackErr));
        }
      }
      for (const item of moved.reverse()) {
        try {
          fs.mkdirSync(path.dirname(item.target), { recursive: true });
          fs.renameSync(item.previous, item.target);
        } catch (rollbackErr) {
          rollbackErrors.push(errorMessage(rollbackErr));
        }
      }
      if (rollbackErrors.length) {
        throw new Error(`Restore failed: ${errorMessage(err)}. Restoring the previous files also failed: ${rollbackErrors.join('; ')}`);
      }
      throw err;
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  });
}
