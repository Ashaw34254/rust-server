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

const bans = new Map();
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

function handle(cmd) {
  const [name, ...rest] = cmd.trim().split(/\s+/);
  switch (name) {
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
    case 'oxide.reload':
    case 'c.reload':
      log(`Loaded plugin ${rest[0]} v1.0.0 by fake`);
      return `Reloaded plugin ${rest[0]}`;
    default:
      return `Command not found: ${name}`;
  }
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
    if (players.length < names.length && Math.random() < 0.6) {
      const name = names.find((n) => !players.some((p) => p.name === n));
      const p = { id: String(76561198000000000n + BigInt(Math.floor(Math.random() * 1e9))), name, joined: Date.now() };
      players.push(p);
      log(`${p.name}[${p.id}] has entered the game`);
    } else if (players.length && Math.random() < 0.3) {
      const p = players.splice(Math.floor(Math.random() * players.length), 1)[0];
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
