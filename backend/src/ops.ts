import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { alert } from './alerts.js';
import { createBackup, restoreBackup, type BackupInfo } from './backups.js';
import { addOp } from './history.js';
import { errorMessage, HttpError } from './errors.js';
import { installedBuildId, jobs, latestBuildId, runJob, updateServerFiles } from './installer.js';
import { log } from './logs.js';
import { applyFramework, frameworkInSync, startServer } from './mods.js';
import { paths } from './paths.js';
import { rcon } from './rconClient.js';
import { server } from './serverManager.js';
import { getSettings, updateSettings } from './settings.js';

/**
 * Multi-step maintenance operations (restart, wipe, update, force wipe…), one at a time.
 * Each can warn players with a chat countdown first, and can be cancelled during the countdown
 * or while waiting for Facepunch's update.
 */
export interface OpState {
  label: string;
  phase: string;
  /** When the countdown ends and the action happens. */
  actionAt: number | null;
  cancellable: boolean;
  startedAt: number;
}

export interface OpResult {
  label: string;
  ok: boolean;
  message: string;
  at: number;
}

class Cancelled extends Error {}

interface Ctx {
  phase(text: string): void;
  countdown(minutes: number, what: string): Promise<void>;
  /** Waits, but wakes up early (throwing) if the operation is cancelled. */
  sleep(ms: number): Promise<void>;
  setCancellable(value: boolean): void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function say(message: string): void {
  if (server.state === 'online' && rcon.connected) {
    rcon.send(`say ${message.replace(/[\r\n]/g, ' ')}`);
    log('rustdeck', `Told players: ${message}`);
  }
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

class Operations extends EventEmitter {
  current: OpState | null = null;
  last: OpResult | null = null;
  private cancelRequested = false;

  private update(patch: Partial<OpState>): void {
    if (!this.current) return;
    this.current = { ...this.current, ...patch };
    this.emit('change');
  }

  private ctx(): Ctx {
    const check = () => {
      if (this.cancelRequested) throw new Cancelled();
    };
    const wait = async (ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        check();
        await sleep(Math.min(1000, end - Date.now()));
      }
      check();
    };
    return {
      phase: (text) => this.update({ phase: text }),
      sleep: wait,
      setCancellable: (value) => this.update({ cancellable: value }),
      countdown: async (minutes, what) => {
        if (minutes <= 0 || server.state !== 'online') return;
        const end = Date.now() + minutes * 60_000;
        this.update({ phase: `Warning players (${what.toLowerCase()} in ${plural(minutes, 'minute')})`, actionAt: end, cancellable: true });
        // Warn at these many seconds before the action.
        const marks = [3600, 1800, 900, 600, 300, 180, 120, 60, 30, 10].filter((s) => s < minutes * 60);
        say(`${what} in ${plural(minutes, 'minute')}.`);
        try {
          while (Date.now() < end) {
            if (this.cancelRequested) {
              say(`${what} has been cancelled.`);
              throw new Cancelled();
            }
            const left = (end - Date.now()) / 1000;
            while (marks.length && left <= marks[0]) {
              const s = marks.shift()!;
              say(s >= 60 ? `${what} in ${plural(s / 60, 'minute')}.` : `${what} in ${s} seconds!`);
            }
            await sleep(500);
          }
        } finally {
          this.update({ actionAt: null, cancellable: false });
        }
      },
    };
  }

  /** Runs an operation in the background. Throws 409 right away if something else is running. */
  start(label: string, fn: (ctx: Ctx) => Promise<string | void>): Promise<void> {
    if (this.current) throw new HttpError(409, `Busy: ${this.current.label} is in progress.`);
    if (jobs.current) throw new HttpError(409, 'Wait for the current download or backup to finish.');
    this.cancelRequested = false;
    this.current = { label, phase: 'Starting', actionAt: null, cancellable: false, startedAt: Date.now() };
    this.emit('change');
    log('rustdeck', `${label} started.`);
    return (async () => {
      try {
        const message = (await fn(this.ctx())) || 'Done.';
        this.last = { label, ok: true, message, at: Date.now() };
        log('rustdeck', `${label} finished. ${message}`);
        if (label !== 'Backup') alert('maintenance', { title: `${label} finished`, description: message, tone: 'good' });
      } catch (err) {
        const cancelled = err instanceof Cancelled;
        const message = cancelled ? 'Cancelled.' : errorMessage(err);
        this.last = { label, ok: cancelled, message, at: Date.now() };
        log('rustdeck', `${label} ${cancelled ? 'was cancelled' : `failed: ${message}`}`);
        if (!cancelled) {
          alert(label === 'Backup' ? 'backupFailed' : 'maintenance', { title: `${label} failed`, description: message, tone: 'bad' });
          throw err;
        }
      } finally {
        if (this.last) addOp(this.last.label, this.last.ok, this.last.message);
        this.current = null;
        this.cancelRequested = false;
        this.emit('change');
      }
    })();
  }

  cancel(): void {
    if (!this.current?.cancellable) throw new HttpError(409, 'Nothing can be cancelled right now.');
    this.cancelRequested = true;
  }
}

export const ops = new Operations();

// ---------- actions ----------

/** Update the game files and put the chosen plugin framework back (a Rust update removes it). */
async function updateGameFiles(): Promise<void> {
  await runJob('update', 'Update', async () => {
    jobs.set('Updating Rust server', null);
    await updateServerFiles(getSettings().branch);
    if (getSettings().modFramework !== 'vanilla' || !frameworkInSync()) await applyFramework(true);
  });
}

/** Map files are regenerated from the seed on next start. Blueprints are optional. */
export function wipeFiles(blueprints: boolean): string[] {
  const dir = paths.identityDir(getSettings().identity);
  if (!fs.existsSync(dir)) return [];
  const mapRe = /\.(map|sav)(\.\d+|\.bak)?$/i;
  const bpRe = /^player\.blueprints\.\d+\.db(-wal|-shm|-journal)?$/i;
  const removed: string[] = [];
  for (const file of fs.readdirSync(dir)) {
    if (mapRe.test(file) || (blueprints && bpRe.test(file))) {
      fs.rmSync(`${dir}/${file}`, { force: true });
      removed.push(file);
    }
  }
  return removed;
}

export interface WipeOptions {
  blueprints: boolean;
  newSeed: boolean;
  warnMinutes: number;
  /** Update Rust (and the plugin framework) as part of the wipe. */
  update: boolean;
  /** Force-wipe day: first wait (up to this time) for Facepunch's new build to appear. */
  waitForUpdateUntil?: number;
}

export function restartOp(warnMinutes: number, label = 'Restart') {
  return ops.start(label, async (ctx) => {
    if (!server.running) throw new HttpError(409, 'The server is not running.');
    await ctx.countdown(warnMinutes, 'Server restart');
    ctx.phase('Stopping the server');
    await server.stop();
    ctx.phase('Starting the server');
    await startServer();
    return 'The server is starting again.';
  });
}

export function backupOp(reason: 'manual' | 'scheduled') {
  return ops.start('Backup', async (ctx) => {
    ctx.phase('Creating backup');
    const b = await createBackup(reason);
    return `Saved ${b.name}.`;
  });
}

export function wipeOp(opts: WipeOptions, label?: string) {
  const name = label ?? (opts.blueprints ? 'Full wipe' : 'Map wipe');
  return ops.start(name, async (ctx) => {
    if (opts.waitForUpdateUntil) {
      const before = installedBuildId();
      ctx.phase('Waiting for Facepunch to release the update');
      log('rustdeck', `Force wipe: watching Steam for a build newer than ${before ?? 'the installed one'}…`);
      for (;;) {
        const latest = await latestBuildId(getSettings().branch).catch(() => null);
        if (latest && latest !== before) {
          log('rustdeck', `Force wipe: new build ${latest} is out.`);
          break;
        }
        if (Date.now() > opts.waitForUpdateUntil) throw new Error('No new Rust build appeared in time. Nothing was wiped.');
        ctx.setCancellable(true);
        await ctx.sleep(Number(process.env.RUSTDECK_FORCEWIPE_POLL_MS) || 5 * 60_000);
      }
      ctx.setCancellable(false);
    }

    await ctx.countdown(opts.warnMinutes, opts.blueprints ? 'Full wipe (map + blueprints)' : 'Map wipe');
    const wasRunning = server.running;
    const previousSeed = getSettings().seed;
    let preWipeBackup: BackupInfo | null = null;
    let wipeStarted = false;
    try {
      if (wasRunning) {
        ctx.phase('Stopping the server');
        await server.stop();
      }
      ctx.phase('Backing up before the wipe');
      try {
        preWipeBackup = await createBackup('pre-wipe');
      } catch (err) {
        // There is nothing to restore if this server has no world or plugin data yet.
        if (!(err instanceof HttpError && err.statusCode === 400)) throw err;
      }
      if (opts.update) {
        ctx.phase('Updating Rust');
        await updateGameFiles();
      }
      ctx.phase('Wiping');
      wipeStarted = true;
      const removed = wipeFiles(opts.blueprints);
      if (opts.newSeed) updateSettings({ seed: Math.floor(Math.random() * 2147483646) + 1 });
      if (wasRunning) {
        ctx.phase('Starting the server');
        await startServer();
      }
      return `Removed ${removed.length} file${removed.length === 1 ? '' : 's'}${opts.newSeed ? `, new seed ${getSettings().seed}` : ''}.${wasRunning ? ' The server is generating the new map.' : ''}`;
    } catch (err) {
      const recoveryErrors: string[] = [];
      if (wipeStarted && preWipeBackup) {
        try {
          if (server.running) await server.stop();
          ctx.phase('Restoring the pre-wipe backup');
          await restoreBackup(preWipeBackup.name, { skipSafetyBackup: true });
        } catch (restoreErr) {
          recoveryErrors.push(`could not restore the pre-wipe backup: ${errorMessage(restoreErr)}`);
        }
      }
      if (getSettings().seed !== previousSeed) {
        try {
          updateSettings({ seed: previousSeed });
        } catch (settingsErr) {
          recoveryErrors.push(`could not restore the previous seed: ${errorMessage(settingsErr)}`);
        }
      }
      if (wasRunning && recoveryErrors.length === 0 && !server.running) {
        try {
          ctx.phase('Restarting the server after the failed wipe');
          await startServer();
        } catch (startErr) {
          recoveryErrors.push(`could not restart the server: ${errorMessage(startErr)}`);
        }
      }
      if (recoveryErrors.length) {
        throw new Error(`Wipe failed: ${errorMessage(err)}. Recovery also failed: ${recoveryErrors.join('; ')}`);
      }
      throw err;
    }
  });
}

/** Updates only when Steam has a newer build. Warns players first if online. */
export function updateOp(warnMinutes: number, label = 'Update check') {
  return ops.start(label, async (ctx) => {
    ctx.phase('Checking Steam for a newer build');
    const installed = installedBuildId();
    const latest = await latestBuildId(getSettings().branch);
    if (!latest) throw new Error('Could not get the latest build from Steam.');
    if (latest === installed) return `Already up to date (build ${installed}).`;
    await ctx.countdown(warnMinutes, 'Server update');
    const wasRunning = server.running;
    if (wasRunning) {
      ctx.phase('Stopping the server');
      await server.stop();
    }
    ctx.phase('Backing up');
    await createBackup('pre-update').catch(() => {});
    ctx.phase('Updating Rust');
    await updateGameFiles();
    if (wasRunning) await startServer();
    return `Updated from build ${installed ?? '?'} to ${latest}.`;
  });
}

export function announceOp(message: string) {
  if (!message.trim()) throw new HttpError(400, 'Enter a message.');
  if (server.state !== 'online') throw new HttpError(409, 'The server is offline.');
  if (!rcon.connected) throw new HttpError(409, 'Still connecting to the server console. Try again in a few seconds.');
  say(message.trim().slice(0, 300));
}

export async function commandOp(command: string): Promise<string> {
  if (server.state !== 'online' || !rcon.connected) throw new HttpError(409, 'The server is offline.');
  log('command', `> ${command}`);
  const reply = await rcon.command(command, 15_000);
  for (const line of reply.split(/\r?\n/)) if (line.trim()) log('command', line);
  return reply;
}
