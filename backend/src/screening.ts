import fs from 'node:fs';
import path from 'node:path';
import { alert, plain } from './alerts.js';
import { lookupBan } from './banlists.js';
import { errorMessage, HttpError } from './errors.js';
import { integrations } from './integrations.js';
import { log, logBus, type LogLine } from './logs.js';
import { reportersAgainst } from './history.js';
import { paths } from './paths.js';
import { stats, type Player } from './stats.js';

/**
 * Who is this player? When someone joins, RustDeck checks:
 *  - Steam (Valve's Web API): game bans (EAC bans in Rust count), VAC, community bans, account
 *    age and Rust hours when the profile is public.
 *  - RustDeck's ban lists (other servers' bans).
 *  - The server log: Rust's AntiHack violation lines that name the player.
 * Anything notable becomes a "flag". The player is flagged and an alert is sent, but never
 * auto-kicked: an admin decides.
 */
export interface SteamInfo {
  checkedAt: number;
  vacBanned: boolean;
  vacBans: number;
  gameBans: number;
  daysSinceLastBan: number;
  communityBanned: boolean;
  visibility: 'public' | 'private';
  accountCreated: number | null;
  rustHours: number | null;
  profileUrl: string | null;
}

export interface ScreeningRecord {
  steamId: string;
  name: string;
  steam: SteamInfo | null;
  steamError: string | null;
  antihack: { count: number; last: number | null; recent: { ts: number; text: string }[] };
  flags: string[];
  alertedAt: number | null;
}

const RUST_APPID = 252490;
const RECHECK_MS = 24 * 3_600_000;
const STEAM_ID = /\b(7656119\d{10})\b/;
const file = () => path.join(paths.home, 'screening.json');

let records = new Map<string, ScreeningRecord>();
let loadedFor = '';
let dirty = false;

function ensureLoaded(): void {
  if (loadedFor === paths.home) return;
  loadedFor = paths.home;
  records = new Map();
  try {
    for (const r of JSON.parse(fs.readFileSync(file(), 'utf8')) as ScreeningRecord[]) records.set(r.steamId, r);
  } catch {
    // none yet
  }
}

function save(): void {
  if (!dirty) return;
  dirty = false;
  fs.writeFileSync(file(), JSON.stringify([...records.values()]));
}
setInterval(save, 30_000).unref();

function record(steamId: string, name = steamId): ScreeningRecord {
  ensureLoaded();
  let r = records.get(steamId);
  if (!r) {
    r = { steamId, name, steam: null, steamError: null, antihack: { count: 0, last: null, recent: [] }, flags: [], alertedAt: null };
    records.set(steamId, r);
  }
  if (name !== steamId) r.name = name;
  return r;
}

// ---------- Steam Web API ----------

async function steamGet<T>(pathAndQuery: string, key: string): Promise<T> {
  const sep = pathAndQuery.includes('?') ? '&' : '?';
  const res = await fetch(`https://api.steampowered.com/${pathAndQuery}${sep}key=${key}`, { signal: AbortSignal.timeout(10_000) });
  if (res.status === 403 || res.status === 401) throw new HttpError(400, 'Steam rejected the API key.');
  if (res.status === 429) throw new HttpError(429, 'Steam is rate-limiting requests. Try again later.');
  if (!res.ok) throw new HttpError(502, `Steam answered HTTP ${res.status}.`);
  return (await res.json()) as T;
}

/** Checks that a key works (used when saving it). */
export async function validateSteamKey(key: string): Promise<void> {
  await steamGet('ISteamUser/GetPlayerBans/v1/?steamids=76561197960287930', key);
}

async function fetchSteam(ids: string[], key: string): Promise<Map<string, SteamInfo>> {
  const out = new Map<string, SteamInfo>();
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100).join(',');
    const [bans, summaries] = await Promise.all([
      steamGet<{ players: { SteamId: string; CommunityBanned: boolean; VACBanned: boolean; NumberOfVACBans: number; DaysSinceLastBan: number; NumberOfGameBans: number }[] }>(
        `ISteamUser/GetPlayerBans/v1/?steamids=${batch}`,
        key,
      ),
      steamGet<{ response: { players: { steamid: string; communityvisibilitystate: number; timecreated?: number; profileurl?: string }[] } }>(
        `ISteamUser/GetPlayerSummaries/v2/?steamids=${batch}`,
        key,
      ),
    ]);
    const summary = new Map(summaries.response.players.map((p) => [p.steamid, p]));
    for (const b of bans.players) {
      const s = summary.get(b.SteamId);
      out.set(b.SteamId, {
        checkedAt: Date.now(),
        vacBanned: b.VACBanned,
        vacBans: b.NumberOfVACBans,
        gameBans: b.NumberOfGameBans,
        daysSinceLastBan: b.DaysSinceLastBan,
        communityBanned: b.CommunityBanned,
        visibility: s?.communityvisibilitystate === 3 ? 'public' : 'private',
        accountCreated: s?.timecreated ? s.timecreated * 1000 : null,
        rustHours: null,
        profileUrl: s?.profileurl ?? null,
      });
    }
  }
  // Rust hours only show for public game libraries, one request per player.
  for (const [id, info] of out) {
    if (info.visibility !== 'public') continue;
    try {
      const g = await steamGet<{ response: { games?: { appid: number; playtime_forever: number }[] } }>(
        `IPlayerService/GetOwnedGames/v1/?steamid=${id}&include_played_free_games=1&appids_filter%5B0%5D=${RUST_APPID}`,
        key,
      );
      const rust = g.response.games?.find((x) => x.appid === RUST_APPID);
      info.rustHours = rust ? Math.round(rust.playtime_forever / 60) : null;
    } catch {
      // hidden game details are normal
    }
  }
  return out;
}

// ---------- flags ----------

function computeFlags(r: ScreeningRecord): string[] {
  const s = integrations().screening;
  const flags: string[] = [];
  const st = r.steam;
  if (st) {
    if (st.gameBans > 0 && (s.gameBanDays === 0 || st.daysSinceLastBan <= s.gameBanDays)) {
      flags.push(`${st.gameBans} game ban${st.gameBans === 1 ? '' : 's'} (last ${st.daysSinceLastBan} days ago)`);
    }
    if (st.vacBanned && s.flagVac) flags.push(`VAC banned (${st.vacBans})`);
    if (st.communityBanned) flags.push('Steam community ban');
    if (st.accountCreated) {
      const days = Math.floor((Date.now() - st.accountCreated) / 86_400_000);
      if (days < s.newAccountDays) flags.push(`New Steam account (${days} days old)`);
    }
    if (st.visibility === 'private' && s.flagPrivateProfile) flags.push('Private Steam profile');
  }
  const hit = lookupBan(r.steamId);
  if (hit) flags.push(`On ban list "${hit.source}": ${hit.reason || 'no reason given'}`);
  if (r.antihack.count > 0) flags.push(`${r.antihack.count} AntiHack violation${r.antihack.count === 1 ? '' : 's'}`);
  // One report can be a grudge. Several different players reporting the same person is a signal.
  const reporters = reportersAgainst(r.steamId);
  if (reporters >= 2) flags.push(`Reported (F7) by ${reporters} players in 30 days`);
  return flags;
}

function maybeAlert(r: ScreeningRecord): void {
  if (!r.flags.length) return;
  if (r.alertedAt && Date.now() - r.alertedAt < 24 * 3_600_000) return;
  r.alertedAt = Date.now();
  dirty = true;
  log('rustdeck', `▲ Suspicious player ${r.name} (${r.steamId}): ${r.flags.join('; ')}`);
  alert('suspicious', {
    title: `Suspicious player: ${plain(r.name)}`,
    description: r.flags.map((f) => `• ${plain(f)}`).join('\n'),
    tone: 'warn',
    fields: [
      { name: 'SteamID', value: r.steamId, inline: true },
      ...(r.steam?.rustHours != null ? [{ name: 'Rust hours', value: String(r.steam.rustHours), inline: true }] : []),
      { name: 'Profile', value: r.steam?.profileUrl ?? `https://steamcommunity.com/profiles/${r.steamId}` },
    ],
  });
}

/** Screens players (on join, or on demand). Steam data is reused for 24 hours unless forced. */
export async function screen(players: { steamId: string; name: string }[], force = false): Promise<void> {
  const key = integrations().steamApiKey;
  const recs = players.map((p) => record(p.steamId, p.name));
  const due = recs.filter((r) => force || !r.steam || Date.now() - r.steam.checkedAt > RECHECK_MS);
  if (key && due.length) {
    try {
      const info = await fetchSteam(
        due.map((r) => r.steamId),
        key,
      );
      for (const r of due) {
        r.steam = info.get(r.steamId) ?? r.steam;
        r.steamError = null;
      }
    } catch (err) {
      for (const r of due) r.steamError = errorMessage(err);
      log('rustdeck', `Steam check failed: ${errorMessage(err)}`);
    }
  }
  for (const r of recs) {
    r.flags = computeFlags(r);
    maybeAlert(r);
  }
  dirty = true;
}

export function screeningFor(steamId: string): ScreeningRecord | null {
  ensureLoaded();
  return records.get(steamId) ?? null;
}

export function allScreenings(): ScreeningRecord[] {
  ensureLoaded();
  return [...records.values()];
}

/** Re-applies the flag rules (after the settings change) without asking Steam again. */
export function recomputeFlags(): void {
  ensureLoaded();
  for (const r of records.values()) r.flags = computeFlags(r);
  dirty = true;
}

// ---------- join detection + AntiHack lines ----------

let online = new Set<string>();
stats.on('players', (players: Player[]) => {
  const now = new Set(players.map((p) => p.steamId));
  const joined = players.filter((p) => !online.has(p.steamId) && STEAM_ID.test(p.steamId));
  online = now;
  if (joined.length) screen(joined).catch((err) => log('rustdeck', `Screening failed: ${errorMessage(err)}`));
});

logBus.on('line', (line: LogLine) => {
  // Ignore RCON command echoes ("[RCON][ip] …"): an admin typing a command isn't a violation.
  if (line.source !== 'server' || !/anti-?hack/i.test(line.text) || /^\[RCON\]/i.test(line.text)) return;
  const id = STEAM_ID.exec(line.text)?.[1];
  if (!id) return;
  const r = record(id);
  r.antihack.count++;
  r.antihack.last = line.ts;
  r.antihack.recent = [{ ts: line.ts, text: line.text }, ...r.antihack.recent].slice(0, 20);
  r.flags = computeFlags(r);
  dirty = true;
  if (/kick|ban/i.test(line.text)) {
    alert('antihack', { title: `AntiHack: ${plain(r.name)}`, description: plain(line.text), tone: 'bad', fields: [{ name: 'SteamID', value: id }] });
  }
});

export function flushScreening(): void {
  save();
}

/** After a new F7 report: recompute the target's flags (being reported by several players is one). */
export function refreshAfterReport(steamId: string, name: string): void {
  const r = record(steamId, name);
  r.flags = computeFlags(r);
  dirty = true;
}
