import { type ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import WebSocket from 'ws';
import type { SessionUser } from './access.js';
import { errorMessage, HttpError } from './errors.js';
import { log } from './logs.js';
import { configDir, paths } from './paths.js';
import { dashboardPort } from './runtime.js';
import { getSettings } from './settings.js';

/**
 * Several Rust servers in one RustDeck. The first server is the one this process runs (id "main").
 * Each extra server is a separate RustDeck process (a "worker") with its own data folder and its
 * own config folder (<config>/servers/<id>), listening on 127.0.0.1 only. This process is the hub:
 * it keeps the sign-in, team accounts, remote HTTPS and Let's Encrypt, and passes each request to
 * the server picked in the dashboard (the x-rustdeck-server header, or ?server= for WebSockets).
 * Workers only accept requests that carry the hub's secret, and trust the user the hub names.
 */
export const isWorker = Boolean(process.env.RUSTDECK_WORKER_SECRET);
export const workerId = process.env.RUSTDECK_WORKER_ID ?? 'main';
const SECRET_HEADER = 'x-rustdeck-worker';
const USER_HEADER = 'x-rustdeck-user';

export interface ServerEntry {
  id: string;
  name: string;
  home: string;
  /** The worker's local dashboard port (Rust's ban checks also go to it). Fixed for the server's life. */
  port: number;
  createdAt: number;
}

const registryFile = () => path.join(configDir, 'servers.json');
let registry: ServerEntry[] | null = null;
function entries(): ServerEntry[] {
  if (!registry) {
    try {
      registry = JSON.parse(fs.readFileSync(registryFile(), 'utf8')) as ServerEntry[];
    } catch {
      registry = [];
    }
  }
  return registry;
}
function saveRegistry(): void {
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(registryFile(), JSON.stringify(registry, null, 2));
}

// ---------- worker side ----------

/** Worker: who the hub says is making this request, or null if it isn't the hub. */
export function workerUser(headers: http.IncomingHttpHeaders): SessionUser | null {
  const secret = process.env.RUSTDECK_WORKER_SECRET!;
  const given = String(headers[SECRET_HEADER] ?? '');
  if (given.length !== secret.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(secret))) return null;
  try {
    const u = JSON.parse(String(headers[USER_HEADER] ?? '')) as SessionUser;
    return typeof u.username === 'string' && ['owner', 'admin', 'moderator'].includes(u.role) ? u : null;
  } catch {
    return null;
  }
}

// ---------- hub side: worker processes ----------

interface Worker {
  entry: ServerEntry;
  child: ChildProcess | null;
  secret: string;
  restarts: number[];
  stopping: boolean;
  /** Cached from polling, for the switcher and the port-clash check. */
  status: { state: string; players: number | null; maxPlayers: number | null; hostname: string | null; setupComplete: boolean } | null;
  ports: number[];
}
const workers = new Map<string, Worker>();

function startWorker(w: Worker): void {
  if (w.stopping) return;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(w.entry.port),
    RUSTDECK_HOME: w.entry.home,
    RUSTDECK_CONFIG_DIR: path.join(configDir, 'servers', w.entry.id),
    RUSTDECK_WORKER_SECRET: w.secret,
    RUSTDECK_WORKER_ID: w.entry.id,
  };
  // Same Node, same flags (e.g. --import tsx in development), same entry script.
  const child = spawn(process.execPath, [...process.execArgv, process.argv[1]], { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  w.child = child;
  let errText = '';
  child.stderr?.on('data', (d: Buffer) => (errText = (errText + d.toString()).slice(-2000)));
  child.on('exit', (code) => {
    if (w.child === child) w.child = null;
    if (w.stopping) return;
    const now = Date.now();
    w.restarts = [...w.restarts.filter((t) => now - t < 10 * 60_000), now];
    if (w.restarts.length > 5) {
      log('rustdeck', `Server "${w.entry.name}" keeps stopping (exit ${code}). Not restarting it. ${errText.split('\n').filter(Boolean).slice(-2).join(' ')}`);
      return;
    }
    log('rustdeck', `Server "${w.entry.name}" (worker) stopped with code ${code}; restarting it.`);
    setTimeout(() => startWorker(w), 3000).unref();
  });
}

/** Hub: starts a worker for every registered extra server. */
export function startWorkers(): void {
  if (isWorker) return;
  for (const e of entries()) {
    if (workers.has(e.id)) continue;
    const w: Worker = { entry: e, child: null, secret: crypto.randomBytes(32).toString('base64url'), restarts: [], stopping: false, status: null, ports: [] };
    workers.set(e.id, w);
    startWorker(w);
  }
  setInterval(() => void pollWorkers(), 10_000).unref();
  void pollWorkers();
}

export function stopWorkers(): void {
  for (const w of workers.values()) {
    w.stopping = true;
    w.child?.kill('SIGTERM');
  }
}

/** A request from the hub to a worker, as `user`. */
function workerRequest(w: Worker, method: string, url: string, user: SessionUser, body?: unknown): Promise<{ status: number; data: unknown }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: w.entry.port,
        path: url,
        method,
        headers: {
          host: `127.0.0.1:${w.entry.port}`,
          [SECRET_HEADER]: w.secret,
          [USER_HEADER]: JSON.stringify(user),
          ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
        },
        timeout: 15_000,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (text += c));
        res.on('end', () => {
          let data: unknown = text;
          try {
            data = JSON.parse(text);
          } catch {
            // not JSON
          }
          resolve({ status: res.statusCode ?? 0, data });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('The server did not answer in time.')));
    req.on('error', reject);
    req.end(payload);
  });
}

const SYSTEM: SessionUser = { username: 'RustDeck', role: 'owner' };

async function pollWorkers(): Promise<void> {
  for (const w of workers.values()) {
    try {
      const [st, set, stats] = await Promise.all([
        workerRequest(w, 'GET', '/api/status', SYSTEM),
        workerRequest(w, 'GET', '/api/settings', SYSTEM),
        workerRequest(w, 'GET', '/api/stats', SYSTEM),
      ]);
      const s = st.data as { setupComplete?: boolean; server?: { state?: string } };
      const settings = set.data as { hostname?: string; port?: number; queryPort?: number; rconPort?: number; appPort?: number };
      const sample = (stats.data as { sample?: { players?: number; maxPlayers?: number } | null }).sample;
      w.status = {
        state: s.server?.state ?? 'unknown',
        players: sample?.players ?? null,
        maxPlayers: sample?.maxPlayers ?? null,
        hostname: settings.hostname ?? null,
        setupComplete: s.setupComplete ?? false,
      };
      w.ports = [settings.port, settings.queryPort, settings.rconPort, settings.appPort].filter((p): p is number => typeof p === 'number').concat(w.entry.port);
    } catch {
      w.status = { state: w.child ? 'starting' : 'unreachable', players: null, maxPlayers: null, hostname: null, setupComplete: false };
    }
  }
}

// ---------- hub side: API ----------

export function listServers(mainState: { state: string; players: number | null; maxPlayers: number | null }) {
  const s = getSettings();
  return [
    { id: 'main', name: s.hostname, home: null as string | null, ...mainState, setupComplete: s.setupComplete },
    ...entries().map((e) => {
      const st = workers.get(e.id)?.status;
      return {
        id: e.id,
        name: st?.hostname ?? e.name,
        home: e.home,
        state: st?.state ?? 'starting',
        players: st?.players ?? null,
        maxPlayers: st?.maxPlayers ?? null,
        setupComplete: st?.setupComplete ?? false,
      };
    }),
  ];
}

async function freePort(start: number, taken: Set<number>): Promise<number> {
  for (let p = start; p < start + 500; p++) {
    if (taken.has(p)) continue;
    const ok = await new Promise<boolean>((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.listen(p, '127.0.0.1', () => srv.close(() => resolve(true)));
    });
    if (ok) return p;
  }
  throw new HttpError(500, 'No free local port for the new server.');
}

/** Ports every server uses (game, query, RCON, app, dashboard), for clash checks. */
function portsInUse(exceptId: string): Map<number, string> {
  const out = new Map<number, string>();
  if (exceptId !== 'main') {
    const s = getSettings();
    for (const p of [s.port, s.queryPort, s.rconPort, s.appPort, dashboardPort]) out.set(p, s.hostname);
  }
  for (const w of workers.values()) if (w.entry.id !== exceptId) for (const p of w.ports) out.set(p, w.status?.hostname ?? w.entry.name);
  return out;
}

/** Throws 409 if a settings change would give a server another server's port. */
export function checkPortClash(serverId: string, body: Record<string, unknown>): void {
  const used = portsInUse(serverId);
  for (const k of ['port', 'queryPort', 'rconPort', 'appPort']) {
    const p = Number(body[k]);
    if (Number.isInteger(p) && used.has(p)) throw new HttpError(409, `Port ${p} is already used by "${used.get(p)}". Each server needs its own ports.`);
  }
}

export async function createServer(nameIn: unknown, homeIn: unknown, prepareHome: (h: unknown) => string, user: SessionUser): Promise<ServerEntry> {
  if (isWorker) throw new HttpError(400, 'Add servers from the main RustDeck.');
  const name = String(nameIn ?? '').trim().slice(0, 64);
  if (!name) throw new HttpError(400, 'Give the server a name.');
  const home = prepareHome(homeIn);
  const taken = [paths.home, ...entries().map((e) => e.home)].map((h) => path.resolve(h));
  if (taken.some((h) => home === h || home.startsWith(h + path.sep) || h.startsWith(home + path.sep))) {
    throw new HttpError(409, 'Another server already uses that folder (or one inside it). Pick a separate folder.');
  }
  const used = portsInUse('');
  const port = await freePort(dashboardPort + 100 + entries().length, new Set([...used.keys(), ...entries().map((e) => e.port)]));
  const entry: ServerEntry = { id: crypto.randomBytes(4).toString('hex'), name, home, port, createdAt: Date.now() };
  entries().push(entry);
  saveRegistry();
  const w: Worker = { entry, child: null, secret: crypto.randomBytes(32).toString('base64url'), restarts: [], stopping: false, status: null, ports: [] };
  workers.set(entry.id, w);
  startWorker(w);

  // Give it its own game ports, name and identity so it doesn't clash with the others.
  const n = entries().length;
  const settings = { hostname: name, identity: `server${n + 1}`, port: 28015 + 10 * n, rconPort: 28016 + 10 * n, queryPort: 28017 + 10 * n, appPort: 28082 + 10 * n };
  for (let i = 0; i < 60; i++) {
    try {
      const r = await workerRequest(w, 'PUT', '/api/settings', user, settings);
      if (r.status < 300) break;
      throw new Error(JSON.stringify(r.data));
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  await pollWorkers();
  log('rustdeck', `${user.username} added the server "${name}" (data folder ${home}).`);
  return entry;
}

export async function removeServer(id: string, user: SessionUser): Promise<void> {
  const w = workers.get(id);
  if (!w) throw new HttpError(404, 'That server no longer exists.');
  if (w.status && !['stopped', 'crashed', 'unreachable'].includes(w.status.state)) throw new HttpError(409, 'Stop that Rust server first.');
  w.stopping = true;
  w.child?.kill('SIGTERM');
  workers.delete(id);
  registry = entries().filter((e) => e.id !== id);
  saveRegistry();
  log('rustdeck', `${user.username} removed the server "${w.entry.name}" from RustDeck. Its files are still in ${w.entry.home}.`);
}

// ---------- hub side: passing requests on ----------

/** The worker a request is for, or null for this process. */
export function targetWorker(serverId: string | undefined): Worker | null {
  if (isWorker || !serverId || serverId === 'main') return null;
  const w = workers.get(serverId);
  if (!w) throw new HttpError(404, 'That server no longer exists. Pick another one.');
  return w;
}

/** Streams an HTTP request to the worker and its answer back. `body` is set when the hub already read it. */
export function proxyHttp(w: Worker, req: http.IncomingMessage, res: http.ServerResponse, user: SessionUser, body?: Buffer): void {
  const headers: http.OutgoingHttpHeaders = { ...req.headers };
  delete headers.origin;
  delete headers.cookie;
  delete headers['x-rustdeck-server'];
  headers.host = `127.0.0.1:${w.entry.port}`;
  headers[SECRET_HEADER] = w.secret;
  headers[USER_HEADER] = JSON.stringify(user);
  if (body) headers['content-length'] = String(body.length);
  const upstream = http.request({ host: '127.0.0.1', port: w.entry.port, path: req.url, method: req.method, headers }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res);
  });
  upstream.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: `That server isn't answering yet (${errorMessage(err)}). It may still be starting.` }));
    } else res.destroy();
  });
  if (body) upstream.end(body);
  else req.pipe(upstream);
}

/** Relays the dashboard's live WebSocket to the worker's. */
export function proxyWebSocket(w: Worker, socket: { send(d: string): void; close(): void; on(ev: string, fn: (...a: unknown[]) => void): void }, user: SessionUser): void {
  const up = new WebSocket(`ws://127.0.0.1:${w.entry.port}/api/ws`, {
    headers: { host: `127.0.0.1:${w.entry.port}`, [SECRET_HEADER]: w.secret, [USER_HEADER]: JSON.stringify(user) },
  });
  up.on('message', (d) => socket.send(String(d)));
  up.on('close', () => socket.close());
  up.on('error', () => socket.close());
  socket.on('close', () => up.close());
}
