import { domainState } from './acme.js';
import { execFile } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import { promisify } from 'node:util';
import { errorMessage, HttpError } from './errors.js';
import { log } from './logs.js';
import { isWindows } from './paths.js';
import type { Settings } from './settings.js';
import { lanAddresses } from './system.js';
import { bootInstalled, defaultGateway, isRoot, setBoot, ufwApply, ufwStatus } from './linux.js';

const execFileAsync = promisify(execFile);
// Each server keeps its own rule group, so updating one server's rules leaves the others alone.
const FIREWALL_GROUP = process.env.RUSTDECK_WORKER_ID ? `RustDeck-${process.env.RUSTDECK_WORKER_ID}` : 'RustDeck';
const RUST_STEAM_APPID = 252490;

async function powershell(script: string, timeout = 20_000): Promise<string> {
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    timeout,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout.trim();
}

let adminCache: boolean | null = null;
export async function isAdmin(): Promise<boolean> {
  if (!isWindows) return isRoot() || (await ufwStatus()).canRun;
  if (adminCache === null) {
    adminCache =
      (await powershell(
        '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
      ).catch(() => 'False')) === 'True';
  }
  return adminCache;
}

/**
 * Runs a PowerShell script as Administrator. If RustDeck already runs elevated (typical on a
 * Windows VPS) it runs directly. Otherwise Windows shows a UAC prompt on this PC.
 */
async function powershellElevated(script: string): Promise<void> {
  const wrapped = `$ErrorActionPreference = 'Stop'\n${script}`;
  if (await isAdmin()) {
    await powershell(wrapped, 60_000);
    return;
  }
  const encoded = Buffer.from(wrapped, 'utf16le').toString('base64');
  const out = await powershell(
    `try { $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}'; $p.ExitCode } catch { 'CANCELLED' }`,
    120_000,
  );
  if (out === 'CANCELLED') throw new HttpError(403, 'Windows did not get permission (the admin prompt was cancelled).');
  if (out !== '0') throw new HttpError(500, `The admin command failed (exit code ${out}).`);
}

// ---------- ports ----------

export interface NeededPort {
  port: number;
  protocol: 'UDP' | 'TCP';
  purpose: string;
  /** Needs to be reachable from the internet (forwarded / allowed in cloud firewall). */
  public: boolean;
}

export function neededPorts(s: Settings, remote: { enabled: boolean; port: number }): NeededPort[] {
  const ports: NeededPort[] = [
    { port: s.port, protocol: 'UDP', purpose: 'Game (players connect here)', public: true },
    { port: s.queryPort, protocol: 'UDP', purpose: 'Server browser listing', public: true },
    { port: s.appPort, protocol: 'TCP', purpose: 'Rust+ companion app', public: true },
  ];
  if (remote.enabled) ports.push({ port: remote.port, protocol: 'TCP', purpose: 'RustDeck dashboard (HTTPS)', public: true });
  if (remote.enabled && domainState().domain) ports.push({ port: 80, protocol: 'TCP', purpose: "Let's Encrypt domain check (certificate renewal)", public: true });
  return ports;
}

function canBind(p: { port: number; protocol: 'UDP' | 'TCP' }): Promise<boolean> {
  return new Promise((resolve) => {
    if (p.protocol === 'UDP') {
      const sock = dgram.createSocket('udp4');
      sock.once('error', () => resolve(false));
      sock.bind(p.port, '0.0.0.0', () => sock.close(() => resolve(true)));
    } else {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.listen(p.port, '0.0.0.0', () => srv.close(() => resolve(true)));
    }
  });
}

/** Which game ports another program is already using. Only meaningful while the server is stopped. */
export async function portsInUse(s: Settings): Promise<{ port: number; protocol: string }[]> {
  const toCheck = [
    { port: s.port, protocol: 'UDP' as const },
    { port: s.queryPort, protocol: 'UDP' as const },
    { port: s.rconPort, protocol: 'TCP' as const },
    { port: s.appPort, protocol: 'TCP' as const },
  ];
  const results = await Promise.all(toCheck.map(async (p) => ({ ...p, free: await canBind(p) })));
  return results.filter((r) => !r.free).map(({ port, protocol }) => ({ port, protocol }));
}

// ---------- Windows Firewall ----------

export interface FirewallStatus {
  supported: boolean;
  /** Windows Firewall switched off for every profile, so nothing is blocked locally. */
  firewallOff: boolean;
  missing: { port: number; protocol: string; purpose: string }[];
  /** Block rules Windows made for RustDedicated.exe (from a cancelled "allow access" prompt). */
  blockingRules: number;
  ok: boolean;
  /** Which firewall this is about: Windows Firewall or ufw (Linux). */
  kind?: 'windows' | 'ufw';
  /** Linux: whether ufw is installed at all. */
  installed?: boolean;
}

export async function networkInfo(needed: NeededPort[]) {
  const lan = lanAddresses();
  if (!isWindows) {
    // Linux: ufw. When it's off (the default on most VPS images) nothing on this machine blocks the ports.
    const st = await ufwStatus();
    const missing = st.active
      ? needed
          .filter((n) => !st.rules.some((r) => r.port === n.port && (r.protocol === n.protocol || r.protocol === 'ANY')))
          .map(({ port, protocol, purpose }) => ({ port, protocol, purpose }))
      : [];
    const gateway = defaultGateway();
    const prefix = gateway?.split('.').slice(0, 3).join('.');
    return {
      firewall: {
        supported: st.installed && st.canRun,
        kind: 'ufw' as const,
        installed: st.installed,
        firewallOff: !st.active,
        missing,
        blockingRules: 0,
        ok: !st.active || missing.length === 0,
      } as FirewallStatus,
      gateway,
      lan,
      primaryLan: lan.find((ip) => prefix && ip.startsWith(`${prefix}.`)) ?? lan[0] ?? null,
      admin: await isAdmin(),
    };
  }
  // The COM firewall API is about 10x faster than the NetSecurity cmdlets.
  // Direction 1 = inbound, Action 1 = allow / 0 = block, Protocol 6 = TCP / 17 = UDP.
  const raw = await powershell(
    `$fw = New-Object -ComObject HNetCfg.FwPolicy2
     $all = @($fw.Rules)
     $rules = @($all | Where-Object { $_.Grouping -eq '${FIREWALL_GROUP}' -and $_.Enabled -and $_.Direction -eq 1 -and $_.Action -eq 1 } | ForEach-Object { [pscustomobject]@{ protocol = $(if ($_.Protocol -eq 6) { 'TCP' } elseif ($_.Protocol -eq 17) { 'UDP' } else { "$($_.Protocol)" }); ports = @("$($_.LocalPorts)".Split(',')) } })
     $block = @($all | Where-Object { $_.Enabled -and $_.Direction -eq 1 -and $_.Action -eq 0 -and $_.ApplicationName -like '*RustDedicated*' }).Count
     $off = -not ($fw.FirewallEnabled(1) -or $fw.FirewallEnabled(2) -or $fw.FirewallEnabled(4))
     $gw = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $_.OperationalStatus -eq 'Up' } | ForEach-Object { $_.GetIPProperties().GatewayAddresses } | Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' -and "$($_.Address)" -ne '0.0.0.0' } | Select-Object -First 1
     @{ rules = $rules; blocking = $block; off = $off; gateway = "$($gw.Address)" } | ConvertTo-Json -Depth 4 -Compress`,
  ).catch((err) => {
    log('rustdeck', `Could not read the firewall settings: ${errorMessage(err)}`);
    return '';
  });

  let parsed: { rules?: { protocol: string; ports: string[] | string }[]; blocking?: number; off?: boolean; gateway?: string } = {};
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    // leave empty
  }
  const rules = (Array.isArray(parsed.rules) ? parsed.rules : parsed.rules ? [parsed.rules] : []).map((r) => ({
    protocol: r.protocol.toUpperCase(),
    ports: (Array.isArray(r.ports) ? r.ports : [r.ports]).map(String),
  }));
  const missing = needed
    .filter((n) => !rules.some((r) => r.protocol === n.protocol && (r.ports.includes(String(n.port)) || r.ports.includes('*'))))
    .map(({ port, protocol, purpose }) => ({ port, protocol, purpose }));
  const firewallOff = parsed.off === true;
  const blockingRules = Number(parsed.blocking ?? 0);
  const gateway = parsed.gateway || null;

  // The LAN address on the same /24 as the router is the one to forward ports to.
  const prefix = gateway?.split('.').slice(0, 3).join('.');
  const primaryLan = lan.find((ip) => prefix && ip.startsWith(`${prefix}.`)) ?? lan[0] ?? null;

  return {
    firewall: { supported: true, kind: 'windows', firewallOff, missing, blockingRules, ok: firewallOff || (missing.length === 0 && blockingRules === 0) },
    gateway,
    lan,
    primaryLan,
    admin: await isAdmin(),
  };
}

/** Replaces RustDeck's firewall rules with ones for the current ports and removes Rust block rules. */
export async function applyFirewall(needed: NeededPort[]): Promise<void> {
  if (!isWindows) {
    await ufwApply(needed);
    return;
  }
  const lines = [
    `Remove-NetFirewallRule -Group '${FIREWALL_GROUP}' -ErrorAction SilentlyContinue`,
    ...(['UDP', 'TCP'] as const).flatMap((proto) => {
      const list = needed.filter((n) => n.protocol === proto);
      return list.map(
        (n) =>
          `New-NetFirewallRule -Group '${FIREWALL_GROUP}' -DisplayName 'RustDeck - ${n.purpose.replace(/'/g, '')} (${proto} ${n.port})' -Direction Inbound -Action Allow -Protocol ${proto} -LocalPort ${n.port} -Profile Any | Out-Null`,
      );
    }),
    `$fw = New-Object -ComObject HNetCfg.FwPolicy2`,
    `@($fw.Rules) | Where-Object { $_.Direction -eq 1 -and $_.Action -eq 0 -and $_.ApplicationName -like '*RustDedicated*' } | ForEach-Object { $fw.Rules.Remove($_.Name) }`,
  ];
  log('rustdeck', 'Updating Windows Firewall rules…');
  await powershellElevated(lines.join('\n'));
  log('rustdeck', `Windows Firewall now allows: ${needed.map((n) => `${n.protocol} ${n.port}`).join(', ')}.`);
}

// ---------- internet-facing checks ----------

let publicIpCache: { ip: string; at: number } | null = null;

/** Asks ipify.org for this machine's public IP (the only data sent is the request itself). */
export async function publicIp(): Promise<string | null> {
  if (process.env.RUSTDECK_PUBLIC_IP) return process.env.RUSTDECK_PUBLIC_IP; // tests
  if (publicIpCache && Date.now() - publicIpCache.at < 10 * 60_000) return publicIpCache.ip;
  try {
    const res = await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(6000) });
    const { ip } = (await res.json()) as { ip?: string };
    if (!ip || net.isIP(ip) === 0) return null;
    publicIpCache = { ip, at: Date.now() };
    return ip;
  } catch {
    return null;
  }
}

/** Whether Steam's master server lists a Rust server at our public IP and game port. */
export async function steamListing(ip: string, gamePort: number) {
  const res = await fetch(
    `https://api.steampowered.com/ISteamApps/GetServersAtAddress/v0001/?addr=${encodeURIComponent(ip)}&format=json`,
    { signal: AbortSignal.timeout(8000) },
  );
  if (!res.ok) throw new HttpError(502, `Steam did not answer (HTTP ${res.status}).`);
  const data = (await res.json()) as { response?: { servers?: { addr: string; appid: number; gameport: number }[] } };
  const servers = data.response?.servers ?? [];
  const match = servers.find((s) => s.appid === RUST_STEAM_APPID && s.gameport === gamePort);
  return { listed: Boolean(match), address: match?.addr ?? null, otherServers: servers.length - (match ? 1 : 0) };
}

// ---------- start on boot ----------

const TASK_NAME = 'RustDeck';

export async function bootTaskInstalled(): Promise<boolean> {
  if (!isWindows) return bootInstalled();
  const out = await powershell(
    `if (Get-ScheduledTask -TaskName '${TASK_NAME}' -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }`,
  ).catch(() => 'no');
  return out === 'yes';
}

/** Registers a Windows scheduled task that starts RustDeck (as SYSTEM) when the machine boots. */
export async function setBootTask(enabled: boolean, entryScript: string, workDir: string): Promise<void> {
  if (!isWindows) {
    await setBoot(enabled, entryScript, workDir);
    return;
  }
  if (enabled && !fs.existsSync(entryScript)) {
    throw new HttpError(400, 'Build RustDeck first (npm run build). Start-on-boot runs the built version.');
  }
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const script = enabled
    ? [
        `$action = New-ScheduledTaskAction -Execute ${q(process.execPath)} -Argument ${q(`"${entryScript}"`)} -WorkingDirectory ${q(workDir)}`,
        `$trigger = New-ScheduledTaskTrigger -AtStartup`,
        `$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest`,
        `$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries`,
        `Register-ScheduledTask -TaskName '${TASK_NAME}' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null`,
      ].join('\n')
    : `Unregister-ScheduledTask -TaskName '${TASK_NAME}' -Confirm:$false -ErrorAction SilentlyContinue`;
  await powershellElevated(script);
  log('rustdeck', enabled ? 'RustDeck will now start automatically when Windows boots.' : 'RustDeck will no longer start on boot.');
}
