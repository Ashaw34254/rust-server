import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const isWindows = process.platform === 'win32';

// Optional settings such as PORT (and, for development, RUSTDECK_HOME) can go in a .env file
// at the project root.
const envFile = fileURLToPath(new URL('../../.env', import.meta.url));
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

export const RUST_APP_ID = '258550';

/** Development only: run dev/fake-rust-server.mjs instead of the real server. */
export const fakeServerScript =
  process.env.RUSTDECK_DEV_FAKE_SERVER === '1'
    ? fileURLToPath(new URL('../../dev/fake-rust-server.mjs', import.meta.url))
    : null;

/**
 * Machine-wide RustDeck config (chosen data folder, login, HTTPS certificate). On Windows it is
 * C:\ProgramData\RustDeck, so it is the same whether RustDeck runs as you or as a boot-time
 * service under SYSTEM. RUSTDECK_CONFIG_DIR overrides it (used by tests).
 */
export const configDir = process.env.RUSTDECK_CONFIG_DIR
  ? path.resolve(process.env.RUSTDECK_CONFIG_DIR)
  : isWindows
    ? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'RustDeck')
    : path.join(os.homedir(), '.config', 'rustdeck');

const bootstrapFile = path.join(configDir, 'rustdeck.json');

function readBootstrap(): { home?: string } {
  try {
    return JSON.parse(fs.readFileSync(bootstrapFile, 'utf8')) as { home?: string };
  } catch {
    return {};
  }
}

/** True when RUSTDECK_HOME is set, which overrides the wizard's choice. */
export const homeFromEnv = Boolean(process.env.RUSTDECK_HOME);

export const defaultHome = isWindows ? 'C:\\RustDeck' : path.join(os.homedir(), 'RustDeck');

function computePaths(home: string) {
  const serverDir = path.join(home, 'server');
  return {
    home,
    steamcmdDir: path.join(home, 'steamcmd'),
    steamcmdExe: path.join(home, 'steamcmd', isWindows ? 'steamcmd.exe' : 'steamcmd.sh'),
    serverDir,
    serverExe: path.join(serverDir, isWindows ? 'RustDedicated.exe' : 'RustDedicated'),
    appManifest: path.join(serverDir, 'steamapps', `appmanifest_${RUST_APP_ID}.acf`),
    settingsFile: path.join(home, 'rustdeck.settings.json'),
    runFile: path.join(home, 'server.run.json'),
    logsDir: path.join(home, 'logs'),
    identityDir: (identity: string) => path.join(serverDir, 'server', identity),
  };
}

/** Always read fields at call time (paths.x). The object is updated in place when the home changes. */
export const paths = computePaths(
  path.resolve(process.env.RUSTDECK_HOME || readBootstrap().home || defaultHome),
);

/** Switches the data folder and remembers it for next time. Callers reload settings afterwards. */
export function setHome(home: string): void {
  Object.assign(paths, computePaths(path.resolve(home)));
  fs.mkdirSync(path.dirname(bootstrapFile), { recursive: true });
  fs.writeFileSync(bootstrapFile, JSON.stringify({ ...readBootstrap(), home: paths.home }, null, 2));
}
