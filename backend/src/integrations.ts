import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from './errors.js';
import { configDir } from './paths.js';

/**
 * Secrets for outside services (Steam, RustMaps, Discord) and alert preferences.
 * Machine-wide in configDir, owner-only through the API, and never sent back to the browser
 * in full (only a masked hint).
 */
export const ALERT_EVENTS = {
  suspicious: 'Suspicious player joined (Steam bans, new account, ban-list hit)',
  antihack: 'AntiHack kicked or flagged a player',
  bans: 'A player was banned or unbanned',
  crash: 'The server crashed or went offline unexpectedly',
  online: 'The server came online',
  maintenance: 'Wipes, updates and restarts finished (or failed)',
  performance: 'Performance problems: low server FPS, memory almost full, disk almost full',
  backupFailed: 'A backup failed',
} as const;
export type AlertEvent = keyof typeof ALERT_EVENTS;

interface Integrations {
  /** Read-only GitHub token, only needed when RustDeck updates from a private repository. */
  githubToken: string | null;
  steamApiKey: string | null;
  rustmapsApiKey: string | null;
  discordWebhook: string | null;
  discordBotToken: string | null;
  discordGuildId: string | null;
  discordChatChannelId: string | null;
  discordStaffRoleId: string | null;
  discordStatusChannelId: string | null;
  /** A second webhook for a PUBLIC channel (wipe announcements for players). */
  publicWebhook: string | null;
  /** Announce scheduled wipes there: 24 h before, 1 h before, and when live. */
  announceWipes: boolean;
  alerts: Record<AlertEvent, boolean>;
  screening: {
    /** Flag game bans (EAC bans in Rust count) newer than this many days. 0 = any age. */
    gameBanDays: number;
    /** Flag accounts younger than this many days (only visible on public profiles). */
    newAccountDays: number;
    flagVac: boolean;
    flagPrivateProfile: boolean;
  };
}

const file = () => path.join(configDir, 'integrations.json');

const defaults = (): Integrations => ({
  githubToken: null,
  steamApiKey: null,
  rustmapsApiKey: null,
  discordWebhook: null,
  discordBotToken: null,
  discordGuildId: null,
  discordChatChannelId: null,
  discordStaffRoleId: null,
  discordStatusChannelId: null,
  publicWebhook: null,
  announceWipes: true,
  alerts: { suspicious: true, antihack: true, bans: true, crash: true, online: false, maintenance: true, performance: true, backupFailed: true },
  screening: { gameBanDays: 365, newAccountDays: 30, flagVac: true, flagPrivateProfile: false },
});

let current: Integrations | null = null;

export function integrations(): Integrations {
  if (!current) {
    try {
      const stored = JSON.parse(fs.readFileSync(file(), 'utf8')) as Partial<Integrations>;
      const d = defaults();
      current = { ...d, ...stored, alerts: { ...d.alerts, ...stored.alerts }, screening: { ...d.screening, ...stored.screening } };
    } catch {
      current = defaults();
    }
  }
  return current;
}

function save(): void {
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(current, null, 2), { mode: 0o600 });
}

const mask = (s: string | null) => (s ? `••••${s.slice(-4)}` : null);

/** What the browser sees: secrets masked. */
export function integrationsView() {
  const i = integrations();
  return {
    githubToken: mask(i.githubToken),
    steamApiKey: mask(i.steamApiKey),
    rustmapsApiKey: mask(i.rustmapsApiKey),
    discordWebhook: i.discordWebhook ? i.discordWebhook.replace(/\/[^/]+$/, '/••••') : null,
    discordBotToken: mask(i.discordBotToken),
    discordGuildId: i.discordGuildId,
    discordChatChannelId: i.discordChatChannelId,
    discordStaffRoleId: i.discordStaffRoleId,
    discordStatusChannelId: i.discordStatusChannelId,
    publicWebhook: i.publicWebhook ? i.publicWebhook.replace(/\/[^/]+$/, '/••••') : null,
    announceWipes: i.announceWipes,
    alerts: i.alerts,
    alertLabels: ALERT_EVENTS,
    screening: i.screening,
  };
}

const DISCORD_WEBHOOK_RE = /^https:\/\/(discord\.com|discordapp\.com|canary\.discord\.com|ptb\.discord\.com)\/api\/webhooks\/\d+\/[\w-]+$/;
// Automated tests point webhooks at a local mock. Never enabled in normal use.
const TEST_WEBHOOK_RE = /^http:\/\/127\.0\.0\.1:\d+\/api\/webhooks\/\d+\/[\w-]+$/;
const WEBHOOK_RE = { test: (s: string) => DISCORD_WEBHOOK_RE.test(s) || (process.env.RUSTDECK_ALLOW_TEST_WEBHOOKS === '1' && TEST_WEBHOOK_RE.test(s)) };

/** Saves changes. A secret field of "" clears it, and undefined leaves it alone. */
export function updateIntegrations(patch: {
  githubToken?: unknown;
  steamApiKey?: unknown;
  rustmapsApiKey?: unknown;
  discordWebhook?: unknown;
  discordBotToken?: unknown;
  discordGuildId?: unknown;
  discordChatChannelId?: unknown;
  discordStaffRoleId?: unknown;
  discordStatusChannelId?: unknown;
  publicWebhook?: unknown;
  announceWipes?: unknown;
  alerts?: unknown;
  screening?: unknown;
}): void {
  const i = integrations();
  const rustmapsApiKey = patch.rustmapsApiKey === undefined ? undefined : String(patch.rustmapsApiKey).trim();
  if (rustmapsApiKey && (rustmapsApiKey.length < 8 || rustmapsApiKey.length > 256 || /\s/.test(rustmapsApiKey))) {
    throw new HttpError(400, 'That does not look like a RustMaps API key.');
  }
  const botToken =
    patch.discordBotToken === undefined
      ? undefined
      : String(patch.discordBotToken).trim();
  if (botToken && (botToken.length < 20 || botToken.length > 256 || /\s/.test(botToken))) {
    throw new HttpError(400, 'That does not look like a Discord bot token.');
  }
  const snowflake = (value: unknown, label: string): string | null => {
    const id = String(value ?? '').trim();
    if (id && !/^\d{17,20}$/.test(id)) throw new HttpError(400, `${label} must be a Discord ID (17-20 digits).`);
    return id || null;
  };
  const guildId = patch.discordGuildId === undefined ? undefined : snowflake(patch.discordGuildId, 'Discord server ID');
  const chatChannelId = patch.discordChatChannelId === undefined ? undefined : snowflake(patch.discordChatChannelId, 'Discord chat channel ID');
  const staffRoleId = patch.discordStaffRoleId === undefined ? undefined : snowflake(patch.discordStaffRoleId, 'Discord staff role ID');
  const statusChannelId = patch.discordStatusChannelId === undefined ? undefined : snowflake(patch.discordStatusChannelId, 'Discord status channel ID');
  if (patch.githubToken !== undefined) {
    const t = String(patch.githubToken).trim();
    if (t && !/^(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})$/.test(t)) throw new HttpError(400, 'That does not look like a GitHub token (ghp_… or github_pat_…).');
    i.githubToken = t || null;
  }
  if (patch.steamApiKey !== undefined) {
    const key = String(patch.steamApiKey).trim();
    if (key && !/^[0-9A-Fa-f]{32}$/.test(key)) throw new HttpError(400, 'A Steam Web API key is 32 letters/numbers (0-9, A-F).');
    i.steamApiKey = key || null;
  }
  if (rustmapsApiKey !== undefined) i.rustmapsApiKey = rustmapsApiKey || null;
  if (patch.discordWebhook !== undefined) {
    const url = String(patch.discordWebhook).trim();
    if (url && !WEBHOOK_RE.test(url)) throw new HttpError(400, 'That is not a Discord webhook URL (https://discord.com/api/webhooks/…).');
    i.discordWebhook = url || null;
  }
  if (botToken !== undefined) i.discordBotToken = botToken || null;
  if (guildId !== undefined) i.discordGuildId = guildId;
  if (chatChannelId !== undefined) i.discordChatChannelId = chatChannelId;
  if (staffRoleId !== undefined) i.discordStaffRoleId = staffRoleId;
  if (statusChannelId !== undefined) i.discordStatusChannelId = statusChannelId;
  if (patch.publicWebhook !== undefined) {
    const url = String(patch.publicWebhook).trim();
    if (url && !WEBHOOK_RE.test(url)) throw new HttpError(400, 'That is not a Discord webhook URL (https://discord.com/api/webhooks/…).');
    if (url && url === i.discordWebhook) throw new HttpError(400, 'Use a different channel than the staff alerts. This one is public.');
    i.publicWebhook = url || null;
  }
  if (typeof patch.announceWipes === 'boolean') i.announceWipes = patch.announceWipes;
  if (patch.alerts && typeof patch.alerts === 'object') {
    for (const k of Object.keys(ALERT_EVENTS) as AlertEvent[]) {
      const v = (patch.alerts as Record<string, unknown>)[k];
      if (typeof v === 'boolean') i.alerts[k] = v;
    }
  }
  if (patch.screening && typeof patch.screening === 'object') {
    const s = patch.screening as Record<string, unknown>;
    const int = (v: unknown, max: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : undefined);
    i.screening.gameBanDays = int(s.gameBanDays, 36500) ?? i.screening.gameBanDays;
    i.screening.newAccountDays = int(s.newAccountDays, 3650) ?? i.screening.newAccountDays;
    if (typeof s.flagVac === 'boolean') i.screening.flagVac = s.flagVac;
    if (typeof s.flagPrivateProfile === 'boolean') i.screening.flagPrivateProfile = s.flagPrivateProfile;
  }
  save();
}
