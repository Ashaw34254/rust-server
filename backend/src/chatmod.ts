import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { alert, plain } from './alerts.js';
import { errorMessage, HttpError } from './errors.js';
import { addNote } from './history.js';
import { log } from './logs.js';
import { paths } from './paths.js';
import { kick, listRoles, roleEvents } from './players.js';
import { rcon } from './rconClient.js';
import { server } from './serverManager.js';
import { stats } from './stats.js';

/**
 * Chat moderation. Rust shows a message before RustDeck sees it, so nothing can be blocked: the
 * filter acts afterwards. A filtered word (or spam) counts as a strike, and enough strikes in a
 * window mutes or kicks the player. Filtered messages are not copied to Discord. Mutes use
 * Rust's `mutechat` / `unmutechat`, and RustDeck lifts timed mutes when they run out.
 */
const STEAM_ID = /^7656119\d{10}$/;

const configSchema = z.object({
  enabled: z.boolean(),
  words: z.array(z.string().trim().min(1).max(40)).max(500),
  action: z.enum(['log', 'mute', 'kick']),
  muteMinutes: z.number().int().min(1).max(10080),
  strikes: z.number().int().min(1).max(10),
  strikeWindowMinutes: z.number().int().min(1).max(1440),
  spam: z.object({ enabled: z.boolean(), repeats: z.number().int().min(2).max(20), seconds: z.number().int().min(5).max(300) }),
  /** Say in chat when someone is muted ("X was muted for 10 minutes"). */
  announce: z.boolean(),
  /** Players listed as owner/moderator in Rust are never filtered. */
  exemptStaff: z.boolean(),
});
export type ChatModConfig = z.infer<typeof configSchema>;

const defaults = (): ChatModConfig => ({
  enabled: false,
  words: [],
  action: 'mute',
  muteMinutes: 10,
  strikes: 2,
  strikeWindowMinutes: 60,
  spam: { enabled: true, repeats: 4, seconds: 20 },
  announce: true,
  exemptStaff: true,
});

interface Mute {
  name: string;
  /** null = until someone unmutes them. */
  until: number | null;
  reason: string;
  by: string;
  at: number;
}

const cfgFile = () => path.join(paths.home, 'chatmod.json');
const muteFile = () => path.join(paths.home, 'mutes.json');
let cfg: ChatModConfig = defaults();
let mutes: Record<string, Mute> = {};
let loadedFor = '';

function ensureLoaded(): void {
  if (loadedFor === paths.home) return;
  loadedFor = paths.home;
  try {
    const parsed = configSchema.safeParse({ ...defaults(), ...JSON.parse(fs.readFileSync(cfgFile(), 'utf8')) });
    cfg = parsed.success ? parsed.data : defaults();
  } catch {
    cfg = defaults();
  }
  try {
    mutes = JSON.parse(fs.readFileSync(muteFile(), 'utf8')) as Record<string, Mute>;
  } catch {
    mutes = {};
  }
  compiled = null;
}

const saveMutes = () => fs.writeFileSync(muteFile(), JSON.stringify(mutes, null, 2));

export function chatModConfig(): ChatModConfig {
  ensureLoaded();
  return cfg;
}

export function updateChatModConfig(patch: unknown): ChatModConfig {
  ensureLoaded();
  if (typeof patch !== 'object' || patch === null) throw new HttpError(400, 'Expected a JSON object');
  const p = patch as Record<string, unknown>;
  const merged = { ...cfg, ...p, spam: { ...cfg.spam, ...(typeof p.spam === 'object' && p.spam ? p.spam : {}) } };
  const r = configSchema.safeParse(merged);
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; '));
  // Tidy the word list: lowercase, no duplicates.
  r.data.words = [...new Set(r.data.words.map((w) => w.toLowerCase()))];
  for (const w of r.data.words) {
    if (!/^[\p{L}\p{N}*' -]+$/u.test(w) || /^\*+$/.test(w)) throw new HttpError(400, `"${w}": use letters, numbers, spaces and * only (and not just *).`);
  }
  cfg = r.data;
  compiled = null;
  fs.mkdirSync(paths.home, { recursive: true });
  fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2));
  return cfg;
}

// ---------- matching ----------

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's', '!': 'i' };

/** Lowercase, accents and look-alike numbers removed, so "Ŝh1t" and "shit" match the same word. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[0134578@$!]/g, (c) => LEET[c] ?? c);
}

let compiled: { word: string; re: RegExp }[] | null = null;

function patterns() {
  ensureLoaded();
  compiled ??= cfg.words.map((word) => {
    const body = normalize(word)
      .split('*')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ +/g, '\\s+'))
      .join('[\\p{L}\\p{N}]*');
    // Whole words only, so "ass" doesn't match "class".
    return { word, re: new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'u') };
  });
  return compiled;
}

/** The first filtered word in the text, or null. */
export function filteredWord(text: string): string | null {
  const n = normalize(text);
  return patterns().find((p) => p.re.test(n))?.word ?? null;
}

// ---------- strikes, spam, actions ----------

const strikes = new Map<string, number[]>();
const recent = new Map<string, { ts: number; text: string }[]>();

let staffCache: { at: number; ids: Set<string> } = { at: 0, ids: new Set() };
roleEvents.on('change', () => (staffCache = { at: 0, ids: new Set() }));
function isStaff(steamId: string): boolean {
  if (Date.now() - staffCache.at > 60_000) {
    try {
      staffCache = { at: Date.now(), ids: new Set(listRoles().map((r) => r.steamId)) };
    } catch {
      staffCache = { at: Date.now(), ids: new Set() };
    }
  }
  return staffCache.ids.has(steamId);
}

const online = () => server.state === 'online' && rcon.connected;

async function act(steamId: string, name: string, why: string): Promise<void> {
  if (cfg.action === 'log') {
    log('rustdeck', `Chat filter: ${name} (${steamId}) ${why}.`);
    addNote(steamId, 'RustDeck', 'note', `Chat filter: ${why}`);
    alert('chat', { title: `Chat filter: ${plain(name)}`, description: plain(why), tone: 'warn', fields: [{ name: 'SteamID', value: steamId }] });
    return;
  }
  if (cfg.action === 'kick') {
    await kick(steamId, `Chat: ${why}`.slice(0, 100), 'RustDeck');
    alert('chat', { title: `Kicked for chat: ${plain(name)}`, description: plain(why), tone: 'bad', fields: [{ name: 'SteamID', value: steamId }] });
    return;
  }
  await mute(steamId, cfg.muteMinutes, why, 'RustDeck', name);
}

/**
 * Called for every chat message from a player. Returns true if the message was filtered
 * (it should not be copied to Discord).
 */
export function checkMessage(steamId: string, name: string, message: string): boolean {
  ensureLoaded();
  if (!cfg.enabled || !STEAM_ID.test(steamId) || (cfg.exemptStaff && isStaff(steamId))) return false;
  const now = Date.now();
  let reason: string | null = null;
  const word = filteredWord(message);
  if (word) reason = `used a filtered word ("${word}")`;

  if (cfg.spam.enabled && !mutes[steamId]) {
    const text = normalize(message).replace(/\s+/g, ' ').trim();
    const list = (recent.get(steamId) ?? []).filter((m) => now - m.ts < cfg.spam.seconds * 1000);
    list.push({ ts: now, text });
    recent.set(steamId, list);
    if (list.filter((m) => m.text === text).length >= cfg.spam.repeats) {
      recent.delete(steamId);
      // Spam goes straight to the action: it is already repeated.
      run(steamId, name, `spammed the same message ${cfg.spam.repeats} times`);
      return true;
    }
  }

  if (!reason) return false;
  const list = (strikes.get(steamId) ?? []).filter((t) => now - t < cfg.strikeWindowMinutes * 60_000);
  list.push(now);
  strikes.set(steamId, list);
  log('rustdeck', `Chat filter: ${name} (${steamId}) ${reason} (strike ${list.length}/${cfg.strikes}).`);
  if (list.length >= cfg.strikes) {
    strikes.delete(steamId);
    run(steamId, name, reason);
  }
  return true;
}

function run(steamId: string, name: string, why: string): void {
  act(steamId, name, why).catch((err) => log('rustdeck', `Chat filter could not act on ${name}: ${errorMessage(err)}`));
}

// ---------- mutes ----------

export async function mute(steamIdIn: unknown, minutesIn: unknown, reasonIn: unknown, by: string, nameIn?: string): Promise<void> {
  ensureLoaded();
  const steamId = String(steamIdIn ?? '');
  if (!STEAM_ID.test(steamId)) throw new HttpError(400, 'That is not a valid SteamID64.');
  const minutes = minutesIn === null || minutesIn === undefined || minutesIn === 0 ? null : Number(minutesIn);
  if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 525_600)) throw new HttpError(400, 'Mute length must be 1 minute to 1 year, or 0 for until unmuted.');
  if (!online()) throw new HttpError(409, 'The server must be online to mute someone.');
  const reason = String(reasonIn ?? '').replace(/[\r\n"]/g, ' ').trim().slice(0, 120) || 'Muted by staff';
  const name = nameIn ?? stats.players.find((p) => p.steamId === steamId)?.name ?? mutes[steamId]?.name ?? steamId;
  await rcon.command(`mutechat ${steamId}`, 10_000);
  mutes[steamId] = { name, until: minutes ? Date.now() + minutes * 60_000 : null, reason, by, at: Date.now() };
  saveMutes();
  const length = minutes ? `${minutes} minute${minutes === 1 ? '' : 's'}` : 'until unmuted';
  addNote(steamId, by, 'mute', `${length}: ${reason}`);
  log('rustdeck', `${by} muted ${name} (${steamId}) for ${length}: ${reason}`);
  if (cfg.announce) rcon.send(`say ${name.replace(/[<>"\r\n]/g, '')} was muted${minutes ? ` for ${length}` : ''}.`);
  alert('chat', { title: `Muted: ${plain(name)}`, description: plain(reason), tone: 'warn', fields: [{ name: 'SteamID', value: steamId, inline: true }, { name: 'Length', value: length, inline: true }] });
}

export async function unmute(steamIdIn: unknown, by: string): Promise<void> {
  ensureLoaded();
  const steamId = String(steamIdIn ?? '');
  if (!STEAM_ID.test(steamId)) throw new HttpError(400, 'That is not a valid SteamID64.');
  if (!mutes[steamId]) throw new HttpError(404, 'That player is not muted by RustDeck.');
  if (!online()) throw new HttpError(409, 'The server must be online to unmute someone.');
  await rcon.command(`unmutechat ${steamId}`, 10_000);
  const name = mutes[steamId].name;
  delete mutes[steamId];
  saveMutes();
  addNote(steamId, by, 'unmute', 'Unmuted');
  log('rustdeck', `${by} unmuted ${name} (${steamId}).`);
}

export function listMutes() {
  ensureLoaded();
  return Object.entries(mutes)
    .map(([steamId, m]) => ({ steamId, ...m }))
    .sort((a, b) => b.at - a.at);
}

export function muteFor(steamId: string) {
  ensureLoaded();
  return mutes[steamId] ?? null;
}

/** Lifts timed mutes that ran out. Runs only while the server is online, so none are missed. */
async function expire(): Promise<void> {
  ensureLoaded();
  if (!online()) return;
  for (const [steamId, m] of Object.entries(mutes)) {
    if (m.until === null || m.until > Date.now()) continue;
    try {
      await rcon.command(`unmutechat ${steamId}`, 10_000);
      delete mutes[steamId];
      saveMutes();
      log('rustdeck', `Mute of ${m.name} (${steamId}) ran out.`);
    } catch (err) {
      log('rustdeck', `Could not lift the mute of ${m.name}: ${errorMessage(err)}`);
      return;
    }
  }
}
setInterval(() => void expire(), Number(process.env.RUSTDECK_MUTE_CHECK_MS) || 20_000).unref();

// After a restart, put active mutes back in case Rust forgot them.
rcon.on('connected', () => {
  ensureLoaded();
  for (const [steamId, m] of Object.entries(mutes)) {
    if (m.until === null || m.until > Date.now()) rcon.command(`mutechat ${steamId}`, 10_000).catch(() => {});
  }
  void expire();
});
