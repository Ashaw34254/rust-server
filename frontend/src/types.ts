export type ServerState = 'stopped' | 'starting' | 'online' | 'stopping' | 'crashed';
export type Framework = 'vanilla' | 'oxide' | 'carbon';

export interface ModsStatus {
  desired: Framework;
  active: Framework | 'mixed';
  inSync: boolean;
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
}

export interface PluginInfo {
  name: string;
  title: string;
  author: string | null;
  version: string | null;
  description: string | null;
  enabled: boolean;
  size: number;
  modified: number;
  hasConfig: boolean;
  lastError: string | null;
}

export interface UmodPlugin {
  name: string;
  title: string;
  description: string;
  author: string;
  downloads: number;
  version: string;
  downloadUrl: string;
  url: string;
  updatedAt: string;
}

export type Role = 'owner' | 'moderator';

export interface PlayersOverview {
  online: {
    steamId: string;
    name: string;
    ping: number;
    connectedSeconds: number;
    health: number;
    role: Role | null;
    firstSeen: number | null;
    sessions: number;
  }[];
  history: {
    steamId: string;
    name: string;
    aliases: string[];
    firstSeen: number;
    lastSeen: number;
    playSeconds: number;
    sessions: number;
    tempBanUntil?: number;
    role: Role | null;
    banned: boolean;
  }[];
  bans: { steamId: string; name: string; reason: string; until: number | null }[];
  roles: { steamId: string; name: string; role: Role }[];
  serverOnline: boolean;
}

export interface Status {
  installed: boolean;
  buildId: string | null;
  home: string;
  setupComplete: boolean;
  hostType: 'vps' | 'home';
  mods: { desired: Framework; active: Framework | 'mixed' | null };
  server: {
    state: ServerState;
    pid: number | null;
    startedAt: number | null;
    lastExit: { code: number | null; at: number; crashed: boolean } | null;
    rconConnected: boolean;
  };
  job: { kind: 'install' | 'update' | 'mods'; phase: string; progress: number | null; startedAt: number } | null;
  jobError: string | null;
  connect: { lan: string[]; port: number };
}

export interface LogLine {
  id: number;
  ts: number;
  source: 'server' | 'steamcmd' | 'rustdeck' | 'chat' | 'command';
  text: string;
}

export interface Sample {
  ts: number;
  players: number;
  maxPlayers: number;
  queued: number;
  joining: number;
  fps: number;
  entities: number;
  uptime: number;
  map: string;
  networkIn: number;
  networkOut: number;
  cpuPercent: number | null;
  ramBytes: number | null;
}

export interface Player {
  steamId: string;
  name: string;
  ping: number;
  connectedSeconds: number;
  health: number;
}

export interface LiveStats {
  sample: Sample | null;
  players: Player[];
}

export interface HistoryPoint {
  ts: number;
  players: number;
  fps: number;
}

export interface SystemInfo {
  platform: string;
  home: string;
  lan: string[];
  checks: { label: string; value: string; level: 'ok' | 'warn' | 'bad'; hint?: string }[];
}

export interface Settings {
  identity: string;
  hostname: string;
  description: string;
  url: string;
  headerImage: string;
  maxPlayers: number;
  worldSize: number;
  seed: number;
  pve: boolean;
  saveInterval: number;
  port: number;
  queryPort: number;
  rconPort: number;
  appPort: number;
  rconPassword: string;
  autoRestart: boolean;
  branch: 'public' | 'staging';
  modFramework: 'vanilla' | 'oxide' | 'carbon';
  hostType: 'vps' | 'home';
  autoStart: boolean;
  setupComplete: boolean;
}

export interface AuthState {
  passwordSet: boolean;
  remoteEnabled: boolean;
  remotePort: number;
  loggedIn: boolean;
  /** This page was opened on the machine itself (http://localhost). */
  local: boolean;
}

export interface AccessInfo {
  passwordSet: boolean;
  remoteEnabled: boolean;
  remotePort: number;
  listening: boolean;
  error: string | null;
  fingerprint: string | null;
  publicIp: string | null;
}

export interface Drive {
  root: string;
  freeGb: number;
  totalGb: number;
  hasRustDeck: boolean;
}

export interface NeededPort {
  port: number;
  protocol: 'UDP' | 'TCP';
  purpose: string;
  public: boolean;
}

export interface NetworkInfo {
  firewall: {
    supported: boolean;
    firewallOff: boolean;
    missing: { port: number; protocol: string; purpose: string }[];
    blockingRules: number;
    ok: boolean;
  };
  gateway: string | null;
  lan: string[];
  primaryLan: string | null;
  admin: boolean;
  needed: NeededPort[];
  portsInUse: { port: number; protocol: string }[];
  bootTask: boolean;
}
