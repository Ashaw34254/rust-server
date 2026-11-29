import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { HttpError } from './errors.js';
import { log } from './logs.js';

/**
 * Linux (Ubuntu/Debian) counterparts of the Windows firewall and start-on-boot code:
 *  - firewall: ufw, run directly as root or through `sudo -n` (packaging/install-linux.sh allows
 *    exactly that for the rustdeck user). RustDeck never turns ufw on: that could lock you out of SSH.
 *  - start on boot: a systemd service.
 */
const execFileAsync = promisify(execFile);
const UFW = process.env.RUSTDECK_UFW ?? 'ufw';
const SYSTEMD_DIR = process.env.RUSTDECK_SYSTEMD_DIR ?? '/etc/systemd/system';
export const SERVICE = 'rustdeck.service';
// Each server's ufw rules carry its own tag, so one server's update leaves the others' rules alone.
const COMMENT = process.env.RUSTDECK_WORKER_ID ? `RustDeck-${process.env.RUSTDECK_WORKER_ID}` : 'RustDeck';

export const isRoot = () => process.getuid?.() === 0;

async function ufw(args: string[]): Promise<string> {
  const [cmd, full] = isRoot() ? [UFW, args] : ['sudo', ['-n', UFW, ...args]];
  const { stdout } = await execFileAsync(cmd, full, { timeout: 20_000 });
  return stdout;
}

export interface UfwRule {
  port: number;
  protocol: 'TCP' | 'UDP' | 'ANY';
  comment: string | null;
}

export interface UfwStatus {
  installed: boolean;
  /** False when RustDeck isn't root and sudo isn't allowed for ufw. */
  canRun: boolean;
  active: boolean;
  rules: UfwRule[];
}

/** Parses `ufw status` (IPv4 and IPv6 lines both appear; duplicates are fine). */
export function parseUfwStatus(out: string): { active: boolean; rules: UfwRule[] } {
  const active = /^Status:\s*active/im.test(out);
  const rules: UfwRule[] = [];
  for (const line of out.split('\n')) {
    const m = /^(\d+)(?::(\d+))?(?:\/(tcp|udp))?(?: \(v6\))?\s+ALLOW(?: IN)?\s+Anywhere(?: \(v6\))?\s*(?:#\s*(.*))?$/i.exec(line.trim());
    if (!m) continue;
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    for (let p = from; p <= Math.min(to, from + 1000); p++) {
      rules.push({ port: p, protocol: m[3] ? (m[3].toUpperCase() as 'TCP' | 'UDP') : 'ANY', comment: m[4]?.trim() ?? null });
    }
  }
  return { active, rules };
}

export async function ufwStatus(): Promise<UfwStatus> {
  try {
    const out = await ufw(['status']);
    return { installed: true, canRun: true, ...parseUfwStatus(out) };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string };
    if (e.code === 'ENOENT' || /not found/i.test(e.stderr ?? '')) return { installed: false, canRun: false, active: false, rules: [] };
    return { installed: true, canRun: false, active: false, rules: [] };
  }
}

/** Allows the needed ports in ufw, and removes RustDeck's old rules for ports no longer used. */
export async function ufwApply(needed: { port: number; protocol: 'TCP' | 'UDP'; purpose: string }[]): Promise<void> {
  const st = await ufwStatus();
  if (!st.installed) throw new HttpError(400, 'ufw is not installed. Install it (sudo apt install ufw) or open the ports in your other firewall.');
  if (!st.canRun) throw new HttpError(403, 'RustDeck may not change ufw. Run packaging/install-linux.sh (it allows this), or run RustDeck as root.');
  const want = new Set(needed.map((n) => `${n.port}/${n.protocol.toLowerCase()}`));
  for (const r of st.rules) {
    const key = `${r.port}/${r.protocol.toLowerCase()}`;
    if (r.comment?.startsWith(`${COMMENT} - `) && r.protocol !== 'ANY' && !want.has(key)) {
      await ufw(['delete', 'allow', key]).catch(() => {});
    }
  }
  for (const n of needed) {
    const purpose = n.purpose.replace(/[^\w .+()-]/g, '').slice(0, 60);
    await ufw(['allow', `${n.port}/${n.protocol.toLowerCase()}`, 'comment', `${COMMENT} - ${purpose}`]);
  }
  log('rustdeck', `ufw now allows: ${needed.map((n) => `${n.protocol} ${n.port}`).join(', ')}.${st.active ? '' : ' (ufw is off, so nothing was being blocked by this machine.)'}`);
}

/** The default gateway, from /proc/net/route (no `ip` command needed). */
export function defaultGateway(): string | null {
  try {
    for (const line of fs.readFileSync('/proc/net/route', 'utf8').split('\n').slice(1)) {
      const [, dest, gw] = line.trim().split(/\s+/);
      if (dest === '00000000' && gw && gw !== '00000000') {
        const n = parseInt(gw, 16);
        return [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255].join('.');
      }
    }
  } catch {
    // not Linux
  }
  return null;
}

// ---------- systemd ----------

export function serviceUnit(opts: { node: string; entry: string; workDir: string; user: string }): string {
  const q = (s: string) => (/\s/.test(s) ? `"${s}"` : s);
  return `[Unit]
Description=RustDeck (Rust server dashboard)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${opts.user}
WorkingDirectory=${opts.workDir}
ExecStart=${q(opts.node)} ${q(opts.entry)}
Restart=always
RestartSec=10
# Stopping or restarting RustDeck must not stop the Rust server it started. RustDeck re-attaches to it.
KillMode=process
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
`;
}

export async function bootInstalled(): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('systemctl', ['is-enabled', SERVICE], { timeout: 10_000 });
    return stdout.trim() === 'enabled';
  } catch (err) {
    return ((err as { stdout?: string }).stdout ?? '').trim() === 'enabled';
  }
}

export async function setBoot(enabled: boolean, entry: string, workDir: string): Promise<void> {
  if (!isRoot()) {
    throw new HttpError(403, 'On Linux, run packaging/install-linux.sh with sudo. It sets up the systemd service that starts RustDeck at boot.');
  }
  const unit = path.join(SYSTEMD_DIR, SERVICE);
  if (enabled && !fs.existsSync(entry)) throw new HttpError(400, 'Build RustDeck first (npm run build). Start-on-boot runs the built version.');
  if (enabled) {
    fs.writeFileSync(unit, serviceUnit({ node: process.execPath, entry, workDir, user: os.userInfo().username }));
    await execFileAsync('systemctl', ['daemon-reload'], { timeout: 20_000 });
    await execFileAsync('systemctl', ['enable', SERVICE], { timeout: 20_000 });
    log('rustdeck', `RustDeck will start at boot (systemd service ${SERVICE}).`);
  } else {
    await execFileAsync('systemctl', ['disable', SERVICE], { timeout: 20_000 }).catch(() => {});
    log('rustdeck', 'RustDeck will no longer start at boot.');
  }
}

// ---------- disks ----------

const REAL_FS = new Set(['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'zfs', 'f2fs', 'jfs', 'reiserfs', 'bcachefs']);

/** Mount points of real disks (not /proc, tmpfs, snaps…), each ending in "/". */
export function mountPoints(): string[] {
  try {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const line of fs.readFileSync('/proc/mounts', 'utf8').split('\n')) {
      const [dev, mnt, type] = line.split(' ');
      if (!dev || !REAL_FS.has(type) || seen.has(dev) || /^\/(boot|snap|proc|sys|run|dev)(\/|$)/.test(mnt)) continue;
      seen.add(dev);
      out.push(mnt.replace(/\\040/g, ' ').replace(/\/?$/, '/'));
    }
    return out.length ? out : ['/'];
  } catch {
    return ['/'];
  }
}

/** Tools RustDeck and SteamCMD need on Linux, with the apt package for each one missing. */
export function missingTools(): { tool: string; pkg: string }[] {
  const dirs = (process.env.PATH ?? '').split(':');
  const has = (cmd: string) => dirs.some((d) => d && fs.existsSync(path.join(d, cmd)));
  const out: { tool: string; pkg: string }[] = [];
  if (!has('zip')) out.push({ tool: 'zip', pkg: 'zip' });
  if (!has('unzip')) out.push({ tool: 'unzip', pkg: 'unzip' });
  if (!has('tar')) out.push({ tool: 'tar', pkg: 'tar' });
  // SteamCMD is a 32-bit program and needs the 32-bit C runtime.
  const lib32 = ['/lib/i386-linux-gnu/libgcc_s.so.1', '/usr/lib/i386-linux-gnu/libgcc_s.so.1', '/lib32/libgcc_s.so.1', '/usr/lib32/libgcc_s.so.1'];
  if (!lib32.some((f) => fs.existsSync(f))) out.push({ tool: '32-bit libgcc (for SteamCMD)', pkg: 'lib32gcc-s1' });
  return out;
}
