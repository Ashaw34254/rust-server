import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import { isWindows } from './paths.js';

const execFileAsync = promisify(execFile);

interface Usage {
  cpuMs: number;
  ramBytes: number;
}

async function readUsage(pid: number): Promise<Usage | null> {
  try {
    if (isWindows) {
      // wmic is gone from recent Windows builds, so ask PowerShell. Whole numbers keep it locale-proof.
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$p = Get-Process -Id ${pid} -ErrorAction Stop; "$([long]$p.TotalProcessorTime.TotalMilliseconds) $($p.WorkingSet64)"`,
        ],
        { windowsHide: true, timeout: 8000 },
      );
      const [cpu, ram] = stdout.trim().split(/\s+/).map(Number);
      return Number.isFinite(cpu) && Number.isFinite(ram) ? { cpuMs: cpu, ramBytes: ram } : null;
    }
    const { stdout } = await execFileAsync('ps', ['-o', 'times=,rss=', '-p', String(pid)], { timeout: 5000 });
    const [secs, rssKb] = stdout.trim().split(/\s+/).map(Number);
    return Number.isFinite(secs) && Number.isFinite(rssKb) ? { cpuMs: secs * 1000, ramBytes: rssKb * 1024 } : null;
  } catch {
    return null;
  }
}

/** Tracks the CPU % (of the whole machine) and RAM of one process between calls. */
export class ProcessMeter {
  private last: { at: number; cpuMs: number } | null = null;

  constructor(private pid: number) {}

  async sample(): Promise<{ cpuPercent: number | null; ramBytes: number } | null> {
    const usage = await readUsage(this.pid);
    if (!usage) return null;
    const now = Date.now();
    let cpuPercent: number | null = null;
    if (this.last && now > this.last.at) {
      const pct = ((usage.cpuMs - this.last.cpuMs) / ((now - this.last.at) * os.cpus().length)) * 100;
      cpuPercent = Math.max(0, Math.min(100, Math.round(pct * 10) / 10));
    }
    this.last = { at: now, cpuMs: usage.cpuMs };
    return { cpuPercent, ramBytes: usage.ramBytes };
  }
}
