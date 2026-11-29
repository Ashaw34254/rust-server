export type ServerState = 'stopped' | 'starting' | 'online' | 'stopping' | 'crashed';
export type Framework = 'vanilla' | 'oxide' | 'carbon';

export interface OpState {
  label: string;
  phase: string;
  actionAt: number | null;
  cancellable: boolean;
  startedAt: number;
}

export interface BackupInfo {
  name: string;
  reason: 'manual' | 'scheduled' | 'pre-wipe' | 'pre-update' | 'pre-restore';
  createdAt: number;
  size: number;
}

export type TaskWhen =
  | { kind: 'daily'; time: string; days: number[] }
  | { kind: 'interval'; hours: number }
  | { kind: 'forcewipe' };

export type TaskAction =
  | { type: 'restart'; warnMinutes: number }
  | { type: 'backup' }
  | { type: 'wipe'; blueprints: boolean; newSeed: boolean; warnMinutes: number; update: boolean }
  | { type: 'update'; warnMinutes: number }
  | { type: 'say'; message: string }
  | { type: 'command'; command: string };

export interface Task {
  id: string;
  name: string;
  enabled: boolean;
  when: TaskWhen;
  action: TaskAction;
  createdAt: number;
  lastRun: number | null;
  lastResult: { ok: boolean; message: string; at: number } | null;
  nextRun: number | null;
}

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
    flags: string[];
    steam: SteamSummary | null;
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
    flags: string[];
    steam: SteamSummary | null;
  }[];
  bans: { steamId: string; name: string; reason: string; until: number | null }[];
  roles: { steamId: string; name: string; role: Role }[];
  serverOnline: boolean;
}

export interface Status {
  installed: boolean;
  buildId: string | null;
  home: string;
  version: string;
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
  op: OpState | null;
  lastOp: { label: string; ok: boolean; message: string; at: number } | null;
  job: { kind: 'install' | 'update' | 'mods' | 'backup'; phase: string; progress: number | null; startedAt: number } | null;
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
  cpu: number | null;
  ramMb: number | null;
  entities: number;
}

export type HistoryRange = '24h' | '7d' | '30d';

export interface UpdateInfo {
  current: string;
  repo: string | null;
  latest: {
    version: string;
    tag: string;
    name: string;
    notes: string;
    publishedAt: string;
    url: string;
    asset: { name: string; size: number } | null;
  } | null;
  updateAvailable: boolean;
  checkedAt: number | null;
  error: string | null;
  canSelfUpdate: boolean;
  installing: boolean;
}

export interface ConvarInfo {
  name: string;
  label: string;
  description: string;
  category: string;
  type: 'bool' | 'int' | 'float' | 'text';
  default: string;
  min?: number;
  max?: number;
  restart?: boolean;
  saved: string | null;
  live: string | null;
  /** null = unknown (server offline), false = this server doesn't have it. */
  available: boolean | null;
}

export interface PlayerNote {
  id: number;
  ts: number;
  author: string;
  kind: 'note' | 'warning' | 'kick' | 'ban' | 'unban';
  text: string;
}

export interface PlayerProfile {
  steamId: string;
  name: string;
  aliases: string[];
  firstSeen: number | null;
  lastSeen: number | null;
  playSeconds: number;
  visits: number;
  online: { ping: number; connectedSeconds: number } | null;
  role: Role | null;
  ban: { reason: string; until: number | null } | null;
  flags: string[];
  steam: FlaggedPlayer['steam'];
  steamError: string | null;
  antihack: FlaggedPlayer['antihack'];
  sessions: { name: string; joined: number; leftAt: number | null }[];
  chat: { ts: number; name: string; channel: string; message: string }[];
  notes: PlayerNote[];
  warnings: number;
  reports: PlayerReport[];
  mute: Omit<MuteInfo, 'steamId'> | null;
}

export interface MuteInfo {
  steamId: string;
  name: string;
  until: number | null;
  reason: string;
  by: string;
  at: number;
}

export interface ChatLine {
  ts: number;
  steamId: string;
  name: string;
  channel: string;
  message: string;
}

export interface ChatModConfig {
  enabled: boolean;
  words: string[];
  action: 'log' | 'mute' | 'kick';
  muteMinutes: number;
  strikes: number;
  strikeWindowMinutes: number;
  spam: { enabled: boolean; repeats: number; seconds: number };
  announce: boolean;
  exemptStaff: boolean;
}

export interface PlayerReport {
  id: number;
  ts: number;
  reporterId: string;
  reporterName: string;
  targetId: string;
  targetName: string;
  type: string;
  subject: string;
  message: string;
  closedAt: number | null;
  closedBy: string | null;
}

export interface ReportsInfo {
  open: number;
  reports: (PlayerReport & { reportersAgainst: number; targetFlags: string[]; targetOnline: boolean })[];
}

export interface PermGroup {
  name: string;
  permissions: string[];
  members: string[];
}

export interface PermUser {
  steamId: string;
  permissions: string[];
  groups: string[];
}

export interface OpRecord {
  ts: number;
  label: string;
  ok: boolean;
  message: string;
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
  levelUrl: string;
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
  backupKeep: number;
  setupComplete: boolean;
}

export type UserRole = 'owner' | 'admin' | 'moderator';
export const ROLE_RANK: Record<UserRole, number> = { moderator: 1, admin: 2, owner: 3 };

export interface TeamUser {
  username: string;
  role: UserRole;
  createdAt: number;
  lastLogin: number | null;
}

export interface SteamSummary {
  gameBans: number;
  vacBanned: boolean;
  rustHours: number | null;
  accountCreated: number | null;
  visibility: 'public' | 'private';
  checkedAt: number;
}

export interface FlaggedPlayer {
  steamId: string;
  name: string;
  flags: string[];
  steamError: string | null;
  steam: (SteamSummary & { vacBans: number; daysSinceLastBan: number; communityBanned: boolean; profileUrl: string | null }) | null;
  antihack: { count: number; last: number | null; recent: { ts: number; text: string }[] };
}

export interface BanSource {
  id: string;
  name: string;
  type: 'rustdeck' | 'url' | 'file' | 'endpoint';
  enabled: boolean;
  url: string | null;
  lastSync: number | null;
  lastError: string | null;
  count: number;
}

export interface BanListsInfo {
  sources: BanSource[];
  kickOnline: boolean;
  totalBans: number;
  share: { enabled: boolean; remoteOn: boolean; link: string | null; bansShared: number };
}

export interface IntegrationsInfo {
  githubToken: string | null;
  steamApiKey: string | null;
  rustmapsApiKey: string | null;
  discordWebhook: string | null;
  publicWebhook: string | null;
  announceWipes: boolean;
  alerts: Record<string, boolean>;
  alertLabels: Record<string, string>;
  bot: {
    token: string | null;
    chatChannelId: string | null;
    statusChannelId: string | null;
    modRoleId: string | null;
    adminRoleId: string | null;
    bridgeChat: boolean;
  };
  offsite: OffsiteConfig;
  listing: {
    voteCommand: string;
    rewards: string[];
    sites: Partial<Record<'rustServersNet' | 'rustServersGg' | 'bestServers', { id: string; key: string | null }>>;
  };
  botStatus: { state: 'off' | 'connecting' | 'ready' | 'error'; error: string | null; botName: string | null; inviteUrl: string | null };
  screening: { gameBanDays: number; newAccountDays: number; flagVac: boolean; flagPrivateProfile: boolean };
}

export interface AuditEntry {
  ts: number;
  user: string;
  action: string;
  ip: string;
  ok: boolean;
}

export interface AuthState {
  passwordSet: boolean;
  remoteEnabled: boolean;
  remotePort: number;
  loggedIn: boolean;
  user: { username: string; role: UserRole } | null;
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
  domain: DomainState;
}

export interface DomainState {
  domain: string | null;
  email: string | null;
  staging: boolean;
  active: boolean;
  expires: number | null;
  issuer: string | null;
  lastError: string | null;
  lastAttempt: number | null;
  busy: boolean;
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
    kind?: 'windows' | 'ufw';
    installed?: boolean;
  };
  gateway: string | null;
  lan: string[];
  primaryLan: string | null;
  admin: boolean;
  needed: NeededPort[];
  portsInUse: { port: number; protocol: string }[];
  bootTask: boolean;
}

export interface MapInfo {
  id: string | null;
  size: number;
  seed: number | null;
  url: string | null;
  imageUrl: string | null;
  imageIconUrl: string | null;
  thumbnailUrl: string | null;
  totalMonuments: number | null;
  monuments: string[];
  landPercent: number | null;
  isStaging: boolean;
}

export type MapLookup = { status: 'ready'; map: MapInfo } | { status: 'generating' } | { status: 'missing' };
export type CurrentMap = MapLookup & { custom: boolean; size: number; seed: number; nextMap: { seed: number; size: number } | null };

export interface OffsiteConfig {
  enabled: boolean;
  endpoint: string | null;
  region: string;
  bucket: string | null;
  prefix: string;
  accessKeyId: string | null;
  secretAccessKey: string | null;
  keep: number;
  uploadManual: boolean;
}

export interface OffsiteState {
  configured: boolean;
  enabled: boolean;
  current: { name: string; kind: 'upload' | 'download'; done: number; size: number } | null;
  queued: string[];
  records: Record<string, { uploadedAt?: number; error?: string; at: number }>;
}

export interface RemoteBackup {
  name: string;
  size: number;
  lastModified: number;
  reason: string;
  local: boolean;
}

export interface ListingInfo {
  votes: { site: string; url: string }[];
  battlemetrics: { id: string; url: string; name: string; rank: number | null; players: number; maxPlayers: number; status: string } | { error: string } | null;
}

export interface ServerSummary {
  id: string;
  name: string;
  home: string | null;
  state: string;
  players: number | null;
  maxPlayers: number | null;
  setupComplete: boolean;
}

export interface ServersInfo {
  canManage: boolean;
  servers: ServerSummary[];
}
