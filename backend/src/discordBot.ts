import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { plain } from './alerts.js';
import { audit } from './audit.js';
import { chatModConfig, filteredWord } from './chatmod.js';
import { errorMessage } from './errors.js';
import { integrations, save as saveIntegrations } from './integrations.js';
import { log } from './logs.js';
import { publicIp } from './network.js';
import { announceOp, restartOp } from './ops.js';
import { ban, kick, unban } from './players.js';
import { rcon } from './rconClient.js';
import { version } from './runtime.js';
import { listTasks } from './schedule.js';
import { server } from './serverManager.js';
import { getSettings } from './settings.js';
import { stats } from './stats.js';

/**
 * A two-way Discord bot over the Gateway (an outgoing WebSocket, so nothing has to be opened
 * in the firewall):
 *  - chat bridge: in-game global chat → a Discord channel, and that channel → in-game `say`
 *  - slash commands for staff: /status /players /kick /ban /unban /say /restart
 *  - one status message in a channel, edited every minute
 * Who may use the staff commands is decided by Discord roles (or the Administrator permission).
 * The bot needs the Message Content intent switched on in the Developer Portal for the chat bridge.
 */

const API = process.env.RUSTDECK_DISCORD_API ?? 'https://discord.com/api/v10';
const GATEWAY = process.env.RUSTDECK_DISCORD_GATEWAY ?? 'wss://gateway.discord.gg/?v=10&encoding=json';
const INTENTS = (1 << 0) | (1 << 9) | (1 << 15); // GUILDS, GUILD_MESSAGES, MESSAGE_CONTENT
/** View channel, send messages, embed links, read message history. */
const INVITE_PERMISSIONS = 1024 + 2048 + 16384 + 65536;
const EPHEMERAL = 64;
const STEAM_ID = /^7656119\d{10}$/;
const STATUS_EVERY_MS = 60_000;

export type BotState = 'off' | 'connecting' | 'ready' | 'error';

class DiscordError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const token = () => integrations().bot.token;

async function rest<T = unknown>(method: string, route: string, body?: unknown): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${API}${route}`, {
      method,
      headers: {
        authorization: `Bot ${token()}`,
        'user-agent': `DiscordBot (local, ${version})`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 429) {
      const wait = Number(((await res.json().catch(() => ({}))) as { retry_after?: number }).retry_after ?? 1);
      await new Promise((r) => setTimeout(r, Math.min(30, wait) * 1000 + 100));
      continue;
    }
    if (res.status === 204) return undefined as T;
    const data = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) throw new DiscordError(res.status, `Discord: ${data.message ?? `HTTP ${res.status}`}`);
    return data as T;
  }
  throw new DiscordError(429, 'Discord kept rate-limiting the bot.');
}

/** The application (and bot user) ID is the first part of the token, base64-encoded. */
function appIdFromToken(t: string | null): string | null {
  if (!t) return null;
  try {
    const id = Buffer.from(t.split('.')[0], 'base64').toString('utf8');
    return /^\d{17,20}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

// ---------- slash commands ----------

const playerOption = { type: 3, name: 'player', description: 'Name of an online player, or a SteamID64', required: true, autocomplete: true };
const COMMANDS = [
  { name: 'status', description: 'Server status, players and next wipe' },
  { name: 'players', description: 'Who is online right now' },
  {
    name: 'kick',
    description: 'Kick a player (staff)',
    options: [playerOption, { type: 3, name: 'reason', description: 'Shown to the player', max_length: 100 }],
  },
  {
    name: 'ban',
    description: 'Ban a player (staff)',
    options: [
      playerOption,
      { type: 3, name: 'reason', description: 'Shown to the player', max_length: 100 },
      { type: 4, name: 'hours', description: 'Length in hours. Leave empty for a permanent ban.', min_value: 1, max_value: 8760 },
    ],
  },
  { name: 'unban', description: 'Unban a player (staff)', options: [{ type: 3, name: 'steamid', description: 'SteamID64', required: true, min_length: 17, max_length: 17 }] },
  { name: 'say', description: 'Send a message to everyone in-game (staff)', options: [{ type: 3, name: 'message', description: 'The message', required: true, max_length: 200 }] },
  {
    name: 'restart',
    description: 'Restart the server, warning players first (admin role)',
    options: [{ type: 4, name: 'minutes', description: 'Minutes of warning (default 5)', min_value: 0, max_value: 60 }],
  },
].map((c) => ({ ...c, type: 1, contexts: [0] })); // guild only, never in DMs

type Level = 'everyone' | 'moderator' | 'admin';
const NEEDS: Record<string, Level> = { status: 'everyone', players: 'everyone', kick: 'moderator', ban: 'moderator', unban: 'moderator', say: 'moderator', restart: 'admin' };

interface Member {
  roles?: string[];
  permissions?: string;
  nick?: string | null;
  user?: DiscordUser;
}
interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  bot?: boolean;
}
interface Interaction {
  id: string;
  token: string;
  type: number;
  guild_id?: string;
  member?: Member;
  data?: { name: string; options?: { name: string; value: string | number; focused?: boolean }[] };
}

function levelOf(member: Member | undefined): Level {
  if (!member) return 'everyone';
  const b = integrations().bot;
  const roles = member.roles ?? [];
  const isDiscordAdmin = (BigInt(member.permissions ?? '0') & 8n) !== 0n;
  if (isDiscordAdmin || (b.adminRoleId && roles.includes(b.adminRoleId))) return 'admin';
  if (b.modRoleId && roles.includes(b.modRoleId)) return 'moderator';
  return 'everyone';
}
const RANK: Record<Level, number> = { everyone: 0, moderator: 1, admin: 2 };

/** A SteamID, or the name of someone online (exact match first, then a unique partial match). */
function resolvePlayer(input: string): { steamId: string; name?: string } {
  const q = input.trim();
  const id = /\((7656119\d{10})\)$/.exec(q)?.[1] ?? q;
  if (STEAM_ID.test(id)) return { steamId: id, name: stats.players.find((p) => p.steamId === id)?.name };
  const lower = q.toLowerCase();
  const exact = stats.players.filter((p) => p.name.toLowerCase() === lower);
  const partial = exact.length ? exact : stats.players.filter((p) => p.name.toLowerCase().includes(lower));
  if (partial.length === 1) return { steamId: partial[0].steamId, name: partial[0].name };
  if (partial.length > 1) throw new Error(`${partial.length} online players match "${q}". Pick one from the list or use their SteamID.`);
  throw new Error(`Nobody online is called "${q}". For offline players, use their SteamID64.`);
}

function nextWipe(): number | null {
  const times = listTasks()
    .tasks.filter((t) => t.enabled && t.action.type === 'wipe' && t.nextRun)
    .map((t) => t.nextRun as number);
  return times.length ? Math.min(...times) : null;
}

const STATE_LABEL = { online: '🟢 Online', starting: '🟡 Starting', stopping: '🟡 Stopping', stopped: '🔴 Offline', crashed: '🔴 Crashed' } as const;

async function statusEmbed() {
  const s = getSettings();
  const sample = stats.latest;
  const online = server.state === 'online';
  const wipe = nextWipe();
  const ip = await publicIp().catch(() => null);
  const fields = [
    { name: 'Status', value: STATE_LABEL[server.state], inline: true },
    { name: 'Players', value: online && sample ? `${sample.players}/${sample.maxPlayers}${sample.queued ? ` (+${sample.queued} queued)` : ''}` : '—', inline: true },
    { name: 'Map', value: s.levelUrl ? 'Custom map' : `Size ${s.worldSize}, seed ${s.seed}`, inline: true },
  ];
  if (online && sample?.uptime) {
    const h = Math.floor(sample.uptime / 3600);
    fields.push({ name: 'Uptime', value: h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${Math.floor((sample.uptime % 3600) / 60)}m`, inline: true });
  }
  if (wipe) fields.push({ name: 'Next wipe', value: `<t:${Math.floor(wipe / 1000)}:R>`, inline: true });
  if (ip) fields.push({ name: 'Connect', value: `\`client.connect ${ip}:${s.port}\``, inline: false });
  return {
    title: s.hostname.slice(0, 256),
    color: online ? 0x0aac23 : server.state === 'starting' || server.state === 'stopping' ? 0xfbb315 : 0xdc3c3d,
    fields,
    footer: { text: 'Updated' },
    timestamp: new Date().toISOString(),
  };
}

// ---------- the bot ----------

class DiscordBot extends EventEmitter {
  state: BotState = 'off';
  error: string | null = null;
  user: DiscordUser | null = null;
  guildId: string | null = null;

  private ws: WebSocket | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private statusTimer: NodeJS.Timeout | null = null;
  private acked = true;
  private seq: number | null = null;
  private sessionId: string | null = null;
  private resumeUrl: string | null = null;
  private failures = 0;
  private chatBuffer: string[] = [];
  private chatTimer: NodeJS.Timeout | null = null;
  private generation = 0;

  view() {
    const t = token();
    const appId = appIdFromToken(t);
    return {
      state: this.state,
      error: this.error,
      botName: this.user ? this.user.username : null,
      inviteUrl: appId
        ? `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot%20applications.commands&permissions=${INVITE_PERMISSIONS}`
        : null,
    };
  }

  /** (Re)connects to match the saved settings. */
  apply(): void {
    this.stop();
    if (!token()) return;
    this.connect(false);
    this.statusTimer = setInterval(() => void this.updateStatusMessage(), STATUS_EVERY_MS);
    this.statusTimer.unref();
  }

  stop(): void {
    this.generation++;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.reconnectTimer = this.statusTimer = null;
    this.stopHeartbeat();
    const ws = this.ws;
    this.ws = null;
    ws?.removeAllListeners();
    ws?.on('error', () => {});
    ws?.terminate();
    this.sessionId = this.resumeUrl = null;
    this.seq = null;
    this.user = null;
    this.setState('off', null);
  }

  private setState(state: BotState, error: string | null): void {
    if (this.state === state && this.error === error) return;
    this.state = state;
    this.error = error;
    this.emit('change');
  }

  private connect(resume: boolean): void {
    const gen = this.generation;
    this.setState('connecting', this.error);
    const url = resume && this.resumeUrl ? `${this.resumeUrl}/?v=10&encoding=json` : GATEWAY;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.on('message', (raw) => {
      if (gen !== this.generation) return;
      let msg: { op: number; d: unknown; s: number | null; t: string | null };
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.s !== null && msg.s !== undefined) this.seq = msg.s;
      this.onPayload(ws, msg, resume);
    });
    ws.on('close', (code) => {
      if (gen !== this.generation || this.ws !== ws) return;
      this.ws = null;
      this.stopHeartbeat();
      this.onClose(code);
    });
    ws.on('error', (err) => {
      if (gen === this.generation) log('rustdeck', `Discord bot connection error: ${errorMessage(err)}`);
    });
  }

  private onPayload(ws: WebSocket, msg: { op: number; d: unknown; t: string | null }, resume: boolean): void {
    switch (msg.op) {
      case 10: {
        const interval = (msg.d as { heartbeat_interval: number }).heartbeat_interval;
        this.startHeartbeat(ws, interval);
        if (resume && this.sessionId) {
          ws.send(JSON.stringify({ op: 6, d: { token: token(), session_id: this.sessionId, seq: this.seq } }));
        } else {
          ws.send(
            JSON.stringify({
              op: 2,
              d: { token: token(), intents: INTENTS, properties: { os: process.platform, browser: 'rustdeck', device: 'rustdeck' } },
            }),
          );
        }
        return;
      }
      case 11:
        this.acked = true;
        return;
      case 1:
        ws.send(JSON.stringify({ op: 1, d: this.seq }));
        return;
      case 7: // Discord asks us to reconnect and resume
        ws.close(4900);
        return;
      case 9: // invalid session: start fresh unless it's resumable
        if (!msg.d) this.sessionId = null;
        setTimeout(() => ws.close(4900), 1000 + Math.random() * 4000);
        return;
      case 0:
        this.onDispatch(msg.t ?? '', msg.d);
    }
  }

  private onDispatch(type: string, d: unknown): void {
    if (type === 'READY') {
      const r = d as { session_id: string; resume_gateway_url: string; user: DiscordUser; guilds: { id: string }[]; application: { id: string } };
      this.sessionId = r.session_id;
      this.resumeUrl = r.resume_gateway_url;
      this.user = r.user;
      this.failures = 0;
      this.setState('ready', null);
      log('rustdeck', `Discord bot connected as ${r.user.username}.`);
      void this.registerCommands(r.application.id, r.guilds.map((g) => g.id)).catch((err) => {
        log('rustdeck', `Discord: could not register slash commands: ${errorMessage(err)}`);
      });
      void this.updateStatusMessage();
    } else if (type === 'RESUMED') {
      this.failures = 0;
      this.setState('ready', null);
    } else if (type === 'INTERACTION_CREATE') {
      void this.onInteraction(d as Interaction).catch((err) => log('rustdeck', `Discord command failed: ${errorMessage(err)}`));
    } else if (type === 'MESSAGE_CREATE') {
      this.onMessage(d as Message);
    }
  }

  private onClose(code: number): void {
    const fatal: Record<number, string> = {
      4004: 'Discord rejected the bot token. Reset it in the Developer Portal and paste the new one.',
      4013: 'Discord rejected the requested intents.',
      4014: 'Turn on "Message Content Intent" in the Developer Portal (your app → Bot → Privileged Gateway Intents), then save here again.',
    };
    if (fatal[code]) {
      log('rustdeck', `Discord bot stopped: ${fatal[code]}`);
      this.stop();
      this.setState('error', fatal[code]);
      return;
    }
    // These codes mean the session can't be resumed.
    if ([4007, 4009, 4010, 4011, 4012].includes(code)) this.sessionId = null;
    this.failures++;
    const wait = Math.min(60_000, 1000 * 2 ** Math.min(this.failures, 6)) + Math.random() * 1000;
    this.setState('connecting', this.failures > 3 ? `Reconnecting to Discord (closed with code ${code})…` : null);
    const gen = this.generation;
    this.reconnectTimer = setTimeout(() => {
      if (gen === this.generation) this.connect(this.sessionId !== null);
    }, wait);
  }

  private startHeartbeat(ws: WebSocket, interval: number): void {
    this.stopHeartbeat();
    this.acked = true;
    const beat = () => {
      if (!this.acked) {
        ws.terminate(); // no ack since the last beat: the connection is dead
        return;
      }
      this.acked = false;
      ws.send(JSON.stringify({ op: 1, d: this.seq }));
    };
    this.heartbeat = setTimeout(() => {
      beat();
      this.heartbeat = setInterval(beat, interval);
    }, interval * Math.random());
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) {
      clearTimeout(this.heartbeat);
      clearInterval(this.heartbeat);
    }
    this.heartbeat = null;
  }

  /** Guild commands show up right away. The bot's guild comes from its channels, or its only server. */
  private async registerCommands(appId: string, guilds: string[]): Promise<void> {
    const b = integrations().bot;
    let guild: string | null = null;
    for (const ch of [b.chatChannelId, b.statusChannelId]) {
      if (guild || !ch) continue;
      guild = (await rest<{ guild_id?: string }>('GET', `/channels/${ch}`).catch(() => ({ guild_id: undefined }))).guild_id ?? null;
    }
    if (!guild && guilds.length === 1) guild = guilds[0];
    this.guildId = guild;
    if (guild) {
      await rest('PUT', `/applications/${appId}/guilds/${guild}/commands`, COMMANDS);
    } else {
      await rest('PUT', `/applications/${appId}/commands`, COMMANDS);
      log('rustdeck', 'Discord: slash commands registered globally (they can take up to an hour to appear). Set a chat or status channel to make them appear right away.');
    }
  }

  // ----- slash commands -----

  private async onInteraction(i: Interaction): Promise<void> {
    const appId = appIdFromToken(token());
    if (!i.data || !appId || !i.guild_id || (this.guildId && i.guild_id !== this.guildId)) return;
    const callback = (body: unknown) => rest('POST', `/interactions/${i.id}/${i.token}/callback`, body);
    const opt = (name: string) => i.data?.options?.find((o) => o.name === name)?.value;

    if (i.type === 4) {
      // Autocomplete for the "player" option.
      const q = String(i.data.options?.find((o) => o.focused)?.value ?? '').toLowerCase();
      const choices = stats.players
        .filter((p) => p.name.toLowerCase().includes(q) || p.steamId.startsWith(q))
        .slice(0, 25)
        .map((p) => ({ name: `${p.name} (${p.steamId})`.slice(0, 100), value: p.steamId }));
      await callback({ type: 8, data: { choices } });
      return;
    }
    if (i.type !== 2) return;

    const name = i.data.name;
    const user = i.member?.user;
    const who = `discord:${user?.username ?? 'unknown'}`;
    const need = NEEDS[name] ?? 'admin';
    const publicReply = need === 'everyone';
    if (RANK[levelOf(i.member)] < RANK[need]) {
      await callback({ type: 4, data: { content: `You need the RustDeck ${need} role in this Discord to use /${name}.`, flags: EPHEMERAL } });
      return;
    }
    // Acknowledge now (Discord allows 3 seconds) and fill in the answer when done.
    await callback({ type: 5, data: publicReply ? {} : { flags: EPHEMERAL } });
    const answer = (body: Record<string, unknown>) =>
      rest('PATCH', `/webhooks/${appId}/${i.token}/messages/@original`, { allowed_mentions: { parse: [] }, ...body });

    try {
      const content = await this.runCommand(name, opt, who);
      await answer(typeof content === 'string' ? { content } : { embeds: [content] });
      if (need !== 'everyone') {
        audit({ user: who, action: `discord /${name} ${JSON.stringify(Object.fromEntries((i.data.options ?? []).map((o) => [o.name, o.value])))}`, ip: 'discord' });
      }
    } catch (err) {
      await answer({ content: `❌ ${errorMessage(err)}` });
    }
  }

  private async runCommand(name: string, opt: (n: string) => string | number | undefined, who: string): Promise<string | object> {
    const online = server.state === 'online' && rcon.connected;
    switch (name) {
      case 'status':
        return statusEmbed();
      case 'players': {
        if (server.state !== 'online') return 'The server is offline.';
        if (!stats.players.length) return 'Nobody is online.';
        const list = stats.players.map((p) => plain(p.name)).join(', ');
        return `**${stats.players.length} online:** ${list}`.slice(0, 1900);
      }
      case 'kick': {
        const p = resolvePlayer(String(opt('player') ?? ''));
        await kick(p.steamId, opt('reason'), who);
        return `Kicked ${plain(p.name ?? p.steamId)}.`;
      }
      case 'ban': {
        const p = resolvePlayer(String(opt('player') ?? ''));
        const hours = Number(opt('hours') ?? 0);
        await ban(p.steamId, opt('reason'), hours, p.name, who);
        return `Banned ${plain(p.name ?? p.steamId)} ${hours ? `for ${hours} hours` : 'permanently'}.`;
      }
      case 'unban': {
        const id = String(opt('steamid') ?? '');
        await unban(id, who);
        return `Unbanned ${id}.`;
      }
      case 'say': {
        if (!online) return 'The server is offline.';
        announceOp(String(opt('message') ?? ''));
        return 'Sent.';
      }
      case 'restart': {
        const minutes = Number(opt('minutes') ?? 5);
        restartOp(minutes, 'Restart').catch(() => {}); // the result is logged and alerted as usual
        return minutes ? `Restarting in ${minutes} minute${minutes === 1 ? '' : 's'}. Players are being warned.` : 'Restarting now.';
      }
    }
    return 'Unknown command.';
  }

  // ----- chat bridge -----

  private onMessage(m: Message): void {
    const b = integrations().bot;
    if (!b.bridgeChat || m.channel_id !== b.chatChannelId || m.author.bot || m.webhook_id) return;
    const text = discordToGame(m);
    if (!text) return;
    const name = (m.member?.nick ?? m.author.global_name ?? m.author.username).replace(/[^\p{L}\p{N} _.-]/gu, '').slice(0, 24) || 'someone';
    if (server.state !== 'online' || !rcon.connected) return;
    // The game's chat filter applies to Discord too: those messages stay in Discord.
    if (chatModConfig().enabled && filteredWord(`${name} ${text}`)) {
      log('rustdeck', `Chat filter: not sending a Discord message from ${name} to the game.`);
      return;
    }
    rcon.send(`say [Discord] ${name}: ${text}`);
    log('chat', `[Discord] ${name}: ${text}`);
  }

  /** In-game global chat goes to the chat channel, batched so busy chat doesn't hit rate limits. */
  relayGameChat(name: string, message: string): void {
    const b = integrations().bot;
    if (this.state !== 'ready' || !b.bridgeChat || !b.chatChannelId) return;
    this.chatBuffer.push(`**${plain(name.slice(0, 32))}**: ${plain(message.slice(0, 300))}`);
    if (this.chatBuffer.length > 60) this.chatBuffer.splice(0, this.chatBuffer.length - 60);
    if (this.chatTimer) return;
    this.chatTimer = setTimeout(() => void this.flushChat(), 1500);
  }

  private async flushChat(): Promise<void> {
    this.chatTimer = null;
    const channel = integrations().bot.chatChannelId;
    while (channel && this.chatBuffer.length) {
      let content = '';
      while (this.chatBuffer.length && content.length + this.chatBuffer[0].length < 1900) content += `${this.chatBuffer.shift()}\n`;
      if (!content) content = this.chatBuffer.shift()!.slice(0, 1900);
      await rest('POST', `/channels/${channel}/messages`, { content, allowed_mentions: { parse: [] } }).catch((err) =>
        log('rustdeck', `Discord chat bridge: ${errorMessage(err)}`),
      );
    }
  }

  // ----- live status message -----

  private statusBusy = false;

  async updateStatusMessage(): Promise<void> {
    const b = integrations().bot;
    if (this.state !== 'ready' || !b.statusChannelId || this.statusBusy) return;
    this.statusBusy = true;
    try {
      const body = { embeds: [await statusEmbed()], allowed_mentions: { parse: [] } };
      if (b.statusMessageId) {
        try {
          await rest('PATCH', `/channels/${b.statusChannelId}/messages/${b.statusMessageId}`, body);
          return;
        } catch (err) {
          if (!(err instanceof DiscordError && err.status === 404)) throw err;
          // Someone deleted it: post a new one.
        }
      }
      const msg = await rest<{ id: string }>('POST', `/channels/${b.statusChannelId}/messages`, body);
      b.statusMessageId = msg.id;
      saveIntegrations();
    } catch (err) {
      log('rustdeck', `Discord status message: ${errorMessage(err)}`);
    } finally {
      this.statusBusy = false;
    }
  }
}

interface Message {
  channel_id: string;
  content: string;
  webhook_id?: string;
  author: DiscordUser;
  member?: Member;
  mentions?: DiscordUser[];
}

/** Makes Discord text safe and readable as one in-game chat line. */
function discordToGame(m: Message): string {
  return m.content
    .replace(/<@!?(\d+)>/g, (_, id: string) => `@${m.mentions?.find((u) => u.id === id)?.username ?? 'user'}`)
    .replace(/<a?:(\w+):\d+>/g, ':$1:')
    .replace(/<[#@&][^>]*>/g, '')
    .replace(/[<>"\r\n\t]+/g, ' ') // no Rust rich-text tags, quotes or extra lines
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

export const discordBot = new DiscordBot();

let debounce: NodeJS.Timeout | null = null;
server.on('change', () => {
  if (debounce) clearTimeout(debounce);
  debounce = setTimeout(() => void discordBot.updateStatusMessage(), 5000);
});
