import crypto from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { HttpError } from './errors.js';
import { log } from './logs.js';
import { paths } from './paths.js';

// Values end up inside quoted strings in server.cfg, so quotes and line breaks are not allowed.
const cfgText = (max: number) =>
  z.string().max(max).regex(/^[^"\r\n\t]*$/, 'must not contain quotes or line breaks');
const port = z.number().int().min(1024).max(65535);

export const settingsSchema = z
  .object({
    identity: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/, 'letters, numbers, - and _ only (max 32)'),
    hostname: cfgText(64).min(1, 'is required'),
    description: cfgText(500),
    url: cfgText(200),
    headerImage: cfgText(300),
    maxPlayers: z.number().int().min(1).max(500),
    worldSize: z.number().int().min(1000).max(6000),
    seed: z.number().int().min(0).max(2147483647),
    /** Custom map download URL (server.levelurl). Empty = procedural map from seed + size. */
    levelUrl: z
      .string()
      .max(500)
      .regex(/^(|https?:\/\/[^\s"]+)$/, 'must be an http(s) link to the .map file (no spaces or quotes)'),
    /** Map to use at the next wipe (picked from the map previews). Cleared once used. */
    nextMap: z.object({ seed: z.number().int().min(1).max(2147483647), size: z.number().int().min(1000).max(6000) }).nullable(),
    pve: z.boolean(),
    saveInterval: z.number().int().min(60).max(3600),
    port,
    queryPort: port,
    rconPort: port,
    appPort: port,
    rconPassword: z
      .string()
      .min(8, 'must be at least 8 characters')
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/, 'letters, numbers, - and _ only'),
    autoRestart: z.boolean(),
    branch: z.enum(['public', 'staging']),
    modFramework: z.enum(['vanilla', 'oxide', 'carbon']),
    /** Changes the networking advice: cloud firewall (vps) or router port forwarding (home). */
    hostType: z.enum(['vps', 'home']),
    /** Start the game server whenever RustDeck starts (e.g. after a VPS reboot). */
    autoStart: z.boolean(),
    /** How many automatic backups to keep (manual ones are never pruned). */
    backupKeep: z.number().int().min(1).max(200),
    /** False until the setup wizard is finished or skipped. */
    setupComplete: z.boolean(),
  })
  .superRefine((s, ctx) => {
    const ports = [s.port, s.queryPort, s.rconPort, s.appPort];
    if (new Set(ports).size !== ports.length) {
      ctx.addIssue({ code: 'custom', path: ['port'], message: 'all four ports must be different' });
    }
  });

export type Settings = z.infer<typeof settingsSchema>;

function defaults(): Settings {
  return {
    identity: 'rustdeck',
    hostname: 'My RustDeck Server',
    description: 'Powered by RustDeck',
    url: '',
    headerImage: '',
    maxPlayers: 50,
    worldSize: 3500,
    seed: crypto.randomInt(1, 2147483647),
    levelUrl: '',
    nextMap: null,
    pve: false,
    saveInterval: 300,
    port: 28015,
    queryPort: 28017,
    rconPort: 28016,
    appPort: 28082,
    rconPassword: crypto.randomBytes(18).toString('base64url'),
    autoRestart: true,
    branch: 'public',
    modFramework: 'vanilla',
    hostType: 'home',
    autoStart: false,
    backupKeep: 14,
    setupComplete: false,
  };
}

function formatIssues(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join('.') || 'settings'} ${i.message}`).join('; ');
}

let current: Settings;

function save(s: Settings): void {
  const tmp = `${paths.settingsFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, paths.settingsFile);
}

export function loadSettings(): Settings {
  fs.mkdirSync(paths.home, { recursive: true });
  let stored: unknown = {};
  if (fs.existsSync(paths.settingsFile)) {
    try {
      stored = JSON.parse(fs.readFileSync(paths.settingsFile, 'utf8'));
    } catch {
      stored = null;
    }
  }
  const parsed = settingsSchema.safeParse({ ...defaults(), ...(stored as object) });
  if (parsed.success) {
    current = parsed.data;
  } else {
    const backup = `${paths.settingsFile}.bad-${Date.now()}`;
    if (fs.existsSync(paths.settingsFile)) fs.renameSync(paths.settingsFile, backup);
    log('rustdeck', `Settings file was invalid, so defaults were used. The old file was saved as ${backup}`);
    current = defaults();
  }
  // Saving right away pins the generated seed and RCON password.
  save(current);
  return current;
}

export function getSettings(): Settings {
  return current;
}

export function updateSettings(patch: unknown): Settings {
  if (typeof patch !== 'object' || patch === null) throw new HttpError(400, 'Expected a JSON object');
  const parsed = settingsSchema.safeParse({ ...current, ...patch });
  if (!parsed.success) throw new HttpError(400, formatIssues(parsed.error));
  current = parsed.data;
  save(current);
  return current;
}
