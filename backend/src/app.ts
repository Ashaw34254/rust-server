import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import {
  accessState,
  clearedCookie,
  ensureCertificate,
  login,
  readCookie,
  SESSION_COOKIE,
  sessionCookie,
  setPassword,
  setRemote,
  signOutEverywhere,
  verifySession,
  type Tls,
} from './access.js';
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
import { backupPath, deleteBackup, listBackups, restoreBackup } from './backups.js';
import { backupOp, ops, restartOp, updateOp, wipeOp } from './ops.js';
import { createTask, deleteTask, listTasks, runTaskNow, updateTask } from './schedule.js';
import { activeFramework, applyFramework, frameworkInSync, frameworkJob, frameworkStatus, startServer } from './mods.js';
import { homeFromEnv, paths, setHome } from './paths.js';
import { ban, kick, playerOverview, setRole, unban } from './players.js';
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
for (const emitter of [server, jobs]) emitter.on('change', broadcastStatus);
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

/** Starts, restarts or stops the HTTPS listener to match the saved settings. */
export async function applyRemote(forceNewCert = false): Promise<void> {
  if (remote.app) {
    await remote.app.close().catch(() => {});
    remote.app = null;
  }
  remote.error = null;
  const a = accessState();
  if (!a.remoteEnabled || !a.passwordSet) return;
  try {
    const tls = await ensureCertificate(await certificateIps(), forceNewCert);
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

function isAuthorized(req: FastifyRequest, kind: Kind): boolean {
  if (!accessState().passwordSet) return kind === 'local';
  return verifySession(readCookie(req.headers.cookie, SESSION_COOKIE));
}

const OPEN_ROUTES = new Set(['/api/auth/state', '/api/auth/login']);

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
    if (!url.startsWith('/api/') || OPEN_ROUTES.has(url)) return;
    // Choosing the first password is allowed only from this machine.
    if (url === '/api/auth/password' && !accessState().passwordSet && kind === 'local') return;
    if (!isAuthorized(req, kind)) return reply.code(401).send({ message: 'Please sign in.' });
  });

  const secure = kind === 'remote';

  // ----- auth -----
  app.get('/api/auth/state', async (req) => ({
    ...accessState(),
    loggedIn: isAuthorized(req, kind),
    local: kind === 'local',
  }));

  app.post('/api/auth/login', async (req, reply) => {
    const token = login((req.body as { password?: unknown })?.password, req.ip);
    reply.header('set-cookie', sessionCookie(token, secure));
    return { ok: true };
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    reply.header('set-cookie', clearedCookie(secure));
    return { ok: true };
  });

  app.post('/api/auth/password', async (req, reply) => {
    const body = (req.body ?? {}) as { password?: unknown; currentPassword?: unknown };
    setPassword(body.password, body.currentPassword);
    // Changing the password signs out every session, so sign this one back in.
    reply.header('set-cookie', sessionCookie(login(body.password, req.ip), secure));
    log('rustdeck', 'The admin password was changed.');
    return { ok: true };
  });

  app.post('/api/auth/signout-all', async (_req, reply) => {
    signOutEverywhere();
    reply.header('set-cookie', clearedCookie(secure));
    return { ok: true };
  });

  // ----- remote access -----
  app.get('/api/access', async () => ({
    ...accessState(),
    listening: remote.app !== null,
    error: remote.error,
    fingerprint: remote.fingerprint,
    publicIp: await publicIp(),
  }));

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
  app.get('/api/system', async () => systemInfo(isServerInstalled()));
  app.get('/api/settings', async () => getSettings());

  app.put('/api/settings', async (req) => {
    const before = getSettings();
    const body = (req.body ?? {}) as Record<string, unknown>;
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

  app.post('/api/server/start', async () => ({ result: startServer() }));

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

  // ----- players, bans, admins -----
  type PlayerBody = { steamId?: unknown; reason?: unknown; hours?: unknown; name?: unknown; role?: unknown };
  app.get('/api/players', async () => playerOverview());
  app.post('/api/players/kick', async (req) => {
    const b = (req.body ?? {}) as PlayerBody;
    await kick(b.steamId, b.reason);
    return { ok: true };
  });
  app.post('/api/players/ban', async (req) => {
    const b = (req.body ?? {}) as PlayerBody;
    await ban(b.steamId, b.reason, b.hours, b.name);
    return { ok: true };
  });
  app.post('/api/players/unban', async (req) => {
    await unban(((req.body ?? {}) as PlayerBody).steamId);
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

  // One WebSocket carries status changes, stats and log lines to the dashboard.
  app.get('/api/ws', { websocket: true }, (socket) => {
    sockets.add(socket);
    socket.send(
      JSON.stringify({ type: 'hello', status: getStatus(), logs: recentLogs(), stats: liveStats(), history: stats.history }),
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
