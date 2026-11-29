// A stand-in for RustDedicated used in development (RUSTDECK_DEV_FAKE_SERVER=1).
// It accepts the same launch arguments, writes a log file, and speaks WebRCON well enough
// for the dashboard: serverinfo, playerlist, status, say, quit, plus random chat.
// `fake.crash` exits with an error so crash auto-restart can be tested.
import fs from 'node:fs';
import { WebSocketServer } from 'ws';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const logFile = arg('-logfile');
const rconPort = Number(arg('+rcon.port') ?? 28016);
const password = arg('+rcon.password') ?? '';
const startedAt = Date.now();

const log = (text) => fs.appendFileSync(logFile, `${text}\n`);
fs.writeFileSync(logFile, '');
log('[FAKE] RustDeck development server. This is not a real Rust server.');

const names = ['Bushman', 'RockFarmer', 'NakedBob', 'Roof Camper', 'Sulfur Steve', 'Doorcamper99'];
let players = [];
const clients = new Set();

let pct = 0;
const boot = setInterval(() => {
  pct += 20;
  log(`Loading world… ${pct}%`);
  log('(Filename: noise that RustDeck should hide)');
  if (pct >= 100) {
    clearInterval(boot);
    // Like Rust: make the map + save files if missing (a wipe deletes them), plus player DBs.
    const dir = `server/${arg('+server.identity')}`;
    fs.mkdirSync(dir, { recursive: true });
    const base = `proceduralmap.${arg('+server.worldsize')}.${arg('+server.seed')}.270`;
    if (!fs.existsSync(`${dir}/${base}.map`)) {
      log(`Generating new map ${base}…`);
      fs.writeFileSync(`${dir}/${base}.map`, 'fake map');
      fs.writeFileSync(`${dir}/${base}.sav`, 'fake save');
      fs.writeFileSync(`${dir}/${base}.sav.1`, 'older save');
    }
    for (const db of ['player.blueprints.5.db', 'player.deaths.5.db', 'player.identities.5.db']) {
      if (!fs.existsSync(`${dir}/${db}`)) fs.writeFileSync(`${dir}/${db}`, 'fake db');
    }
    startRcon();
    log('Server startup complete');
  }
}, 1000);

function broadcast(type, message) {
  for (const ws of clients) ws.send(JSON.stringify({ Identifier: 0, Message: message, Type: type }));
}

function serverinfo() {
  return JSON.stringify({
    Hostname: 'Fake server',
    MaxPlayers: 50,
    Players: players.length,
    Queued: 0,
    Joining: Math.random() < 0.2 ? 1 : 0,
    EntityCount: 120000 + Math.floor(Math.random() * 500),
    GameTime: new Date().toISOString(),
    Uptime: Math.floor((Date.now() - startedAt) / 1000),
    Map: 'Procedural Map',
    Framerate: 55 + Math.random() * 8,
    Memory: 4200,
    NetworkIn: 12000,
    NetworkOut: 48000,
  });
}

// A subset of Rust's convars with their defaults. server.logoimage is left out on purpose so
// RustDeck's "not on this server" handling gets exercised.
const convars = new Map(
  Object.entries({
    'decay.scale': '1', 'decay.upkeep': 'True', 'server.stability': 'True', 'server.radiation': 'True',
    'relationshipmanager.maxteamsize': '8', 'server.max_sleeping_bags': '15', 'server.events': 'True',
    'bradley.enabled': 'True', 'ai.think': 'True', 'server.globalchat': 'True', 'env.progresstime': 'True',
    'server.bulletdamage': '1', 'server.arrowdamage': '1', 'server.meleedamage': '1', 'server.bleedingdamage': '1',
    'spawn.min_rate': '0.5', 'spawn.max_rate': '1', 'spawn.min_density': '0.5', 'spawn.max_density': '1',
    'server.itemdespawn': '300', 'server.corpsedespawn': '300', 'server.idlekick': '30', 'server.idlekickmode': '1',
    'server.idlekickadmins': 'False', 'server.tags': '', 'fps.limit': '256', 'server.tickrate': '10',
    'server.combatlogsize': '30', 'server.secure': 'True', 'antihack.enabled': 'True',
    'antihack.enforcementlevel': '1', 'antihack.maxviolation': '100',
  }),
);
// Like Rust, apply server.cfg at startup (lines "name value").
try {
  for (const line of fs.readFileSync(`server/${arg('+server.identity')}/cfg/server.cfg`, 'utf8').split('\n')) {
    const m = /^\s*([^\s#"]+)\s+"?([^"]*?)"?\s*$/.exec(line);
    if (m && convars.has(m[1].toLowerCase())) convars.set(m[1].toLowerCase(), m[2]);
  }
} catch {}
if (arg('+server.levelurl')) log(`Loading custom map from ${arg('+server.levelurl')}`);

const bans = new Map();
let banEndpoint = arg('+server.bansServerEndpoint') ?? '';
if (banEndpoint) log(`server.bansServerEndpoint: "${banEndpoint}"`);
const roles = new Map();
const cmdName = (cmd) => cmd.trim().split(/\s+/)[0];
/** Splits `banid 7656… "name" "reason"` into ['7656…', 'name', 'reason']. */
const quoted = (cmd) => [...cmd.trim().slice(cmdName(cmd).length).matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);

// Load existing cfg, like Rust does at startup.
{
  const dir = `server/${arg('+server.identity')}/cfg`;
  for (const file of ['bans.cfg', 'users.cfg']) {
    try {
      for (const line of fs.readFileSync(`${dir}/${file}`, 'utf8').split('\n')) {
        const [kind, id, name, reason] = [cmdName(line), ...quoted(line)];
        if (kind === 'banid') bans.set(id, { name, reason });
        if (kind === 'ownerid' || kind === 'moderatorid') roles.set(id, { name, role: kind });
      }
    } catch {}
  }
}

// --- Oxide-style permissions (oxide.* and c.*), replies shaped like Oxide's ---
const registeredPerms = ['kits.admin', 'kits.use', 'kits.vip', 'nteleportation.home', 'nteleportation.tpr', 'nteleportation.admin', 'vanish.allow', 'removertool.normal'];
const groups = new Map([
  ['default', { title: 'Default', perms: new Set(['kits.use', 'nteleportation.home']), users: new Set() }],
  ['admin', { title: 'Admin', perms: new Set(['kits.admin', 'vanish.allow']), users: new Set() }],
]);
const userPerms = new Map(); // steamId -> Set
const nameOf = (id) => players.find((p) => p.id === id)?.name ?? 'Unknown';

function permissions(verb, args) {
  const [a, b, c] = args;
  if (verb === 'show') {
    if (a === 'groups') return `Groups:\n${[...groups.keys()].join(', ')}`;
    if (a === 'perms') return `Permissions:\n${registeredPerms.join(', ')}`;
    if (a === 'group') {
      const g = groups.get(b);
      if (!g) return `Group '${b}' doesn't exist`;
      const people = [...g.users].map((id) => `${nameOf(id)} (${id})`);
      return `Group '${b}' players:\n${people.join(', ') || 'No players currently in group'}\nGroup '${b}' permissions:\n${[...g.perms].join(', ') || 'No permissions currently granted'}`;
    }
    if (a === 'user') {
      const mine = [...(userPerms.get(b) ?? [])];
      const inGroups = ['default', ...[...groups].filter(([, g]) => g.users.has(b)).map(([n]) => n)];
      return `User '${nameOf(b)}' permissions:\n${mine.join(', ') || 'No permissions currently granted'}\nUser '${nameOf(b)}' groups:\n${[...new Set(inGroups)].join(', ')}`;
    }
    return 'Syntax: oxide.show <groups|perms|group|user> [name]';
  }
  if (verb === 'grant' || verb === 'revoke') {
    if (!registeredPerms.includes(c)) return `Permission '${c}' doesn't exist`;
    if (a === 'group') {
      const g = groups.get(b);
      if (!g) return `Group '${b}' doesn't exist`;
      verb === 'grant' ? g.perms.add(c) : g.perms.delete(c);
      return `Group '${b}' ${verb === 'grant' ? 'granted' : 'revoked'} permission '${c}'`;
    }
    if (a === 'user') {
      const set = userPerms.get(b) ?? new Set();
      verb === 'grant' ? set.add(c) : set.delete(c);
      userPerms.set(b, set);
      return `Player '${nameOf(b)}' ${verb === 'grant' ? 'granted' : 'revoked'} permission '${c}'`;
    }
  }
  if (verb === 'group') {
    if (a === 'add') {
      if (groups.has(b)) return `Group '${b}' already exists`;
      groups.set(b, { title: c ?? b, perms: new Set(), users: new Set() });
      return `Group '${b}' created`;
    }
    if (a === 'remove') return groups.delete(b) ? `Group '${b}' deleted` : `Group '${b}' doesn't exist`;
  }
  if (verb === 'usergroup') {
    const g = groups.get(c);
    if (!g) return `Group '${c}' doesn't exist`;
    a === 'add' ? g.users.add(b) : g.users.delete(b);
    return `Player '${nameOf(b)}' ${a === 'add' ? 'added to' : 'removed from'} group '${c}'`;
  }
  return 'Invalid syntax';
}

function handle(cmd) {
  const [name, ...rest] = cmd.trim().split(/\s+/);
  const permCmd = /^(?:oxide|c)\.(show|grant|revoke|group|usergroup)$/i.exec(name);
  if (permCmd) return permissions(permCmd[1].toLowerCase(), quoted(cmd));
  switch (name.toLowerCase()) {
    case 'server.bansserverendpoint':
      banEndpoint = (quoted(cmd)[0] ?? '').trim();
      log(`server.bansServerEndpoint: "${banEndpoint}"`);
      return `server.bansServerEndpoint: "${banEndpoint}"`;
    case 'server.bansserverfailuremode':
      return `server.bansServerFailureMode: "${rest[0] ?? '0'}"`;
    case 'fake.join':
      // Joins right away (after the ban check) and never leaves on its own, so tests can rely on it.
      void admit({ id: rest[0], name: rest[1] ?? 'Tester', joined: Date.now(), pinned: true });
      return 'joining';
    // `fake.report <reporterId> <targetId> <type> <message…>`: an F7 report, as Rust sends it to RCON.
    case 'fake.report': {
      const [from, to, type, ...words] = rest;
      broadcast('Report', JSON.stringify({ PlayerId: from, PlayerName: nameOf(from), TargetId: to, TargetName: nameOf(to), Subject: `${type} report`, Message: words.join(' '), Type: type }));
      return 'ok';
    }
    // `fake.cheatreport <reporterId> <targetId> <text…>`: the older cheat report, which only shows in the log.
    case 'fake.cheatreport': {
      const [from, to, ...words] = rest;
      log(`${nameOf(from)}[${from}] reported ${to}: ${words.join(' ')}`);
      return 'ok';
    }
    case 'mutechat':
      log(`[FAKE] chat muted: ${rest[0]}`);
      return `Muted ${nameOf(rest[0])}`;
    case 'unmutechat':
      log(`[FAKE] chat unmuted: ${rest[0]}`);
      return `Unmuted ${nameOf(rest[0])}`;
    // `fake.chat <steamid> <message…>`: that player says something in global chat.
    case 'fake.chat': {
      const [id, ...words] = rest;
      broadcast('Chat', JSON.stringify({ Channel: 0, Message: words.join(' '), UserId: id, Username: nameOf(id) }));
      return 'ok';
    }
    case 'combatlog':
      return `time  attacker  target  weapon  ammo  area  distance\n12.3s  ${rest[0]}  NakedBob  rifle.ak  ammo.rifle  head  187.4m\n14.1s  ${rest[0]}  Bushman  rifle.ak  ammo.rifle  head  201.9m`;
    case 'fake.antihack': {
      const p = players.find((x) => x.id === rest[0]) ?? { name: 'Someone', id: rest[0] };
      log(`[AntiHack] Kicking ${p.name}[${p.id}] (FlyHack: 7 violations)`);
      return 'ok';
    }
    case 'serverinfo':
      return serverinfo();
    case 'playerlist':
      return JSON.stringify(
        players.map((p) => ({
          SteamID: p.id,
          DisplayName: p.name,
          Ping: 30 + Math.floor(Math.random() * 40),
          ConnectedSeconds: Math.floor((Date.now() - p.joined) / 1000),
          Health: 100,
        })),
      );
    case 'status':
      return `hostname: Fake server\nplayers : ${players.length} (50 max)\n` + players.map((p) => `${p.id} "${p.name}"`).join('\n');
    case 'say': {
      const text = rest.join(' ');
      log(`[CHAT] SERVER : ${text}`);
      broadcast('Chat', JSON.stringify({ Channel: 0, Message: text, UserId: '0', Username: 'SERVER' }));
      return '';
    }
    case 'quit':
      log('Saving world…');
      setTimeout(() => {
        log('Quitting');
        process.exit(0);
      }, 1500);
      return '';
    case 'fake.crash':
      setTimeout(() => process.exit(3), 200);
      return 'crashing…';
    case 'kick': {
      const id = rest[0];
      const before = players.length;
      players = players.filter((p) => p.id !== id && p.name !== id);
      return before === players.length ? `Player not found: ${id}` : `Kicked ${id}`;
    }
    case 'banid': {
      const [id, name, reason] = quoted(cmd);
      bans.set(id, { name, reason });
      players = players.filter((p) => p.id !== id);
      return `Kickbanned User: ${id} - ${name}`;
    }
    case 'unban':
      return bans.delete(rest[0]) ? `Unbanned User: ${rest[0]}` : `User ${rest[0]} isn't banned`;
    case 'ownerid':
    case 'moderatorid': {
      const [id, name] = quoted(cmd);
      roles.set(id, { name, role: cmdName(cmd) });
      return `Added ${cmdName(cmd) === 'ownerid' ? 'owner' : 'moderator'} ${name}, steamid ${id}`;
    }
    case 'removeowner':
    case 'removemoderator':
      roles.delete(rest[0]);
      return `Removed ${rest[0]}`;
    case 'server.writecfg': {
      const dir = `server/${arg('+server.identity')}/cfg`;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(`${dir}/bans.cfg`, [...bans].map(([id, b]) => `banid ${id} "${b.name}" "${b.reason}"`).join('\n') + '\n');
      fs.writeFileSync(
        `${dir}/users.cfg`,
        [...roles].map(([id, r]) => `${r.role === 'ownerid' ? 'ownerid' : 'moderatorid'} ${id} "${r.name}" ""`).join('\n') + '\n',
      );
      return 'Config Saved';
    }
    case 'server.save':
      log('Saving complete');
      return 'Saved';
    case 'oxide.reload':
    case 'c.reload':
      log(`Loaded plugin ${rest[0]} v1.0.0 by fake`);
      return `Reloaded plugin ${rest[0]}`;
    default: {
      // Convars: `name` reads, `name value` sets, both answer `name: "value"` like Rust.
      const key = name.toLowerCase();
      if (convars.has(key)) {
        if (rest.length) convars.set(key, (quoted(cmd)[0] ?? rest.join(' ')).replace(/^"|"$/g, ''));
        return `${key}: "${convars.get(key)}"`;
      }
      return `Command not found: ${name}`;
    }
  }
}


/** Like Rust: ask the centralized ban endpoint (if set) before letting someone in. */
async function admit(p) {
  if (banEndpoint) {
    try {
      const url = banEndpoint + (banEndpoint.endsWith('/') || banEndpoint.endsWith('=') ? '' : '/') + p.id;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (res.status === 200) {
        const ban = await res.json();
        log(`Rejecting connection - ${p.name}[${p.id}] is banned: ${ban.reason}`);
        return;
      }
    } catch (e) {
      log(`Ban check failed for ${p.id}: ${e.message} (failure mode 0: letting them in)`);
    }
  }
  if (players.some((x) => x.id === p.id)) return;
  players.push(p);
  log(`${p.name}[${p.id}] has entered the game`);
}

function startRcon() {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: rconPort });
  wss.on('connection', (ws, req) => {
    if (req.url !== `/${encodeURIComponent(password)}`) return ws.close();
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      log(`[RCON][127.0.0.1] ${msg.Message}`);
      ws.send(JSON.stringify({ Identifier: msg.Identifier, Message: handle(String(msg.Message ?? '')), Type: 'Generic' }));
    });
  });

  // Players come and go, and sometimes chat.
  setInterval(() => {
    if (players.filter((p) => !p.pinned).length < names.length && Math.random() < 0.6) {
      const name = names.find((n) => !players.some((p) => p.name === n));
      void admit({ id: String(76561198000000000n + BigInt(Math.floor(Math.random() * 1e9))), name, joined: Date.now() });
    } else if (players.some((p) => !p.pinned) && Math.random() < 0.3) {
      const leavers = players.filter((p) => !p.pinned);
      const p = leavers[Math.floor(Math.random() * leavers.length)];
      players.splice(players.indexOf(p), 1);
      log(`${p.name}[${p.id}] disconnecting: disconnect`);
    }
    if (players.length && Math.random() < 0.5) {
      const p = players[Math.floor(Math.random() * players.length)];
      const text = ['anyone got scrap?', 'raid at B12!', 'friendly?', 'gg'][Math.floor(Math.random() * 4)];
      log(`[CHAT] ${p.name}[${p.id}] : ${text}`);
      broadcast('Chat', JSON.stringify({ Channel: 0, Message: text, UserId: p.id, Username: p.name }));
    }
  }, 4000);
}
