import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { MapViewerInfo } from '../types';
import { Badge, Button, Card, Notice } from '../ui';

export function MapPage({ canConfigure, onConfigure }: { canConfigure: boolean; onConfigure: () => void }) {
  const [info, setInfo] = useState<MapViewerInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setInfo(await api.mapPreview());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  return (
    <div className="space-y-5">
      <Card
        title="Current Rust map"
        actions={
          <Button disabled={loading} onClick={() => void load()}>
            {loading ? 'Loading…' : 'Refresh'}
          </Button>
        }
      >
        {error && <Notice tone="warn">{error}</Notice>}
        {!error && !info && <p className="text-sm text-neutral-500">Loading current map…</p>}
        {info && !info.configured && !info.customMap && (
          <div className="space-y-3">
            <Notice tone="info">
              {canConfigure
                ? 'Add a RustMaps API key to show the rendered map.'
                : 'Ask the RustDeck owner to add a RustMaps API key under Security settings.'}
            </Notice>
            {canConfigure && <Button onClick={onConfigure}>Open Security settings</Button>}
          </div>
        )}
        {info?.customMap && (
          <Notice tone="info">
            This server uses a custom map URL. A seed-based RustMaps image would not match it, so RustDeck is not showing a misleading preview.
          </Notice>
        )}
        {info?.error && <Notice tone="warn">{info.error}</Notice>}
        {info?.map && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-sm text-neutral-400">
              <Badge tone={info.map.isStaging ? 'warn' : 'ok'}>{info.map.isStaging ? 'Staging map' : 'Current branch map'}</Badge>
              <span>Size {info.map.size}</span>
              <span>Seed {info.map.seed}</span>
              {info.map.totalMonuments !== null && <span>{info.map.totalMonuments} monuments</span>}
              {info.map.landPercentageOfMap !== null && <span>{info.map.landPercentageOfMap}% land</span>}
              {info.map.url && (
                <a className="ml-auto text-sky-300 underline" href={info.map.url} target="_blank" rel="noreferrer">
                  Open in RustMaps
                </a>
              )}
            </div>
            <a href={info.map.imageUrl} target="_blank" rel="noreferrer" aria-label="Open full-size Rust map image">
              <img
                src={info.map.imageUrl}
                alt={`Rust map, size ${info.map.size}, seed ${info.map.seed}`}
                referrerPolicy="no-referrer"
                className="mx-auto max-h-[75vh] w-full rounded-xl border border-neutral-800 bg-neutral-950 object-contain"
              />
            </a>
            <p className="text-xs text-neutral-500">Map image provided by RustMaps. Map details refresh every five minutes.</p>
          </div>
        )}
      </Card>
    </div>
  );
}
