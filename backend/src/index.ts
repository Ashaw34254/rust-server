import { loadAccess } from './access.js';
import { applyRemote, buildApp, renewIfDue } from './app.js';
import { isWorker, startWorkers, stopWorkers } from './servers.js';
import { setOnlineProvider } from './banlists.js';
import { checkMessage } from './chatmod.js';
import { onChat as voteCommand } from './listing.js';
import { discordBot } from './discordBot.js';
import './offsite.js'; // uploads each new backup off-site when set up
import { errorMessage } from './errors.js';
import { isServerInstalled } from './installer.js';
import { log, logFilePath, writeLogFile } from './logs.js';
import { startServer } from './mods.js';
import { paths } from './paths.js';
import { flushPlayers } from './players.js';
import { rcon, type RconBroadcast } from './rconClient.js';
import { dashboardPort as PORT, version } from './runtime.js';
import { flushScreening } from './screening.js';
import { server } from './serverManager.js';
import { getSettings, loadSettings } from './settings.js';
import { addChat, closeAllSessions, compact, trackSessions } from './history.js';
import { stats } from './stats.js';

writeLogFile(`RustDeck ${version} starting (pid ${process.pid}, node ${process.version})`);

// At boot RustDeck runs with no console, so a crash has to land in the log file. The boot
// task then restarts it. The game server is a separate process and keeps running.
const fatal = (kind: string) => (err: unknown) => {
  writeLogFile(`FATAL ${kind}: ${err instanceof Error ? err.stack : String(err)}`);
  console.error(err);
  flushAll();
  process.exit(1);
};
process.on('uncaughtException', fatal('uncaught exception'));
// A rejected promise nobody handled is a bug, but not worth restarting the dashboard over.
process.on('unhandledRejection', (err) => {
  writeLogFile(`Unhandled promise rejection: ${err instanceof Error ? err.stack : String(err)}`);
  log('rustdeck', `Internal error: ${errorMessage(err)}`);
});

function flushAll(): void {
  try {
    flushPlayers();
    flushScreening();
  } catch {
    // best effort
  }
}

try {
  loadAccess();
  loadSettings();
} catch (err) {
  const msg = `RustDeck could not create its data folder at ${paths.home}: ${errorMessage(err)}`;
  writeLogFile(msg);
  console.error(`${msg}\nSet the RUSTDECK_HOME environment variable to a folder you can write to.`);
  process.exit(1);
}

setOnlineProvider(() => stats.players.map((p) => p.steamId));

// Long-term history (SQLite in the data folder): player sessions, and tidy old data at startup.
stats.on('players', (players: { steamId: string; name: string }[]) => trackSessions(players));
server.on('exited', () => closeAllSessions());
compact();

// Chat arrives as RCON broadcasts whose Message is JSON.
rcon.on('broadcast', (b: RconBroadcast) => {
  if (b.type !== 'Chat') return;
  try {
    const c = JSON.parse(b.message) as { Channel?: number; Username?: string; Message?: string; UserId?: string | number };
    const channel = c.Channel === 1 ? 'Team' : 'Global';
    log('chat', `[${channel}] ${c.Username ?? 'Unknown'}: ${c.Message ?? ''}`);
    // Kept per player for their profile page (30 days).
    addChat(String(c.UserId ?? ''), c.Username ?? 'Unknown', channel, c.Message ?? '');
    // "!vote": check the listing sites and hand out the reward. Not copied to Discord.
    if (voteCommand(String(c.UserId ?? ''), c.Username ?? 'Unknown', c.Message ?? '')) return;
    // The chat filter: strikes, mutes, kicks. Filtered messages aren't copied to Discord.
    const filtered = checkMessage(String(c.UserId ?? ''), c.Username ?? 'Unknown', c.Message ?? '');
    // Global chat from real players goes to the Discord chat channel (team chat stays private).
    if (!filtered && channel === 'Global' && /^7656119\d{10}$/.test(String(c.UserId ?? ''))) discordBot.relayGameChat(c.Username ?? 'Unknown', c.Message ?? '');
  } catch {
    log('chat', b.message);
  }
});

await server.init();

const local = await buildApp('local');
try {
  await local.listen({ host: '127.0.0.1', port: PORT });
} catch (err) {
  const inUse = (err as NodeJS.ErrnoException).code === 'EADDRINUSE';
  const msg = inUse
    ? `Port ${PORT} is already in use. Is RustDeck already running (maybe as the boot task)? Close it or set PORT in .env.`
    : `Could not start the dashboard: ${errorMessage(err)}`;
  writeLogFile(msg);
  console.error(`\n  ${msg}\n`);
  process.exit(inUse ? 2 : 1);
}
await applyRemote();
void renewIfDue();
discordBot.apply();
startWorkers(); // the other servers, each in its own process (none unless added)

log('rustdeck', `RustDeck ${version} is running. Data folder: ${paths.home}`);
console.log(
  `\n  RustDeck ${version}\n  Dashboard:   http://localhost:${PORT}\n  Data folder: ${paths.home}\n  Log file:    ${logFilePath}\n`,
);

// After a reboot (or a RustDeck restart) bring the game server back if asked to.
if (getSettings().autoStart && !server.running && isServerInstalled()) {
  log('rustdeck', 'Auto-start is on, so the server is starting.');
  startServer().catch((err) => log('rustdeck', `Auto-start failed: ${errorMessage(err)}`));
}

// Closing RustDeck leaves the game server running. The next launch re-attaches to it.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) {
  process.on(sig, () => {
    if (server.running) console.log('RustDeck is closing. The Rust server keeps running and will be re-attached next time.');
    writeLogFile(`Stopping (${sig}).`);
    flushAll();
    if (!isWorker) stopWorkers();
    void local.close().finally(() => process.exit(0));
  });
}
