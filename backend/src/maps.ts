import { HttpError } from './errors.js';
import { integrations } from './integrations.js';
import { getSettings, updateSettings } from './settings.js';

/**
 * Map images from RustMaps (api.rustmaps.com, v4, free API key). A map is looked up by size + seed
 * (or by its download URL for custom maps). Maps nobody has looked at yet must be generated first,
 * which takes a few minutes: the API answers 404 (unknown) or 409 (still generating) until then.
 */
const API = process.env.RUSTDECK_RUSTMAPS_API ?? 'https://api.rustmaps.com/v4';

export interface MapInfo {
  id: string | null;
  size: number;
  seed: number | null;
  url: string | null;
  imageUrl: string | null;
  imageIconUrl: string | null;
  thumbnailUrl: string | null;
  totalMonuments: number | null;
  monuments: string[];
  landPercent: number | null;
  isStaging: boolean;
}

export type MapLookup =
  | { status: 'ready'; map: MapInfo }
  | { status: 'generating' }
  | { status: 'missing' };

interface ApiMap {
  id?: string;
  size?: number;
  seed?: number | string;
  url?: string;
  imageUrl?: string;
  imageIconUrl?: string;
  thumbnailUrl?: string;
  totalMonuments?: number;
  monuments?: { type?: string; nameOverride?: string }[];
  landPercentageOfMap?: number;
  isStaging?: boolean;
}

const cache = new Map<string, { at: number; value: MapLookup }>();
const READY_TTL = 24 * 3_600_000;
const PENDING_TTL = 20_000;

function key(): string {
  const k = integrations().rustmapsApiKey;
  if (!k) throw new HttpError(409, 'Add a RustMaps API key first (Security → Map previews).');
  return k;
}

async function call(method: string, route: string, body?: unknown): Promise<{ status: number; data: { data?: ApiMap; meta?: { errors?: string[] } } }> {
  const res = await fetch(`${API}${route}`, {
    method,
    headers: { 'x-api-key': key(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => ({}))) as { data?: ApiMap; meta?: { errors?: string[] } };
  if (res.status === 401 || res.status === 403) throw new HttpError(502, 'RustMaps rejected the API key. Check it on rustmaps.com.');
  if (res.status === 429) throw new HttpError(429, 'RustMaps rate limit reached. Try again in a minute.');
  if (res.status >= 500) throw new HttpError(502, `RustMaps is having trouble (HTTP ${res.status}).`);
  return { status: res.status, data };
}

function toInfo(m: ApiMap, size: number, seed: number | null): MapInfo {
  const names = (m.monuments ?? []).map((x) => x.nameOverride || x.type || '').filter(Boolean);
  return {
    id: m.id ?? null,
    size: m.size ?? size,
    seed: m.seed === undefined ? seed : Number(m.seed),
    url: m.url ?? null,
    imageUrl: m.imageUrl ?? null,
    imageIconUrl: m.imageIconUrl ?? null,
    thumbnailUrl: m.thumbnailUrl ?? null,
    totalMonuments: m.totalMonuments ?? (m.monuments ? m.monuments.length : null),
    // Big monuments first, small ones (caves, quarries…) collapsed.
    monuments: [...new Set(names)].slice(0, 40),
    landPercent: m.landPercentageOfMap ?? null,
    isStaging: m.isStaging ?? false,
  };
}

const staging = () => getSettings().branch === 'staging';

function checkMap(sizeIn: unknown, seedIn: unknown): { size: number; seed: number } {
  const size = Number(sizeIn);
  const seed = Number(seedIn);
  if (!Number.isInteger(size) || size < 1000 || size > 6000) throw new HttpError(400, 'Map size must be 1000–6000.');
  if (!Number.isInteger(seed) || seed < 1 || seed > 2147483647) throw new HttpError(400, 'Seed must be a whole number from 1 to 2147483647.');
  return { size, seed };
}

/** Looks a procedural map up (cached). */
export async function lookupMap(sizeIn: unknown, seedIn: unknown): Promise<MapLookup> {
  const { size, seed } = checkMap(sizeIn, seedIn);
  const k = `${size}/${seed}/${staging()}`;
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < (hit.value.status === 'ready' ? READY_TTL : PENDING_TTL)) return hit.value;
  const r = await call('GET', `/maps/${size}/${seed}?staging=${staging()}`);
  const value: MapLookup =
    r.status === 200 && r.data.data ? { status: 'ready', map: toInfo(r.data.data, size, seed) } : r.status === 409 ? { status: 'generating' } : { status: 'missing' };
  cache.set(k, { at: Date.now(), value });
  return value;
}

/** Asks RustMaps to render a map. Already-rendered maps come back right away. */
export async function generateMap(sizeIn: unknown, seedIn: unknown): Promise<MapLookup> {
  const { size, seed } = checkMap(sizeIn, seedIn);
  const r = await call('POST', '/maps', { size, seed, staging: staging() });
  cache.delete(`${size}/${seed}/${staging()}`);
  if (r.status === 400) throw new HttpError(400, `RustMaps: ${r.data.meta?.errors?.[0] ?? 'the request was refused'}.`);
  if (r.status === 200) return lookupMap(size, seed); // it already existed
  if (r.status === 201 || r.status === 409) return { status: 'generating' };
  throw new HttpError(502, `RustMaps answered HTTP ${r.status}.`);
}

/** The map the server runs now: by seed + size, or by its download URL for a custom map. */
export async function currentMap(): Promise<MapLookup & { custom: boolean; size: number; seed: number; nextMap: { seed: number; size: number } | null }> {
  const s = getSettings();
  const base = { custom: Boolean(s.levelUrl), size: s.worldSize, seed: s.seed, nextMap: s.nextMap };
  if (!s.levelUrl) return { ...base, ...(await lookupMap(s.worldSize, s.seed)) };
  const k = `url:${s.levelUrl}`;
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < (hit.value.status === 'ready' ? READY_TTL : PENDING_TTL)) return { ...base, ...hit.value };
  const r = await call('GET', `/maps/url?url=${encodeURIComponent(s.levelUrl)}`);
  const value: MapLookup = r.status === 200 && r.data.data ? { status: 'ready', map: toInfo(r.data.data, s.worldSize, null) } : { status: 'missing' };
  cache.set(k, { at: Date.now(), value });
  return { ...base, ...value };
}

/** Picks (or clears, with null) the map for the next wipe. */
export function setNextMap(body: { size?: unknown; seed?: unknown } | null): void {
  if (!body || body.seed === null || body.seed === undefined) {
    updateSettings({ nextMap: null });
    return;
  }
  updateSettings({ nextMap: checkMap(body.size, body.seed) });
}
