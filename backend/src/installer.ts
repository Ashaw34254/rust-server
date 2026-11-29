import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { errorMessage, HttpError } from './errors.js';
import { log } from './logs.js';
import { fakeServerScript, isWindows, paths, RUST_APP_ID } from './paths.js';

const STEAMCMD_URL = isWindows
  ? 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd.zip'
  : 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz';

export interface Job {
  kind: 'install' | 'update' | 'mods' | 'backup';
  phase: string;
  /** 0–100, or null when the step has no measurable progress. */
  progress: number | null;
  startedAt: number;
}

class JobTracker extends EventEmitter {
  current: Job | null = null;
  lastError: string | null = null;

  begin(kind: Job['kind']): void {
    this.current = { kind, phase: 'Preparing', progress: null, startedAt: Date.now() };
    this.lastError = null;
    this.emit('change');
  }

  set(phase: string, progress: number | null): void {
    if (!this.current) return;
    if (this.current.phase === phase && this.current.progress === progress) return;
    this.current = { ...this.current, phase, progress };
    this.emit('change');
  }

  end(error: string | null): void {
    this.current = null;
    this.lastError = error;
    this.emit('change');
  }
}

export const jobs = new JobTracker();

export function isServerInstalled(): boolean {
  return fakeServerScript !== null || fs.existsSync(paths.serverExe);
}

export function installedBuildId(): string | null {
  try {
    return /"buildid"\s+"(\d+)"/.exec(fs.readFileSync(paths.appManifest, 'utf8'))?.[1] ?? null;
  } catch {
    return null;
  }
}

async function freeDiskGb(): Promise<number | null> {
  try {
    const stat = await fs.promises.statfs(path.parse(paths.home).root);
    return (stat.bavail * stat.bsize) / 1024 ** 3;
  } catch {
    return null;
  }
}

/** Runs `fn` as the single background job, reporting failure in the job state and log. */
export async function runJob(kind: Job['kind'], label: string, fn: () => Promise<void>): Promise<void> {
  if (jobs.current) throw new HttpError(409, 'Another download or install is already running.');
  jobs.begin(kind);
  try {
    await fn();
    jobs.end(null);
  } catch (err) {
    const msg = errorMessage(err);
    log('rustdeck', `${label} failed: ${msg}`);
    jobs.end(msg);
    throw err;
  }
}

/**
 * Unpacks a .zip or .tar.gz. Windows 10+ ships bsdtar, which reads both. On Linux, GNU tar
 * can't read zip files, so those go through unzip.
 */
export async function extractArchive(archive: string, dest: string): Promise<void> {
  fs.mkdirSync(dest, { recursive: true });
  const zipOnLinux = !isWindows && /\.zip$/i.test(archive);
  const [exe, args] = zipOnLinux
    ? ['unzip', ['-o', '-q', archive, '-d', dest]]
    : [isWindows ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xf', archive, '-C', dest]];
  const code = await runProcess(exe, args, dest, (l) => log('rustdeck', l)).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') throw new Error(`${exe} is not installed. On Ubuntu/Debian: sudo apt install zip unzip`);
    throw err;
  });
  if (code !== 0) throw new Error(`Could not unpack ${path.basename(archive)} (${exe} exit code ${code}).`);
}

export async function download(url: string, dest: string, onProgress: (pct: number | null) => void) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status}) from ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  let received = 0;
  const body = Readable.fromWeb(res.body as unknown as WebReadableStream);
  body.on('data', (chunk: Buffer) => {
    received += chunk.length;
    onProgress(total ? Math.round((received / total) * 100) : null);
  });
  await pipeline(body, fs.createWriteStream(dest));
}

export function runProcess(exe: string, args: string[], cwd: string, onLine: (line: string) => void) {
  return new Promise<number>((resolve, reject) => {
    const child = spawn(exe, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const attach = (stream: NodeJS.ReadableStream) => {
      let pending = '';
      stream.on('data', (buf: Buffer) => {
        // SteamCMD redraws progress with \r and sometimes sends ANSI colour codes.
        const parts = (pending + buf.toString()).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split(/\r\n|\r|\n/);
        pending = parts.pop() ?? '';
        for (const p of parts) if (p.trim()) onLine(p.trim());
      });
      stream.on('end', () => pending.trim() && onLine(pending.trim()));
    };
    attach(child.stdout);
    attach(child.stderr);
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? -1));
  });
}

async function ensureSteamcmd(): Promise<void> {
  if (fs.existsSync(paths.steamcmdExe)) return;
  fs.mkdirSync(paths.steamcmdDir, { recursive: true });
  const archive = path.join(paths.steamcmdDir, path.basename(new URL(STEAMCMD_URL).pathname));

  log('rustdeck', 'Downloading SteamCMD from Valve…');
  jobs.set('Downloading SteamCMD', 0);
  await download(STEAMCMD_URL, archive, (pct) => jobs.set('Downloading SteamCMD', pct));

  jobs.set('Extracting SteamCMD', null);
  // System32 tar.exe is used by full path so a GNU tar from Git for Windows on PATH, which
  // can't unpack .zip, isn't picked up instead.
  await extractArchive(archive, paths.steamcmdDir);
  fs.rmSync(archive, { force: true });
  if (!fs.existsSync(paths.steamcmdExe)) throw new Error('Could not extract SteamCMD.');
  log('rustdeck', 'SteamCMD is ready.');
}

const STEAM_PHASES: Record<string, string> = {
  downloading: 'Downloading Rust server',
  'verifying install': 'Verifying files',
  'verifying update': 'Verifying files',
  preallocating: 'Reserving disk space',
  reconfiguring: 'Configuring',
  committing: 'Finishing up',
};

export async function runSteamcmdUpdate(branch: string, validate: boolean): Promise<void> {
  await ensureSteamcmd();
  const args = [
    '+force_install_dir',
    paths.serverDir,
    '+login',
    'anonymous',
    '+app_update',
    RUST_APP_ID,
    ...(branch !== 'public' ? ['-beta', branch] : []),
    ...(validate ? ['validate'] : []),
    '+quit',
  ];

  // The first SteamCMD run updates SteamCMD itself and sometimes exits early, so retry.
  for (let attempt = 1; attempt <= 3; attempt++) {
    jobs.set(attempt === 1 ? 'Starting SteamCMD' : `Retrying SteamCMD (attempt ${attempt})`, null);
    let success = false;
    let failure: string | null = null;

    const code = await runProcess(paths.steamcmdExe, args, paths.steamcmdDir, (line) => {
      const progress = /Update state \(0x[0-9a-f]+\) ([a-z ]+?), progress: ([\d.]+)/i.exec(line);
      if (progress) {
        const label = STEAM_PHASES[progress[1].toLowerCase()] ?? progress[1];
        jobs.set(label, Math.round(Number(progress[2]) * 10) / 10);
        return; // too noisy to log every progress tick
      }
      const selfUpdate = /^\[\s*(\d+)%\] (Downloading update|Extracting package|Installing update)/.exec(line);
      if (selfUpdate) {
        jobs.set('Updating SteamCMD itself', Number(selfUpdate[1]));
        return;
      }
      if (/Success! App '\d+'/i.test(line) || /App '\d+' already up to date/i.test(line)) success = true;
      const err = /(ERROR!.*|Error! App '\d+'.*)/.exec(line);
      if (err) failure = err[1];
      log('steamcmd', line);
    });

    if (success) return;
    if (attempt === 3) throw new Error(failure ?? `SteamCMD exited with code ${code}`);
    // Exit code 7 with no error means SteamCMD just updated itself and needs another run.
    log(
      'rustdeck',
      code === 7 && !failure
        ? 'SteamCMD updated itself. Continuing…'
        : `SteamCMD did not finish (${failure ?? `exit code ${code}`}). Trying again…`,
    );
  }
}

/** Dev mode: the newest "available" build is whatever is in <home>/dev-latest-build.txt. */
const devLatestFile = () => path.join(paths.home, 'dev-latest-build.txt');

/** Asks Steam for the newest build ID of the Rust server on a branch. */
export async function latestBuildId(branch: string): Promise<string | null> {
  if (fakeServerScript) {
    try {
      return fs.readFileSync(devLatestFile(), 'utf8').trim() || installedBuildId();
    } catch {
      return installedBuildId();
    }
  }
  await ensureSteamcmd();
  for (let attempt = 1; attempt <= 2; attempt++) {
    const lines: string[] = [];
    await runProcess(
      paths.steamcmdExe,
      ['+login', 'anonymous', '+app_info_update', '1', '+app_info_print', RUST_APP_ID, '+quit'],
      paths.steamcmdDir,
      (l) => lines.push(l),
    );
    const text = lines.join('\n');
    const branchRe = new RegExp(`"branches"[\\s\\S]*?"${branch}"\\s*\\{[^}]*?"buildid"\\s+"(\\d+)"`);
    const id = branchRe.exec(text)?.[1];
    if (id) return id;
  }
  return null;
}

/** Updates the server files without the install job wrapper (callers run it inside a job). */
export async function updateServerFiles(branch: string): Promise<void> {
  if (fakeServerScript) {
    // Pretend: "download" the build listed in dev-latest-build.txt.
    const latest = await latestBuildId(branch);
    fs.mkdirSync(path.dirname(paths.appManifest), { recursive: true });
    fs.writeFileSync(paths.appManifest, `"AppState"\n{\n\t"appid"\t\t"${RUST_APP_ID}"\n\t"buildid"\t\t"${latest ?? '1'}"\n}\n`);
    log('rustdeck', `DEV MODE: pretended to update to build ${latest ?? '1'}.`);
    return;
  }
  await runSteamcmdUpdate(branch, false);
}

/** Installs SteamCMD (if needed) and installs or updates the Rust server. Runs in the background. */
export async function startInstallJob(opts: {
  branch: string;
  serverRunning: boolean;
  /** Runs inside the same job after a successful install/update (e.g. re-applying Oxide/Carbon). */
  afterInstall?: () => Promise<void>;
}): Promise<void> {
  if (fakeServerScript) throw new HttpError(400, 'Installing is disabled in dev mode (RUSTDECK_DEV_FAKE_SERVER=1).');
  if (jobs.current) throw new HttpError(409, 'An install or update is already running.');
  if (opts.serverRunning) throw new HttpError(409, 'Stop the server before installing or updating.');

  const kind: Job['kind'] = isServerInstalled() ? 'update' : 'install';
  const neededGb = kind === 'install' ? 20 : 5;
  const freeGb = await freeDiskGb();
  if (freeGb !== null && freeGb < neededGb) {
    throw new HttpError(
      507,
      `Only ${freeGb.toFixed(1)} GB is free on ${path.parse(paths.home).root}, and ${neededGb} GB is needed. ` +
        'Free up space, or restart RustDeck with RUSTDECK_HOME set to a folder on a bigger drive.',
    );
  }
  if (jobs.current) throw new HttpError(409, 'An install or update is already running.');
  jobs.begin(kind);
  const before = installedBuildId();

  void (async () => {
    try {
      fs.mkdirSync(paths.serverDir, { recursive: true });
      log('rustdeck', kind === 'install' ? 'Installing the Rust server (this can take a while)…' : 'Checking for Rust server updates…');
      // A full validate on first install catches broken downloads. Updates skip it to save time.
      await runSteamcmdUpdate(opts.branch, kind === 'install');
      if (!isServerInstalled()) throw new Error(`SteamCMD finished but ${path.basename(paths.serverExe)} was not found.`);
      const after = installedBuildId();
      log(
        'rustdeck',
        kind === 'install'
          ? `Rust server installed (build ${after ?? 'unknown'}).`
          : before === after
            ? `Rust server is already up to date (build ${after ?? 'unknown'}).`
            : `Rust server updated from build ${before ?? '?'} to ${after ?? '?'}.`,
      );
      await opts.afterInstall?.();
      jobs.end(null);
    } catch (err) {
      const msg = errorMessage(err);
      log('rustdeck', `${kind === 'install' ? 'Install' : 'Update'} failed: ${msg}`);
      jobs.end(msg);
    }
  })();
}
