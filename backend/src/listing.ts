import { errorMessage, HttpError } from './errors.js';
import { addNote } from './history.js';
import { integrations } from './integrations.js';
import { log } from './logs.js';
import { publicIp } from './network.js';
import { rcon } from './rconClient.js';
import { server } from './serverManager.js';
import { getSettings } from './settings.js';

/**
 * Server listing sites.
 *  - Vote rewards without a plugin: a player types the vote command (default "!vote") in chat,
 *    RustDeck asks each configured site whether that SteamID voted, claims the vote, and runs the
 *    reward commands. The URLs and answers ("1" = voted and now claimed, "2" = already claimed,
 *    "0" = not voted) are the ones the widely used EasyVote plugin relies on.
 *  - BattleMetrics: finds this server's public page and rank (public API, no key).
 */
export const VOTE_SITES = {
  rustServersNet: {
    name: 'Rust-Servers.net',
    voteUrl: 'https://rust-servers.net/server/{id}/',
    claim: 'https://rust-servers.net/api/?action=custom&object=plugin&element=reward&key={key}&steamid={steamid}',
    status: 'https://rust-servers.net/api/?object=votes&element=claim&key={key}&steamid={steamid}',
  },
  rustServersGg: {
    name: 'RustServers.gg',
    voteUrl: 'https://rustservers.gg/server/{id}',
    claim: 'https://rustservers.gg/vote-api.php?action=claim&key={key}&server={id}&steamid={steamid}',
    status: 'https://rustservers.gg/vote-api.php?action=status&key={key}&server={id}&steamid={steamid}',
  },
  bestServers: {
    name: 'BestServers.com',
    voteUrl: 'https://bestservers.com/server/{id}',
    claim: 'https://bestservers.com/api/vote.php?action=claim&key={key}&steamid={steamid}',
    status: 'https://bestservers.com/api/vote.php?action=status&key={key}&steamid={steamid}',
  },
} as const;
export type VoteSite = keyof typeof VOTE_SITES;

const STEAM_ID = /^7656119\d{10}$/;
const COOLDOWN_MS = 30_000;

/** Tests point the sites at a local mock. */
const rewriteHost = (url: string) => (process.env.RUSTDECK_VOTE_API ? url.replace(/^https:\/\/[^/]+/, process.env.RUSTDECK_VOTE_API) : url);

function fill(template: string, v: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => encodeURIComponent(v[k] ?? ''));
}

async function ask(url: string): Promise<string> {
  const res = await fetch(rewriteHost(url), { signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'RustDeck' } });
  const text = (await res.text()).trim();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return text;
}

function configuredSites() {
  const v = integrations().listing.sites;
  return (Object.keys(VOTE_SITES) as VoteSite[]).filter((k) => v[k]?.key && (k === 'bestServers' || v[k]?.id)).map((k) => ({ site: k, ...v[k]! }));
}

export function voteLinks(): { site: string; url: string }[] {
  return configuredSites().map((s) => ({ site: VOTE_SITES[s.site].name, url: fill(VOTE_SITES[s.site].voteUrl, { id: s.id }).replace(/%2F/g, '/') }));
}

/** Read-only check for the dashboard: what each site says about this SteamID, without claiming. */
export async function voteStatus(steamId: string) {
  if (!STEAM_ID.test(steamId)) throw new HttpError(400, 'That is not a valid SteamID64.');
  const sites = configuredSites();
  if (!sites.length) throw new HttpError(409, 'Add at least one listing site first.');
  return Promise.all(
    sites.map(async (s) => {
      try {
        const r = await ask(fill(VOTE_SITES[s.site].status, { key: s.key, id: s.id, steamid: steamId }));
        return { site: VOTE_SITES[s.site].name, status: r === '1' ? 'voted, not claimed' : r === '2' ? 'claimed' : r === '0' ? 'not voted' : `unexpected answer: ${r.slice(0, 40)}` };
      } catch (err) {
        return { site: VOTE_SITES[s.site].name, status: `error: ${errorMessage(err)}` };
      }
    }),
  );
}

const lastTry = new Map<string, number>();
const clean = (s: string) => s.replace(/[^\p{L}\p{N} _.\-[\]()]/gu, '').slice(0, 32) || 'player';
const say = (text: string) => {
  if (server.state === 'online' && rcon.connected) rcon.send(`say ${text.replace(/[\r\n"]/g, ' ')}`);
};

/** Chat hook: returns true if the message was the vote command. */
export function onChat(steamId: string, name: string, message: string): boolean {
  const l = integrations().listing;
  if (!l.voteCommand || message.trim().toLowerCase() !== l.voteCommand.toLowerCase() || !STEAM_ID.test(steamId)) return false;
  if (!configuredSites().length) return false;
  const now = Date.now();
  if (now - (lastTry.get(steamId) ?? 0) < COOLDOWN_MS) return true;
  lastTry.set(steamId, now);
  void claimVotes(steamId, clean(name)).catch((err) => log('rustdeck', `Vote check for ${name} failed: ${errorMessage(err)}`));
  return true;
}

async function claimVotes(steamId: string, name: string): Promise<void> {
  const l = integrations().listing;
  const sites = configuredSites();
  const claimed: string[] = [];
  const already: string[] = [];
  for (const s of sites) {
    const site = VOTE_SITES[s.site];
    const vars = { key: s.key, id: s.id, steamid: steamId };
    try {
      // The claim call marks the vote as used and answers "1" only the first time.
      if ((await ask(fill(site.claim, vars))) === '1') {
        claimed.push(site.name);
        continue;
      }
      if ((await ask(fill(site.status, vars))) === '2') already.push(site.name);
    } catch (err) {
      log('rustdeck', `${site.name} vote check failed: ${errorMessage(err)}`);
    }
  }

  if (claimed.length) {
    for (const siteName of claimed) {
      for (const cmd of l.rewards) {
        const command = cmd.replace(/\{steamid\}/g, steamId).replace(/\{name\}/g, name);
        try {
          await rcon.command(command, 10_000);
        } catch (err) {
          log('rustdeck', `Vote reward command failed (${command}): ${errorMessage(err)}`);
        }
      }
      addNote(steamId, 'RustDeck', 'note', `Vote reward claimed (${siteName})`);
    }
    log('rustdeck', `${name} (${steamId}) claimed ${claimed.length} vote reward${claimed.length === 1 ? '' : 's'}: ${claimed.join(', ')}.`);
    say(`Thanks for voting on ${claimed.join(' and ')}, ${name}! Your reward is in.`);
  } else if (already.length && already.length === sites.length) {
    say(`${name}, you already claimed today's vote reward. Vote again tomorrow!`);
  } else {
    const links = voteLinks().map((v) => v.url).join(' or ');
    say(`${name}, vote for us at ${links} then type ${l.voteCommand} again for a reward.`);
  }
}

// ---------- BattleMetrics ----------

const BM_API = process.env.RUSTDECK_BATTLEMETRICS_API ?? 'https://api.battlemetrics.com';
let bmCache: { at: number; value: BattleMetricsInfo | null } | null = null;

export interface BattleMetricsInfo {
  id: string;
  url: string;
  name: string;
  rank: number | null;
  players: number;
  maxPlayers: number;
  status: string;
}

/** This server's BattleMetrics page, found by public IP and game port (cached 10 minutes). */
export async function battleMetrics(force = false): Promise<BattleMetricsInfo | null> {
  if (!force && bmCache && Date.now() - bmCache.at < 10 * 60_000) return bmCache.value;
  const ip = await publicIp();
  if (!ip) throw new HttpError(502, 'Could not find this server’s public IP address.');
  const port = getSettings().port;
  const url = `${BM_API}/servers?filter[game]=rust&filter[search]=${encodeURIComponent(`${ip}:${port}`)}&page[size]=10`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json' } });
  const body = (await res.json().catch(() => ({}))) as {
    data?: { id: string; attributes: { name: string; ip: string; port: number; rank: number | null; players: number; maxPlayers: number; status: string } }[];
  };
  if (!res.ok) throw new HttpError(502, `BattleMetrics answered HTTP ${res.status}.`);
  const hit = (body.data ?? []).find((s) => s.attributes.ip === ip && s.attributes.port === port);
  const value = hit
    ? {
        id: hit.id,
        url: `https://www.battlemetrics.com/servers/rust/${hit.id}`,
        name: hit.attributes.name,
        rank: hit.attributes.rank ?? null,
        players: hit.attributes.players,
        maxPlayers: hit.attributes.maxPlayers,
        status: hit.attributes.status,
      }
    : null;
  bmCache = { at: Date.now(), value };
  return value;
}
