import { errorMessage, HttpError } from './errors.js';
import { log } from './logs.js';
import { rcon } from './rconClient.js';
import { MANAGED_CONVARS, managedCfgText, readCustomCfg, writeServerCfg } from './serverCfg.js';
import { server } from './serverManager.js';
import { getSettings } from './settings.js';

/**
 * The advanced config editor: Rust convars beyond the basics on the Settings page.
 * - Values are saved in server.cfg's custom section (the server reads it at every start) and,
 *   while the server is online, applied right away through RCON.
 * - The catalog below holds well-known convars. Rust changes over time, so while the server is
 *   online RustDeck asks it about each one, and any it doesn't recognise is marked "not on this
 *   server" instead of trusting the catalog.
 */
type ConvarType = 'bool' | 'int' | 'float' | 'text';

export interface ConvarDef {
  name: string;
  label: string;
  description: string;
  category: string;
  type: ConvarType;
  default: string;
  min?: number;
  max?: number;
  /** Only takes effect after a restart. */
  restart?: boolean;
}

export const CATALOG: ConvarDef[] = [
  // Gameplay
  { name: 'decay.scale', label: 'Decay speed', category: 'Gameplay', type: 'float', default: '1', min: 0, max: 10, description: 'How fast unprotected buildings decay. 1 = normal, 0 = no decay, 2 = twice as fast.' },
  { name: 'decay.upkeep', label: 'Upkeep', category: 'Gameplay', type: 'bool', default: 'true', description: 'Bases cost resources from the tool cupboard to keep up.' },
  { name: 'server.stability', label: 'Building stability', category: 'Gameplay', type: 'bool', default: 'true', description: 'Buildings need support. Off = build anywhere (creative-style).' },
  { name: 'server.radiation', label: 'Radiation', category: 'Gameplay', type: 'bool', default: 'true', description: 'Radiation at monuments.' },
  { name: 'relationshipmanager.maxteamsize', label: 'Max team size', category: 'Gameplay', type: 'int', default: '8', min: 1, max: 64, description: 'Most players allowed in one team (e.g. 2 for a duo server).' },
  { name: 'server.max_sleeping_bags', label: 'Sleeping bags per player', category: 'Gameplay', type: 'int', default: '15', min: 0, max: 200, description: 'How many sleeping bags/beds each player can own.' },
  { name: 'server.events', label: 'Server events', category: 'Gameplay', type: 'bool', default: 'true', description: 'Airdrops, cargo ship, patrol helicopter and other events.' },
  { name: 'bradley.enabled', label: 'Bradley APC', category: 'Gameplay', type: 'bool', default: 'true', description: 'The Bradley tank at Launch Site.' },
  { name: 'ai.think', label: 'Animals & NPCs active', category: 'Gameplay', type: 'bool', default: 'true', description: 'Off = animals and NPCs stand still (sometimes used for testing or build servers).' },
  { name: 'server.globalchat', label: 'Global chat', category: 'Gameplay', type: 'bool', default: 'true', description: 'Off = chat only reaches players nearby.' },
  { name: 'env.progresstime', label: 'Day/night cycle', category: 'Gameplay', type: 'bool', default: 'true', description: 'Off = time of day is frozen (set it with env.time).' },
  // Damage
  { name: 'server.bulletdamage', label: 'Bullet damage', category: 'Damage', type: 'float', default: '1', min: 0, max: 10, description: 'Multiplier for gun damage.' },
  { name: 'server.arrowdamage', label: 'Arrow damage', category: 'Damage', type: 'float', default: '1', min: 0, max: 10, description: 'Multiplier for bow and crossbow damage.' },
  { name: 'server.meleedamage', label: 'Melee damage', category: 'Damage', type: 'float', default: '1', min: 0, max: 10, description: 'Multiplier for melee weapon damage.' },
  { name: 'server.bleedingdamage', label: 'Bleeding damage', category: 'Damage', type: 'float', default: '1', min: 0, max: 10, description: 'Multiplier for bleeding damage.' },
  // Resources & spawns
  { name: 'spawn.min_rate', label: 'Spawn rate (min)', category: 'Resources & spawns', type: 'float', default: '0.5', min: 0, max: 10, description: 'Lowest respawn rate for resources, animals and loot.' },
  { name: 'spawn.max_rate', label: 'Spawn rate (max)', category: 'Resources & spawns', type: 'float', default: '1', min: 0, max: 10, description: 'Highest respawn rate for resources, animals and loot.' },
  { name: 'spawn.min_density', label: 'Spawn density (min)', category: 'Resources & spawns', type: 'float', default: '0.5', min: 0, max: 10, description: 'Lowest amount of resources, animals and loot on the map.' },
  { name: 'spawn.max_density', label: 'Spawn density (max)', category: 'Resources & spawns', type: 'float', default: '1', min: 0, max: 10, description: 'Highest amount of resources, animals and loot on the map.' },
  { name: 'server.itemdespawn', label: 'Dropped item despawn (s)', category: 'Resources & spawns', type: 'float', default: '300', min: 10, max: 86400, description: 'Seconds before dropped items disappear.' },
  { name: 'server.corpsedespawn', label: 'Corpse despawn (s)', category: 'Resources & spawns', type: 'float', default: '300', min: 10, max: 86400, description: 'Seconds before player corpses disappear.' },
  // Players & connections
  { name: 'server.idlekick', label: 'Idle kick (minutes)', category: 'Players', type: 'int', default: '30', min: 0, max: 1440, description: 'Kick players who are AFK this long. 0 = never.' },
  { name: 'server.idlekickmode', label: 'Idle kick mode', category: 'Players', type: 'int', default: '1', min: 0, max: 2, description: '0 = off, 1 = only when the server is full, 2 = always.' },
  { name: 'server.idlekickadmins', label: 'Idle-kick admins too', category: 'Players', type: 'bool', default: 'false', description: 'Also kick idle admins.' },
  { name: 'server.tags', label: 'Server browser tags', category: 'Players', type: 'text', default: '', description: 'Comma-separated tags in the server browser, e.g. monthly,vanilla,eu.' },
  { name: 'server.logoimage', label: 'Logo image URL', category: 'Players', type: 'text', default: '', description: 'Small logo for the server browser (a direct PNG/JPG link).' },
  // Performance
  { name: 'fps.limit', label: 'Server FPS cap', category: 'Performance', type: 'int', default: '256', min: 10, max: 1000, description: 'Highest frame rate the server runs at. Lower saves CPU. 30-60 is plenty.' },
  { name: 'server.tickrate', label: 'Network tick rate', category: 'Performance', type: 'int', default: '10', min: 5, max: 60, restart: true, description: 'How often the server sends updates to players (per second).' },
  { name: 'server.combatlogsize', label: 'Combat log size', category: 'Performance', type: 'int', default: '30', min: 10, max: 500, description: 'Combat log entries kept per player (useful for cheater review).' },
  // Anti-cheat
  { name: 'server.secure', label: 'Easy Anti-Cheat', category: 'Anti-cheat', type: 'bool', default: 'true', restart: true, description: 'Require EAC. Keep this on for a public server.' },
  { name: 'antihack.enabled', label: 'AntiHack', category: 'Anti-cheat', type: 'bool', default: 'true', description: "Rust's server-side movement and aim checks." },
  { name: 'antihack.enforcementlevel', label: 'AntiHack action', category: 'Anti-cheat', type: 'int', default: '1', min: 0, max: 2, description: 'What happens past the violation limit: 0 = nothing (just log), 1 = kick, 2 = ban.' },
  { name: 'antihack.maxviolation', label: 'AntiHack violation limit', category: 'Anti-cheat', type: 'int', default: '100', min: 1, max: 10000, description: 'Violation points before the action above happens.' },
];

const BY_NAME = new Map(CATALOG.map((c) => [c.name, c]));
const NAME_RE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/i;
/**
 * Commands that must never run from a config file (matched exactly, so "spawn" is blocked but
 * the spawn.* convars aren't), plus any Oxide/Carbon command.
 */
const BLOCKED_EXACT = new Set([
  'quit',
  'restart',
  'global.quit',
  'global.restart',
  'server.stop',
  'server.writecfg',
  'kill',
  'ent',
  'spawn',
  'ownerid',
  'moderatorid',
  'removeowner',
  'removemoderator',
  'banid',
  'ban',
  'unban',
  'kick',
]);
const isBlocked = (name: string) => BLOCKED_EXACT.has(name) || /^(oxide|c|o)\./.test(name);

// ---------- parsing the custom section ----------

interface CfgLine {
  name: string;
  value: string;
}

function parseLine(line: string): CfgLine | null {
  const m = /^\s*([^\s#"]+)\s+(?:"([^"]*)"|(\S.*?))\s*$/.exec(line);
  if (!m) return null;
  return { name: m[1].toLowerCase(), value: m[2] ?? m[3] ?? '' };
}

const formatLine = (name: string, value: string) => (/^[^\s"]+$/.test(value) && value !== '' ? `${name} ${value}` : `${name} "${value}"`);

/** Checks the whole custom section. Returns problems as "line N: …" messages. */
export function validateCustom(text: string): string[] {
  const problems: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) return;
    const n = `Line ${i + 1}`;
    if ((line.match(/"/g) ?? []).length % 2) return problems.push(`${n}: a quote isn't closed.`);
    const parsed = parseLine(line);
    const name = (parsed?.name ?? line.split(/\s+/)[0]).toLowerCase();
    if (isBlocked(name)) return problems.push(`${n}: "${name}" isn't allowed in a config file.`);
    if (MANAGED_CONVARS.has(name)) return problems.push(`${n}: ${name} is set by RustDeck. Change it on the Settings page instead.`);
    if (!NAME_RE.test(name)) return problems.push(`${n}: "${name}" doesn't look like a setting name (e.g. decay.scale).`);
    if (!parsed) return problems.push(`${n}: ${name} needs a value.`);
    const def = BY_NAME.get(name);
    if (def) {
      const err = checkValue(def, parsed.value);
      if (err) problems.push(`${n}: ${err}`);
    }
  });
  return problems;
}

function checkValue(def: ConvarDef, value: string): string | null {
  if (def.type === 'bool' && !/^(true|false|1|0)$/i.test(value)) return `${def.name} must be true or false.`;
  if (def.type === 'int' || def.type === 'float') {
    const n = Number(value);
    if (!Number.isFinite(n) || (def.type === 'int' && !Number.isInteger(n))) return `${def.name} must be a ${def.type === 'int' ? 'whole ' : ''}number.`;
    if (def.min !== undefined && n < def.min) return `${def.name} must be at least ${def.min}.`;
    if (def.max !== undefined && n > def.max) return `${def.name} must be at most ${def.max}.`;
  }
  if (def.type === 'text' && /["\r\n]/.test(value)) return `${def.name} can't contain quotes or line breaks.`;
  return null;
}

function savedValues(): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of readCustomCfg(getSettings()).split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const p = parseLine(line);
    if (p) out.set(p.name, p.value);
  }
  return out;
}

// ---------- live values ----------

const online = () => server.state === 'online' && rcon.connected;

/** Rust answers a bare convar name with `name: "value"`, or with a "not found" message. */
async function readLive(name: string): Promise<{ available: boolean; value: string | null }> {
  const reply = (await rcon.command(name, 5000)).trim();
  if (!reply || /not found|unknown command|invalid command/i.test(reply)) return { available: false, value: null };
  const m = new RegExp(`^${name.replace(/\./g, '\\.')}\\s*:\\s*"?(.*?)"?\\s*$`, 'im').exec(reply);
  return { available: true, value: m ? m[1] : null };
}

export async function listConvars() {
  const saved = savedValues();
  const live = new Map<string, { available: boolean; value: string | null }>();
  if (online()) {
    // A handful at a time, so a slow server isn't hit with 30+ commands at once.
    for (let i = 0; i < CATALOG.length; i += 6) {
      const batch = CATALOG.slice(i, i + 6);
      const results = await Promise.all(batch.map((c) => readLive(c.name).catch(() => ({ available: true, value: null }))));
      batch.forEach((c, j) => live.set(c.name, results[j]));
    }
  }
  return {
    online: online(),
    convars: CATALOG.map((c) => ({
      ...c,
      saved: saved.get(c.name) ?? null,
      live: live.get(c.name)?.value ?? null,
      available: live.has(c.name) ? live.get(c.name)!.available : null,
    })),
  };
}

/** Saves one convar to server.cfg's custom section and applies it live if the server is online. */
export async function setConvar(nameIn: unknown, valueIn: unknown) {
  const name = String(nameIn ?? '').toLowerCase();
  const def = BY_NAME.get(name);
  if (!def) throw new HttpError(400, 'Use the raw editor for settings that aren’t in the list.');
  const value = String(valueIn ?? '').trim();
  const err = checkValue(def, value);
  if (err) throw new HttpError(400, err);

  const s = getSettings();
  const lines = readCustomCfg(s).split(/\r?\n/);
  const at = lines.findIndex((l) => parseLine(l)?.name === name);
  const line = formatLine(name, value);
  if (at >= 0) {
    lines[at] = line;
  } else {
    // Append right after the last real line (no growing gap of blank lines).
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    lines.push(line);
  }
  writeServerCfg(s, lines.join('\n'));

  let applied = false;
  if (online()) {
    try {
      await rcon.command(formatLine(name, value), 5000);
      applied = true;
    } catch (e) {
      log('rustdeck', `Saved ${name}, but applying it live failed: ${errorMessage(e)}`);
    }
  }
  log('rustdeck', `Config: ${name} = ${value}${applied ? ' (applied now)' : ' (applies on next start)'}`);
  return { name, value, applied, restartNeeded: !!def.restart };
}

/** Removes a convar from server.cfg (Rust falls back to its default) and resets it live. */
export async function resetConvar(nameIn: unknown) {
  const name = String(nameIn ?? '').toLowerCase();
  const def = BY_NAME.get(name);
  if (!def) throw new HttpError(404, 'Unknown setting.');
  const s = getSettings();
  writeServerCfg(
    s,
    readCustomCfg(s)
      .split(/\r?\n/)
      .filter((l) => parseLine(l)?.name !== name)
      .join('\n'),
  );
  if (online()) await rcon.command(formatLine(name, def.default), 5000).catch(() => {});
  log('rustdeck', `Config: ${name} reset to default (${def.default || 'empty'}).`);
  return { name, value: def.default };
}

export function rawConfig() {
  const s = getSettings();
  return { custom: readCustomCfg(s), managed: managedCfgText(s) };
}

export function saveRawConfig(textIn: unknown): { warnings: string[] } {
  if (typeof textIn !== 'string') throw new HttpError(400, 'Expected the config text.');
  if (textIn.length > 100_000) throw new HttpError(413, 'That config is too long.');
  const problems = validateCustom(textIn);
  if (problems.length) throw new HttpError(400, problems.slice(0, 8).join('\n'));
  writeServerCfg(getSettings(), textIn);
  log('rustdeck', 'server.cfg custom section saved. It applies on the next server start.');
  return { warnings: [] };
}
