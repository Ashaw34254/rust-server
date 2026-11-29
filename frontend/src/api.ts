import type {
  AccessInfo,
  AuditEntry,
  AuthState,
  BackupInfo,
  BanListsInfo,
  BanSource,
  ConvarInfo,
  ServersInfo,
  ListingInfo,
  DomainState,
  ChatLine,
  ChatModConfig,
  MuteInfo,
  ReportsInfo,
  OffsiteState,
  RemoteBackup,
  CurrentMap,
  MapLookup,
  UpdateInfo,
  FlaggedPlayer,
  HistoryPoint,
  HistoryRange,
  OpRecord,
  PermGroup,
  PermUser,
  PlayerProfile,
  IntegrationsInfo,
  TeamUser,
  UserRole,
  Task,
  Drive,
  Framework,
  ModsStatus,
  NetworkInfo,
  PlayersOverview,
  PluginInfo,
  Settings,
  Status,
  SystemInfo,
  UmodPlugin,
} from './types';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

// ---------- which server the dashboard is looking at (several servers in one RustDeck) ----------

const SERVER_KEY = 'rustdeck.server';
let currentServer = (() => {
  try {
    return sessionStorage.getItem(SERVER_KEY) ?? 'main';
  } catch {
    return 'main';
  }
})();
export const selectedServer = () => currentServer;
export function selectServer(id: string): void {
  currentServer = id;
  try {
    sessionStorage.setItem(SERVER_KEY, id);
  } catch {
    // remembered for this page only
  }
}
/** For links and WebSockets, which can't send headers. */
export const serverQuery = (sep: '?' | '&' = '?') => (currentServer === 'main' ? '' : `${sep}server=${encodeURIComponent(currentServer)}`);

async function call<T>(method: string, url: string, body?: unknown, server = currentServer): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (server !== 'main') headers['x-rustdeck-server'] = server;
  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith('/api/auth/')) {
    // Session expired or signed out elsewhere: show the login screen.
    window.dispatchEvent(new Event('rustdeck:unauthorized'));
  }
  if (!res.ok) throw new ApiError(res.status, (data as { message?: string }).message ?? `Request failed (${res.status})`);
  return data as T;
}

/** Runs an action on this server, or on every server when `everywhere` (e.g. a ban on all servers). */
async function onServers(everywhere: boolean, fn: (server: string) => Promise<unknown>): Promise<void> {
  if (!everywhere) {
    await fn(currentServer);
    return;
  }
  const { servers } = await call<ServersInfo>('GET', '/api/servers');
  const failed: string[] = [];
  for (const s of servers) {
    try {
      await fn(s.id);
    } catch (e) {
      failed.push(`${s.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (failed.length) throw new ApiError(502, `Done on ${servers.length - failed.length} of ${servers.length} servers. Failed on ${failed.join('; ')}`);
}

export const api = {
  status: () => call<Status>('GET', '/api/status'),
  system: () => call<SystemInfo>('GET', '/api/system'),
  settings: () => call<Settings>('GET', '/api/settings'),
  saveSettings: (s: Partial<Settings>) =>
    call<{ settings: Settings; restartRequired: boolean }>('PUT', '/api/settings', s),
  install: () => call('POST', '/api/install'),
  start: () => call('POST', '/api/server/start'),
  stop: () => call('POST', '/api/server/stop'),
  restart: () => call('POST', '/api/server/restart'),
  command: (command: string) => call<{ reply: string }>('POST', '/api/rcon', { command }),

  authState: () => call<AuthState>('GET', '/api/auth/state'),
  login: (username: string, password: string) => call('POST', '/api/auth/login', { username, password }),
  logout: () => call('POST', '/api/auth/logout'),
  setupOwner: (username: string, password: string) => call('POST', '/api/auth/setup', { username, password }),
  changeMyPassword: (currentPassword: string, password: string) => call('POST', '/api/auth/me/password', { currentPassword, password }),
  signOutAll: () => call('POST', '/api/auth/signout-all'),
  users: () => call<TeamUser[]>('GET', '/api/auth/users'),
  addUser: (username: string, password: string, role: UserRole) => call('POST', '/api/auth/users', { username, password, role }),
  updateUser: (username: string, patch: { role?: UserRole; password?: string }) =>
    call('PUT', `/api/auth/users/${encodeURIComponent(username)}`, patch),
  deleteUser: (username: string) => call('DELETE', `/api/auth/users/${encodeURIComponent(username)}`),
  audit: () => call<AuditEntry[]>('GET', '/api/audit'),

  integrations: () => call<IntegrationsInfo>('GET', '/api/integrations'),
  saveIntegrations: (patch: Record<string, unknown>) => call<IntegrationsInfo>('PUT', '/api/integrations', patch),
  testDiscord: (which: 'staff' | 'public' = 'staff') => call('POST', '/api/integrations/test-discord', { which }),
  flagged: () => call<FlaggedPlayer[]>('GET', '/api/security/flagged'),
  checkPlayer: (steamId: string) => call<FlaggedPlayer>('POST', '/api/players/check', { steamId }),
  combatlog: (steamId: string) => call<{ text: string }>('GET', `/api/players/${steamId}/combatlog`),
  banLists: () => call<BanListsInfo>('GET', '/api/banlists'),
  addBanList: (s: { name: string; type: BanSource['type']; url?: string; text?: string }) => call<BanSource>('POST', '/api/banlists', s),
  updateBanList: (id: string, patch: { enabled?: boolean; name?: string }) => call('PUT', `/api/banlists/${id}`, patch),
  removeBanList: (id: string) => call('DELETE', `/api/banlists/${id}`),
  syncBanList: (id: string) => call<BanSource>('POST', `/api/banlists/${id}/sync`),
  setBanSharing: (enabled: boolean) => call('POST', '/api/banlists/share', { enabled }),
  setKickOnline: (kickOnline: boolean) => call('POST', '/api/banlists/settings', { kickOnline }),

  access: () => call<AccessInfo>('GET', '/api/access'),
  setRemote: (enabled: boolean, port: number) => call('POST', '/api/access/remote', { enabled, port }),
  setDomain: (d: { domain: string; email?: string; staging?: boolean }) => call<DomainState>('POST', '/api/access/domain', d),
  newCertificate: () => call<{ fingerprint: string | null }>('POST', '/api/access/certificate'),

  drives: () => call<{ drives: Drive[]; home: string; homeFromEnv: boolean; extraServer?: boolean; minFreeGb: number }>('GET', '/api/setup/drives'),
  setLocation: (home: string) => call<Status>('POST', '/api/setup/location', { home }),

  network: () => call<NetworkInfo>('GET', '/api/network'),
  publicIp: () => call<{ ip: string | null; onInterface: boolean }>('GET', '/api/network/public'),
  applyFirewall: () => call('POST', '/api/network/firewall'),
  steamCheck: () =>
    call<{ ip: string; listed: boolean; address: string | null; otherServers: number }>('GET', '/api/network/steam'),
  setBootTask: (enabled: boolean) => call<{ bootTask: boolean }>('POST', '/api/network/boot', { enabled }),

  mods: () => call<ModsStatus>('GET', '/api/mods'),
  applyMods: (force: boolean) => call('POST', '/api/mods/apply', { force }),
  plugins: () => call<{ framework: Framework; plugins: PluginInfo[] }>('GET', '/api/plugins'),
  uploadPlugin: (name: string, content: string) => call<{ name: string }>('POST', '/api/plugins', { name, content }),
  pluginUpdates: () => call<Record<string, { latest: string; url: string } | null>>('GET', '/api/plugins/updates'),
  setPluginEnabled: (name: string, enabled: boolean) => call('POST', `/api/plugins/${name}/enabled`, { enabled }),
  deletePlugin: (name: string) => call('DELETE', `/api/plugins/${name}`),
  pluginConfig: (name: string) => call<{ text: string }>('GET', `/api/plugins/${name}/config`),
  savePluginConfig: (name: string, text: string) => call('PUT', `/api/plugins/${name}/config`, { text }),
  reloadPlugin: (name: string) => call<{ reply: string }>('POST', `/api/plugins/${name}/reload`),
  searchUmod: (q: string, page = 1) =>
    call<{ results: UmodPlugin[]; lastPage: number }>('GET', `/api/umod/search?q=${encodeURIComponent(q)}&page=${page}`),
  installUmod: (name: string) => call<{ name: string; version: string }>('POST', '/api/umod/install', { name }),

  restartOp: (warnMinutes: number) => call('POST', '/api/ops/restart', { warnMinutes }),
  updateOp: (warnMinutes: number) => call('POST', '/api/ops/update', { warnMinutes }),
  wipeOp: (o: { blueprints: boolean; newSeed: boolean; update: boolean; warnMinutes: number }) => call('POST', '/api/ops/wipe', o),
  announce: (message: string) => call('POST', '/api/ops/announce', { message }),
  cancelOp: () => call('POST', '/api/ops/cancel'),

  backups: () => call<{ backups: BackupInfo[]; keep: number; folder: string; freeBytes: number | null }>('GET', '/api/backups'),
  createBackup: () => call('POST', '/api/backups'),
  deleteBackup: (name: string) => call('DELETE', `/api/backups/${encodeURIComponent(name)}`),
  restoreBackup: (name: string) => call('POST', `/api/backups/${encodeURIComponent(name)}/restore`),

  offsite: () => call<OffsiteState>('GET', '/api/offsite'),
  offsiteRemote: () => call<RemoteBackup[]>('GET', '/api/offsite/remote'),
  offsiteTest: () => call<{ message: string }>('POST', '/api/offsite/test'),
  offsiteUpload: (name: string) => call('POST', `/api/offsite/upload/${encodeURIComponent(name)}`),
  offsiteDownload: (name: string) => call('POST', `/api/offsite/download/${encodeURIComponent(name)}`),

  schedule: () => call<{ tasks: Task[]; timeZone: string; utcOffsetMinutes: number }>('GET', '/api/schedule'),
  createTask: (t: Omit<Task, 'id' | 'createdAt' | 'lastRun' | 'lastResult' | 'nextRun'>) => call<Task>('POST', '/api/schedule', t),
  updateTask: (id: string, t: Partial<Task>) => call<Task>('PUT', `/api/schedule/${id}`, t),
  deleteTask: (id: string) => call('DELETE', `/api/schedule/${id}`),
  runTask: (id: string) => call('POST', `/api/schedule/${id}/run`),

  history: (range: HistoryRange) =>
    call<{ range: HistoryRange; points: HistoryPoint[]; uniquePlayers: { ts: number; players: number }[] }>('GET', `/api/history?range=${range}`),
  opsHistory: () => call<OpRecord[]>('GET', '/api/history/ops'),

  perms: () => call<{ framework: string; groups: string[]; permissions: Record<string, string[]> }>('GET', '/api/perms'),
  permGroup: (name: string) => call<PermGroup>('GET', `/api/perms/groups/${encodeURIComponent(name)}`),
  createPermGroup: (name: string, title: string) => call('POST', '/api/perms/groups', { name, title }),
  deletePermGroup: (name: string) => call('DELETE', `/api/perms/groups/${encodeURIComponent(name)}`),
  setGroupPerm: (name: string, perm: string, granted: boolean) =>
    call<PermGroup>('POST', `/api/perms/groups/${encodeURIComponent(name)}/perm`, { perm, granted }),
  setGroupMember: (name: string, steamId: string, member: boolean) =>
    call<PermGroup>('POST', `/api/perms/groups/${encodeURIComponent(name)}/members`, { steamId, member }),
  permUser: (steamId: string) => call<PermUser>('GET', `/api/perms/users/${steamId}`),
  setUserPerm: (steamId: string, perm: string, granted: boolean) => call<PermUser>('POST', `/api/perms/users/${steamId}/perm`, { perm, granted }),

  updateState: () => call<UpdateInfo>('GET', '/api/update'),
  checkUpdate: () => call<UpdateInfo>('POST', '/api/update/check'),
  installUpdate: () => call('POST', '/api/update/install'),

  convars: () => call<{ online: boolean; convars: ConvarInfo[] }>('GET', '/api/config/convars'),
  setConvar: (name: string, value: string) =>
    call<{ name: string; value: string; applied: boolean; restartNeeded: boolean }>('PUT', '/api/config/convars', { name, value }),
  resetConvar: (name: string) => call('DELETE', `/api/config/convars/${encodeURIComponent(name)}`),
  rawConfig: () => call<{ custom: string; managed: string }>('GET', '/api/config/raw'),
  saveRawConfig: (text: string) => call('PUT', '/api/config/raw', { text }),

  profile: (steamId: string) => call<PlayerProfile>('GET', `/api/players/${steamId}/profile`),
  addNote: (steamId: string, kind: 'note' | 'warning', text: string) => call<PlayerProfile>('POST', `/api/players/${steamId}/notes`, { kind, text }),
  deleteNote: (steamId: string, id: number) => call<PlayerProfile>('DELETE', `/api/players/${steamId}/notes/${id}`),

  currentMap: () => call<CurrentMap>('GET', '/api/map'),
  mapLookup: (size: number, seed: number) => call<MapLookup>('GET', `/api/map/lookup?size=${size}&seed=${seed}`),
  generateMap: (size: number, seed: number) => call<MapLookup>('POST', '/api/map/generate', { size, seed }),
  setNextMap: (m: { size: number; seed: number } | null) => call('POST', '/api/map/next', m ?? {}),

  chatSearch: (q: { q?: string; steamId?: string; channel?: string; before?: number }) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]));
    return call<ChatLine[]>('GET', `/api/chat?${qs}`);
  },
  mutes: () => call<MuteInfo[]>('GET', '/api/chat/mutes'),
  mute: (steamId: string, minutes: number, reason: string) => call('POST', '/api/chat/mute', { steamId, minutes, reason }),
  unmute: (steamId: string) => call('POST', '/api/chat/unmute', { steamId }),
  chatMod: () => call<ChatModConfig>('GET', '/api/chatmod'),
  saveChatMod: (c: ChatModConfig) => call<ChatModConfig>('PUT', '/api/chatmod', c),

  listing: (refresh = false) => call<ListingInfo>('GET', `/api/listing${refresh ? '?refresh=1' : ''}`),
  voteStatus: (steamId: string) => call<{ site: string; status: string }[]>('GET', `/api/listing/votes/${steamId}`),

  reports: (all: boolean) => call<ReportsInfo>('GET', `/api/reports${all ? '?all=1' : ''}`),
  closeReport: (id: number, closed: boolean) => call('POST', `/api/reports/${id}/close`, { closed }),

  servers: () => call<ServersInfo>('GET', '/api/servers'),
  addServer: (name: string, home: string) => call<{ id: string }>('POST', '/api/servers', { name, home }),
  removeServer: (id: string) => call('DELETE', `/api/servers/${encodeURIComponent(id)}`),

  players: () => call<PlayersOverview>('GET', '/api/players'),
  kick: (steamId: string, reason: string) => call('POST', '/api/players/kick', { steamId, reason }),
  ban: (steamId: string, reason: string, hours: number, name?: string, everywhere = false) =>
    onServers(everywhere, (server) => call('POST', '/api/players/ban', { steamId, reason, hours, name }, server)),
  unban: (steamId: string) => call('POST', '/api/players/unban', { steamId }),
  setRole: (steamId: string, role: 'owner' | 'moderator' | 'none', name?: string) =>
    call('POST', '/api/players/role', { steamId, role, name }),
};
