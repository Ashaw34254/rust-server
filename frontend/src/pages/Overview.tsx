import { useEffect, useState } from 'react';
import { api } from '../api';
import { LineChart } from '../LineChart';
import type { HistoryPoint, HistoryRange, LiveStats, LogLine, Status, SystemInfo } from '../types';
import { Button, Card, ErrorBox, formatDuration, ProgressBar, StatePill, useAction } from '../ui';

function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function InstallCard({ status }: { status: Status }) {
  const { busy, error, run } = useAction();
  const job = status.job;
  return (
    <Card title={status.installed ? 'Updates' : 'Step 1: Install the Rust server'}>
      {job ? (
        <div className="space-y-3">
          <div className="flex justify-between text-sm">
            <span>{job.phase}</span>
            <span className="text-neutral-400">{job.progress !== null ? `${job.progress}%` : ''}</span>
          </div>
          <ProgressBar value={job.progress} />
          <p className="text-xs text-neutral-500">
            The first install downloads about 10 GB. You can watch the details on the Console tab.
          </p>
        </div>
      ) : status.installed ? (
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm text-neutral-300">
            Installed build <span className="font-mono">{status.buildId ?? 'unknown'}</span>
          </p>
          <Button
            disabled={busy || status.server.state !== 'stopped' && status.server.state !== 'crashed'}
            title={status.server.state !== 'stopped' ? 'Stop the server first' : undefined}
            onClick={() => run(api.install)}
          >
            Check for updates
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-neutral-300">
            RustDeck will download Valve's SteamCMD and the official Rust Dedicated Server into{' '}
            <span className="font-mono text-neutral-100">{status.home}</span>. This is about 10 GB and can take 10–30
            minutes depending on your internet speed.
          </p>
          <Button variant="primary" disabled={busy} onClick={() => run(api.install)}>
            Install Rust server
          </Button>
        </div>
      )}
      <ErrorBox message={error ?? (job ? null : status.jobError)} />
    </Card>
  );
}

function ServerCard({ status, onOpenConsole }: { status: Status; onOpenConsole: () => void }) {
  const { busy, error, run } = useAction();
  const now = useNow();
  const { state, startedAt, lastExit } = status.server;
  const running = state === 'starting' || state === 'online' || state === 'stopping';
  const canStart = status.installed && !status.job && !running;
  const [copied, setCopied] = useState<string | null>(null);

  const copy = (text: string) => {
    void navigator.clipboard.writeText(text);
    setCopied(text);
    window.setTimeout(() => setCopied(null), 1500);
  };

  return (
    <Card title="Server" actions={<StatePill state={state} />}>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy || !canStart} onClick={() => run(api.start)}>
          Start
        </Button>
        <Button disabled={busy || !running || state === 'stopping'} onClick={() => run(api.stop)}>
          Stop
        </Button>
        <Button disabled={busy || state !== 'online'} onClick={() => run(api.restart)}>
          Restart
        </Button>
        <Button className="ml-auto" onClick={onOpenConsole}>
          Open console
        </Button>
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-neutral-500">Uptime</dt>
          <dd className="mt-1 font-medium">{running && startedAt ? formatDuration(now - startedAt) : '—'}</dd>
        </div>
        <div>
          <dt className="text-neutral-500">Process ID</dt>
          <dd className="mt-1 font-mono">{status.server.pid ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-neutral-500">Last stop</dt>
          <dd className="mt-1">
            {lastExit ? `${lastExit.crashed ? 'Crashed' : 'Stopped'} ${new Date(lastExit.at).toLocaleString()}` : '—'}
          </dd>
        </div>
      </dl>

      {state === 'starting' && (
        <p className="mt-4 text-sm text-amber-200/80">
          Starting up. The first start generates the map and can take 5–15 minutes.
        </p>
      )}

      <div className="mt-5 border-t border-neutral-800 pt-4">
        <p className="mb-2 text-sm text-neutral-500">How players join (press F1 in Rust and paste):</p>
        <div className="flex flex-wrap gap-2">
          {['127.0.0.1', ...status.connect.lan].map((ip) => {
            const cmd = `client.connect ${ip}:${status.connect.port}`;
            return (
              <button
                key={ip}
                onClick={() => copy(cmd)}
                className="rounded-lg bg-neutral-800 px-3 py-1.5 font-mono text-xs hover:bg-neutral-700"
                title={ip === '127.0.0.1' ? 'From this PC' : 'From your home network'}
              >
                {copied === cmd ? 'Copied!' : cmd}
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-neutral-500">
          {status.hostType === 'vps'
            ? 'From anywhere: use this server’s public IP (shown in Settings → Network).'
            : 'Friends outside your home network need port forwarding. See Settings → Network.'}
        </p>
      </div>
      <ErrorBox message={error} />
    </Card>
  );
}

const levelColor = { ok: 'text-emerald-400', warn: 'text-amber-400', bad: 'text-red-400' } as const;
const levelIcon = { ok: '●', warn: '▲', bad: '■' } as const;

function SystemCard({ installed }: { installed: boolean }) {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  useEffect(() => {
    api.system().then(setInfo).catch(() => {});
  }, [installed]);
  return (
    <Card title="This PC">
      {!info ? (
        <p className="text-sm text-neutral-500">Checking…</p>
      ) : (
        <ul className="space-y-3 text-sm">
          {info.checks.map((c) => (
            <li key={c.label}>
              <div className="flex gap-2">
                <span className={levelColor[c.level]} aria-label={c.level}>
                  {levelIcon[c.level]}
                </span>
                <span className="text-neutral-400">{c.label}:</span>
                <span>{c.value}</span>
              </div>
              {c.hint && <p className="ml-5 mt-1 text-xs text-neutral-500">{c.hint}</p>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function RecentLog({ logs }: { logs: LogLine[] }) {
  const recent = logs.filter((l) => l.source !== 'server').slice(-8);
  return (
    <Card title="Recent activity">
      {recent.length === 0 ? (
        <p className="text-sm text-neutral-500">Nothing yet.</p>
      ) : (
        <ul className="space-y-1.5 text-sm">
          {recent.map((l) => (
            <li key={l.id} className="flex gap-3">
              <span className="shrink-0 font-mono text-xs leading-5 text-neutral-500">
                {new Date(l.ts).toLocaleTimeString()}
              </span>
              <span className="text-neutral-300">{l.text}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const GB = 1024 ** 3;

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-neutral-800 bg-neutral-900/60 px-4 py-3">
      <div className="text-xs text-neutral-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-neutral-100">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-neutral-500">{sub}</div>}
    </div>
  );
}

function StatsTiles({ stats, online }: { stats: LiveStats; online: boolean }) {
  const s = online ? stats.sample : null;
  const dash = '—';
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      <Tile
        label="Players"
        value={s ? `${s.players}/${s.maxPlayers}` : dash}
        sub={s && (s.queued || s.joining) ? `${s.joining} joining, ${s.queued} queued` : undefined}
      />
      <Tile label="Server FPS" value={s ? String(Math.round(s.fps)) : dash} sub={s && s.fps < 30 ? 'Low, players may lag' : undefined} />
      <Tile label="CPU" value={s?.cpuPercent != null ? `${s.cpuPercent}%` : dash} sub={s ? 'of this PC' : undefined} />
      <Tile label="Memory" value={s?.ramBytes != null ? `${(s.ramBytes / GB).toFixed(1)} GB` : dash} />
      <Tile label="Entities" value={s ? s.entities.toLocaleString() : dash} />
      <Tile label="Game uptime" value={s ? formatDuration(s.uptime * 1000) : dash} />
    </div>
  );
}

const RANGES: { id: HistoryRange; label: string; spanMs: number; gapMs: number }[] = [
  { id: '24h', label: '24 hours', spanMs: 24 * 3_600_000, gapMs: 5 * 60_000 },
  { id: '7d', label: '7 days', spanMs: 7 * 86_400_000, gapMs: 75 * 60_000 },
  { id: '30d', label: '30 days', spanMs: 30 * 86_400_000, gapMs: 5 * 3_600_000 },
];

function ChartsCard({ history }: { history: HistoryPoint[] }) {
  const [range, setRange] = useState<HistoryRange>('24h');
  const [stored, setStored] = useState<HistoryPoint[] | null>(null);
  const r = RANGES.find((x) => x.id === range)!;

  // 24 h comes live over the WebSocket. Longer ranges come from the history database.
  useEffect(() => {
    if (range === '24h') return setStored(null);
    let cancelled = false;
    api
      .history(range)
      .then((d) => !cancelled && setStored(d.points))
      .catch(() => !cancelled && setStored([]));
    return () => {
      cancelled = true;
    };
  }, [range]);

  const points = range === '24h' ? history : (stored ?? []);
  const series = (pick: (h: HistoryPoint) => number | null) =>
    points.filter((h) => pick(h) !== null).map((h) => ({ ts: h.ts, value: pick(h) as number }));
  const common = { spanMs: r.spanMs, gapMs: r.gapMs };

  return (
    <Card
      title={`Last ${r.label}`}
      actions={
        <div className="flex gap-1" role="group" aria-label="Time range">
          {RANGES.map((x) => (
            <button
              key={x.id}
              onClick={() => setRange(x.id)}
              aria-pressed={range === x.id}
              className={`rounded-lg px-2.5 py-1 text-xs ${range === x.id ? 'bg-neutral-700 text-white' : 'bg-neutral-900 text-neutral-400 hover:text-white'}`}
            >
              {x.id}
            </button>
          ))}
        </div>
      }
    >
      {range !== '24h' && stored === null ? (
        <p className="text-sm text-neutral-500">Loading…</p>
      ) : (
        <div className="grid gap-6 md:grid-cols-2">
          <LineChart title={range === '24h' ? 'Players' : 'Players (peak)'} points={series((h) => h.players)} minMax={10} {...common} />
          <LineChart title="Server FPS" points={series((h) => h.fps)} minMax={60} {...common} />
          <LineChart
            title="Memory (GB)"
            points={series((h) => (h.ramMb === null ? null : h.ramMb / 1024))}
            format={(v) => v.toFixed(1)}
            minMax={4}
            {...common}
          />
          <LineChart title="CPU (% of this machine)" points={series((h) => h.cpu)} minMax={25} {...common} />
        </div>
      )}
      <p className="mt-3 text-xs text-neutral-500">
        Recorded every 30 seconds while the server is online and kept for 30 days{range !== '24h' && ' (shown as averages; players as the peak)'}.
      </p>
    </Card>
  );
}

function PlayersCard({ stats, online }: { stats: LiveStats; online: boolean }) {
  const players = [...stats.players].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Card title={`Online players${online ? ` (${players.length})` : ''}`}>
      {!online ? (
        <p className="text-sm text-neutral-500">The server is offline.</p>
      ) : players.length === 0 ? (
        <p className="text-sm text-neutral-500">Nobody is online right now.</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-neutral-500">
            <tr>
              <th className="pb-2 font-normal">Name</th>
              <th className="pb-2 text-right font-normal">Ping</th>
              <th className="pb-2 text-right font-normal">Online for</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {players.map((p) => (
              <tr key={p.steamId} className="border-t border-neutral-800">
                <td className="py-1.5" title={p.steamId}>
                  {p.name}
                </td>
                <td className="py-1.5 text-right text-neutral-400">{p.ping} ms</td>
                <td className="py-1.5 text-right text-neutral-400">{formatDuration(p.connectedSeconds * 1000)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

export function OverviewPage({
  status,
  logs,
  stats,
  history,
  onOpenConsole,
}: {
  status: Status;
  logs: LogLine[];
  stats: LiveStats;
  history: HistoryPoint[];
  onOpenConsole: () => void;
}) {
  const online = status.server.state === 'online';
  return (
    <div className="space-y-6">
      {status.installed && <StatsTiles stats={stats} online={online} />}
      <div className="grid gap-6 lg:grid-cols-3">
      {/* min-w-0: let the columns shrink to a phone's width instead of growing to their widest content */}
      <div className="min-w-0 space-y-6 lg:col-span-2">
        {(!status.installed || status.job) && <InstallCard status={status} />}
        {status.installed && <ServerCard status={status} onOpenConsole={onOpenConsole} />}
        {status.installed && <ChartsCard history={history} />}
        <RecentLog logs={logs} />
      </div>
      <div className="min-w-0 space-y-6">
        {status.installed && <PlayersCard stats={stats} online={online} />}
        <SystemCard installed={status.installed} />
        {status.installed && !status.job && <InstallCard status={status} />}
      </div>
      </div>
    </div>
  );
}
