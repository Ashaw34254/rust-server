import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from './errors.js';
import { log, recentLogs } from './logs.js';
import { paths } from './paths.js';
import { rcon } from './rconClient.js';
import { server } from './serverManager.js';
import { getSettings } from './settings.js';

/**
 * Plugin files for the chosen framework. Oxide and Carbon both watch their plugins folder and
 * load, reload or unload .cs files on their own when they change. Disabled plugins are moved
 * outside that folder, to <home>/plugins-disabled/<framework>.
 */
type Fw = 'oxide' | 'carbon';

const MAX_PLUGIN_BYTES = 2 * 1024 * 1024;
const MAX_CONFIG_BYTES = 1024 * 1024;
const NAME_RE = /^[A-Za-z0-9_]{1,64}$/;

function framework(): Fw {
  const fw = getSettings().modFramework;
  if (fw === 'vanilla') throw new HttpError(409, 'Choose Oxide or Carbon first. Vanilla Rust has no plugins.');
  return fw;
}

const pluginDir = (fw: Fw) => path.join(paths.serverDir, fw, 'plugins');
const configDir = (fw: Fw) => path.join(paths.serverDir, fw, fw === 'oxide' ? 'config' : 'configs');
const disabledDir = (fw: Fw) => path.join(paths.home, 'plugins-disabled', fw);

function checkName(name: unknown): string {
  if (typeof name !== 'string' || !NAME_RE.test(name)) {
    throw new HttpError(400, 'Plugin names can only use letters, numbers and _ (the file name without .cs).');
  }
  return name;
}

export interface PluginInfo {
  name: string;
  title: string;
  author: string | null;
  version: string | null;
  description: string | null;
  enabled: boolean;
  size: number;
  modified: number;
  hasConfig: boolean;
  /** Most recent console line that looks like an error for this plugin. */
  lastError: string | null;
}

function parseHeader(source: string) {
  const info = /\[Info\(\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"?([\w.\-]+)"?\s*\)/.exec(source);
  const desc = /Description\(\s*"((?:[^"\\]|\\.)*)"\s*\)/.exec(source);
  return { title: info?.[1] ?? null, author: info?.[2] ?? null, version: info?.[3] ?? null, description: desc?.[1] ?? null };
}

function lastErrorFor(name: string): string | null {
  const re = new RegExp(`\\b${name}\\b`);
  const logs = recentLogs(1500);
  for (let i = logs.length - 1; i >= 0; i--) {
    const t = logs[i].text;
    if (re.test(t) && /error|failed|exception|could not|unable to/i.test(t)) return t;
    // A later successful load clears an older error.
    if (re.test(t) && /\b(Loaded plugin|Successfully loaded)\b/i.test(t)) return null;
  }
  return null;
}

export function listPlugins(): { framework: Fw | 'vanilla'; plugins: PluginInfo[] } {
  const fw = getSettings().modFramework;
  if (fw === 'vanilla') return { framework: 'vanilla', plugins: [] };
  const out: PluginInfo[] = [];
  for (const [dir, enabled] of [
    [pluginDir(fw), true],
    [disabledDir(fw), false],
  ] as const) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.cs')) continue;
      const name = file.slice(0, -3);
      if (!NAME_RE.test(name)) continue;
      const full = path.join(dir, file);
      const stat = fs.statSync(full);
      const head = parseHeader(fs.readFileSync(full, 'utf8').slice(0, 20_000));
      out.push({
        name,
        title: head.title ?? name,
        author: head.author,
        version: head.version,
        description: head.description,
        enabled,
        size: stat.size,
        modified: stat.mtimeMs,
        hasConfig: fs.existsSync(path.join(configDir(fw), `${name}.json`)),
        lastError: enabled ? lastErrorFor(name) : null,
      });
    }
  }
  return { framework: fw, plugins: out.sort((a, b) => a.name.localeCompare(b.name)) };
}

/** Saves a plugin's source (new upload or update) into the active plugins folder. */
export function savePlugin(nameIn: unknown, content: unknown): PluginInfo['name'] {
  const fw = framework();
  const name = checkName(nameIn);
  if (typeof content !== 'string' || !content.trim()) throw new HttpError(400, 'The plugin file is empty.');
  if (Buffer.byteLength(content) > MAX_PLUGIN_BYTES) throw new HttpError(413, 'Plugin files must be under 2 MB.');
  if (!/\bclass\s+\w+/.test(content) || !/namespace\s+(Oxide|Carbon)\.Plugins/.test(content)) {
    throw new HttpError(400, 'That does not look like an Oxide/Carbon plugin (.cs) file.');
  }
  const classMatch = new RegExp(`\\bclass\\s+${name}\\b`).test(content);
  if (!classMatch) {
    throw new HttpError(400, `The file must be named after its class. Rename it so the file is called <ClassName>.cs (it is "${name}.cs" now).`);
  }
  fs.mkdirSync(pluginDir(fw), { recursive: true });
  fs.rmSync(path.join(disabledDir(fw), `${name}.cs`), { force: true });
  fs.writeFileSync(path.join(pluginDir(fw), `${name}.cs`), content);
  log('rustdeck', `Plugin ${name} saved. ${server.state === 'online' ? 'The server loads it automatically.' : 'It loads when the server starts.'}`);
  return name;
}

export function setPluginEnabled(nameIn: unknown, enabled: boolean): void {
  const fw = framework();
  const name = checkName(nameIn);
  const [from, to] = enabled ? [disabledDir(fw), pluginDir(fw)] : [pluginDir(fw), disabledDir(fw)];
  const src = path.join(from, `${name}.cs`);
  if (!fs.existsSync(src)) throw new HttpError(404, `Plugin ${name} was not found.`);
  fs.mkdirSync(to, { recursive: true });
  fs.renameSync(src, path.join(to, `${name}.cs`));
  log('rustdeck', `Plugin ${name} ${enabled ? 'enabled' : 'disabled'}.`);
}

export function deletePlugin(nameIn: unknown): void {
  const fw = framework();
  const name = checkName(nameIn);
  let found = false;
  for (const dir of [pluginDir(fw), disabledDir(fw)]) {
    const f = path.join(dir, `${name}.cs`);
    if (fs.existsSync(f)) {
      fs.rmSync(f);
      found = true;
    }
  }
  if (!found) throw new HttpError(404, `Plugin ${name} was not found.`);
  log('rustdeck', `Plugin ${name} deleted (its config file was kept).`);
}

export function readPluginConfig(nameIn: unknown): string {
  const name = checkName(nameIn);
  const f = path.join(configDir(framework()), `${name}.json`);
  if (!fs.existsSync(f)) throw new HttpError(404, `${name} has no config file yet. It is created the first time the plugin loads.`);
  return fs.readFileSync(f, 'utf8');
}

export async function writePluginConfig(nameIn: unknown, text: unknown): Promise<void> {
  const fw = framework();
  const name = checkName(nameIn);
  if (typeof text !== 'string') throw new HttpError(400, 'Expected the config text.');
  if (Buffer.byteLength(text) > MAX_CONFIG_BYTES) throw new HttpError(413, 'Config files must be under 1 MB.');
  try {
    JSON.parse(text);
  } catch (err) {
    throw new HttpError(400, `That isn't valid JSON: ${(err as Error).message}`);
  }
  fs.mkdirSync(configDir(fw), { recursive: true });
  fs.writeFileSync(path.join(configDir(fw), `${name}.json`), text);
  log('rustdeck', `Config for ${name} saved.`);
  await reloadPlugin(name).catch(() => {});
}

/** Asks the framework to reload a plugin (picks up config changes). */
export async function reloadPlugin(nameIn: unknown): Promise<string> {
  const fw = framework();
  const name = checkName(nameIn);
  if (server.state !== 'online' || !rcon.connected) throw new HttpError(409, 'The server must be online to reload plugins.');
  const reply = await rcon.command(`${fw === 'oxide' ? 'oxide.reload' : 'c.reload'} ${name}`, 15_000);
  log('command', `> ${fw === 'oxide' ? 'oxide.reload' : 'c.reload'} ${name}`);
  for (const line of reply.split(/\r?\n/)) if (line.trim()) log('command', line);
  return reply;
}

// ---------- uMod ----------

export interface UmodPlugin {
  name: string;
  title: string;
  description: string;
  author: string;
  downloads: number;
  version: string;
  checksum: string;
  downloadUrl: string;
  url: string;
  updatedAt: string;
}

const UMOD_DOWNLOAD_RE = /^https:\/\/umod\.org\/plugins\/([A-Za-z0-9_]{1,64})\.cs$/;

/** Every listing seen in a search, by plugin name, so Install doesn't search uMod again. */
const listingCache = new Map<string, { listing: UmodPlugin; at: number }>();
const LISTING_TTL = 60 * 60_000;

/** fetch for uMod, which rate-limits (HTTP 429). Waits out Retry-After, up to twice. */
async function umodFetch(url: string, timeoutMs = 10_000): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'RustDeck' } });
    if (res.status !== 429 || attempt >= 2) return res;
    const wait = Math.min(15, Number(res.headers.get('retry-after')) || 3 * (attempt + 1));
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
}

export async function searchUmod(query: string, page = 1): Promise<{ results: UmodPlugin[]; lastPage: number }> {
  const params = new URLSearchParams({ query, page: String(page), sort: 'downloads', sortdir: 'desc' });
  params.append('categories[]', 'rust');
  const res = await umodFetch(`https://umod.org/plugins/search.json?${params}`);
  if (res.status === 429) throw new HttpError(429, 'uMod is limiting requests right now. Wait a minute and try again.');
  if (!res.ok) throw new HttpError(502, `uMod did not answer (HTTP ${res.status}).`);
  const data = (await res.json()) as { data?: Record<string, unknown>[]; last_page?: number };
  const results = (data.data ?? [])
    .filter((p) => p.distribution === 'download' && typeof p.download_url === 'string' && UMOD_DOWNLOAD_RE.test(p.download_url))
    .map((p) => ({
      name: String(p.name),
      title: String(p.title ?? p.name),
      description: String(p.description ?? ''),
      author: String(p.author ?? ''),
      downloads: Number(p.downloads ?? 0),
      version: String(p.latest_release_version ?? ''),
      checksum: String(p.latest_release_version_checksum ?? ''),
      downloadUrl: String(p.download_url),
      url: String(p.url ?? ''),
      updatedAt: String(p.latest_release_at ?? ''),
    }));
  for (const listing of results) listingCache.set(listing.name, { listing, at: Date.now() });
  return { results, lastPage: Number(data.last_page ?? 1) };
}

/** Finds the uMod listing for an exact plugin (file) name. */
async function umodLookup(name: string, allowCache = true): Promise<UmodPlugin | null> {
  const cached = listingCache.get(name);
  if (allowCache && cached && Date.now() - cached.at < LISTING_TTL) return cached.listing;
  const want = `https://umod.org/plugins/${name}.cs`;
  for (let page = 1; page <= 3; page++) {
    const { results, lastPage } = await searchUmod(name, page);
    const hit = results.find((r) => r.downloadUrl === want);
    if (hit) return hit;
    if (page >= lastPage) break;
  }
  return null;
}

/** Downloads a plugin from uMod, verifies its SHA-1 checksum, and saves it. */
export async function installFromUmod(nameIn: unknown): Promise<{ name: string; version: string }> {
  framework();
  const name = checkName(nameIn);
  let listing = await umodLookup(name);
  if (!listing) throw new HttpError(404, `${name} was not found on uMod.`);
  const get = async (l: UmodPlugin) => {
    const res = await umodFetch(l.downloadUrl, 20_000);
    if (!res.ok) throw new HttpError(502, `Download failed (HTTP ${res.status}).`);
    // Hash the raw bytes. res.text() would drop a UTF-8 BOM and change the checksum.
    // Buffer.toString keeps the BOM, so the saved file is byte-for-byte what uMod served.
    const bytes = Buffer.from(await res.arrayBuffer());
    return { text: bytes.toString('utf8'), sha1: crypto.createHash('sha1').update(bytes).digest('hex') };
  };
  let { text: content, sha1 } = await get(listing);
  if (listing.checksum && sha1 !== listing.checksum) {
    // The cached listing may be older than a new release. Look it up fresh once.
    listing = (await umodLookup(name, false)) ?? listing;
    ({ text: content, sha1 } = await get(listing));
  }
  if (listing.checksum && sha1 !== listing.checksum) {
    throw new HttpError(502, `The downloaded ${name}.cs did not match uMod's checksum, so it was not installed. Try again later.`);
  }
  savePlugin(name, content);
  log('rustdeck', `Installed ${listing.title} ${listing.version} from uMod.`);
  return { name, version: listing.version };
}

/** Compares installed plugins with their latest uMod versions. */
export async function checkPluginUpdates(): Promise<Record<string, { latest: string; url: string } | null>> {
  const { plugins } = listPlugins();
  const out: Record<string, { latest: string; url: string } | null> = {};
  // One at a time and always fresh (the point is to see new versions). uMod rate-limits bursts.
  for (const p of plugins) {
    const l = await umodLookup(p.name, false).catch(() => null);
    out[p.name] = l ? { latest: l.version, url: l.url } : null;
  }
  return out;
}
