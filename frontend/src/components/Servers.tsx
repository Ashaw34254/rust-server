import { useCallback, useEffect, useState } from 'react';
import { api, selectedServer } from '../api';
import type { ServerSummary } from '../types';
import { Badge, Button, ErrorBox, Field, TextInput, useAction } from '../ui';

/** The servers this RustDeck runs, refreshed every 15 seconds. */
export function useServers() {
  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [canManage, setCanManage] = useState(false);
  const reload = useCallback(() => {
    api
      .servers()
      .then((r) => {
        setServers(r.servers);
        setCanManage(r.canManage);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    reload();
    const t = window.setInterval(reload, 15_000);
    return () => window.clearInterval(t);
  }, [reload]);
  return { servers, canManage, reload };
}

const dot: Record<string, string> = { online: '●', starting: '◐', stopping: '◐' };

/** Header dropdown to switch between servers. Hidden while there's only one. */
export function ServerSwitcher({ onSwitch }: { onSwitch: (id: string) => void }) {
  const { servers } = useServers();
  if (servers.length < 2) return null;
  const current = selectedServer();
  return (
    <select
      aria-label="Server"
      value={servers.some((s) => s.id === current) ? current : 'main'}
      onChange={(e) => onSwitch(e.target.value)}
      className="max-w-[11rem] truncate rounded-lg border border-neutral-800 bg-neutral-950 px-2 py-1.5 text-sm sm:max-w-xs"
    >
      {servers.map((s) => (
        <option key={s.id} value={s.id}>
          {dot[s.state] ?? '○'} {s.name}
          {s.state === 'online' && s.players !== null ? ` (${s.players})` : ''}
        </option>
      ))}
    </select>
  );
}

/** "Also on my other servers" for ban dialogs, when there's more than one server. */
export function AllServersToggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const { servers } = useServers();
  if (servers.length < 2) return null;
  return (
    <label className="flex items-center gap-3 text-sm">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      On all my servers ({servers.length})
    </label>
  );
}

/** Settings → Servers: add and remove servers (owner). */
export function ServersPanel({ onSwitch }: { onSwitch: (id: string) => void }) {
  const { servers, canManage, reload } = useServers();
  const [name, setName] = useState('');
  const [home, setHome] = useState('');
  const { busy, error, run } = useAction();
  const main = servers.find((s) => s.id === 'main');

  // Suggest a folder next to the first server's, e.g. D:\RustDeck-2 or /home/rustdeck/RustDeck-2.
  useEffect(() => {
    if (home || !servers.length) return;
    api
      .drives()
      .then((d) => {
        if (selectedServer() !== 'main') return;
        setHome(`${d.home.replace(/[\\/]+$/, '')}-${servers.length + 1}`);
      })
      .catch(() => {});
  }, [servers.length, home]);

  if (!canManage) return <p className="text-sm text-neutral-500">Servers are managed from the main RustDeck.</p>;

  return (
    <div className="space-y-4 text-sm">
      <p className="text-neutral-400">
        Run more than one Rust server from this dashboard. Each one gets its own data folder, game ports, backups, schedule and settings.
        Team accounts and remote access are shared. Bans can be given on all servers at once. Make sure the machine has enough memory: each
        Rust server needs about 8–12 GB.
      </p>
      <ul className="divide-y divide-neutral-800">
        {servers.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <span className="font-medium">{s.name}</span>{' '}
              <Badge tone={s.state === 'online' ? 'ok' : s.state === 'crashed' || s.state === 'unreachable' ? 'bad' : 'neutral'}>{s.state}</Badge>
              {s.id === main?.id && <span className="ml-2 text-xs text-neutral-500">first server</span>}
              {s.home && <p className="truncate text-xs text-neutral-500">{s.home}</p>}
            </div>
            <Button onClick={() => onSwitch(s.id)}>Open</Button>
            {s.id !== 'main' && (
              <Button
                variant="danger"
                disabled={busy}
                onClick={() =>
                  confirm(`Remove "${s.name}" from RustDeck?\n\nIts files stay in ${s.home}. Stop its Rust server first.`) &&
                  void run(() => api.removeServer(s.id)).then(reload)
                }
              >
                Remove
              </Button>
            )}
          </li>
        ))}
      </ul>
      <div className="grid gap-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
        <Field label="New server's name">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Weekly Vanilla" maxLength={64} />
        </Field>
        <Field label="Its data folder" hint="A new, empty folder with 20 GB or more free.">
          <TextInput value={home} onChange={(e) => setHome(e.target.value)} className="font-mono" />
        </Field>
        <Button
          variant="primary"
          disabled={busy || !name.trim() || !home.trim()}
          onClick={() =>
            void run(async () => {
              const { id } = await api.addServer(name.trim(), home.trim());
              setName('');
              setHome('');
              reload();
              onSwitch(id); // open it: its setup wizard downloads Rust into the new folder
            })
          }
        >
          {busy ? 'Adding…' : 'Add server'}
        </Button>
      </div>
      <ErrorBox message={error} />
    </div>
  );
}
