import {
  ActivityType,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  SlashCommandBuilder,
  escapeMarkdown,
  type ChatInputCommandInteraction,
  type Message,
  type TextChannel,
} from 'discord.js';
import { errorMessage } from './errors.js';
import { integrations } from './integrations.js';
import { log } from './logs.js';
import { kick, ban } from './players.js';
import { publicIp } from './network.js';
import { restartOp } from './ops.js';
import { rcon } from './rconClient.js';
import { server } from './serverManager.js';
import { getSettings } from './settings.js';
import { stats } from './stats.js';

const commands = [
  new SlashCommandBuilder().setName('status').setDescription('Show Rust server status'),
  new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Kick a player by SteamID64')
    .addStringOption((option) => option.setName('steam_id').setDescription('Player SteamID64').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason shown to the player').setMaxLength(120)),
  new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Ban a player by SteamID64')
    .addStringOption((option) => option.setName('steam_id').setDescription('Player SteamID64').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Ban reason').setMaxLength(120))
    .addIntegerOption((option) => option.setName('hours').setDescription('Duration in hours; 0 means permanent').setMinValue(0).setMaxValue(8760)),
  new SlashCommandBuilder()
    .setName('restart')
    .setDescription('Restart the Rust server')
    .addIntegerOption((option) => option.setName('warn_minutes').setDescription('Minutes to warn players (0-60)').setMinValue(0).setMaxValue(60)),
].map((command) => command.toJSON());

let client: Client | null = null;
let generation = 0;
let lastError: string | null = null;
let connected = false;
let statusTimer: NodeJS.Timeout | null = null;
let periodicStatusTimer: NodeJS.Timeout | null = null;
let statusMessage: Message | null = null;

const botStatus = () => ({
  configured: Boolean(integrations().discordBotToken && integrations().discordGuildId),
  connected,
  lastError,
});

export function discordBotStatus() {
  return botStatus();
}

function setError(err: unknown): void {
  lastError = errorMessage(err);
  log('rustdeck', `Discord bot: ${lastError}`);
}

async function playerEmbed(): Promise<EmbedBuilder> {
  const s = getSettings();
  const online = server.state === 'online';
  const sample = stats.latest;
  const map = s.levelUrl ? 'Custom map' : `${s.worldSize} · seed ${s.seed}`;
  const ip = await publicIp().catch(() => null);
  const embed = new EmbedBuilder()
    .setColor(online ? 0x22c55e : 0xdc3c3d)
    .setTitle(s.hostname.slice(0, 256))
    .setDescription(online ? '🟢 Online' : `🔴 ${server.state}`)
    .addFields(
      { name: 'Players', value: `${stats.players.length}/${sample?.maxPlayers || s.maxPlayers}`, inline: true },
      { name: 'Map', value: map.slice(0, 100), inline: true },
    )
    .setFooter({ text: 'RustDeck live status' })
    .setTimestamp();
  if (ip) embed.addFields({ name: 'Connect', value: `client.connect ${ip}:${s.port}` });
  return embed;
}

async function updateStatus(target: Client, expectedGeneration: number): Promise<void> {
  const cfg = integrations();
  const channelId = cfg.discordStatusChannelId;
  if (!channelId) return;
  const channel = await target.channels.fetch(channelId);
  if (expectedGeneration !== generation) return;
  if (!channel || !channel.isTextBased() || !('messages' in channel)) {
    throw new Error('The configured status channel is unavailable or is not a text channel.');
  }
  const textChannel = channel as TextChannel;
  const embed = await playerEmbed();
  if (!statusMessage || statusMessage.channelId !== channelId) {
    const recent = await textChannel.messages.fetch({ limit: 25 });
    statusMessage = recent.find((message) => message.author.id === target.user?.id && message.embeds.some((item) => item.footer?.text === 'RustDeck live status')) ?? null;
  }
  if (expectedGeneration !== generation) return;
  if (statusMessage) {
    await statusMessage.edit({ embeds: [embed], allowedMentions: { parse: [] } });
  } else {
    statusMessage = await textChannel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  }
}

function scheduleStatusUpdate(target: Client, expectedGeneration: number): void {
  if (!integrations().discordStatusChannelId || statusTimer) return;
  statusTimer = setTimeout(() => {
    statusTimer = null;
    void updateStatus(target, expectedGeneration).catch(setError);
  }, 10_000);
}

function hasStaffRole(interaction: ChatInputCommandInteraction, roleId: string | null): boolean {
  if (!roleId || !interaction.inGuild()) return false;
  const roles = interaction.member.roles;
  return Array.isArray(roles) ? roles.includes(roleId) : roles.cache.has(roleId);
}

async function replyError(interaction: ChatInputCommandInteraction, message: string): Promise<void> {
  if (interaction.deferred || interaction.replied) await interaction.editReply(message);
  else await interaction.reply({ content: message, ephemeral: true });
}

async function handleCommand(interaction: ChatInputCommandInteraction, expectedGeneration: number): Promise<void> {
  const cfg = integrations();
  if (expectedGeneration !== generation || interaction.guildId !== cfg.discordGuildId) return;
  const actor = interaction.user.tag;
  try {
    if (interaction.commandName === 'status') {
      await interaction.deferReply();
      await interaction.editReply({ embeds: [await playerEmbed()], allowedMentions: { parse: [] } });
      return;
    }
    if (!hasStaffRole(interaction, cfg.discordStaffRoleId)) {
      await interaction.reply({ content: 'You do not have the configured RustDeck staff role.', ephemeral: true });
      return;
    }
    await interaction.deferReply({ ephemeral: true });
    if (interaction.commandName === 'kick') {
      const steamId = interaction.options.getString('steam_id', true);
      const reason = interaction.options.getString('reason') ?? 'Kicked by a Discord moderator';
      await kick(steamId, reason, `Discord: ${actor}`);
      await interaction.editReply(`Kicked SteamID ${steamId}.`);
    } else if (interaction.commandName === 'ban') {
      const steamId = interaction.options.getString('steam_id', true);
      const reason = interaction.options.getString('reason') ?? 'Banned by a Discord moderator';
      const hours = interaction.options.getInteger('hours') ?? 0;
      await ban(steamId, reason, hours, undefined, `Discord: ${actor}`);
      await interaction.editReply(`Banned SteamID ${steamId} ${hours ? `for ${hours} hour(s)` : 'permanently'}.`);
    } else if (interaction.commandName === 'restart') {
      const minutes = interaction.options.getInteger('warn_minutes') ?? 5;
      const operation = restartOp(minutes, `Discord restart by ${actor}`);
      void operation.catch((err) => log('rustdeck', `Discord restart command failed: ${errorMessage(err)}`));
      await interaction.editReply(`Restart started. Players will be warned ${minutes} minute(s) beforehand.`);
    }
  } catch (err) {
    const message = errorMessage(err);
    log('rustdeck', `Discord /${interaction.commandName} by ${actor} failed: ${message}`);
    await replyError(interaction, message).catch((replyErr) => log('rustdeck', `Discord command reply failed: ${errorMessage(replyErr)}`));
  }
}

function cleanGameText(value: string, maxLength: number): string {
  return value.replace(/[\r\n\x00-\x1f";]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

async function sendToChatChannel(target: Client, text: string): Promise<void> {
  const channelId = integrations().discordChatChannelId;
  if (!channelId) return;
  const channel = await target.channels.fetch(channelId);
  if (!channel || !channel.isTextBased() || !('send' in channel)) throw new Error('The configured chat channel is unavailable or is not a text channel.');
  await channel.send({ content: text.slice(0, 1900), allowedMentions: { parse: [] } });
}

function handleGameChat(raw: string, target: Client, expectedGeneration: number): void {
  if (!integrations().discordChatChannelId) return;
  try {
    const chat = JSON.parse(raw) as { Channel?: number; Username?: string; Message?: string };
    if (Number(chat.Channel) === 1) return;
    const name = cleanGameText(chat.Username ?? 'Unknown', 32);
    const message = cleanGameText(chat.Message ?? '', 300);
    if (!message) return;
    void sendToChatChannel(target, `**${escapeMarkdown(name)}**: ${escapeMarkdown(message)}`).catch((err) => {
      if (expectedGeneration === generation) setError(err);
    });
  } catch (err) {
    setError(err);
  }
}

export async function configureDiscordBot(): Promise<void> {
  generation++;
  const currentGeneration = generation;
  if (statusTimer) clearTimeout(statusTimer);
  if (periodicStatusTimer) clearInterval(periodicStatusTimer);
  statusTimer = null;
  periodicStatusTimer = null;
  statusMessage = null;
  const previous = client;
  client = null;
  connected = false;
  lastError = null;
  previous?.destroy();

  const cfg = integrations();
  const token = cfg.discordBotToken;
  const guildId = cfg.discordGuildId;
  if (!token || !guildId) return;

  const next = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });
  client = next;
  next.on(Events.Error, (err) => {
    if (currentGeneration === generation) setError(err);
  });
  next.on(Events.ShardDisconnect, () => {
    if (currentGeneration === generation) connected = false;
  });
  next.on(Events.ShardReady, () => {
    if (currentGeneration === generation) {
      connected = true;
      lastError = null;
      scheduleStatusUpdate(next, currentGeneration);
    }
  });
  next.on(Events.ShardReconnecting, () => {
    if (currentGeneration === generation) connected = false;
  });
  next.once(Events.ClientReady, async (ready) => {
    if (currentGeneration !== generation) return;
    connected = true;
    lastError = null;
    ready.user.setActivity('your Rust server', { type: ActivityType.Watching });
    try {
      await ready.application.commands.set(commands, guildId);
      if (currentGeneration !== generation) return;
      log('rustdeck', `Discord bot connected to guild ${guildId}; slash commands are registered.`);
      await updateStatus(ready, currentGeneration);
      periodicStatusTimer = setInterval(() => {
        void updateStatus(ready, currentGeneration).catch(setError);
      }, 60_000);
    } catch (err) {
      setError(err);
    }
  });
  next.on(Events.InteractionCreate, (interaction) => {
    if (interaction.isChatInputCommand()) void handleCommand(interaction, currentGeneration);
  });
  next.on(Events.MessageCreate, (message) => {
    if (
      currentGeneration !== generation ||
      message.author.bot ||
      message.webhookId ||
      message.guildId !== cfg.discordGuildId ||
      message.channelId !== integrations().discordChatChannelId
    ) return;
    const name = cleanGameText(message.member?.displayName ?? message.author.username, 24);
    const text = cleanGameText(message.content, 150);
    if (!text || !rcon.connected || server.state !== 'online') return;
    rcon.send(`say [Discord] ${name}: ${text}`);
  });
  next.login(token).catch((err) => {
    if (currentGeneration !== generation) return;
    setError(err);
    connected = false;
    next.destroy();
    if (client === next) client = null;
  });
}

rcon.on('broadcast', (broadcast) => {
  if (broadcast.type === 'Chat' && client) handleGameChat(broadcast.message, client, generation);
});
stats.on('update', () => {
  if (client) scheduleStatusUpdate(client, generation);
});
server.on('change', () => {
  if (client) scheduleStatusUpdate(client, generation);
});
