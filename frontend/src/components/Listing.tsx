import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { IntegrationsInfo, ListingInfo } from '../types';
import { Badge, Button, ErrorBox, Field, TextInput, inputClass, useAction } from '../ui';

const SITES = [
  { id: 'rustServersNet', name: 'Rust-Servers.net', idHint: 'The number in your server page address (rust-servers.net/server/123456/).' },
  { id: 'rustServersGg', name: 'RustServers.gg', idHint: 'The ID in your server page address (rustservers.gg/server/…).' },
  { id: 'bestServers', name: 'BestServers.com', idHint: 'The ID in your server page address (bestservers.com/server/…).' },
] as const;

/** BattleMetrics page + listing sites with vote rewards. Owners can edit (the site keys are secrets). */
export function ListingPanel({ isOwner }: { isOwner: boolean }) {
  const [info, setInfo] = useState<ListingInfo | null>(null);
  const [cfg, setCfg] = useState<IntegrationsInfo['listing'] | null>(null);
  const [form, setForm] = useState<Record<string, { id: string; key: string }>>({});
  const [command, setCommand] = useState('!vote');
  const [rewards, setRewards] = useState('');
  const [checkId, setCheckId] = useState('');
  const [checked, setChecked] = useState<{ site: string; status: string }[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  const load = useCallback((refresh = false) => {
    api.listing(refresh).then(setInfo).catch(() => {});
    if (isOwner)
      api
        .integrations()
        .then((i) => {
          setCfg(i.listing);
          setCommand(i.listing.voteCommand);
          setRewards(i.listing.rewards.join('\n'));
          setForm(Object.fromEntries(SITES.map((s) => [s.id, { id: i.listing.sites[s.id]?.id ?? '', key: '' }])));
        })
        .catch(() => {});
  }, [isOwner]);
  useEffect(() => load(), [load]);

  const bm = info?.battlemetrics;
  const save = () =>
    run(async () => {
      const sites: Record<string, { id: string; key: string } | null> = {};
      for (const s of SITES) {
        const f = form[s.id];
        const had = cfg?.sites[s.id];
        if (!f?.id.trim() && !f?.key.trim()) {
          if (had) sites[s.id] = null; // cleared
          continue;
        }
        sites[s.id] = { id: f.id.trim(), key: f.key.trim() };
      }
      await api.saveIntegrations({ listing: { voteCommand: command.trim(), rewards: rewards.split('\n').map((r) => r.trim()).filter(Boolean), sites } });
      setMsg('Saved.');
      load();
    });

  return (
    <div className="space-y-5 text-sm">
      <div className="rounded-lg border border-neutral-800 p-3">
        <div className="mb-1 flex flex-wrap items-center gap-2 font-medium">
          BattleMetrics
          {bm && !('error' in bm) && <Badge tone={bm.status === 'online' ? 'ok' : 'neutral'}>{bm.status}</Badge>}
        </div>
        {!info ? (
          <p className="text-neutral-500">Looking…</p>
        ) : bm && 'error' in bm ? (
          <p className="text-neutral-400">Couldn't check BattleMetrics: {bm.error}</p>
        ) : bm ? (
          <p className="text-neutral-300">
            <a className="text-sky-300 underline" href={bm.url} target="_blank" rel="noreferrer">
              {bm.name}
            </a>{' '}
            · rank {bm.rank ? `#${bm.rank.toLocaleString()}` : 'not ranked yet'} · {bm.players}/{bm.maxPlayers} players
          </p>
        ) : (
          <p className="text-neutral-400">
            BattleMetrics hasn't listed this server yet. It finds public servers by itself, usually within a day of them showing in the
            Rust server browser.{' '}
            <button className="underline" onClick={() => load(true)}>
              Check again
            </button>
          </p>
        )}
      </div>

      {info && info.votes.length > 0 && (
        <p className="text-neutral-400">
          Vote pages:{' '}
          {info.votes.map((v, i) => (
            <span key={v.site}>
              {i > 0 && ' · '}
              <a className="text-sky-300 underline" href={v.url} target="_blank" rel="noreferrer">
                {v.site}
              </a>
            </span>
          ))}
        </p>
      )}

      {isOwner && cfg && (
        <div className="space-y-4">
          <div>
            <div className="font-medium">Vote rewards</div>
            <p className="text-neutral-400">
              List your server on these sites. When a player has voted and types the vote command in chat, RustDeck checks the sites, marks
              the vote as claimed and runs the reward commands. No plugin needed. On Rust-Servers.net, players must vote while signed in
              with Steam.
            </p>
          </div>
          {SITES.map((s) => (
            <div key={s.id} className="grid gap-3 sm:grid-cols-2">
              <Field label={`${s.name}: server ID`} hint={s.idHint}>
                <TextInput value={form[s.id]?.id ?? ''} onChange={(e) => setForm({ ...form, [s.id]: { ...form[s.id], id: e.target.value } })} />
              </Field>
              <Field label={`${s.name}: server key`} hint="From the site's server settings (API / server key).">
                <TextInput
                  value={form[s.id]?.key ?? ''}
                  onChange={(e) => setForm({ ...form, [s.id]: { ...form[s.id], key: e.target.value } })}
                  placeholder={cfg.sites[s.id]?.key ? `Saved (${cfg.sites[s.id]!.key})` : ''}
                  className="font-mono"
                  autoComplete="off"
                />
              </Field>
            </div>
          ))}
          <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
            <Field label="Chat command" hint="Empty turns vote rewards off.">
              <TextInput value={command} onChange={(e) => setCommand(e.target.value)} placeholder="!vote" />
            </Field>
            <Field label="Reward commands (one per line)" hint="Run once for each site the player voted on. {steamid} and {name} are filled in.">
              <textarea value={rewards} onChange={(e) => setRewards(e.target.value)} rows={3} className={`${inputClass} font-mono`} spellCheck={false} />
            </Field>
          </div>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            Save listing sites
          </Button>
          {info && info.votes.length > 0 && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-60">
                <Field label="Check a player's votes (doesn't claim)">
                  <TextInput value={checkId} onChange={(e) => setCheckId(e.target.value.replace(/\D/g, ''))} placeholder="SteamID64" inputMode="numeric" />
                </Field>
              </div>
              <Button disabled={busy || checkId.length !== 17} onClick={() => void run(async () => setChecked(await api.voteStatus(checkId)))}>
                Check
              </Button>
              {checked && <span className="text-neutral-300">{checked.map((c) => `${c.site}: ${c.status}`).join(' · ')}</span>}
            </div>
          )}
        </div>
      )}
      {msg && <p className="text-emerald-300">{msg}</p>}
      <ErrorBox message={error} />
    </div>
  );
}
