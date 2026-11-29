import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { reportsAgainst } from './reports.js';
import path from 'node:path';
import { alert, plain } from './alerts.js';
import { errorMessage, HttpError } from './errors.js';
import { screeningFor } from './screening.js';
import { addNote, chatFor, deleteNote, notesFor, sessionsFor, warningCount } from './history.js';
import { log } from './logs.js';
import { paths } from './paths.js';
import { rcon } from './rconClient.js';
import { server } from './serverManager.js';
import { getSettings } from './settings.js';
import { stats, type Player } from './stats.js';

/**
 * Player history, bans and admin roles.
 * - History is built from the playerlist polls and saved to <home>/players.json.
 * - Bans and roles live in Rust's own cfg files (bans.cfg, users.cfg). While the server is
 *   online they change through RCON (then server.writecfg). While it is offline the files are
 *   edited directly, and Rust reads them on the next start.
 * - Rust bans have no expiry, so RustDeck keeps the end time for temporary bans and unbans
 *   when it passes.
 */
export interface PlayerRecord {
  steamId: string;
  name: string;
  /** Earlier names, newest first. */
  aliases: string[];
  firstSeen: number;
  lastSeen: number;
  playSeconds: number;
  sessions: number;
  tempBanUntil?: number;
}

export interface Ban {
  steamId: string;
  name: string;
  reason: string;
  /** Set for temporary bans that RustDeck will lift. */
  until: number | null;
}

export interface Role {
  steamId: string;
  name: string;
  role: 'owner' | 'moderator';
}

const STEAM_ID = /^7656119\d{10}$/;

/** 'change' when someone becomes (or stops being) a Rust owner/moderator. */
export const roleEvents = new EventEmitter();
const historyFile = () => path.join(paths.home, 'players.json');
const cfgDir = () => path.join(paths.identityDir(getSettings().identity), 'cfg');

let records = new Map<string, PlayerRecord>();
let loadedFor = '';
let dirty = false;

function ensureLoaded(): void {
  if (loadedFor === paths.home) return;
  loadedFor = paths.home;
  records = new Map();
  try {
    const list = JSON.parse(fs.readFileSync(historyFile(), 'utf8')) as PlayerRecord[];
    for (const r of list) records.set(r.steamId, r);
  } catch {
    // no history yet
  }
}

function save(): void {
  if (!dirty) return;
  dirty = false;
  const tmp = `${historyFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify([...records.values()]));
  fs.renameSync(tmp, historyFile());
}

/** Merges one playerlist poll into the history. */
function recordOnline(players: Player[]): void {
  ensureLoaded();
  const now = Date.now();
  for (const p of players) {
    if (!STEAM_ID.test(p.steamId)) continue;
    const r = records.get(p.steamId);
    if (!r) {
      records.set(p.steamId, { steamId: p.steamId, name: p.name, aliases: [], firstSeen: now, lastSeen: now, playSeconds: 0, sessions: 1 });
    } else {
      const gap = now - r.lastSeen;
      if (gap > 90_000) r.sessions++;
      else r.playSeconds += Math.round(gap / 1000);
      if (p.name && p.name !== r.name) {
        r.aliases = [r.name, ...r.aliases.filter((a) => a !== r.name && a !== p.name)].slice(0, 10);
        r.name = p.name;
      }
      r.lastSeen = now;
    }
  }
  if (players.length) dirty = true;
}

// ---------- cfg files ----------

/** Rust console arguments go inside double quotes, so strip quotes and control characters. */
function clean(text: unknown, max = 120): string {
  return String(text ?? '')
    .replace(/["\\\r\n\t]/g, '')
    .trim()
    .slice(0, max);
}

function checkId(id: unknown): string {
  if (typeof id !== 'string' || !STEAM_ID.test(id)) throw new HttpError(400, 'That is not a valid SteamID64 (17 digits starting with 7656119).');
  return id;
}

function readCfg(file: string): string[] {
  try {
    return fs.readFileSync(path.join(cfgDir(), file), 'utf8').split(/\r?\n/);
  } catch {
    return [];
  }
}

function writeCfg(file: string, lines: string[]): void {
  fs.mkdirSync(cfgDir(), { recursive: true });
  fs.writeFileSync(path.join(cfgDir(), file), lines.filter((l) => l.trim()).join('\n') + '\n');
}

const LINE = /^(banid|ownerid|moderatorid)\s+(\d+)\s+"([^"]*)"(?:\s+"([^"]*)")?/;

export function listBans(): Ban[] {
  ensureLoaded();
  return readCfg('bans.cfg')
    .map((l) => LINE.exec(l.trim()))
    .filter((m): m is RegExpExecArray => m !== null && m[1] === 'banid')
    .map((m) => ({ steamId: m[2], name: m[3], reason: m[4] ?? '', until: records.get(m[2])?.tempBanUntil ?? null }));
}

export function listRoles(): Role[] {
  return readCfg('users.cfg')
    .map((l) => LINE.exec(l.trim()))
    .filter((m): m is RegExpExecArray => m !== null && (m[1] === 'ownerid' || m[1] === 'moderatorid'))
    .map((m) => ({ steamId: m[2], name: m[3], role: m[1] === 'ownerid' ? 'owner' : 'moderator' }));
}

const online = () => server.state === 'online' && rcon.connected;

async function runCommand(command: string): Promise<string> {
  log('command', `> ${command}`);
  const reply = await rcon.command(command, 10_000);
  for (const line of reply.split(/\r?\n/)) if (line.trim()) log('command', line);
  return reply;
}

function nameFor(steamId: string, given?: unknown): string {
  ensureLoaded();
  return clean(given) || stats.players.find((p) => p.steamId === steamId)?.name || records.get(steamId)?.name || steamId;
}

// ---------- actions ----------

export async function kick(steamIdIn: unknown, reasonIn: unknown, by = 'RustDeck'): Promise<void> {
  const steamId = checkId(steamIdIn);
  if (!online()) throw new HttpError(409, 'The server must be online to kick someone.');
  const reason = clean(reasonIn) || 'Kicked by an admin';
  await runCommand(`kick ${steamId} "${reason}"`);
  addNote(steamId, by, 'kick', reason);
}

// ---------- staff notes + the full profile ----------

export function addStaffNote(steamIdIn: unknown, kindIn: unknown, textIn: unknown, by: string) {
  const steamId = checkId(steamIdIn);
  if (kindIn !== 'note' && kindIn !== 'warning') throw new HttpError(400, 'Kind must be note or warning.');
  const text = String(textIn ?? '').trim();
  if (!text) throw new HttpError(400, 'Write something first.');
  if (text.length > 1000) throw new HttpError(400, 'Keep it under 1000 characters.');
  addNote(steamId, by, kindIn, text);
  if (kindIn === 'warning') log('rustdeck', `${by} warned ${nameFor(steamId)} (${steamId}): ${text}`);
}

export function removeStaffNote(steamIdIn: unknown, id: unknown): void {
  const steamId = checkId(steamIdIn);
  if (!deleteNote(steamId, Number(id))) throw new HttpError(404, 'That note no longer exists (kick/ban records can’t be deleted).');
}

/** Everything RustDeck knows about one player. */
export function playerProfile(steamIdIn: unknown) {
  const steamId = checkId(steamIdIn);
  ensureLoaded();
  const r = records.get(steamId);
  const live = stats.players.find((p) => p.steamId === steamId);
  const s = screeningFor(steamId);
  const banLine = listBans().find((b) => b.steamId === steamId);
  const role = listRoles().find((x) => x.steamId === steamId)?.role ?? null;
  if (!r && !live && !s && !banLine) throw new HttpError(404, 'RustDeck has never seen that player.');
  return {
    steamId,
    name: live?.name ?? r?.name ?? s?.name ?? banLine?.name ?? steamId,
    aliases: r?.aliases ?? [],
    firstSeen: r?.firstSeen ?? null,
    lastSeen: live ? Date.now() : (r?.lastSeen || null),
    playSeconds: r?.playSeconds ?? 0,
    visits: r?.sessions ?? 0,
    online: live ? { ping: live.ping, connectedSeconds: live.connectedSeconds } : null,
    role,
    ban: banLine ? { reason: banLine.reason, until: banLine.until } : null,
    flags: s?.flags ?? [],
    steam: s?.steam ?? null,
    steamError: s?.steamError ?? null,
    antihack: s?.antihack ?? { count: 0, last: null, recent: [] },
    sessions: sessionsFor(steamId, 50),
    chat: chatFor(steamId, 200),
    notes: notesFor(steamId),
    warnings: warningCount(steamId),
    reports: reportsAgainst(steamId),
  };
}

export async function ban(steamIdIn: unknown, reasonIn: unknown, hoursIn: unknown, nameIn?: unknown, by = 'RustDeck'): Promise<void> {
  const steamId = checkId(steamIdIn);
  const reason = clean(reasonIn) || 'Banned by an admin';
  const name = nameFor(steamId, nameIn);
  const hours = Number(hoursIn ?? 0);
  if (!Number.isFinite(hours) || hours < 0 || hours > 24 * 365) throw new HttpError(400, 'Ban length must be between 0 (permanent) and 8760 hours.');

  if (online()) {
    await runCommand(`banid ${steamId} "${name}" "${reason}"`);
    // banid doesn't always remove someone who is connected right now.
    if (stats.players.some((p) => p.steamId === steamId)) await runCommand(`kick ${steamId} "${reason}"`).catch(() => {});
    await runCommand('server.writecfg');
  } else {
    const lines = readCfg('bans.cfg').filter((l) => !l.trim().startsWith(`banid ${steamId} `));
    writeCfg('bans.cfg', [...lines, `banid ${steamId} "${name}" "${reason}"`]);
  }

  ensureLoaded();
  const r = records.get(steamId);
  const until = hours > 0 ? Date.now() + hours * 3_600_000 : undefined;
  if (r) r.tempBanUntil = until;
  else if (until) records.set(steamId, { steamId, name, aliases: [], firstSeen: Date.now(), lastSeen: 0, playSeconds: 0, sessions: 0, tempBanUntil: until });
  dirty = true;
  save();
  log('rustdeck', `Banned ${name} (${steamId}) ${hours > 0 ? `for ${hours} hour${hours === 1 ? '' : 's'}` : 'permanently'}: ${reason}`);
  addNote(steamId, by, 'ban', `${hours > 0 ? `${hours} hours` : 'Permanent'}: ${reason}`);
  alert('bans', {
    title: `Banned: ${plain(name)}`,
    description: plain(reason),
    tone: 'bad',
    fields: [
      { name: 'SteamID', value: steamId, inline: true },
      { name: 'Length', value: hours > 0 ? `${hours} hours` : 'Permanent', inline: true },
    ],
  });
}

export async function unban(steamIdIn: unknown, by = 'RustDeck'): Promise<void> {
  const steamId = checkId(steamIdIn);
  if (online()) {
    await runCommand(`unban ${steamId}`);
    await runCommand('server.writecfg');
  } else {
    writeCfg('bans.cfg', readCfg('bans.cfg').filter((l) => !l.trim().startsWith(`banid ${steamId} `)));
  }
  ensureLoaded();
  const r = records.get(steamId);
  if (r?.tempBanUntil) {
    delete r.tempBanUntil;
    dirty = true;
    save();
  }
  log('rustdeck', `Unbanned ${nameFor(steamId)} (${steamId}).`);
  addNote(steamId, by, 'unban', by === 'RustDeck' ? 'Temporary ban ended' : 'Unbanned');
  alert('bans', { title: `Unbanned: ${plain(nameFor(steamId))}`, description: steamId, tone: 'info' });
}

export async function setRole(steamIdIn: unknown, roleIn: unknown, nameIn?: unknown): Promise<void> {
  const steamId = checkId(steamIdIn);
  if (roleIn !== 'owner' && roleIn !== 'moderator' && roleIn !== 'none') throw new HttpError(400, 'Role must be owner, moderator or none.');
  const name = nameFor(steamId, nameIn);
  if (online()) {
    await runCommand(`removeowner ${steamId}`).catch(() => {});
    await runCommand(`removemoderator ${steamId}`).catch(() => {});
    if (roleIn === 'owner') await runCommand(`ownerid ${steamId} "${name}" "Added by RustDeck"`);
    if (roleIn === 'moderator') await runCommand(`moderatorid ${steamId} "${name}" "Added by RustDeck"`);
    await runCommand('server.writecfg');
  } else {
    const lines = readCfg('users.cfg').filter((l) => !/^(ownerid|moderatorid)\s/.test(l.trim()) || !l.trim().includes(` ${steamId} `));
    if (roleIn === 'owner') lines.push(`ownerid ${steamId} "${name}" "Added by RustDeck"`);
    if (roleIn === 'moderator') lines.push(`moderatorid ${steamId} "${name}" "Added by RustDeck"`);
    writeCfg('users.cfg', lines);
  }
  roleEvents.emit('change');
  log(
    'rustdeck',
    roleIn === 'none'
      ? `Removed admin rights from ${name}.`
      : `${name} is now ${roleIn === 'owner' ? 'an owner (full admin)' : 'a moderator'}. They need to reconnect for it to apply.`,
  );
}

export function playerOverview() {
  ensureLoaded();
  const roles = listRoles();
  const bans = listBans();
  const roleOf = new Map(roles.map((r) => [r.steamId, r.role]));
  const banned = new Set(bans.map((b) => b.steamId));
  const check = (id: string) => {
    const s = screeningFor(id);
    return {
      flags: s?.flags ?? [],
      steam: s?.steam
        ? { gameBans: s.steam.gameBans, vacBanned: s.steam.vacBanned, rustHours: s.steam.rustHours, accountCreated: s.steam.accountCreated, visibility: s.steam.visibility, checkedAt: s.steam.checkedAt }
        : null,
    };
  };
  const online = stats.players.map((p) => ({
    ...p,
    role: roleOf.get(p.steamId) ?? null,
    firstSeen: records.get(p.steamId)?.firstSeen ?? null,
    sessions: records.get(p.steamId)?.sessions ?? 1,
    ...check(p.steamId),
  }));
  const history = [...records.values()]
    .filter((r) => r.lastSeen > 0)
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .slice(0, 1000)
    .map((r) => ({ ...r, role: roleOf.get(r.steamId) ?? null, banned: banned.has(r.steamId), ...check(r.steamId) }));
  return { online, history, bans, roles, serverOnline: server.state === 'online' };
}

// ---------- background: history + temp-ban expiry ----------

stats.on('players', (players: Player[]) => recordOnline(players));
setInterval(() => {
  try {
    save();
  } catch (err) {
    log('rustdeck', `Could not save player history: ${errorMessage(err)}`);
  }
}, 30_000).unref();

setInterval(() => {
  ensureLoaded();
  const now = Date.now();
  for (const r of records.values()) {
    if (r.tempBanUntil && r.tempBanUntil <= now) {
      unban(r.steamId)
        .then(() => log('rustdeck', `Temporary ban for ${r.name} has ended.`))
        .catch((err) => log('rustdeck', `Could not lift the ban for ${r.name}: ${errorMessage(err)}`));
    }
  }
}, 60_000).unref();

export function flushPlayers(): void {
  save();
}
