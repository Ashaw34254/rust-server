import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { MapInfo, MapLookup, UserRole } from '../types';
import { ROLE_RANK } from '../types';
import { Badge, Button, Card, ErrorBox, Field, Notice, TextInput, useAction } from '../ui';

const randomSeed = () => Math.floor(Math.random() * 2147483646) + 1;
const POLL_MS = 15_000;

function MapImage({ map, large }: { map: MapInfo; large?: boolean }) {
  const src = large ? (map.imageIconUrl ?? map.imageUrl) : (map.thumbnailUrl ?? map.imageUrl);
  if (!src) return <p className="text-sm text-neutral-500">RustMaps has no image for this map.</p>;
  const img = <img src={src} alt={`Map ${map.size} / ${map.seed ?? 'custom'}`} className="w-full rounded-lg border border-neutral-800" loading="lazy" />;
  return map.url ? (
    <a href={map.url} target="_blank" rel="noreferrer" title="Open on RustMaps">
      {img}
    </a>
  ) : (
    img
  );
}

function Facts({ map }: { map: MapInfo }) {
  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap gap-2">
        {map.totalMonuments !== null && <Badge>{map.totalMonuments} monuments</Badge>}
        {map.landPercent !== null && <Badge>{Math.round(map.landPercent)}% land</Badge>}
        {map.isStaging && <Badge tone="warn">Staging</Badge>}
      </div>
      {map.monuments.length > 0 && <p className="text-neutral-400">{map.monuments.join(' · ')}</p>}
      {map.url && (
        <a className="text-sky-300 underline" href={map.url} target="_blank" rel="noreferrer">
          Open the interactive map on RustMaps
        </a>
      )}
    </div>
  );
}

/** One preview: looks the map up, asks RustMaps to render it if needed, and polls until ready. */
function usePreview(size: number, seed: number) {
  const [state, setState] = useState<MapLookup | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    let timer = 0;
    const tick = async (first: boolean) => {
      try {
        let r = await api.mapLookup(size, seed);
        if (r.status === 'missing' && first) r = await api.generateMap(size, seed);
        if (stop) return;
        setState(r);
        setError(null);
        if (r.status !== 'ready') timer = window.setTimeout(() => void tick(false), POLL_MS);
      } catch (e) {
        if (!stop) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void tick(true);
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [size, seed]);
  return { state, error };
}

function PreviewCard({
  size,
  seed,
  picked,
  onPick,
  onRemove,
  canEdit,
}: {
  size: number;
  seed: number;
  picked: boolean;
  onPick: () => void;
  onRemove: () => void;
  canEdit: boolean;
}) {
  const { state, error } = usePreview(size, seed);
  return (
    <div className={`space-y-3 rounded-xl border p-3 ${picked ? 'border-rust-500' : 'border-neutral-800'}`}>
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="font-mono">
          {size} / {seed}
        </span>
        {picked && <Badge tone="ok">Next wipe</Badge>}
      </div>
      {error ? (
        <p className="text-sm text-red-300">{error}</p>
      ) : !state ? (
        <p className="text-sm text-neutral-500">Looking it up…</p>
      ) : state.status === 'ready' ? (
        <>
          <MapImage map={state.map} />
          <Facts map={state.map} />
        </>
      ) : (
        <p className="text-sm text-neutral-400">RustMaps is rendering this map. It usually takes a few minutes. This updates by itself.</p>
      )}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button variant={picked ? 'secondary' : 'primary'} disabled={picked} onClick={onPick}>
            {picked ? 'Picked' : 'Use at next wipe'}
          </Button>
          <Button onClick={onRemove}>Remove</Button>
        </div>
      )}
    </div>
  );
}

export function MapPage({ role }: { role: UserRole }) {
  const canEdit = ROLE_RANK[role] >= ROLE_RANK.admin;
  const isOwner = role === 'owner';
  const [current, setCurrent] = useState<Awaited<ReturnType<typeof api.currentMap>> | null>(null);
  const [noKey, setNoKey] = useState(false);
  const [key, setKey] = useState('');
  const [size, setSize] = useState(3500);
  const [seedText, setSeedText] = useState('');
  const [previews, setPreviews] = useState<{ size: number; seed: number }[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('rustdeck.mapPreviews') ?? '[]') as { size: number; seed: number }[];
    } catch {
      return [];
    }
  });
  const { busy, error, setError, run } = useAction();

  const reload = useCallback(() => {
    api
      .currentMap()
      .then((m) => {
        setCurrent(m);
        setNoKey(false);
        setSize((s) => (s === 3500 ? m.size : s));
      })
      .catch((e: Error & { status?: number }) => {
        if (e.status === 409) setNoKey(true);
        else setError(e.message);
      });
  }, [setError]);
  useEffect(reload, [reload]);
  // Keep polling while the current map is being rendered.
  useEffect(() => {
    if (current?.status !== 'generating') return;
    const t = window.setTimeout(reload, POLL_MS);
    return () => window.clearTimeout(t);
  }, [current, reload]);
  useEffect(() => {
    try {
      localStorage.setItem('rustdeck.mapPreviews', JSON.stringify(previews));
    } catch {
      // previews are just a convenience
    }
  }, [previews]);

  const addPreview = (seeds: number[]) => {
    const fresh = seeds.filter((seed) => !previews.some((p) => p.size === size && p.seed === seed)).map((seed) => ({ size, seed }));
    setPreviews([...fresh, ...previews].slice(0, 12));
  };
  const pick = (p: { size: number; seed: number } | null) => void run(() => api.setNextMap(p)).then(reload);

  if (noKey) {
    return (
      <Card title="Map">
        <div className="space-y-4 text-sm">
          <p className="text-neutral-400">
            RustDeck shows your map and previews new seeds through{' '}
            <a className="text-sky-300 underline" href="https://rustmaps.com" target="_blank" rel="noreferrer">
              RustMaps
            </a>
            . It needs a free API key: sign in on rustmaps.com, then open your account's <b>API</b> page.
          </p>
          {isOwner ? (
            <div className="flex flex-wrap gap-2">
              <TextInput value={key} onChange={(e) => setKey(e.target.value)} placeholder="RustMaps API key" className="max-w-md font-mono" autoComplete="off" />
              <Button
                variant="primary"
                disabled={busy || !key.trim()}
                onClick={() => void run(() => api.saveIntegrations({ rustmapsApiKey: key.trim() })).then((ok) => ok && (setKey(''), reload()))}
              >
                Save key
              </Button>
            </div>
          ) : (
            <Notice>Ask the server owner to add a RustMaps API key.</Notice>
          )}
          <ErrorBox message={error} />
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card title="Current map" actions={current && <span className="font-mono text-sm text-neutral-400">{current.custom ? 'Custom map' : `${current.size} / ${current.seed}`}</span>}>
        {!current ? (
          <p className="text-sm text-neutral-500">Loading…</p>
        ) : current.status === 'ready' ? (
          <div className="grid gap-5 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <MapImage map={current.map} large />
            <Facts map={current.map} />
          </div>
        ) : current.status === 'generating' ? (
          <p className="text-sm text-neutral-400">RustMaps is rendering this map. It usually takes a few minutes. This page updates by itself.</p>
        ) : current.custom ? (
          <p className="text-sm text-neutral-400">RustMaps doesn't know this custom map. Upload it on rustmaps.com to get a preview.</p>
        ) : (
          <div className="space-y-3 text-sm">
            <p className="text-neutral-400">RustMaps hasn't rendered this seed yet.</p>
            {canEdit && (
              <Button variant="primary" disabled={busy} onClick={() => void run(() => api.generateMap(current.size, current.seed)).then(reload)}>
                Render it on RustMaps
              </Button>
            )}
          </div>
        )}
        {current?.nextMap && (
          <div className="mt-4">
            <Notice tone="ok">
              The next wipe will use map size <b>{current.nextMap.size}</b>, seed <b>{current.nextMap.seed}</b>.{' '}
              {canEdit && (
                <button className="underline" onClick={() => pick(null)}>
                  Clear
                </button>
              )}
            </Notice>
          </div>
        )}
      </Card>

      {canEdit && (
        <Card title="Preview seeds for the next wipe">
          <div className="space-y-4 text-sm">
            <p className="text-neutral-400">
              Try a few seeds before you wipe. Maps RustMaps hasn't seen yet take a few minutes to render. Pick one and the next wipe
              uses it, even a wipe set to "new seed".
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-32">
                <Field label="Map size">
                  <TextInput type="number" min={1000} max={6000} step={250} value={size} onChange={(e) => setSize(Number(e.target.value))} />
                </Field>
              </div>
              <div className="w-48">
                <Field label="Seed">
                  <TextInput value={seedText} onChange={(e) => setSeedText(e.target.value.replace(/\D/g, ''))} placeholder="e.g. 1337" inputMode="numeric" />
                </Field>
              </div>
              <Button
                disabled={!seedText}
                onClick={() => {
                  addPreview([Number(seedText)]);
                  setSeedText('');
                }}
              >
                Add
              </Button>
              <Button variant="primary" onClick={() => addPreview([randomSeed(), randomSeed(), randomSeed()])}>
                3 random seeds
              </Button>
            </div>
            {previews.length > 0 && (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {previews.map((p) => (
                  <PreviewCard
                    key={`${p.size}/${p.seed}`}
                    size={p.size}
                    seed={p.seed}
                    canEdit={canEdit}
                    picked={current?.nextMap?.seed === p.seed && current.nextMap.size === p.size}
                    onPick={() => pick(p)}
                    onRemove={() => setPreviews(previews.filter((x) => x !== p))}
                  />
                ))}
              </div>
            )}
          </div>
        </Card>
      )}
      <ErrorBox message={error} />
    </div>
  );
}
