import { HttpError } from './errors.js';
import { log } from './logs.js';
import { rcon } from './rconClient.js';
import { server } from './serverManager.js';
import { getSettings } from './settings.js';

/**
 * Oxide/Carbon permissions (groups, members, granted permissions) through the frameworks' own
 * console commands. Their data files are binary (protobuf) and only safe to change through the
 * running framework, so the server must be online.
 *
 * Oxide uses `oxide.show|grant|revoke|group|usergroup` and Carbon the same with `c.`.
 * The text replies are parsed loosely: valid permission names, group names and SteamIDs are
 * picked out of the "Header:\nitem, item" blocks rather than depending on exact wording.
 */
const GROUP_RE = /^[A-Za-z0-9_-]{1,32}$/;
const PERM_RE = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/i; // plugin.permission (at least one dot)
const STEAM_ID_RE = /^7656119\d{10}$/;

function prefix(): string {
  const fw = getSettings().modFramework;
  if (fw === 'vanilla') throw new HttpError(409, 'Permissions need Oxide or Carbon (Plugins tab).');
  return fw === 'oxide' ? 'oxide.' : 'c.';
}

// Replies that mean the change didn't happen (the framework answers in plain text, not errors).
const FAILED_RE = /doesn't exist|does not exist|not found|invalid|syntax|already|unknown|isn't|is not/i;

/** Read commands are quiet. Write commands are logged and their reply is checked for failure. */
async function run(command: string, write = false): Promise<string> {
  if (server.state !== 'online' || !rcon.connected) throw new HttpError(409, 'The server must be online to read or change permissions.');
  const full = prefix() + command;
  if (write) log('command', `> ${full}`);
  const reply = await rcon.command(full, 10_000);
  if (write) {
    for (const line of reply.split(/\r?\n/)) if (line.trim()) log('command', line);
    // Names are quoted ('Unknown', 'Already Raided'…), so blank them out before looking for
    // failure words. Otherwise a player called "Invalid" would make every change look failed.
    if (FAILED_RE.test(reply.replace(/'[^'\r\n]*'|"[^"\r\n]*"/g, "''"))) {
      throw new HttpError(400, reply.trim().split(/\r?\n/)[0].slice(0, 200));
    }
  }
  return reply;
}

/** Splits a reply into blocks keyed by their header line ("Group 'admin' permissions:"). */
function blocks(text: string): { header: string; items: string[] }[] {
  const out: { header: string; items: string[] }[] = [];
  let current: { header: string; items: string[] } | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/:\s*$/.test(line) || /^(group|user|permissions?|groups|players)\b.*:/i.test(line)) {
      const [head, ...rest] = line.split(/:(.*)/s);
      current = { header: head.toLowerCase(), items: [] };
      out.push(current);
      if (rest[0]?.trim()) current.items.push(...rest[0].split(',').map((s) => s.trim()).filter(Boolean));
      continue;
    }
    if (!current) {
      current = { header: '', items: [] };
      out.push(current);
    }
    current.items.push(...line.split(',').map((s) => s.trim()).filter(Boolean));
  }
  return out;
}

const pick = (text: string, headerHas: string, re: RegExp) =>
  blocks(text)
    .filter((b) => b.header.includes(headerHas))
    .flatMap((b) => b.items)
    .map((s) => s.replace(/^['"]|['"]$/g, ''))
    .filter((s) => re.test(s));

const ids = (items: string[]) => [...new Set(items.flatMap((s) => s.match(/7656119\d{10}/g) ?? []))];

function checkGroup(name: unknown): string {
  if (typeof name !== 'string' || !GROUP_RE.test(name)) throw new HttpError(400, 'Group names use letters, numbers, - and _ (max 32).');
  return name;
}
function checkPerm(perm: unknown): string {
  if (typeof perm !== 'string' || !PERM_RE.test(perm)) throw new HttpError(400, 'That is not a permission name (like kits.use).');
  return perm.toLowerCase();
}
function checkId(id: unknown): string {
  if (typeof id !== 'string' || !STEAM_ID_RE.test(id)) throw new HttpError(400, 'That is not a valid SteamID64.');
  return id;
}

// ---------- reading ----------

export async function overview() {
  const [groupsText, permsText] = await Promise.all([run('show groups'), run('show perms')]);
  const groups = [...new Set(blocks(groupsText).flatMap((b) => b.items).map((s) => s.replace(/^['"]|['"]$/g, '')).filter((g) => GROUP_RE.test(g)))];
  const permissions = [...new Set(pick(permsText, '', PERM_RE).map((p) => p.toLowerCase()))].sort();
  // Group them by plugin (the part before the first dot) for the editor.
  const byPlugin: Record<string, string[]> = {};
  for (const p of permissions) (byPlugin[p.split('.')[0]] ??= []).push(p);
  return { framework: getSettings().modFramework, groups, permissions: byPlugin };
}

export async function groupDetail(nameIn: unknown) {
  const name = checkGroup(nameIn);
  const text = await run(`show group ${name}`);
  return {
    name,
    permissions: [...new Set(pick(text, 'permission', PERM_RE).map((p) => p.toLowerCase()))].sort(),
    members: ids(blocks(text).filter((b) => b.header.includes('player') || b.header.includes('user')).flatMap((b) => b.items)),
  };
}

export async function userDetail(idIn: unknown) {
  const id = checkId(idIn);
  const text = await run(`show user ${id}`);
  return {
    steamId: id,
    permissions: [...new Set(pick(text, 'permission', PERM_RE).map((p) => p.toLowerCase()))].sort(),
    groups: [...new Set(pick(text, 'group', GROUP_RE))],
  };
}

// ---------- changing ----------

export async function setGroupPermission(groupIn: unknown, permIn: unknown, granted: boolean): Promise<void> {
  const group = checkGroup(groupIn);
  const perm = checkPerm(permIn);
  await run(`${granted ? 'grant' : 'revoke'} group ${group} ${perm}`, true);
}

export async function setUserPermission(idIn: unknown, permIn: unknown, granted: boolean): Promise<void> {
  await run(`${granted ? 'grant' : 'revoke'} user ${checkId(idIn)} ${checkPerm(permIn)}`, true);
}

export async function createGroup(nameIn: unknown, titleIn: unknown): Promise<void> {
  const name = checkGroup(nameIn);
  const title = String(titleIn ?? '').replace(/["\r\n]/g, '').trim().slice(0, 40);
  await run(`group add ${name}${title ? ` "${title}"` : ''}`, true);
}

export async function deleteGroup(nameIn: unknown): Promise<void> {
  const name = checkGroup(nameIn);
  if (name === 'default' || name === 'admin') throw new HttpError(400, `The "${name}" group is built in and can't be removed.`);
  await run(`group remove ${name}`, true);
}

export async function setMembership(idIn: unknown, groupIn: unknown, member: boolean): Promise<void> {
  await run(`usergroup ${member ? 'add' : 'remove'} ${checkId(idIn)} ${checkGroup(groupIn)}`, true);
}
