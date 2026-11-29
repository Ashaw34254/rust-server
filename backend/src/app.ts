import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import path from 'node:path';
import {
  accessState,
  changeOwnPassword,
  clearedCookie,
  createFirstOwner,
  createUser,
  deleteUser,
  ensureCertificate,
  listUsers,
  login,
  readCookie,
  ROLE_RANK,
  SESSION_COOKIE,
  sessionCookie,
  sessionFor,
  setRemote,
  signOutEverywhere,
  updateUser,
  verifySession,
  type Role,
  type SessionUser,
  type Tls,
} from './access.js';
import { audit, readAudit } from './audit.js';
import { discordBot } from './discordBot.js';
import { checkPortClash, createServer, isWorker, listServers, proxyHttp, proxyWebSocket, removeServer, targetWorker, workerUser } from './servers.js';
import { domainCertificate, domainState, issueCertificate, needsRenewal, setDomain } from './acme.js';
import { downloadRemote, listRemote, offsiteState, queueUpload, testOffsite } from './offsite.js';
import { closeReport, reportsView } from './reports.js';
import { chatModConfig, listMutes, mute, muteFor, unmute, updateChatModConfig } from './chatmod.js';
import { battleMetrics, voteLinks, voteStatus } from './listing.js';
import { currentMap, generateMap, lookupMap, setNextMap } from './maps.js';
import { errorMessage, HttpError } from './errors.js';
import { installedBuildId, isServerInstalled, jobs, startInstallJob } from './installer.js';
import { log, logBus, recentLogs, type LogLine } from './logs.js';
import {
  applyFirewall,
  bootTaskInstalled,
  neededPorts,
  networkInfo,
  portsInUse,
  publicIp,
  setBootTask,
  steamListing,
} from './network.js';
import { backupPath, backupsDir, deleteBackup, listBackups, restoreBackup } from './backups.js';
import { activeFramework, applyFramework, frameworkInSync, frameworkJob, frameworkStatus, startServer } from './mods.js';
import { announceOp, backupOp, ops, restartOp, updateOp, wipeOp } from './ops.js';
import { createTask, deleteTask, listTasks, runTaskNow, updateTask } from './schedule.js';
import { homeFromEnv, paths, setHome } from './paths.js';
import { addStaffNote, ban, kick, listBans, playerOverview, playerProfile, removeStaffNote, setRole, unban } from './players.js';
import { sendTest } from './alerts.js';
import {
  addSource,
  checkFeedToken,
  listSources,
  removeSource,
  rustBanCheck,
  setKickOnline,
  setSharing,
  shareToken,
  syncSource,
  updateSource,
} from './banlists.js';
import { integrations, integrationsView, updateIntegrations } from './integrations.js';
import { allScreenings, recomputeFlags, screen, screeningFor, validateSteamKey } from './screening.js';
import {
  checkPluginUpdates,
  deletePlugin,
  installFromUmod,
  listPlugins,
  readPluginConfig,
  reloadPlugin,
  savePlugin,
  searchUmod,
  setPluginEnabled,
  writePluginConfig,
} from './plugins.js';
import { rcon } from './rconClient.js';
import { server } from './serverManager.js';
import { getSettings, loadSettings, updateSettings } from './settings.js';
import { version } from './runtime.js';
import { listConvars, rawConfig, resetConvar, saveRawConfig, setConvar } from './config.js';
import { checkForUpdate, installUpdate, updateState } from './updater.js';
import {
  createGroup,
  deleteGroup,
  groupDetail,
  overview as permsOverview,
  setGroupPermission,
  setMembership,
  setUserPermission,
  userDetail,
} from './perms.js';
import { metricsFor, recentOps, searchChat, sessionsFor, uniquePlayersPerDay, type Range } from './history.js';
import { listDrives, MIN_FREE_GB, prepareHome } from './setup.js';
import { stats } from './stats.js';
import { lanAddresses, systemInfo } from './system.js';

/** 'local' listens on 127.0.0.1 over HTTP. 'remote' listens on all interfaces over HTTPS. */
type Kind = 'local' | 'remote';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const distDir = fileURLToPath(new URL('../../frontend/dist', import.meta.url));
const entryScript = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const projectDir = fileURLToPath(new URL('../../', import.meta.url));

// ---------- shared live state (both listeners feed the same dashboards) ----------

export function getStatus() {
  const s = getSettings();
  return {
    installed: isServerInstalled(),
    buildId: installedBuildId(),
    home: paths.home,
    version,
    setupComplete: s.setupComplete,
    hostType: s.hostType,
    mods: { desired: s.modFramework, active: isServerInstalled() ? activeFramework() : null },
    server: {
      state: server.state,
      pid: server.run?.pid ?? null,
      startedAt: server.run?.startedAt ?? null,
      lastExit: server.lastExit,
      rconConnected: rcon.connected,
    },
    job: jobs.current,
    jobError: jobs.lastError,
    op: ops.current,
    lastOp: ops.last,
    connect: { lan: lanAddresses(), port: s.port },
  };
}

const liveStats = () => ({ sample: stats.latest, players: stats.players });

const sockets = new Set<{ send(data: string): void; readyState: number }>();
function broadcast(msg: unknown): void {
  const data = JSON.stringify(msg);
  for (const ws of sockets) if (ws.readyState === 1) ws.send(data);
}
export function broadcastStatus(): void {
  broadcast({ type: 'status', status: getStatus() });
}

logBus.on('line', (line: LogLine) => broadcast({ type: 'log', line }));
for (const emitter of [server, jobs, ops]) emitter.on('change', broadcastStatus);
rcon.on('connected', broadcastStatus);
rcon.on('disconnected', broadcastStatus);
stats.on('update', () => broadcast({ type: 'stats', stats: liveStats() }));
stats.on('history', (point) => broadcast({ type: 'history', point }));

// ---------- remote (HTTPS) listener ----------

export const remote = {
  app: null as FastifyInstance | null,
  error: null as string | null,
  fingerprint: null as string | null,
};

async function certificateIps(): Promise<string[]> {
  const ip = await publicIp();
  return [...lanAddresses(), ...(ip ? [ip] : [])];
}

/** The Let's Encrypt certificate for the owner's domain, if there is a current one. */
function currentTls(): Tls | null {
  const d = domainCertificate();
  if (!d || d.expires < Date.now()) return null;
  return { cert: d.cert, key: d.key, fingerprint: new crypto.X509Certificate(d.cert).fingerprint256 };
}

/** Puts a new certificate on the running HTTPS listener without dropping anyone. */
function swapCertificate(): void {
  const tls = currentTls();
  if (!tls || !remote.app) return;
  (remote.app.server as unknown as import('node:tls').Server).setSecureContext({ cert: tls.cert, key: tls.key });
  remote.fingerprint = tls.fingerprint;
}

/** Renews the domain certificate when it's due (checked at startup and twice a day). */
export async function renewIfDue(): Promise<void> {
  if (isWorker || !needsRenewal()) return;
  try {
    await issueCertificate();
    if (remote.app) swapCertificate();
    else await applyRemote();
  } catch {
    // already logged and shown in Settings
  }
}
setInterval(() => void renewIfDue(), 12 * 3_600_000).unref();

/** Starts, restarts or stops the HTTPS listener to match the saved settings. */
export async function applyRemote(forceNewCert = false): Promise<void> {
  if (remote.app) {
    await remote.app.close().catch(() => {});
    remote.app = null;
  }
  remote.error = null;
  const a = accessState();
  if (isWorker || !a.remoteEnabled || !a.passwordSet) return;
  try {
    const tls = currentTls() ?? (await ensureCertificate(await certificateIps(), forceNewCert));
    remote.fingerprint = tls.fingerprint;
    const app = await buildApp('remote', tls);
    await app.listen({ host: '0.0.0.0', port: a.remotePort });
    remote.app = app;
    log('rustdeck', `Remote dashboard is on: https://<this-server's-IP>:${a.remotePort}`);
  } catch (err) {
    remote.error = errorMessage(err);
    log('rustdeck', `Could not start the remote dashboard: ${remote.error}`);
  }
}

// ---------- app factory ----------

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

/** Who is making the request. Before any account exists, someone on this machine is the owner. */
function whoIs(req: FastifyRequest, kind: Kind): SessionUser | null {
  // A worker (extra server) only takes requests passed on by the hub, as the user the hub names.
  if (isWorker) return workerUser(req.headers);
  if (!accessState().passwordSet) return kind === 'local' ? { username: 'local', role: 'owner' } : null;
  return verifySession(readCookie(req.headers.cookie, SESSION_COOKIE));
}

/** Always handled by the hub itself, whichever server is picked. */
const HUB_ONLY = ['/api/auth/', '/api/access', '/api/update', '/api/servers', '/api/health', '/api/network/boot', '/api/setup/location'];

// The ban feed is protected by its own share token instead of a login.
const OPEN_ROUTES = new Set(['/api/auth/state', '/api/auth/login', '/api/banfeed', '/api/health']);

/**
 * The lowest role allowed to use a route. Moderators can watch everything and handle players.
 * Admins run the server. Owners manage accounts, remote access and machine setup.
 */
function requiredRole(method: string, url: string): Role {
  if (url.startsWith('/api/servers')) return method === 'GET' ? 'moderator' : 'owner';
  if (
    url.startsWith('/api/auth/users') ||
    url.startsWith('/api/access') ||
    url.startsWith('/api/setup/') ||
    url.startsWith('/api/integrations') ||
    url.startsWith('/api/update') ||
    url === '/api/network/firewall' ||
    url === '/api/network/boot'
  ) {
    return 'owner';
  }
  if (method === 'GET' || method === 'HEAD') {
    // Hide secrets from moderators: RCON password, plugin configs, backups, ban-feed tokens, audit log.
    if (
      url === '/api/settings' ||
      /\/config$/.test(url) ||
      /^\/api\/backups\/[^/]+\/download$/.test(url) ||
      url.startsWith('/api/banlists') ||
      url.startsWith('/api/offsite') ||
      url.startsWith('/api/perms') ||
      url.startsWith('/api/config') ||
      url === '/api/audit'
    ) {
      return 'admin';
    }
    return 'moderator';
  }
  const moderatorWrites = [
    '/api/players/kick',
    '/api/players/ban',
    '/api/players/unban',
    '/api/players/check',
    '/api/chat/mute',
    '/api/chat/unmute',
    '/api/ops/announce',
    '/api/auth/logout',
    '/api/auth/me/password',
    '/api/auth/signout-all',
  ];
  if (method === 'POST' && /^\/api\/players\/\d{17}\/notes$/.test(url)) return 'moderator'; // notes + warnings
  if (method === 'POST' && /^\/api\/reports\/\d+\/close$/.test(url)) return 'moderator'; // handling F7 reports
  return moderatorWrites.includes(url) ? 'moderator' : 'admin';
}

export async function buildApp(kind: Kind, tls?: Tls): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: 'warn' },
    bodyLimit: 3 * 1024 * 1024, // plugin uploads can be up to 2 MB
    ...(tls ? { https: { cert: tls.cert, key: tls.key } } : {}),
  }) as unknown as FastifyInstance;
  await app.register(websocket);

  // Treat an empty JSON body as {} so action endpoints work from any HTTP client.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (!body || !(body as string).trim()) return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new HttpError(400, 'Invalid JSON body'), undefined);
    }
  });

  app.addHook('onRequest', async (req, reply) => {
    const host = req.headers.host ?? '';
    const origin = req.headers.origin;
    if (kind === 'local') {
      // Local listener: only this machine. The Host check blocks DNS rebinding.
      if (!LOCAL_HOSTS.has(host.replace(/:\d+$/, ''))) {
        return reply.code(403).send({ message: 'This address only accepts requests from this machine.' });
      }
      if (origin) {
        let ok = false;
        try {
          ok = LOCAL_HOSTS.has(new URL(origin).hostname);
        } catch {
          // invalid origin
        }
        if (!ok) return reply.code(403).send({ message: 'Cross-site request blocked.' });
      }
    } else if (origin && origin !== `https://${host}`) {
      // Remote listener: browsers send Origin on writes and WebSockets, and it must be us.
      return reply.code(403).send({ message: 'Cross-site request blocked.' });
    }

    const url = req.url.split('?')[0];
    req.user = whoIs(req, kind);
    if (!url.startsWith('/api/') || OPEN_ROUTES.has(url)) return;
    // Creating the first account is allowed only from this machine.
    if (url === '/api/auth/setup' && !accessState().passwordSet && kind === 'local') return;
    if (!req.user) return reply.code(401).send({ message: 'Please sign in.' });
    const need = requiredRole(req.method, url);
    if (ROLE_RANK[req.user.role] < ROLE_RANK[need]) {
      return reply.code(403).send({ message: `This needs the ${need} role. You are signed in as a ${req.user.role}.` });
    }

    // Requests for another server go to its worker process (accounts and remote access stay here).
    if (HUB_ONLY.some((p) => url.startsWith(p)) || url === '/api/ws') return;
    const serverId = (req.headers['x-rustdeck-server'] as string | undefined) || (req.query as { server?: string } | undefined)?.server;
    let worker: ReturnType<typeof targetWorker>;
    try {
      worker = targetWorker(serverId);
    } catch (err) {
      return reply.code(404).send({ message: errorMessage(err) });
    }
    if (!worker) return;
    let body: Buffer | undefined;
    if (req.method === 'PUT' && url === '/api/settings') {
      // Check ports against the other servers before passing a settings change on.
      const chunks: Buffer[] = [];
      for await (const c of req.raw) chunks.push(c as Buffer);
      body = Buffer.concat(chunks);
      try {
        checkPortClash(worker.entry.id, JSON.parse(body.toString() || '{}') as Record<string, unknown>);
      } catch (err) {
        return reply.code(err instanceof HttpError ? err.statusCode : 400).send({ message: errorMessage(err) });
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') audit({ user: req.user.username, action: `${req.method} ${url} (server ${worker.entry.id})`, ip: req.ip });
    reply.hijack();
    proxyHttp(worker, req.raw, reply.raw, req.user, body);
  });

  // Record every successful change, and who made it.
  app.addHook('onResponse', async (req, reply) => {
    const url = req.url.split('?')[0];
    if (req.method === 'GET' || req.method === 'HEAD' || !url.startsWith('/api/') || url === '/api/auth/login') return;
    if (reply.statusCode >= 400) return;
    audit({ user: req.user?.username ?? 'anonymous', action: `${req.method} ${url}`, ip: req.ip });
  });

  const secure = kind === 'remote';

  // ----- auth + team -----
  app.get('/api/auth/state', async (req) => ({
    ...accessState(),
    loggedIn: req.user !== null,
    user: req.user,
    local: kind === 'local',
  }));

  app.post('/api/auth/login', async (req, reply) => {
    const body = (req.body ?? {}) as { username?: unknown; password?: unknown };
    try {
      const { token, user } = login(body.username ?? 'admin', body.password, req.ip);
      reply.header('set-cookie', sessionCookie(token, secure));
      audit({ user: user.username, action: 'sign in', ip: req.ip });
      return { user };
    } catch (err) {
      if (err instanceof HttpError && err.statusCode === 401) {
        audit({ user: String(body.username ?? '?').slice(0, 40), action: 'failed sign in', ip: req.ip, ok: false });
      }
      throw err;
    }
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    reply.header('set-cookie', clearedCookie(secure));
    return { ok: true };
  });

  app.post('/api/auth/setup', async (req, reply) => {
    const body = (req.body ?? {}) as { username?: unknown; password?: unknown };
    const username = createFirstOwner(body.username, body.password);
    reply.header('set-cookie', sessionCookie(sessionFor(username), secure));
    log('rustdeck', `Owner account "${username}" created.`);
    return { ok: true };
  });

  app.post('/api/auth/me/password', async (req, reply) => {
    const body = (req.body ?? {}) as { password?: unknown; currentPassword?: unknown };
    changeOwnPassword(req.user!.username, body.currentPassword, body.password);
    // Changing a password ends that user's sessions, so sign this one back in.
    reply.header('set-cookie', sessionCookie(sessionFor(req.user!.username), secure));
    return { ok: true };
  });

  app.post('/api/auth/signout-all', async (req, reply) => {
    signOutEverywhere(req.user!.username);
    reply.header('set-cookie', clearedCookie(secure));
    return { ok: true };
  });

  type UserParams = { Params: { username: string } };
  app.get('/api/auth/users', async () => listUsers());
  app.post('/api/auth/users', async (req) => {
    const b = (req.body ?? {}) as { username?: unknown; password?: unknown; role?: unknown };
    createUser(b.username, b.password, b.role);
    log('rustdeck', `${req.user!.username} added ${String(b.role)} account "${String(b.username)}".`);
    return { ok: true };
  });
  app.put<UserParams>('/api/auth/users/:username', async (req) => {
    const b = (req.body ?? {}) as { role?: unknown; password?: unknown };
    updateUser(req.params.username, { role: b.role, password: b.password });
    return { ok: true };
  });
  app.delete<UserParams>('/api/auth/users/:username', async (req) => {
    deleteUser(req.params.username);
    log('rustdeck', `${req.user!.username} removed the account "${req.params.username}".`);
    return { ok: true };
  });
  app.get('/api/audit', async () => readAudit());

  // ----- remote access -----
  app.get('/api/access', async () => ({
    ...accessState(),
    listening: remote.app !== null,
    error: remote.error,
    fingerprint: remote.fingerprint,
    publicIp: await publicIp(),
    domain: domainState(),
  }));

  app.post('/api/access/domain', async (req) => {
    await setDomain((req.body ?? {}) as { domain?: unknown; email?: unknown; staging?: unknown }, await publicIp());
    // Switch the running listener over (or back to the self-made certificate).
    if (domainCertificate()) {
      if (remote.app) swapCertificate();
      else await applyRemote();
    } else if (kind === 'remote') {
      setTimeout(() => void applyRemote(), 300);
    } else {
      await applyRemote();
    }
    return domainState();
  });

  app.post('/api/access/remote', async (req) => {
    const body = (req.body ?? {}) as { enabled?: unknown; port?: unknown };
    setRemote(body.enabled === true, body.port);
    if (kind === 'remote') {
      // Don't close the listener this request is using before the reply is sent.
      setTimeout(() => void applyRemote(), 300);
      return { ok: true };
    }
    await applyRemote();
    if (remote.error) throw new HttpError(500, remote.error);
    return { ok: true };
  });

  app.post('/api/access/certificate', async () => {
    await applyRemote(true);
    return { fingerprint: remote.fingerprint };
  });

  // ----- setup wizard -----
  app.get('/api/setup/drives', async () => ({
    drives: await listDrives(),
    home: paths.home,
    homeFromEnv,
    extraServer: isWorker,
    minFreeGb: MIN_FREE_GB,
  }));

  app.post('/api/setup/location', async (req) => {
    if (homeFromEnv) throw new HttpError(409, 'The data folder is fixed by the RUSTDECK_HOME setting.');
    if (server.running || jobs.current) throw new HttpError(409, 'Stop the server and wait for downloads to finish first.');
    const home = prepareHome((req.body as { home?: unknown })?.home);
    setHome(home);
    loadSettings();
    updateSettings({ setupComplete: false });
    log('rustdeck', `Data folder is now ${home}`);
    broadcastStatus();
    return getStatus();
  });

  // ----- several servers (hub) -----
  app.get('/api/servers', async () => {
    const sample = stats.latest;
    return {
      canManage: !isWorker,
      servers: isWorker
        ? []
        : listServers({ state: server.state, players: server.state === 'online' ? (sample?.players ?? null) : null, maxPlayers: sample?.maxPlayers ?? null }),
    };
  });
  app.post('/api/servers', async (req) => {
    const b = (req.body ?? {}) as { name?: unknown; home?: unknown };
    const e = await createServer(b.name, b.home, prepareHome, req.user!);
    return { id: e.id };
  });
  app.delete<{ Params: { id: string } }>('/api/servers/:id', async (req) => {
    await removeServer(req.params.id, req.user!);
    return { ok: true };
  });

  // ----- network -----
  app.get('/api/network', async () => {
    const s = getSettings();
    const needed = neededPorts(s, { enabled: accessState().remoteEnabled, port: accessState().remotePort });
    const [info, inUse, bootTask] = await Promise.all([
      networkInfo(needed),
      server.running ? Promise.resolve([]) : portsInUse(s),
      bootTaskInstalled(),
    ]);
    return { ...info, needed, portsInUse: inUse, bootTask };
  });

  app.get('/api/network/public', async () => {
    const ip = await publicIp();
    return { ip, onInterface: ip !== null && lanAddresses().includes(ip) };
  });

  app.post('/api/network/firewall', async () => {
    const s = getSettings();
    await applyFirewall(neededPorts(s, { enabled: accessState().remoteEnabled, port: accessState().remotePort }));
    return { ok: true };
  });

  app.get('/api/network/steam', async () => {
    const ip = await publicIp();
    if (!ip) throw new HttpError(502, 'Could not find this server’s public IP address.');
    return { ip, ...(await steamListing(ip, getSettings().port)) };
  });

  app.post('/api/network/boot', async (req) => {
    await setBootTask((req.body as { enabled?: unknown })?.enabled === true, entryScript, projectDir);
    return { bootTask: await bootTaskInstalled() };
  });

  // ----- server -----
  app.get('/api/status', async () => getStatus());
  // For the installer and monitoring: is RustDeck up? (no details, no login)
  app.get('/api/health', async () => ({ ok: true, version }));
  app.get('/api/system', async () => systemInfo(isServerInstalled()));
  app.get('/api/settings', async () => getSettings());

  app.put('/api/settings', async (req) => {
    const before = getSettings();
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!isWorker) checkPortClash('main', body);
    if (server.running && 'identity' in body && body.identity !== before.identity) {
      throw new HttpError(409, 'Stop the server before changing its identity folder.');
    }
    const settings = updateSettings(body);
    // A new plugin framework is installed right away if the server is off, or on next start.
    if (settings.modFramework !== before.modFramework && isServerInstalled() && !server.running && !jobs.current) {
      frameworkJob(false).catch(() => {});
    }
    broadcastStatus();
    return { settings, restartRequired: server.running };
  });

  app.post('/api/install', async (_req, reply) => {
    await startInstallJob({
      branch: getSettings().branch,
      serverRunning: server.running,
      // Rust updates replace the files Oxide/Carbon patch, so put the framework back each time.
      afterInstall: async () => {
        if (getSettings().modFramework !== 'vanilla' || !frameworkInSync()) await applyFramework(true);
      },
    });
    return reply.code(202).send({ ok: true });
  });

  app.post('/api/server/start', async () => ({ result: await startServer() }));

  app.post('/api/server/stop', async (_req, reply) => {
    server.stop().catch((err) => log('rustdeck', `Stop failed: ${errorMessage(err)}`));
    return reply.code(202).send({ ok: true });
  });

  app.post('/api/server/restart', async (_req, reply) => {
    server
      .stop()
      .then(() => startServer())
      .catch((err) => log('rustdeck', `Restart failed: ${errorMessage(err)}`));
    return reply.code(202).send({ ok: true });
  });

  // ----- plugin framework (Oxide / Carbon) -----
  app.get('/api/mods', async () => frameworkStatus());
  app.post('/api/mods/apply', async (req, reply) => {
    // force = download the latest version even if it's already installed.
    frameworkJob((req.body as { force?: unknown })?.force === true).catch(() => {});
    return reply.code(202).send({ ok: true });
  });

  // ----- plugins -----
  type NameParams = { Params: { name: string } };
  app.get('/api/plugins', async () => listPlugins());
  app.post('/api/plugins', async (req) => {
    const body = (req.body ?? {}) as { name?: unknown; content?: unknown };
    return { name: savePlugin(body.name, body.content) };
  });
  app.get('/api/plugins/updates', async () => checkPluginUpdates());
  app.post<NameParams>('/api/plugins/:name/enabled', async (req) => {
    setPluginEnabled(req.params.name, (req.body as { enabled?: unknown })?.enabled === true);
    return { ok: true };
  });
  app.delete<NameParams>('/api/plugins/:name', async (req) => {
    deletePlugin(req.params.name);
    return { ok: true };
  });
  app.get<NameParams>('/api/plugins/:name/config', async (req) => ({ text: readPluginConfig(req.params.name) }));
  app.put<NameParams>('/api/plugins/:name/config', async (req) => {
    await writePluginConfig(req.params.name, (req.body as { text?: unknown })?.text);
    return { ok: true };
  });
  app.post<NameParams>('/api/plugins/:name/reload', async (req) => ({ reply: await reloadPlugin(req.params.name) }));
  app.get<{ Querystring: { q?: string; page?: string } }>('/api/umod/search', async (req) =>
    searchUmod(String(req.query.q ?? '').slice(0, 100), Math.max(1, Math.min(50, Number(req.query.page) || 1))),
  );
  app.post('/api/umod/install', async (req) => installFromUmod((req.body as { name?: unknown })?.name));

  // ----- maintenance operations (all run in the background; status shows progress) -----
  const background = (p: Promise<void>) => {
    p.catch(() => {}); // the failure is already logged and kept in status.lastOp
    return { ok: true };
  };
  const warnOf = (b: unknown) => Math.max(0, Math.min(60, Math.round(Number((b as { warnMinutes?: unknown })?.warnMinutes ?? 0)) || 0));
  app.post('/api/ops/restart', async (req) => background(restartOp(warnOf(req.body))));
  app.post('/api/ops/update', async (req) => background(updateOp(warnOf(req.body))));
  app.post('/api/ops/wipe', async (req) => {
    const b = (req.body ?? {}) as { blueprints?: unknown; newSeed?: unknown; update?: unknown };
    return background(wipeOp({ blueprints: b.blueprints === true, newSeed: b.newSeed === true, update: b.update === true, warnMinutes: warnOf(req.body) }));
  });
  app.post('/api/ops/announce', async (req) => {
    announceOp(String((req.body as { message?: unknown })?.message ?? ''));
    return { ok: true };
  });
  app.post('/api/ops/cancel', async () => {
    ops.cancel();
    return { ok: true };
  });

  // ----- backups -----
  type BackupParams = { Params: { name: string } };
  app.get('/api/backups', async () => {
    const stat = await fs.promises.statfs(paths.home).catch(() => null);
    return {
      backups: listBackups(),
      keep: getSettings().backupKeep,
      folder: backupsDir(),
      freeBytes: stat ? stat.bavail * stat.bsize : null,
    };
  });
  app.post('/api/backups', async () => background(backupOp('manual')));
  app.delete<BackupParams>('/api/backups/:name', async (req) => {
    deleteBackup(req.params.name);
    return { ok: true };
  });
  app.post<BackupParams>('/api/backups/:name/restore', async (req) => {
    if (ops.current) throw new HttpError(409, `Busy: ${ops.current.label} is in progress.`);
    return background(ops.start('Restore backup', async (ctx) => {
      ctx.phase('Restoring');
      await restoreBackup(req.params.name);
      return `Restored ${req.params.name}. Start the server when you're ready.`;
    }));
  });
  app.get<BackupParams>('/api/backups/:name/download', async (req, reply) => {
    const file = backupPath(req.params.name);
    reply.header('content-type', 'application/zip');
    reply.header('content-disposition', `attachment; filename="${req.params.name}"`);
    reply.header('content-length', fs.statSync(file).size);
    return reply.send(fs.createReadStream(file));
  });

  // ----- off-site copies (S3-compatible storage; set up in /api/integrations) -----
  app.get('/api/offsite', async () => offsiteState());
  app.get('/api/offsite/remote', async () => listRemote().catch((err) => {
    throw new HttpError(502, errorMessage(err));
  }));
  app.post('/api/offsite/test', async () => ({
    message: await testOffsite().catch((err) => {
      throw new HttpError(400, errorMessage(err));
    }),
  }));
  app.post<BackupParams>('/api/offsite/upload/:name', async (req) => {
    queueUpload(req.params.name);
    return { ok: true };
  });
  app.post<BackupParams>('/api/offsite/download/:name', async (req) => {
    await downloadRemote(req.params.name);
    return { ok: true };
  });

  // ----- schedule -----
  type IdParams = { Params: { id: string } };
  app.get('/api/schedule', async () => listTasks());
  app.post('/api/schedule', async (req) => createTask(req.body));
  app.put<IdParams>('/api/schedule/:id', async (req) => updateTask(req.params.id, req.body));
  app.delete<IdParams>('/api/schedule/:id', async (req) => {
    deleteTask(req.params.id);
    return { ok: true };
  });
  app.post<IdParams>('/api/schedule/:id/run', async (req) => {
    runTaskNow(req.params.id);
    return { ok: true };
  });

  // ----- Rust's centralized ban check (local listener only: the game server asks us) -----
  if (kind === 'local') {
    app.get<{ Params: { steamId: string } }>('/rust-bans/:steamId', async (req, reply) => {
      if (req.ip !== '127.0.0.1' && req.ip !== '::1' && req.ip !== '::ffff:127.0.0.1') return reply.code(403).send();
      const ban = await rustBanCheck(req.params.steamId);
      if (!ban) return reply.code(404).send({ message: 'Not banned' });
      log('rustdeck', `Blocked ${req.params.steamId} from joining: ${ban.reason}`);
      return ban;
    });
  }

  // ----- shared ban lists -----
  app.get<{ Querystring: { token?: string } }>('/api/banfeed', async (req, reply) => {
    if (!checkFeedToken(req.query.token)) return reply.code(403).send({ message: 'Invalid share token.' });
    return {
      server: getSettings().hostname,
      generatedAt: Date.now(),
      bans: listBans().map((b) => ({ steamId: b.steamId, reason: b.reason, expiry: b.until })),
    };
  });

  app.get('/api/banlists', async () => {
    const token = shareToken();
    const a = accessState();
    const ip = await publicIp();
    return {
      ...listSources(),
      share: {
        enabled: token !== null,
        remoteOn: a.remoteEnabled && remote.app !== null,
        // With a real certificate the link uses the domain and needs no pinning.
        link:
          token && a.remoteEnabled && remote.fingerprint
            ? currentTls()
              ? `https://${domainState().domain}:${a.remotePort}/api/banfeed?token=${token}`
              : `https://${ip ?? '<server-ip>'}:${a.remotePort}/api/banfeed?token=${token}#fp=${remote.fingerprint}`
            : null,
        bansShared: listBans().length,
      },
    };
  });
  app.post('/api/banlists', async (req) => addSource((req.body ?? {}) as Record<string, unknown>));
  type SourceParams = { Params: { id: string } };
  app.put<SourceParams>('/api/banlists/:id', async (req) => {
    await updateSource(req.params.id, (req.body ?? {}) as Record<string, unknown>);
    return { ok: true };
  });
  app.delete<SourceParams>('/api/banlists/:id', async (req) => {
    await removeSource(req.params.id);
    return { ok: true };
  });
  app.post<SourceParams>('/api/banlists/:id/sync', async (req) => syncSource(req.params.id));
  app.post('/api/banlists/share', async (req) => {
    setSharing((req.body as { enabled?: unknown })?.enabled === true);
    return { ok: true };
  });
  app.post('/api/banlists/settings', async (req) => {
    setKickOnline((req.body as { kickOnline?: unknown })?.kickOnline === true);
    return { ok: true };
  });

  // ----- integrations (Steam key, Discord) -----
  const integrationsResponse = () => ({ ...integrationsView(), botStatus: discordBot.view() });
  app.get('/api/integrations', async () => integrationsResponse());
  app.put('/api/integrations', async (req) => {
    const body = (req.body ?? {}) as { steamApiKey?: unknown; discordWebhook?: unknown; alerts?: unknown; screening?: unknown; bot?: unknown };
    if (typeof body.steamApiKey === 'string' && body.steamApiKey.trim()) await validateSteamKey(body.steamApiKey.trim());
    updateIntegrations(body);
    recomputeFlags();
    if (body.bot !== undefined) discordBot.apply();
    return integrationsResponse();
  });
  app.post('/api/integrations/test-discord', async (req) => {
    await sendTest((req.body as { which?: unknown })?.which === 'public' ? 'public' : 'staff').catch((err) => {
      throw new HttpError(400, errorMessage(err));
    });
    return { ok: true };
  });

  // ----- cheater review -----
  app.post('/api/players/check', async (req) => {
    const steamId = String((req.body as { steamId?: unknown })?.steamId ?? '');
    if (!/^7656119\d{10}$/.test(steamId)) throw new HttpError(400, 'That is not a valid SteamID64.');
    if (!integrations().steamApiKey) throw new HttpError(409, 'Add a Steam Web API key in Security first.');
    const name = stats.players.find((p) => p.steamId === steamId)?.name ?? steamId;
    await screen([{ steamId, name }], true);
    return screeningFor(steamId);
  });
  app.get<{ Params: { steamId: string } }>('/api/players/:steamId/combatlog', async (req) => {
    if (!/^7656119\d{10}$/.test(req.params.steamId)) throw new HttpError(400, 'That is not a valid SteamID64.');
    if (server.state !== 'online' || !rcon.connected) throw new HttpError(409, 'The server must be online.');
    return { text: await rcon.command(`combatlog ${req.params.steamId}`, 10_000) };
  });
  app.get('/api/security/flagged', async () =>
    allScreenings()
      .filter((r) => r.flags.length > 0)
      .sort((a, b) => (b.antihack.last ?? b.steam?.checkedAt ?? 0) - (a.antihack.last ?? a.steam?.checkedAt ?? 0)),
  );

  // ----- RustDeck self-update (owner) -----
  app.get('/api/update', async () => updateState());
  app.post('/api/update/check', async () => checkForUpdate());
  app.post('/api/update/install', async (_req, reply) => {
    await installUpdate();
    return reply.code(202).send({ ok: true });
  });

  // ----- advanced config editor (server.cfg custom section + live convars) -----
  app.get('/api/config/convars', async () => listConvars());
  app.put('/api/config/convars', async (req) => {
    const b = (req.body ?? {}) as { name?: unknown; value?: unknown };
    return setConvar(b.name, b.value);
  });
  app.delete<{ Params: { name: string } }>('/api/config/convars/:name', async (req) => resetConvar(req.params.name));
  app.get('/api/config/raw', async () => rawConfig());
  app.put('/api/config/raw', async (req) => saveRawConfig((req.body as { text?: unknown })?.text));

  // ----- chat: search, mutes, filter settings -----
  app.get<{ Querystring: { q?: string; steamId?: string; channel?: string; before?: string; limit?: string } }>('/api/chat', async (req) => {
    const q = req.query;
    const steamId = q.steamId && /^7656119\d{10}$/.test(q.steamId) ? q.steamId : undefined;
    return searchChat({
      text: q.q?.slice(0, 100) || undefined,
      steamId,
      channel: q.channel === 'Global' || q.channel === 'Team' ? q.channel : undefined,
      before: Number(q.before) || undefined,
      limit: Number(q.limit) || 200,
    });
  });
  app.get('/api/chat/mutes', async () => listMutes());
  app.post('/api/chat/mute', async (req) => {
    const b = (req.body ?? {}) as { steamId?: unknown; minutes?: unknown; reason?: unknown };
    await mute(b.steamId, b.minutes, b.reason, req.user!.username);
    return { ok: true };
  });
  app.post('/api/chat/unmute', async (req) => {
    await unmute((req.body as { steamId?: unknown })?.steamId, req.user!.username);
    return { ok: true };
  });
  app.get('/api/chatmod', async () => chatModConfig());
  app.put('/api/chatmod', async (req) => updateChatModConfig(req.body));

  // ----- server listing sites -----
  app.get<{ Querystring: { refresh?: string } }>('/api/listing', async (req) => ({
    votes: voteLinks(),
    battlemetrics: await battleMetrics(req.query.refresh === '1').catch((err) => ({ error: errorMessage(err) })),
  }));
  app.get<SteamParams>('/api/listing/votes/:steamId', async (req) => voteStatus(req.params.steamId));

  // ----- F7 reports -----
  app.get<{ Querystring: { all?: string } }>('/api/reports', async (req) => reportsView(req.query.all === '1'));
  app.post<IdParams>('/api/reports/:id/close', async (req) => {
    closeReport(req.params.id, (req.body as { closed?: unknown })?.closed !== false, req.user!.username);
    return { ok: true };
  });

  // ----- map previews (RustMaps) -----
  app.get('/api/map', async () => currentMap());
  app.get<{ Querystring: { size?: string; seed?: string } }>('/api/map/lookup', async (req) => lookupMap(req.query.size, req.query.seed));
  app.post('/api/map/generate', async (req) => {
    const b = (req.body ?? {}) as { size?: unknown; seed?: unknown };
    return generateMap(b.size, b.seed);
  });
  app.post('/api/map/next', async (req) => {
    setNextMap((req.body ?? null) as { size?: unknown; seed?: unknown } | null);
    return { nextMap: getSettings().nextMap };
  });

  // ----- player profile -----
  type SteamParams = { Params: { steamId: string } };
  app.get<SteamParams>('/api/players/:steamId/profile', async (req) => ({ ...playerProfile(req.params.steamId), mute: muteFor(req.params.steamId) }));
  app.post<SteamParams>('/api/players/:steamId/notes', async (req) => {
    const b = (req.body ?? {}) as { kind?: unknown; text?: unknown };
    addStaffNote(req.params.steamId, b.kind, b.text, req.user!.username);
    return { ...playerProfile(req.params.steamId), mute: muteFor(req.params.steamId) };
  });
  app.delete<{ Params: { steamId: string; id: string } }>('/api/players/:steamId/notes/:id', async (req) => {
    removeStaffNote(req.params.steamId, req.params.id);
    return { ...playerProfile(req.params.steamId), mute: muteFor(req.params.steamId) };
  });

  // ----- Oxide/Carbon permissions (server must be online) -----
  type GroupParams = { Params: { name: string } };
  type PermBody = { perm?: unknown; granted?: unknown };
  app.get('/api/perms', async () => permsOverview());
  app.get<GroupParams>('/api/perms/groups/:name', async (req) => groupDetail(req.params.name));
  app.post('/api/perms/groups', async (req) => {
    const b = (req.body ?? {}) as { name?: unknown; title?: unknown };
    await createGroup(b.name, b.title);
    return { ok: true };
  });
  app.delete<GroupParams>('/api/perms/groups/:name', async (req) => {
    await deleteGroup(req.params.name);
    return { ok: true };
  });
  app.post<GroupParams>('/api/perms/groups/:name/perm', async (req) => {
    const b = (req.body ?? {}) as PermBody;
    await setGroupPermission(req.params.name, b.perm, b.granted === true);
    return groupDetail(req.params.name);
  });
  app.post<GroupParams>('/api/perms/groups/:name/members', async (req) => {
    const b = (req.body ?? {}) as { steamId?: unknown; member?: unknown };
    await setMembership(b.steamId, req.params.name, b.member === true);
    return groupDetail(req.params.name);
  });
  app.get<{ Params: { steamId: string } }>('/api/perms/users/:steamId', async (req) => userDetail(req.params.steamId));
  app.post<{ Params: { steamId: string } }>('/api/perms/users/:steamId/perm', async (req) => {
    const b = (req.body ?? {}) as PermBody;
    await setUserPermission(req.params.steamId, b.perm, b.granted === true);
    return userDetail(req.params.steamId);
  });

  // ----- players, bans, admins -----
  type PlayerBody = { steamId?: unknown; reason?: unknown; hours?: unknown; name?: unknown; role?: unknown };
  app.get('/api/players', async () => playerOverview());
  app.post('/api/players/kick', async (req) => {
    const b = (req.body ?? {}) as PlayerBody;
    await kick(b.steamId, b.reason, req.user!.username);
    return { ok: true };
  });
  app.post('/api/players/ban', async (req) => {
    const b = (req.body ?? {}) as PlayerBody;
    await ban(b.steamId, b.reason, b.hours, b.name, req.user!.username);
    return { ok: true };
  });
  app.post('/api/players/unban', async (req) => {
    await unban(((req.body ?? {}) as PlayerBody).steamId, req.user!.username);
    return { ok: true };
  });
  app.post('/api/players/role', async (req) => {
    const b = (req.body ?? {}) as PlayerBody;
    await setRole(b.steamId, b.role, b.name);
    return { ok: true };
  });

  app.post('/api/rcon', async (req) => {
    const raw = (req.body as { command?: unknown })?.command;
    const command = typeof raw === 'string' ? raw.trim() : '';
    if (!command || command.length > 500 || /[\r\n]/.test(command)) {
      throw new HttpError(400, 'Enter one command (up to 500 characters).');
    }
    if (server.state !== 'online' || !rcon.connected) {
      throw new HttpError(409, 'The server console is only available while the server is online.');
    }
    log('command', `> ${command}`);
    try {
      const reply = await rcon.command(command, 15_000);
      for (const line of reply.split(/\r?\n/)) if (line.trim()) log('command', line);
      return { reply };
    } catch (err) {
      log('command', `! ${errorMessage(err)}`);
      throw new HttpError(504, errorMessage(err));
    }
  });

  app.get('/api/stats', async () => liveStats());
  app.get<{ Querystring: { range?: string } }>('/api/history', async (req) => {
    const range = (['24h', '7d', '30d'].includes(String(req.query.range)) ? req.query.range : '24h') as Range;
    return { range, points: metricsFor(range), uniquePlayers: uniquePlayersPerDay(range === '30d' ? 30 : 7) };
  });
  app.get('/api/history/ops', async () => recentOps(200));
  app.get<{ Params: { steamId: string } }>('/api/players/:steamId/sessions', async (req) => {
    if (!/^7656119\d{10}$/.test(req.params.steamId)) throw new HttpError(400, 'That is not a valid SteamID64.');
    return sessionsFor(req.params.steamId);
  });

  // One WebSocket carries status changes, stats and log lines to the dashboard.
  app.get('/api/ws', { websocket: true }, (socket, req) => {
    const target = (() => {
      try {
        return targetWorker((req.query as { server?: string }).server);
      } catch {
        return null;
      }
    })();
    if (target) {
      proxyWebSocket(target, socket as unknown as Parameters<typeof proxyWebSocket>[1], req.user!);
      return;
    }
    sockets.add(socket);
    socket.send(
      JSON.stringify({ type: 'hello', status: getStatus(), logs: recentLogs(), stats: liveStats(), history: metricsFor('24h') }),
    );
    socket.on('close', () => sockets.delete(socket));
  });

  // The built dashboard (production). In development Vite serves it instead.
  if (fs.existsSync(distDir)) {
    await app.register(fastifyStatic, { root: distDir });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ message: 'Not found' });
      return reply.sendFile('index.html');
    });
  }

  return app;
}
