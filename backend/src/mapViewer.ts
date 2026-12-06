import { HttpError } from './errors.js';
import { integrations } from './integrations.js';
import { getSettings } from './settings.js';

interface RustMapsMap {
  id?: string | null;
  seed?: number;
  size?: number;
  url?: string | null;
  imageUrl?: string | null;
  rawImageUrl?: string | null;
  totalMonuments?: number;
  landPercentageOfMap?: number;
  isStaging?: boolean;
}

export interface MapPreview {
  id: string | null;
  seed: number;
  size: number;
  url: string | null;
  imageUrl: string;
  rawImageUrl: string | null;
  totalMonuments: number | null;
  landPercentageOfMap: number | null;
  isStaging: boolean;
}

interface CachedPreview {
  expiresAt: number;
  preview: MapPreview | null;
  error: string | null;
}

const cache = new Map<string, CachedPreview>();
const CACHE_MS = 5 * 60_000;

function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function firstApiError(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const meta = (body as { meta?: { errors?: unknown } }).meta;
  if (!Array.isArray(meta?.errors)) return null;
  const message = meta.errors.find((item): item is string => typeof item === 'string' && item.trim().length > 0);
  return message?.slice(0, 300) ?? null;
}

export async function currentMapPreview() {
  const settings = getSettings();
  const key = integrations().rustmapsApiKey;
  const customMap = Boolean(settings.levelUrl);
  if (!key) return { configured: false, customMap, map: null, error: null };
  if (customMap) return { configured: true, customMap: true, map: null, error: null };

  const staging = settings.branch === 'staging';
  const cacheKey = `${settings.worldSize}:${settings.seed}:${staging}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { configured: true, customMap: false, map: cached.preview, error: cached.error };
  }
  cache.delete(cacheKey);

  const endpoint = `https://api.rustmaps.com/v4/maps/${settings.worldSize}/${settings.seed}?staging=${staging}`;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      headers: { accept: 'application/json', 'X-API-Key': key },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new HttpError(502, 'Could not reach RustMaps. Check the VPS internet connection and try again.');
  }
  if (response.status === 401) throw new HttpError(502, 'RustMaps rejected the API key. Check it in Security settings.');
  if (response.status === 404) {
    const error = 'RustMaps does not have a preview for this seed and size yet.';
    cache.set(cacheKey, { expiresAt: Date.now() + CACHE_MS, preview: null, error });
    return { configured: true, customMap: false, map: null, error };
  }
  if (response.status === 429) throw new HttpError(429, 'RustMaps rate-limited the map lookup. Wait a little, then try again.');
  if (!response.ok) throw new HttpError(502, `RustMaps returned HTTP ${response.status}.`);

  let body: { data?: RustMapsMap | null; meta?: { status?: string } | null };
  try {
    body = (await response.json()) as { data?: RustMapsMap | null };
  } catch {
    throw new HttpError(502, 'RustMaps returned an invalid response. Try again later.');
  }
  if (body.meta?.status === 'Failed') {
    throw new HttpError(502, firstApiError(body) ?? 'RustMaps could not return this map.');
  }
  const data = body.data;
  const imageUrl = httpsUrl(data?.imageUrl);
  if (!data || !imageUrl) {
    throw new HttpError(502, firstApiError(body) ?? 'RustMaps returned map data without a valid map image.');
  }
  const preview: MapPreview = {
    id: typeof data.id === 'string' ? data.id : null,
    seed: Number.isInteger(data.seed) ? Number(data.seed) : settings.seed,
    size: Number.isInteger(data.size) ? Number(data.size) : settings.worldSize,
    url: httpsUrl(data.url),
    imageUrl,
    rawImageUrl: httpsUrl(data.rawImageUrl),
    totalMonuments: Number.isInteger(data.totalMonuments) ? Number(data.totalMonuments) : null,
    landPercentageOfMap: Number.isFinite(data.landPercentageOfMap) ? Number(data.landPercentageOfMap) : null,
    isStaging: data.isStaging === true || (data.isStaging === undefined && staging),
  };
  cache.set(cacheKey, { expiresAt: Date.now() + CACHE_MS, preview, error: null });
  return { configured: true, customMap: false, map: preview, error: null };
}
