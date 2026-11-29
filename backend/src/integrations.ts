import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from './errors.js';
import { configDir } from './paths.js';

/**
 * Secrets for outside services (Steam Web API key, Discord webhook) and alert preferences.
 * Machine-wide in configDir, owner-only through the API, and never sent back to the browser
 * in full (only a masked hint).
 */
export const ALERT_EVENTS = {
  suspicious: 'Suspicious player joined (Steam bans, new account, ban-list hit)',
  antihack: 'AntiHack kicked or flagged a player',
  bans: 'A player was banned or unbanned',
  reports: 'A player sent an F7 report',
  chat: 'The chat filter muted or kicked someone, or staff muted someone',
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
  /** RustMaps API key (rustmaps.com → Account → API), for map images and seed previews. */
  rustmapsApiKey: string | null;
  discordWebhook: string | null;
  /** A second webhook for a PUBLIC channel (wipe announcements for players). */
  publicWebhook: string | null;
  /** Announce scheduled wipes there: 24 h before, 1 h before, and when live. */
  announceWipes: boolean;
  alerts: Record<AlertEvent, boolean>;
  /** Two-way Discord bot (gateway connection): chat bridge, slash commands, live status message. */
  bot: BotConfig;
  /** Copies of each backup in S3-compatible storage (Amazon S3, Cloudflare R2, Backblaze B2, MinIO…). */
  offsite: OffsiteConfig;
  /** Server listing sites: vote rewards. */
  listing: ListingConfig;
  screening: {
    /** Flag game bans (EAC bans in Rust count) newer than this many days. 0 = any age. */
    gameBanDays: number;
    /** Flag accounts younger than this many days (only visible on public profiles). */
    newAccountDays: number;
    flagVac: boolean;
    flagPrivateProfile: boolean;
  };
}

export interface BotConfig {
  token: string | null;
  /** In-game global chat is mirrored here, and messages typed here go to the game. */
  chatChannelId: string | null;
  /** One message here is kept up to date with the server's status. */
  statusChannelId: string | null;
  statusMessageId: string | null;
  /** Discord role allowed to /kick, /ban, /unban and /say. Discord administrators always can. */
  modRoleId: string | null;
  /** Discord role allowed to /restart as well. */
  adminRoleId: string | null;
  bridgeChat: boolean;
}

export interface ListingConfig {
  /** What players type in chat to claim a vote reward. Empty = off. */
  voteCommand: string;
  /** RCON commands run once per claimed vote. {steamid} and {name} are filled in. */
  rewards: string[];
  sites: Partial<Record<'rustServersNet' | 'rustServersGg' | 'bestServers', { id: string; key: string }>>;
}

export interface OffsiteConfig {
  enabled: boolean;
  /** e.g. https://<account>.r2.cloudflarestorage.com or https://s3.eu-central-003.backblazeb2.com */
  endpoint: string | null;
  region: string;
  bucket: string | null;
  /** Folder inside the bucket, e.g. "rustdeck/". */
  prefix: string;
  accessKeyId: string | null;
  secretAccessKey: string | null;
  /** Automatic backups to keep off-site (manual uploads are never removed). */
  keep: number;
  /** Also upload manual backups. */
  uploadManual: boolean;
}

const file = () => path.join(configDir, 'integrations.json');

const defaults = (): Integrations => ({
  githubToken: null,
  steamApiKey: null,
  rustmapsApiKey: null,
  discordWebhook: null,
  publicWebhook: null,
  announceWipes: true,
  listing: { voteCommand: '!vote', rewards: ['inventory.giveto {steamid} scrap 100'], sites: {} },
  offsite: { enabled: false, endpoint: null, region: 'auto', bucket: null, prefix: 'rustdeck/', accessKeyId: null, secretAccessKey: null, keep: 30, uploadManual: true },
  bot: { token: null, chatChannelId: null, statusChannelId: null, statusMessageId: null, modRoleId: null, adminRoleId: null, bridgeChat: true },
  alerts: { suspicious: true, antihack: true, bans: true, reports: true, chat: true, crash: true, online: false, maintenance: true, performance: true, backupFailed: true },
  screening: { gameBanDays: 365, newAccountDays: 30, flagVac: true, flagPrivateProfile: false },
});

let current: Integrations | null = null;

export function integrations(): Integrations {
  if (!current) {
    try {
      const stored = JSON.parse(fs.readFileSync(file(), 'utf8')) as Partial<Integrations>;
      const d = defaults();
      current = { ...d, ...stored, alerts: { ...d.alerts, ...stored.alerts }, bot: { ...d.bot, ...stored.bot }, offsite: { ...d.offsite, ...stored.offsite }, listing: { ...d.listing, ...stored.listing }, screening: { ...d.screening, ...stored.screening } };
    } catch {
      current = defaults();
    }
  }
  return current;
}

export function save(): void {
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
    publicWebhook: i.publicWebhook ? i.publicWebhook.replace(/\/[^/]+$/, '/••••') : null,
    announceWipes: i.announceWipes,
    alerts: i.alerts,
    bot: { ...i.bot, token: mask(i.bot.token) },
    offsite: { ...i.offsite, secretAccessKey: mask(i.offsite.secretAccessKey) },
    listing: {
      ...i.listing,
      sites: Object.fromEntries(Object.entries(i.listing.sites).map(([k, v]) => [k, v && { id: v.id, key: mask(v.key) }])),
    },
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
  publicWebhook?: unknown;
  announceWipes?: unknown;
  alerts?: unknown;
  bot?: unknown;
  offsite?: unknown;
  listing?: unknown;
  screening?: unknown;
}): void {
  const i = integrations();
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
  if (patch.rustmapsApiKey !== undefined) {
    const key = String(patch.rustmapsApiKey).trim();
    if (key && !/^[\w-]{16,100}$/.test(key)) throw new HttpError(400, 'That does not look like a RustMaps API key.');
    i.rustmapsApiKey = key || null;
  }
  if (patch.discordWebhook !== undefined) {
    const url = String(patch.discordWebhook).trim();
    if (url && !WEBHOOK_RE.test(url)) throw new HttpError(400, 'That is not a Discord webhook URL (https://discord.com/api/webhooks/…).');
    i.discordWebhook = url || null;
  }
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
  if (patch.bot && typeof patch.bot === 'object') {
    const b = patch.bot as Record<string, unknown>;
    if (b.token !== undefined) {
      const t = String(b.token).trim();
      if (t && !/^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(t)) throw new HttpError(400, 'That does not look like a Discord bot token (Developer Portal → your app → Bot → Reset Token).');
      i.bot.token = t || null;
    }
    for (const k of ['chatChannelId', 'statusChannelId', 'modRoleId', 'adminRoleId'] as const) {
      if (b[k] === undefined) continue;
      const v = String(b[k] ?? '').trim();
      if (v && !/^\d{17,20}$/.test(v)) throw new HttpError(400, `${k.replace(/Id$/, '')}: paste the ID (right-click → Copy ID, with Developer Mode on).`);
      if (k === 'statusChannelId' && v !== i.bot.statusChannelId) i.bot.statusMessageId = null;
      i.bot[k] = v || null;
    }
    if (typeof b.bridgeChat === 'boolean') i.bot.bridgeChat = b.bridgeChat;
  }
  if (patch.offsite && typeof patch.offsite === 'object') {
    const o = patch.offsite as Record<string, unknown>;
    const next = { ...i.offsite };
    const str = (v: unknown) => String(v ?? '').trim();
    if (o.endpoint !== undefined) {
      const url = str(o.endpoint).replace(/\/+$/, '');
      const testOk = process.env.RUSTDECK_ALLOW_TEST_S3 === '1' && /^http:\/\/127\.0\.0\.1:\d+$/.test(url);
      if (url && !testOk && !/^https:\/\/[a-z0-9.-]+(:\d+)?(\/[\w.-]*)*$/i.test(url)) throw new HttpError(400, 'The endpoint must be an https:// address, e.g. https://<account>.r2.cloudflarestorage.com');
      next.endpoint = url || null;
    }
    if (o.region !== undefined) {
      const r = str(o.region) || 'auto';
      if (!/^[a-z0-9-]{2,30}$/.test(r)) throw new HttpError(400, 'Region: e.g. auto (R2), us-east-1, eu-central-003.');
      next.region = r;
    }
    if (o.bucket !== undefined) {
      const b = str(o.bucket);
      if (b && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(b)) throw new HttpError(400, 'Bucket names are 3–63 lowercase letters, numbers, dots and dashes.');
      next.bucket = b || null;
    }
    if (o.prefix !== undefined) {
      let p = str(o.prefix).replace(/^\/+/, '');
      if (p && !/^[\w.\-/]{1,100}$/.test(p)) throw new HttpError(400, 'Folder: letters, numbers, - _ . and / only.');
      if (p && !p.endsWith('/')) p += '/';
      next.prefix = p;
    }
    if (o.accessKeyId !== undefined) next.accessKeyId = str(o.accessKeyId).slice(0, 200) || null;
    if (o.secretAccessKey !== undefined) next.secretAccessKey = str(o.secretAccessKey).slice(0, 200) || null;
    if (o.keep !== undefined) {
      if (!Number.isInteger(o.keep) || (o.keep as number) < 1 || (o.keep as number) > 1000) throw new HttpError(400, 'Keep must be 1–1000 backups.');
      next.keep = o.keep as number;
    }
    if (typeof o.uploadManual === 'boolean') next.uploadManual = o.uploadManual;
    if (typeof o.enabled === 'boolean') next.enabled = o.enabled;
    if (next.enabled && !(next.endpoint && next.bucket && next.accessKeyId && next.secretAccessKey)) {
      throw new HttpError(400, 'Fill in the endpoint, bucket and both keys before turning off-site backups on.');
    }
    i.offsite = next;
  }
  if (patch.listing && typeof patch.listing === 'object') {
    const l = patch.listing as Record<string, unknown>;
    if (l.voteCommand !== undefined) {
      const c = String(l.voteCommand).trim();
      if (c && !/^[!/.]?[a-z0-9]{2,20}$/i.test(c)) throw new HttpError(400, 'The vote command is one word, e.g. !vote');
      i.listing.voteCommand = c;
    }
    if (l.rewards !== undefined) {
      if (!Array.isArray(l.rewards) || l.rewards.length > 20) throw new HttpError(400, 'Up to 20 reward commands.');
      const rewards = l.rewards.map((r) => String(r).trim()).filter(Boolean);
      for (const r of rewards) {
        if (r.length > 200 || /[\r\n]/.test(r)) throw new HttpError(400, 'Each reward command is one line, up to 200 characters.');
      }
      i.listing.rewards = rewards;
    }
    if (l.sites && typeof l.sites === 'object') {
      for (const [k, v] of Object.entries(l.sites as Record<string, unknown>)) {
        if (!['rustServersNet', 'rustServersGg', 'bestServers'].includes(k)) continue;
        const site = k as keyof ListingConfig['sites'];
        if (v === null || v === '') {
          delete i.listing.sites[site];
          continue;
        }
        const o = v as { id?: unknown; key?: unknown };
        const id = String(o.id ?? i.listing.sites[site]?.id ?? '').trim();
        const key = o.key === undefined || o.key === '' ? (i.listing.sites[site]?.key ?? '') : String(o.key).trim();
        if (id && !/^[\w-]{1,40}$/.test(id)) throw new HttpError(400, 'The server ID is the number or name in your server page address.');
        if (!/^[\w-]{8,100}$/.test(key)) throw new HttpError(400, 'Paste the server key from the site (its API or server-key page).');
        i.listing.sites[site] = { id, key };
      }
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
