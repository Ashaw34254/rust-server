import { loadAccess } from './access.js';
import { applyRemote, buildApp } from './app.js';
import { errorMessage } from './errors.js';
import { isServerInstalled } from './installer.js';
import { log } from './logs.js';
import { startServer } from './mods.js';
import { flushPlayers } from './players.js';
import { paths } from './paths.js';
import { rcon, type RconBroadcast } from './rconClient.js';
import { server } from './serverManager.js';
import { getSettings, loadSettings } from './settings.js';

const PORT = Number(process.env.PORT ?? 8080);

try {
  loadAccess();
  loadSettings();
} catch (err) {
  console.error(`RustDeck could not create its data folder at ${paths.home}: ${errorMessage(err)}`);
  console.error('Set the RUSTDECK_HOME environment variable to a folder you can write to.');
  process.exit(1);
}

// Chat arrives as RCON broadcasts whose Message is JSON.
rcon.on('broadcast', (b: RconBroadcast) => {
  if (b.type !== 'Chat') return;
  try {
    const c = JSON.parse(b.message) as { Channel?: number; Username?: string; Message?: string };
    const channel = c.Channel === 1 ? 'Team' : 'Global';
    log('chat', `[${channel}] ${c.Username ?? 'Unknown'}: ${c.Message ?? ''}`);
  } catch {
    log('chat', b.message);
  }
});

await server.init();

const local = await buildApp('local');
await local.listen({ host: '127.0.0.1', port: PORT });
await applyRemote();

log('rustdeck', `RustDeck is running. Data folder: ${paths.home}`);
console.log(`\n  RustDeck dashboard: http://localhost:${PORT}\n  Data folder:        ${paths.home}\n`);

// After a reboot (or a RustDeck restart) bring the game server back if asked to.
if (getSettings().autoStart && !server.running && isServerInstalled()) {
  try {
    log('rustdeck', 'Auto-start is on, so the server is starting.');
    startServer();
  } catch (err) {
    log('rustdeck', `Auto-start failed: ${errorMessage(err)}`);
  }
}

// Closing RustDeck leaves the game server running. The next launch re-attaches to it.
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (server.running) console.log('RustDeck is closing. The Rust server keeps running and will be re-attached next time.');
    flushPlayers();
    void local.close().finally(() => process.exit(0));
  });
}
