import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import path from 'node:path';
import { errorMessage, HttpError } from './errors.js';
import { log } from './logs.js';
import { paths } from './paths.js';
import { rcon } from './rconClient.js';
import { dashboardPort } from './runtime.js';

/**
 * Shared ban lists through Rust's official "centralized banning". The Rust server is pointed at
 * http://127.0.0.1:<dashboard>/rust-bans/ and asks it about every joining player. RustDeck answers
 * from all enabled sources:
 *  - rustdeck: another RustDeck's ban feed (private link, certificate fingerprint pinned)
 *  - url:      any JSON ban list URL (re-downloaded every 15 minutes)
 *  - file:     an imported bans.cfg / CSV / JSON file
 *  - endpoint: a Rust-format ban-check URL (e.g. Server Armour), asked per player with caching
 * The server's own bans.cfg still works as normal next to all this.
 */
export type SourceType = 'rustdeck' | 'url' | 'file' | 'endpoint';

export interface Source {
  id: string;
  name: string;
  type: SourceType;
  enabled: boolean;
  url: string | null;
  token: string | null;
  fingerprint: string | null;
  addedAt: number;
  lastSync: number | null;
  lastError: string | null;
  count: number;
}

interface BanEntry {
  steamId: string;
  reason: string;
  /** ms timestamp, or null for permanent. */
  expiry: number | null;
}

interface Store {
  sources: Source[];
  shareToken: string | null;
  kickOnline: boolean;
}

const STEAM_ID = /^7656119\d{10}$/;
const MAX_ENTRIES = 200_000;
const MAX_BYTES = 20 * 1024 * 1024;
const SYNC_MS = 15 * 60_000;
const storeFile = () => path.join(paths.home, 'banlists.json');
const cacheFile = (id: string) => path.join(paths.home, 'banlist-cache', `${id}.json`);

let store: Store = { sources: [], shareToken: null, kickOnline: true };
let loadedFor = '';
/** steamId -> ban, from every enabled synced/imported source. */
let merged = new Map<string, BanEntry & { source: string }>();
/** Results of asking endpoint sources, cached briefly. */
const endpointCache = new Map<string, { at: number; hit: (BanEntry & { source: string }) | null }>();

function ensureLoaded(): void {
  if (loadedFor === paths.home) return;
  loadedFor = paths.home;
  try {
    store = { sources: [], shareToken: null, kickOnline: true, ...JSON.parse(fs.readFileSync(storeFile(), 'utf8')) };
  } catch {
    store = { sources: [], shareToken: null, kickOnline: true };
  }
  rebuild();
}

function save(): void {
  fs.mkdirSync(paths.home, { recursive: true });
  fs.writeFileSync(storeFile(), JSON.stringify(store, null, 2), { mode: 0o600 });
}

function readCache(id: string): BanEntry[] {
  try {
    return JSON.parse(fs.readFileSync(cacheFile(id), 'utf8')) as BanEntry[];
  } catch {
    return [];
  }
}

function rebuild(): void {
  const next = new Map<string, BanEntry & { source: string }>();
  for (const s of store.sources) {
    if (!s.enabled || s.type === 'endpoint') continue;
    for (const b of readCache(s.id)) if (!next.has(b.steamId)) next.set(b.steamId, { ...b, source: s.name });
  }
  merged = next;
  endpointCache.clear();
}

/** A ban from any synced/imported source (no network), or null. Expired bans don't count. */
export function lookupBan(steamId: string): (BanEntry & { source: string }) | null {
  ensureLoaded();
  const hit = merged.get(steamId) ?? endpointCache.get(steamId)?.hit ?? null;
  return hit && (hit.expiry === null || hit.expiry > Date.now()) ? hit : null;
}

// ---------- parsing ----------

function toExpiry(v: unknown): number | null {
  if (v === null || v === undefined || v === '' || v === 0 || v === -1) return null;
  if (typeof v === 'number') return v <= 0 ? null : v < 1e12 ? v * 1000 : v; // seconds or ms
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? null : t;
}

function clean(s: unknown): string {
  return String(s ?? '').replace(/[\r\n\t"]/g, ' ').trim().slice(0, 200);
}

/** Accepts bans.cfg, CSV, or JSON (arrays, {bans:[]}, RustDeck feeds, Rust ban-endpoint objects). */
export function parseBans(text: string, format: 'cfg' | 'csv' | 'json' | 'auto' = 'auto'): BanEntry[] {
  if (text.length > MAX_BYTES) throw new HttpError(413, 'That file is over 20 MB.');
  const trimmed = text.trim().replace(/^﻿/, '');
  const fmt = format !== 'auto' ? format : /^[[{]/.test(trimmed) ? 'json' : /^\s*banid\s/m.test(trimmed) ? 'cfg' : 'csv';
  const out = new Map<string, BanEntry>();
  const add = (id: unknown, reason: unknown, expiry: unknown) => {
    const steamId = String(id ?? '').trim();
    if (STEAM_ID.test(steamId) && out.size < MAX_ENTRIES) out.set(steamId, { steamId, reason: clean(reason), expiry: toExpiry(expiry) });
  };

  if (fmt === 'json') {
    let data: unknown;
    try {
      data = JSON.parse(trimmed);
    } catch (err) {
      throw new HttpError(400, `That isn't valid JSON: ${(err as Error).message}`);
    }
    const list = Array.isArray(data) ? data : ((data as { bans?: unknown[] })?.bans ?? [data]);
    for (const item of list as Record<string, unknown>[]) {
      if (typeof item === 'string' || typeof item === 'number') {
        add(item, '', null);
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      add(
        item.steamId ?? item.steamid ?? item.SteamID ?? item.steam_id ?? item.id,
        item.reason ?? item.Reason ?? item.notes ?? item.note,
        item.expiry ?? item.expiryDate ?? item.expires ?? item.expiresAt,
      );
    }
  } else if (fmt === 'cfg') {
    for (const line of trimmed.split(/\r?\n/)) {
      const m = /^banid\s+(\d{17})\s+"([^"]*)"(?:\s+"([^"]*)")?(?:\s+(-?\d+))?/.exec(line.trim());
      if (m) add(m[1], m[3] ?? '', m[4] ? Number(m[4]) : null);
    }
  } else {
    for (const line of trimmed.split(/\r?\n/)) {
      const cells = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ''));
      const id = cells.find((c) => STEAM_ID.test(c));
      if (!id) continue;
      const reason = cells.filter((c) => c !== id && !/^-?\d+$/.test(c)).sort((a, b) => b.length - a.length)[0];
      add(id, reason, null);
    }
  }
  return [...out.values()];
}

// ---------- fetching ----------

/**
 * Opens a fresh TLS connection and checks the server's certificate fingerprint before any
 * request (with the share token in it) is sent. A self-signed certificate is accepted only if
 * it is exactly the one named in the share link.
 */
function pinnedSocket(target: URL, fingerprint: string): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const host = target.hostname.replace(/^\[|\]$/g, '');
    const socket = tls.connect({
      host,
      port: Number(target.port || 443),
      servername: net.isIP(host) ? undefined : host,
      rejectUnauthorized: false,
    });
    socket.setTimeout(15_000, () => socket.destroy(new Error('Timed out connecting to the other server.')));
    socket.once('error', reject);
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate();
      if (!cert?.fingerprint256 || cert.fingerprint256.toUpperCase() !== fingerprint.toUpperCase()) {
        socket.destroy();
        reject(new Error('The other server’s certificate does not match the share link. Ask for a fresh link.'));
        return;
      }
      socket.setTimeout(0);
      resolve(socket);
    });
  });
}

/** GET over HTTPS on a connection whose certificate was already checked. */
async function getPinned(url: string, fingerprint: string): Promise<string> {
  const socket = await pinnedSocket(new URL(url), fingerprint);
  return new Promise((resolve, reject) => {
    const req = https.get(url, { createConnection: () => socket, timeout: 15_000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(res.statusCode === 403 ? 'The share link token was rejected (it may have been reset).' : `HTTP ${res.statusCode}`));
      }
      let size = 0;
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BYTES) {
          res.destroy();
          reject(new Error('The ban list is too big (over 20 MB).'));
        } else chunks.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('timeout', () => req.destroy(new Error('Timed out.')));
    req.on('error', reject);
  });
}

async function download(s: Source): Promise<BanEntry[]> {
  if (s.type === 'rustdeck') {
    const url = `${s.url}${s.url!.includes('?') ? '&' : '?'}token=${encodeURIComponent(s.token ?? '')}`;
    const text = s.fingerprint ? await getPinned(url, s.fingerprint) : await (await fetch(url, { signal: AbortSignal.timeout(15_000) })).text();
    return parseBans(text, 'json');
  }
  const res = await fetch(s.url!, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error('The ban list is too big (over 20 MB).');
  return parseBans(await res.text());
}

export async function syncSource(id: string): Promise<Source> {
  ensureLoaded();
  const s = store.sources.find((x) => x.id === id);
  if (!s) throw new HttpError(404, 'That ban list no longer exists.');
  if (s.type !== 'rustdeck' && s.type !== 'url') return s;
  try {
    const bans = await download(s);
    fs.mkdirSync(path.dirname(cacheFile(s.id)), { recursive: true });
    fs.writeFileSync(cacheFile(s.id), JSON.stringify(bans));
    s.count = bans.length;
    s.lastError = null;
  } catch (err) {
    s.lastError = errorMessage(err);
    log('rustdeck', `Ban list "${s.name}" could not be updated: ${s.lastError}`);
  }
  s.lastSync = Date.now();
  save();
  rebuild();
  return s;
}

/** Kicks players who are online right now but appear on a ban list (Rust only checks on join). */
async function enforceOnline(onlineIds: string[]): Promise<void> {
  if (!store.kickOnline || !rcon.connected) return;
  for (const id of onlineIds) {
    const hit = lookupBan(id);
    if (hit) {
      log('rustdeck', `Kicking ${id}: on ban list "${hit.source}".`);
      await rcon.command(`kick ${id} "Banned (${clean(hit.source).slice(0, 40)})"`, 5000).catch(() => {});
    }
  }
}

let getOnline: () => string[] = () => [];
export function setOnlineProvider(fn: () => string[]): void {
  getOnline = fn;
}

setInterval(() => {
  ensureLoaded();
  const due = store.sources.filter((s) => s.enabled && (s.type === 'rustdeck' || s.type === 'url') && Date.now() - (s.lastSync ?? 0) > SYNC_MS);
  void (async () => {
    for (const s of due) await syncSource(s.id);
    if (due.length) await enforceOnline(getOnline());
  })();
}, 60_000).unref();

// ---------- the Rust ban-check endpoint ----------

/** Answers Rust's ban check: a Facepunch-format object if banned, or null (which means 404). */
export async function rustBanCheck(steamId: string) {
  if (!STEAM_ID.test(steamId)) return null;
  ensureLoaded();
  let hit = lookupBan(steamId);
  if (!hit) {
    const endpoints = store.sources.filter((s) => s.enabled && s.type === 'endpoint' && s.url);
    const cached = endpointCache.get(steamId);
    if (endpoints.length && (!cached || Date.now() - cached.at > 10 * 60_000)) {
      // Ask all endpoint sources at once. Rust waits on us, so keep it short.
      const answers = await Promise.all(
        endpoints.map(async (s) => {
          try {
            const res = await fetch(`${s.url}${s.url!.endsWith('/') || s.url!.endsWith('=') ? '' : '/'}${steamId}`, {
              signal: AbortSignal.timeout(2500),
            });
            if (!res.ok) {
              await res.body?.cancel().catch(() => {}); // an unread body can crash Node's fetch when the server hangs up
              return null;
            }
            const j = (await res.json()) as { steamId?: string; reason?: string; expiryDate?: number; isMute?: boolean };
            if (j.isMute || String(j.steamId) !== steamId) return null;
            return { steamId, reason: clean(j.reason), expiry: toExpiry(j.expiryDate), source: s.name };
          } catch {
            return null;
          }
        }),
      );
      endpointCache.set(steamId, { at: Date.now(), hit: answers.find((a) => a !== null) ?? null });
    }
    hit = lookupBan(steamId);
  }
  if (!hit) return null;
  return {
    steamId,
    reason: `${hit.reason || 'Banned'} (${hit.source})`.slice(0, 200),
    expiryDate: hit.expiry ? Math.floor(hit.expiry / 1000) : 0,
    isMute: false,
  };
}

/** Rust convars that point the server at RustDeck. Empty when no source is on. */
export function banEndpointConvars(): string[] {
  ensureLoaded();
  if (!store.sources.some((s) => s.enabled)) return [];
  return [
    '+server.bansServerEndpoint',
    `http://127.0.0.1:${dashboardPort}/rust-bans/`,
    // 0 = let players in if RustDeck can't answer, so a RustDeck problem never locks everyone out.
    '+server.bansServerFailureMode',
    '0',
    '+server.bansServerTimeout',
    '5',
  ];
}

/** Applies the endpoint to a running server right away (these convars don't need a restart). */
async function applyLive(): Promise<void> {
  if (!rcon.connected) return;
  const on = store.sources.some((s) => s.enabled);
  await rcon
    .command(`server.bansServerEndpoint "${on ? `http://127.0.0.1:${dashboardPort}/rust-bans/` : ''}"`, 5000)
    .then(() => (on ? rcon.command('server.bansServerFailureMode 0', 5000) : ''))
    .catch((err) => log('rustdeck', `Could not update the ban-check setting live: ${errorMessage(err)}`));
}
rcon.on('connected', () => void applyLive());

// ---------- managing sources ----------

export function listSources() {
  ensureLoaded();
  return {
    sources: store.sources.map((s) => ({ ...s, token: s.token ? '••••' : null })),
    kickOnline: store.kickOnline,
    totalBans: merged.size,
    sharing: store.shareToken !== null,
  };
}

/**
 * Parses a share link: https://host:port/api/banfeed?token=…#fp=AA:BB:…
 * (the fingerprint pins the self-signed certificate of the other RustDeck).
 */
function parseShareLink(link: string): { url: string; token: string; fingerprint: string | null } {
  let u: URL;
  try {
    u = new URL(link.trim());
  } catch {
    throw new HttpError(400, 'That is not a valid share link.');
  }
  const token = u.searchParams.get('token');
  if (!token || !u.pathname.endsWith('/api/banfeed')) throw new HttpError(400, 'That is not a RustDeck ban-list share link.');
  const fp = new URLSearchParams(u.hash.slice(1)).get('fp');
  u.searchParams.delete('token');
  u.hash = '';
  return { url: u.toString(), token, fingerprint: fp };
}

export async function addSource(input: { name?: unknown; type?: unknown; url?: unknown; text?: unknown; format?: unknown }): Promise<Source> {
  ensureLoaded();
  const type = input.type as SourceType;
  if (!['rustdeck', 'url', 'file', 'endpoint'].includes(type)) throw new HttpError(400, 'Unknown ban list type.');
  const name = clean(input.name).slice(0, 60) || 'Ban list';
  const s: Source = {
    id: crypto.randomUUID(),
    name,
    type,
    enabled: true,
    url: null,
    token: null,
    fingerprint: null,
    addedAt: Date.now(),
    lastSync: null,
    lastError: null,
    count: 0,
  };
  if (type === 'rustdeck') {
    Object.assign(s, parseShareLink(String(input.url ?? '')));
  } else if (type === 'url' || type === 'endpoint') {
    const url = String(input.url ?? '').trim();
    if (!/^https?:\/\//.test(url)) throw new HttpError(400, 'Enter a web address starting with https://');
    s.url = url;
  } else {
    const bans = parseBans(String(input.text ?? ''), (['cfg', 'csv', 'json'].includes(String(input.format)) ? input.format : 'auto') as 'auto');
    if (!bans.length) throw new HttpError(400, 'No SteamIDs were found in that file.');
    fs.mkdirSync(path.dirname(cacheFile(s.id)), { recursive: true });
    fs.writeFileSync(cacheFile(s.id), JSON.stringify(bans));
    s.count = bans.length;
    s.lastSync = Date.now();
  }
  store.sources.push(s);
  save();
  if (type === 'rustdeck' || type === 'url') await syncSource(s.id);
  else rebuild();
  await applyLive();
  await enforceOnline(getOnline());
  log('rustdeck', `Ban list "${name}" added${s.count ? ` (${s.count} bans)` : ''}.`);
  return s;
}

export async function updateSource(id: string, patch: { enabled?: unknown; name?: unknown }): Promise<void> {
  ensureLoaded();
  const s = store.sources.find((x) => x.id === id);
  if (!s) throw new HttpError(404, 'That ban list no longer exists.');
  if (typeof patch.enabled === 'boolean') s.enabled = patch.enabled;
  if (typeof patch.name === 'string' && patch.name.trim()) s.name = clean(patch.name).slice(0, 60);
  save();
  rebuild();
  await applyLive();
}

export async function removeSource(id: string): Promise<void> {
  ensureLoaded();
  const before = store.sources.length;
  store.sources = store.sources.filter((s) => s.id !== id);
  if (store.sources.length === before) throw new HttpError(404, 'That ban list no longer exists.');
  fs.rmSync(cacheFile(id), { force: true });
  save();
  rebuild();
  await applyLive();
}

export function setKickOnline(value: boolean): void {
  ensureLoaded();
  store.kickOnline = value;
  save();
}

// ---------- sharing our own bans ----------

/** Turns sharing on (new token) or off. Returns the token. Callers build the full link. */
export function setSharing(enabled: boolean): string | null {
  ensureLoaded();
  store.shareToken = enabled ? crypto.randomBytes(24).toString('base64url') : null;
  save();
  return store.shareToken;
}

export function shareToken(): string | null {
  ensureLoaded();
  return store.shareToken;
}

export function checkFeedToken(token: unknown): boolean {
  ensureLoaded();
  if (!store.shareToken || typeof token !== 'string') return false;
  const a = Buffer.from(token);
  const b = Buffer.from(store.shareToken);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
