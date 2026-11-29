import fs from 'node:fs';
import path from 'node:path';
import { errorMessage, HttpError } from './errors.js';
import { download, extractArchive, isServerInstalled, jobs, runJob, runSteamcmdUpdate } from './installer.js';
import { log } from './logs.js';
import { portsInUse } from './network.js';
import { fakeServerScript, isWindows, paths } from './paths.js';
import { server } from './serverManager.js';
import { getSettings } from './settings.js';

/**
 * Oxide and Carbon plugin frameworks.
 * - Oxide overwrites DLLs in RustDedicated_Data/Managed. Removing it means a Steam "validate"
 *   to get the original files back.
 * - Carbon adds a loader (winhttp.dll + doorstop_config.ini on Windows, libdoorstop.so on Linux)
 *   and a carbon/ folder. Removing the loader turns it off and keeps its plugins and configs.
 * Every Rust update replaces game files, so the chosen framework is reinstalled after each update.
 */
export type Framework = 'vanilla' | 'oxide' | 'carbon';

const SOURCES = {
  oxide: {
    name: 'Oxide',
    url: `https://github.com/OxideMod/Oxide.Rust/releases/latest/download/${isWindows ? 'Oxide.Rust.zip' : 'Oxide.Rust-linux.zip'}`,
    async latest(): Promise<string | null> {
      const res = await fetch('https://api.github.com/repos/OxideMod/Oxide.Rust/releases/latest', {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'RustDeck' },
        signal: AbortSignal.timeout(8000),
      });
      return res.ok ? (((await res.json()) as { tag_name?: string }).tag_name ?? null) : null;
    },
  },
  carbon: {
    name: 'Carbon',
    url: `https://github.com/CarbonCommunity/Carbon/releases/download/production_build/${isWindows ? 'Carbon.Windows.Release.zip' : 'Carbon.Linux.Release.tar.gz'}`,
    async latest(): Promise<string | null> {
      const info = `https://github.com/CarbonCommunity/Carbon/releases/download/production_build/${isWindows ? 'Carbon.Windows.Release.info' : 'Carbon.Linux.Release.info'}`;
      const res = await fetch(info, { signal: AbortSignal.timeout(8000) });
      return res.ok ? (((await res.json()) as { Version?: string }).Version ?? null) : null;
    },
  },
} as const;

const managedDir = () => path.join(paths.serverDir, 'RustDedicated_Data', 'Managed');
/** The files that make the game load Carbon (Doorstop): a DLL proxy on Windows, a preload library on Linux. */
const carbonLoader = () =>
  isWindows
    ? [path.join(paths.serverDir, 'winhttp.dll'), path.join(paths.serverDir, 'doorstop_config.ini')]
    : [path.join(paths.serverDir, 'libdoorstop.so')];
const modsFile = () => path.join(paths.home, 'mods.json');

interface ModsRecord {
  framework: Framework;
  version: string | null;
  installedAt: number;
}

export function detectFrameworks() {
  return {
    oxide: fs.existsSync(path.join(managedDir(), 'Oxide.Core.dll')),
    carbon: fs.existsSync(carbonLoader()[0]) && fs.existsSync(path.join(paths.serverDir, 'carbon', 'managed', 'Carbon.Preloader.dll')),
  };
}

export function activeFramework(): Framework | 'mixed' {
  const d = detectFrameworks();
  if (d.oxide && d.carbon) return 'mixed';
  return d.oxide ? 'oxide' : d.carbon ? 'carbon' : 'vanilla';
}

function readRecord(): ModsRecord | null {
  try {
    return JSON.parse(fs.readFileSync(modsFile(), 'utf8')) as ModsRecord;
  } catch {
    return null;
  }
}

/** True when the installed framework matches the one chosen in settings. */
export function frameworkInSync(): boolean {
  return !isServerInstalled() || activeFramework() === getSettings().modFramework;
}

const latestCache = new Map<string, { version: string | null; at: number }>();
async function latestVersion(fw: 'oxide' | 'carbon'): Promise<string | null> {
  const hit = latestCache.get(fw);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.version;
  const version = await SOURCES[fw].latest().catch(() => null);
  latestCache.set(fw, { version, at: Date.now() });
  return version;
}

export async function frameworkStatus() {
  const desired = getSettings().modFramework;
  const active = activeFramework();
  const record = readRecord();
  const installedVersion = record && record.framework === active ? record.version : null;
  const latest = active === 'oxide' || active === 'carbon' ? await latestVersion(active) : null;
  return {
    desired,
    active,
    inSync: frameworkInSync(),
    installedVersion,
    latestVersion: latest,
    updateAvailable: Boolean(latest && installedVersion && latest !== installedVersion),
  };
}

/** Restores the original game DLLs after Oxide. Dev mode has no real files, so it just removes them. */
async function restoreVanillaGameFiles(): Promise<void> {
  log('rustdeck', 'Restoring the original Rust files (removing Oxide)…');
  jobs.set('Restoring original game files', null);
  if (fakeServerScript) {
    fs.rmSync(managedDir(), { recursive: true, force: true });
    return;
  }
  await runSteamcmdUpdate(getSettings().branch, true);
}

/**
 * Makes the server's files match settings.modFramework. With `force`, the framework is
 * downloaded again even if present (after a Rust update, or to update Oxide/Carbon).
 * Must run inside a job while the server is stopped.
 */
export async function applyFramework(force: boolean): Promise<void> {
  if (!isServerInstalled()) return;
  const target = getSettings().modFramework;
  const found = detectFrameworks();

  if (found.oxide && target !== 'oxide') await restoreVanillaGameFiles();
  if (found.carbon && target !== 'carbon') {
    for (const f of carbonLoader()) fs.rmSync(f, { force: true });
    log('rustdeck', 'Carbon turned off (its plugins and configs are kept in the carbon folder).');
  }

  if (target === 'vanilla') {
    fs.writeFileSync(modsFile(), JSON.stringify({ framework: 'vanilla', version: null, installedAt: Date.now() }));
    log('rustdeck', 'The server will run vanilla Rust (no plugins).');
    return;
  }
  if (!force && activeFramework() === target) return;

  const source = SOURCES[target];
  const archive = path.join(paths.home, 'downloads', path.basename(new URL(source.url).pathname));
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  log('rustdeck', `Downloading the latest ${source.name}…`);
  await download(source.url, archive, (pct) => jobs.set(`Downloading ${source.name}`, pct));
  jobs.set(`Installing ${source.name}`, null);
  await extractArchive(archive, paths.serverDir);
  fs.rmSync(archive, { force: true });

  if (activeFramework() !== target) throw new Error(`${source.name} files were not found after unpacking.`);
  latestCache.delete(target);
  const version = await latestVersion(target);
  fs.writeFileSync(modsFile(), JSON.stringify({ framework: target, version, installedAt: Date.now() } satisfies ModsRecord));
  log('rustdeck', `${source.name} ${version ?? ''} is installed. Put plugins in the Plugins tab.`);
}

/** Runs applyFramework as a background job (server must be stopped). */
export async function frameworkJob(force: boolean): Promise<void> {
  if (!isServerInstalled()) throw new HttpError(400, 'Install the Rust server first.');
  if (server.running) throw new HttpError(409, 'Stop the server first. Plugin frameworks can only be changed while it is off.');
  await runJob('mods', 'Plugin framework install', () => applyFramework(force));
}

/**
 * Starts the server, first installing/removing Oxide or Carbon if the chosen framework
 * changed. Returns quickly. The framework step runs as a job and the server starts after.
 * Refuses if another program already holds one of the server's ports. Otherwise the server
 * would crash, and RustDeck could end up talking to the other program's RCON.
 */
export async function startServer(): Promise<'started' | 'preparing'> {
  if (!server.running) {
    const taken = await portsInUse(getSettings());
    if (taken.length) {
      throw new HttpError(
        409,
        `Another program is already using ${taken.map((p) => `${p.protocol} ${p.port}`).join(', ')}. ` +
          'Close it (maybe another Rust server?) or change the ports in Settings.',
      );
    }
  }
  if (frameworkInSync()) {
    server.start();
    return 'started';
  }
  if (jobs.current) throw new HttpError(409, 'Wait for the current download to finish first.');
  void frameworkJob(false)
    .then(() => server.start())
    .catch((err) => log('rustdeck', `Server not started: ${errorMessage(err)}`));
  return 'preparing';
}
