import type {
  AccessInfo,
  AuthState,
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

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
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
  login: (password: string) => call('POST', '/api/auth/login', { password }),
  logout: () => call('POST', '/api/auth/logout'),
  setPassword: (password: string, currentPassword?: string) =>
    call('POST', '/api/auth/password', { password, currentPassword }),
  signOutAll: () => call('POST', '/api/auth/signout-all'),

  access: () => call<AccessInfo>('GET', '/api/access'),
  setRemote: (enabled: boolean, port: number) => call('POST', '/api/access/remote', { enabled, port }),
  newCertificate: () => call<{ fingerprint: string | null }>('POST', '/api/access/certificate'),

  drives: () => call<{ drives: Drive[]; home: string; homeFromEnv: boolean; minFreeGb: number }>('GET', '/api/setup/drives'),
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

  players: () => call<PlayersOverview>('GET', '/api/players'),
  kick: (steamId: string, reason: string) => call('POST', '/api/players/kick', { steamId, reason }),
  ban: (steamId: string, reason: string, hours: number, name?: string) =>
    call('POST', '/api/players/ban', { steamId, reason, hours, name }),
  unban: (steamId: string) => call('POST', '/api/players/unban', { steamId }),
  setRole: (steamId: string, role: 'owner' | 'moderator' | 'none', name?: string) =>
    call('POST', '/api/players/role', { steamId, role, name }),
};
