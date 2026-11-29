import fs from 'node:fs';
import { banEndpointConvars } from './banlists.js';
import path from 'node:path';
import { paths } from './paths.js';
import type { Settings } from './settings.js';

const CUSTOM_MARKER = '# --- Custom lines below are kept by RustDeck ---';

/**
 * Writes server/<identity>/cfg/server.cfg. Rust reads this at startup and it wins over
 * command-line values, so every setting the dashboard edits is written here.
 * Anything below CUSTOM_MARKER is preserved so people can add their own convars.
 */
export function writeServerCfg(s: Settings): string {
  const cfgDir = path.join(paths.identityDir(s.identity), 'cfg');
  const file = path.join(cfgDir, 'server.cfg');
  fs.mkdirSync(cfgDir, { recursive: true });

  let custom = '';
  if (fs.existsSync(file)) {
    const existing = fs.readFileSync(file, 'utf8');
    const idx = existing.indexOf(CUSTOM_MARKER);
    if (idx >= 0) custom = existing.slice(idx + CUSTOM_MARKER.length).replace(/^\r?\n/, '');
  }

  const lines = [
    '# Managed by RustDeck. Lines above the custom marker are rewritten on every start.',
    `server.hostname "${s.hostname}"`,
    `server.description "${s.description}"`,
    `server.url "${s.url}"`,
    `server.headerimage "${s.headerImage}"`,
    `server.maxplayers ${s.maxPlayers}`,
    `server.pve ${s.pve}`,
    `server.saveinterval ${s.saveInterval}`,
    '',
    CUSTOM_MARKER,
    custom,
  ];
  fs.writeFileSync(file, lines.join('\n'));
  return file;
}

/** Startup-only values go on the command line, since they must be known before the map loads. */
export function buildLaunchArgs(s: Settings, logFile: string): string[] {
  return [
    '-batchmode',
    '-nographics',
    '-logfile',
    logFile,
    '+server.identity',
    s.identity,
    '+server.ip',
    '0.0.0.0',
    '+server.port',
    String(s.port),
    '+server.queryport',
    String(s.queryPort),
    '+server.level',
    'Procedural Map',
    '+server.seed',
    String(s.seed),
    '+server.worldsize',
    String(s.worldSize),
    '+rcon.web',
    '1',
    // RCON only listens on this PC. The dashboard is the remote-control surface.
    '+rcon.ip',
    '127.0.0.1',
    '+rcon.port',
    String(s.rconPort),
    '+rcon.password',
    s.rconPassword,
    '+app.port',
    String(s.appPort),
    // Shared ban lists: Rust asks RustDeck about each joining player (only if a list is on).
    ...banEndpointConvars(),
  ];
}
