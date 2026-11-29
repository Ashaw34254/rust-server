import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { alert } from './alerts.js';
import { errorMessage, HttpError } from './errors.js';
import { extractArchive } from './installer.js';
import { integrations } from './integrations.js';
import { log } from './logs.js';
import { isAdmin } from './network.js';
import { configDir, isWindows } from './paths.js';
import { appRoot, updateRepo, version } from './runtime.js';

/**
 * Self-update from GitHub Releases (the repository in package.json).
 * - check: the latest release's tag and its "RustDeck-<version>-win-x64.zip" asset
 * - update: download, verify the SHA-256 GitHub publishes for the asset, unzip, and run the new
 *   install.ps1, which stops this RustDeck, swaps the files and starts the new one. The game
 *   server keeps running throughout.
 * A private repository needs a read-only GitHub token (Settings → RustDeck updates).
 */
interface ReleaseInfo {
  version: string;
  tag: string;
  name: string;
  notes: string;
  publishedAt: string;
  url: string;
  asset: { name: string; size: number; apiUrl: string; sha256: string | null } | null;
}

export interface UpdateState {
  current: string;
  repo: string | null;
  latest: ReleaseInfo | null;
  updateAvailable: boolean;
  checkedAt: number | null;
  error: string | null;
  /** Running from an installed release (not a dev checkout), so it can update itself. */
  canSelfUpdate: boolean;
  installing: boolean;
}

const state: UpdateState = {
  current: version,
  repo: updateRepo,
  latest: null,
  updateAvailable: false,
  checkedAt: null,
  error: null,
  canSelfUpdate: false,
  installing: false,
};

/** Installed releases ship node\node.exe next to backend\; a dev checkout doesn't. */
const installedRelease = () => isWindows && fs.existsSync(path.join(appRoot, 'node', 'node.exe')) && fs.existsSync(path.join(appRoot, 'install.ps1'));

function newer(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  const token = integrations().githubToken;
  return {
    'user-agent': 'RustDeck-updater',
    'x-github-api-version': '2022-11-28',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

export async function checkForUpdate(): Promise<UpdateState> {
  state.canSelfUpdate = installedRelease();
  if (!updateRepo) {
    state.error = 'No GitHub repository is set in package.json.';
    return state;
  }
  try {
    const apiBase = process.env.RUSTDECK_UPDATE_API ?? 'https://api.github.com'; // overridable for tests
    const res = await fetch(`${apiBase}/repos/${updateRepo}/releases/latest`, {
      headers: headers({ accept: 'application/vnd.github+json' }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) {
      throw new Error(
        integrations().githubToken
          ? 'No published release found (or the token can’t read this repository).'
          : 'No release found. If the repository is private, add a read-only GitHub token in Settings → RustDeck updates.',
      );
    }
    if (res.status === 401 || res.status === 403) throw new Error('GitHub refused the request: check the GitHub token.');
    if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}.`);
    const r = (await res.json()) as {
      tag_name: string;
      name: string | null;
      body: string | null;
      published_at: string;
      html_url: string;
      assets: { name: string; size: number; url: string; digest?: string | null }[];
    };
    const a = r.assets.find((x) => /^RustDeck-.+-win-x64\.zip$/.test(x.name));
    state.latest = {
      version: r.tag_name.replace(/^v/, ''),
      tag: r.tag_name,
      name: r.name || r.tag_name,
      notes: (r.body ?? '').slice(0, 4000),
      publishedAt: r.published_at,
      url: r.html_url,
      asset: a ? { name: a.name, size: a.size, apiUrl: a.url, sha256: a.digest?.startsWith('sha256:') ? a.digest.slice(7) : null } : null,
    };
    const wasAvailable = state.updateAvailable;
    state.updateAvailable = newer(state.latest.version, version);
    state.error = null;
    if (state.updateAvailable && !wasAvailable) {
      log('rustdeck', `RustDeck ${state.latest.version} is available (you have ${version}).`);
      alert('maintenance', { title: `RustDeck ${state.latest.version} is available`, description: `You have ${version}. Update from Settings → RustDeck updates.`, tone: 'info' });
    }
  } catch (err) {
    state.error = errorMessage(err);
  }
  state.checkedAt = Date.now();
  return state;
}

export function updateState(): UpdateState {
  state.canSelfUpdate = installedRelease();
  return state;
}

// Check shortly after start, then every 6 hours.
setTimeout(() => void checkForUpdate(), 60_000).unref();
setInterval(() => void checkForUpdate(), 6 * 3_600_000).unref();

/** Downloads, verifies and installs the latest release. RustDeck restarts itself as part of it. */
export async function installUpdate(): Promise<void> {
  if (!installedRelease()) throw new HttpError(409, 'This copy updates from git: git pull, then npm run build (on Linux, run packaging/install-linux.sh again).');
  if (state.installing) throw new HttpError(409, 'An update is already being installed.');
  await checkForUpdate();
  const latest = state.latest;
  if (!latest || !state.updateAvailable) throw new HttpError(409, 'RustDeck is already up to date.');
  if (!latest.asset) throw new HttpError(409, `Release ${latest.tag} has no RustDeck-…-win-x64.zip attached.`);
  if (!(await isAdmin())) throw new HttpError(409, 'Updating needs administrator rights. Install RustDeck with install.ps1 so it runs as the boot task.');

  state.installing = true;
  try {
    const dir = path.join(configDir, 'updates');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const zip = path.join(dir, latest.asset.name);
    log('rustdeck', `Downloading RustDeck ${latest.version}…`);
    const res = await fetch(latest.asset.apiUrl, { headers: headers({ accept: 'application/octet-stream' }), signal: AbortSignal.timeout(10 * 60_000) });
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}).`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length !== latest.asset.size) throw new Error('The download is incomplete.');
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (latest.asset.sha256 && sha !== latest.asset.sha256) throw new Error('The download does not match the checksum GitHub published, so it was not installed.');
    fs.writeFileSync(zip, bytes);
    await extractArchive(zip, dir);
    const script = path.join(dir, 'RustDeck', 'install.ps1');
    if (!fs.existsSync(script)) throw new Error('The release zip has no install.ps1.');

    log('rustdeck', `Installing RustDeck ${latest.version}. The dashboard restarts in a moment; the game server keeps running.`);
    // install.ps1 stops this process. Run it as its own one-off scheduled task, so it isn't tied
    // to RustDeck's own task or process tree and keeps going after RustDeck exits.
    const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
    const args = `-NoProfile -ExecutionPolicy Bypass -File "${script}" -InstallDir "${appRoot.replace(/[\\/]$/, '')}" -NoBrowser`;
    const ps = [
      `$a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ${q(args)} -WorkingDirectory ${q(dir)}`,
      `$p = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest`,
      `Register-ScheduledTask -TaskName 'RustDeck-Update' -Action $a -Principal $p -Force | Out-Null`,
      `Start-ScheduledTask -TaskName 'RustDeck-Update'`,
    ].join('; ');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'ignore', windowsHide: true });
    await new Promise<void>((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`Could not start the installer (exit code ${code}).`))));
    });
  } catch (err) {
    state.installing = false;
    log('rustdeck', `Update failed: ${errorMessage(err)}`);
    throw new HttpError(500, errorMessage(err));
  }
}
