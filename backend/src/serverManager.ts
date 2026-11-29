import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { alert } from './alerts.js';
import { errorMessage, HttpError } from './errors.js';
import { isServerInstalled, jobs } from './installer.js';
import { log } from './logs.js';
import { LogTail } from './logTail.js';
import { fakeServerScript, isWindows, paths } from './paths.js';
import { rcon } from './rconClient.js';
import { buildLaunchArgs, writeServerCfg } from './serverCfg.js';
import { getSettings } from './settings.js';
import { stats } from './stats.js';

const execFileAsync = promisify(execFile);

export type ServerState = 'stopped' | 'starting' | 'online' | 'stopping' | 'crashed';

interface RunInfo {
  pid: number;
  logFile: string;
  stdoutFile?: string;
  startedAt: number;
  rconPort: number;
  /** The password the server was launched with. Settings may have changed since. */
  rconPassword?: string;
}

const GRACEFUL_STOP_MS = 120_000;
const CRASH_WINDOW_MS = 10 * 60_000;
const MAX_CRASH_RESTARTS = 3;

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function isRustProcess(pid: number): Promise<boolean> {
  if (!isPidAlive(pid)) return false;
  if (!isWindows) {
    // Linux: the PID may have been reused by something else since RustDeck last ran.
    try {
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      return fakeServerScript ? cmd.includes('fake-rust-server') : cmd.includes('RustDedicated');
    } catch {
      return process.platform !== 'linux'; // no /proc (macOS): trust the PID
    }
  }
  try {
    const { stdout } = await execFileAsync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
    const exe = fakeServerScript ? path.basename(process.execPath) : path.basename(paths.serverExe);
    return stdout.toLowerCase().includes(exe.toLowerCase());
  } catch {
    return false;
  }
}

async function killTree(pid: number): Promise<void> {
  try {
    if (isWindows) await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F']);
    else {
      // The server runs in its own process group (detached), so this takes any children too.
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        process.kill(pid, 'SIGKILL');
      }
    }
  } catch {
    // The process is already gone.
  }
}

/**
 * Environment for the game server. On Linux, Rust needs its bundled libraries on the library path
 * (what Facepunch's runds.sh does), and Carbon loads through Doorstop with LD_PRELOAD.
 */
function launchEnv(): NodeJS.ProcessEnv {
  if (isWindows || fakeServerScript) return process.env;
  const env = { ...process.env };
  const plugins = path.join(paths.serverDir, 'RustDedicated_Data', 'Plugins', 'x86_64');
  env.LD_LIBRARY_PATH = [plugins, env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  const doorstop = path.join(paths.serverDir, 'libdoorstop.so');
  const preloader = path.join(paths.serverDir, 'carbon', 'managed', 'Carbon.Preloader.dll');
  if (getSettings().modFramework === 'carbon' && fs.existsSync(doorstop) && fs.existsSync(preloader)) {
    env.DOORSTOP_ENABLED = '1';
    env.DOORSTOP_TARGET_ASSEMBLY = preloader;
    env.LD_PRELOAD = [doorstop, env.LD_PRELOAD].filter(Boolean).join(':');
  }
  return env;
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:T]/g, '-').replace(/\..+/, '');
}

/** Starts, stops and watches RustDedicated, and re-attaches to it if RustDeck restarts. */
export class ServerManager extends EventEmitter {
  state: ServerState = 'stopped';
  run: RunInfo | null = null;
  lastExit: { code: number | null; at: number; crashed: boolean } | null = null;

  private child: ChildProcess | null = null;
  private tail: LogTail | null = null;
  private aliveTimer: NodeJS.Timeout | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private crashTimes: number[] = [];
  private stopRequested = false;
  private exiting = false;

  constructor() {
    super();
    // Backup for the log check: once RCON answers, the server is up.
    rcon.on('connected', () => {
      if (this.state !== 'starting') return;
      rcon
        .command('serverinfo', 5000)
        .then(() => this.markOnline())
        .catch(() => {});
    });
  }

  private connectRcon(run: RunInfo): void {
    rcon.connect(run.rconPort, run.rconPassword ?? getSettings().rconPassword);
  }

  get running(): boolean {
    return this.state === 'starting' || this.state === 'online' || this.state === 'stopping';
  }

  private setState(state: ServerState): void {
    if (this.state === state) return;
    this.state = state;
    this.emit('change');
  }

  /** If a server from an earlier RustDeck session is still running, take control of it again. */
  async init(): Promise<void> {
    if (!fs.existsSync(paths.runFile)) return;
    try {
      const info = JSON.parse(fs.readFileSync(paths.runFile, 'utf8')) as RunInfo;
      if (await isRustProcess(info.pid)) {
        this.run = info;
        this.tail = new LogTail(info.logFile, true, (line) => this.onServerLine(line));
        this.aliveTimer = setInterval(() => {
          if (this.run && !isPidAlive(this.run.pid)) void this.handleExit(null);
        }, 3000);
        log('rustdeck', `Re-attached to a running Rust server (PID ${info.pid}).`);
        this.setState('starting');
        this.connectRcon(info);
        return;
      }
    } catch {
      // Unreadable run file. Treat the server as stopped.
    }
    fs.rmSync(paths.runFile, { force: true });
  }

  start(): void {
    if (!isServerInstalled()) throw new HttpError(400, 'The Rust server is not installed yet.');
    if (this.running) throw new HttpError(409, `The server is already ${this.state}.`);
    if (jobs.current) throw new HttpError(409, 'Wait for the install or update to finish first.');
    this.clearRestartTimer();

    const s = getSettings();
    writeServerCfg(s);
    fs.mkdirSync(paths.logsDir, { recursive: true });
    const logFile = path.join(paths.logsDir, `server-${timestamp()}.log`);

    log('rustdeck', `Starting "${s.hostname}" (map size ${s.worldSize}, seed ${s.seed})…`);
    const args = buildLaunchArgs(s, logFile);
    fs.mkdirSync(paths.serverDir, { recursive: true });
    if (fakeServerScript) log('rustdeck', 'DEV MODE: launching the fake Rust server.');
    // stdout/stderr go to a file, not a pipe: a pipe would break when RustDeck exits.
    // The file keeps early output in case the server dies before it opens its own log.
    const stdoutFile = logFile.replace(/\.log$/, '.stdout.log');
    const out = fs.openSync(stdoutFile, 'a');
    let child: ChildProcess;
    try {
      child = spawn(fakeServerScript ? process.execPath : paths.serverExe, fakeServerScript ? [fakeServerScript, ...args] : args, {
        cwd: paths.serverDir,
        windowsHide: true,
        // On Windows, Node puts children in a job that is killed when Node exits. Detaching
        // keeps the game server running if RustDeck closes, and RustDeck re-attaches later.
        detached: true,
        stdio: ['ignore', out, out],
        env: launchEnv(),
      });
    } finally {
      fs.closeSync(out);
    }
    if (child.pid === undefined) {
      // Spawn failures are reported asynchronously through the 'error' event.
      child.on('error', (err) => log('rustdeck', `Could not start the server: ${err.message}`));
      throw new HttpError(500, 'Could not start RustDedicated. Check that the install is complete.');
    }

    this.child = child;
    this.stopRequested = false;
    child.on('error', (err) => log('rustdeck', `Server process error: ${err.message}`));
    child.on('exit', (code) => void this.handleExit(code));

    this.run = {
      pid: child.pid,
      logFile,
      stdoutFile,
      startedAt: Date.now(),
      rconPort: s.rconPort,
      rconPassword: s.rconPassword,
    };
    fs.writeFileSync(paths.runFile, JSON.stringify(this.run));
    this.tail = new LogTail(logFile, false, (line) => this.onServerLine(line));
    this.setState('starting');
    this.connectRcon(this.run);
  }

  private onServerLine(line: string): void {
    log('server', line);
    if (this.state === 'starting' && /Server startup complete/i.test(line)) this.markOnline();
  }

  private markOnline(): void {
    if (this.state !== 'starting' || !this.run) return;
    this.setState('online');
    rcon.reconnectNow();
    stats.start(this.run.pid);
    log('rustdeck', `Server is online. Players can join with: client.connect <your-ip>:${getSettings().port}`);
    alert('online', { title: 'Server online', description: `${getSettings().hostname} is up and accepting players.`, tone: 'good' });
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
  }

  private async handleExit(code: number | null): Promise<void> {
    if (this.exiting || !this.run) return;
    this.exiting = true;
    try {
      rcon.disconnect();
      stats.stop();
      if (this.aliveTimer) clearInterval(this.aliveTimer);
      this.aliveTimer = null;
      const tail = this.tail;
      this.tail = null;
      await tail?.stop();
      // If the server never wrote its log, show whatever it printed so the user sees why.
      if (tail && !tail.receivedData && this.run.stdoutFile) {
        try {
          const lines = fs.readFileSync(this.run.stdoutFile, 'utf8').split(/\r?\n/).filter((l) => l.trim());
          for (const l of lines.slice(-200)) log('server', l);
        } catch {
          // no output file
        }
      }
      this.child = null;
      this.run = null;
      fs.rmSync(paths.runFile, { force: true });

      const crashed = !this.stopRequested;
      this.stopRequested = false;
      this.lastExit = { code, at: Date.now(), crashed };

      if (!crashed) {
        log('rustdeck', 'Server stopped.');
        this.setState('stopped');
        return;
      }

      log('rustdeck', `The server stopped unexpectedly${code !== null ? ` (exit code ${code})` : ''}.`);
      alert('crash', {
        title: 'Server crashed',
        description: `The Rust server stopped unexpectedly${code !== null ? ` (exit code ${code})` : ''}.${getSettings().autoRestart ? ' RustDeck will try to restart it.' : ''}`,
        tone: 'bad',
      });
      this.setState('crashed');
      this.scheduleCrashRestart();
    } finally {
      this.exiting = false;
      this.emit('exited');
    }
  }

  private scheduleCrashRestart(): void {
    if (!getSettings().autoRestart) return;
    const now = Date.now();
    this.crashTimes = this.crashTimes.filter((t) => now - t < CRASH_WINDOW_MS);
    if (this.crashTimes.length >= MAX_CRASH_RESTARTS) {
      log('rustdeck', `Crashed ${MAX_CRASH_RESTARTS} times in 10 minutes. Auto-restart is paused; check the console for errors.`);
      return;
    }
    this.crashTimes.push(now);
    log('rustdeck', 'Auto-restarting in 10 seconds…');
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.state !== 'crashed') return;
      try {
        this.start();
      } catch (err) {
        log('rustdeck', `Auto-restart failed: ${errorMessage(err)}`);
      }
    }, 10_000);
  }

  private waitForExit(timeoutMs: number): Promise<boolean> {
    if (!this.run) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.off('exited', onExit);
        resolve(false);
      }, timeoutMs);
      const onExit = () => {
        clearTimeout(timer);
        resolve(true);
      };
      this.once('exited', onExit);
    });
  }

  /** Saves and shuts down through RCON, and force-kills only if that fails. */
  async stop(): Promise<void> {
    this.clearRestartTimer();
    if (this.state === 'crashed') this.setState('stopped');
    if (!this.run) return;
    if (this.state === 'stopping') {
      await this.waitForExit(GRACEFUL_STOP_MS + 20_000);
      return;
    }

    const wasOnline = this.state === 'online';
    this.stopRequested = true;
    this.setState('stopping');
    const { pid } = this.run;
    stats.stop();

    let graceful = false;
    if (wasOnline) {
      log('rustdeck', 'Saving the world and shutting down…');
      // `quit` saves the world, then exits.
      graceful = rcon.send('quit');
      if (!graceful) log('rustdeck', 'Could not reach the server console (RCON). Forcing the server to close.');
    } else {
      log('rustdeck', 'The server was still starting, so it will be closed right away.');
    }

    if (graceful && (await this.waitForExit(GRACEFUL_STOP_MS))) return;
    if (graceful) log('rustdeck', 'The server did not exit in time. Forcing it to close.');
    await killTree(pid);
    if (!(await this.waitForExit(15_000)) && this.run) {
      // An attached process with no child handle: the alive-poll may not have fired yet.
      await this.handleExit(null);
    }
  }

  async restart(): Promise<void> {
    await this.stop();
    this.start();
  }
}

export const server = new ServerManager();
