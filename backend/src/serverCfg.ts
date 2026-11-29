import fs from 'node:fs';
import path from 'node:path';
import { banEndpointConvars } from './banlists.js';
import { paths } from './paths.js';
import type { Settings } from './settings.js';

const CUSTOM_MARKER = '# --- Custom lines below are kept by RustDeck ---';

/** Convars RustDeck writes itself (Settings page / launch options). The custom section must not override them. */
export const MANAGED_CONVARS = new Set([
  'server.hostname',
  'server.description',
  'server.url',
  'server.headerimage',
  'server.maxplayers',
  'server.pve',
  'server.saveinterval',
  'server.identity',
  'server.ip',
  'server.port',
  'server.queryport',
  'server.level',
  'server.levelurl',
  'server.seed',
  'server.worldsize',
  'rcon.web',
  'rcon.ip',
  'rcon.port',
  'rcon.password',
  'app.port',
  'server.bansserverendpoint',
  'server.bansserverfailuremode',
  'server.bansservertimeout',
]);

const cfgFile = (identity: string) => path.join(paths.identityDir(identity), 'cfg', 'server.cfg');

function splitCfg(identity: string): { custom: string } {
  const file = cfgFile(identity);
  if (!fs.existsSync(file)) return { custom: '' };
  const existing = fs.readFileSync(file, 'utf8');
  const idx = existing.indexOf(CUSTOM_MARKER);
  return { custom: idx >= 0 ? existing.slice(idx + CUSTOM_MARKER.length).replace(/^\r?\n/, '') : '' };
}

function managedLines(s: Settings): string[] {
  return [
    '# Managed by RustDeck. Lines above the custom marker are rewritten on every start.',
    `server.hostname "${s.hostname}"`,
    `server.description "${s.description}"`,
    `server.url "${s.url}"`,
    `server.headerimage "${s.headerImage}"`,
    `server.maxplayers ${s.maxPlayers}`,
    `server.pve ${s.pve}`,
    `server.saveinterval ${s.saveInterval}`,
  ];
}

/**
 * Writes server/<identity>/cfg/server.cfg. Rust reads this at startup and it wins over
 * command-line values, so every setting the dashboard edits is written here.
 * Anything below CUSTOM_MARKER (the config editor's section) is kept as it is.
 */
export function writeServerCfg(s: Settings, custom = splitCfg(s.identity).custom): string {
  const file = cfgFile(s.identity);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [...managedLines(s), '', CUSTOM_MARKER, custom.replace(/\s+$/, '') + '\n'].join('\n'));
  return file;
}

/** The custom section's text (what the config editor edits). */
export function readCustomCfg(s: Settings): string {
  return splitCfg(s.identity).custom;
}

/** The read-only managed part, to show next to the editor. */
export function managedCfgText(s: Settings): string {
  return managedLines(s).join('\n');
}

/** Startup-only values go on the command line, since they must be known before the map loads. */
export function buildLaunchArgs(s: Settings, logFile: string): string[] {
  // A custom map (server.levelurl) replaces the procedural map's level, seed and size.
  const map = s.levelUrl
    ? ['+server.levelurl', s.levelUrl]
    : ['+server.level', 'Procedural Map', '+server.seed', String(s.seed), '+server.worldsize', String(s.worldSize)];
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
    ...map,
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
