import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { ConvarInfo, Status } from '../types';
import { Badge, Button, Card, ErrorBox, Notice, TextInput, useAction } from '../ui';

const asBool = (v: string | null) => (v === null ? null : /^(true|1)$/i.test(v));

function ConvarRow({ c, onSaved }: { c: ConvarInfo; onSaved: (msg: string) => void }) {
  // The value shown: what's saved, else what the server reports, else the default.
  const current = c.saved ?? c.live ?? c.default;
  const [value, setValue] = useState(current);
  const { busy, error, run } = useAction();
  useEffect(() => setValue(current), [current]);

  const missing = c.available === false;
  const dirty = c.type === 'bool' ? asBool(value) !== asBool(current) : value !== current;
  const liveDiffers = c.live !== null && c.saved !== null && (c.type === 'bool' ? asBool(c.live) !== asBool(c.saved) : c.live !== c.saved);

  const save = (v: string) =>
    run(async () => {
      const r = await api.setConvar(c.name, v);
      onSaved(`${c.label} set to ${v}${r.applied ? '. It applies now' : '. It applies on the next start'}${r.restartNeeded ? ' (needs a restart)' : ''}.`);
    });

  return (
    <li className={`grid gap-3 py-3 sm:grid-cols-[1fr_auto] ${missing ? 'opacity-50' : ''}`}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{c.label}</span>
          <code className="text-xs text-neutral-500">{c.name}</code>
          {c.saved !== null && <Badge tone="info">Saved</Badge>}
          {c.restart && <Badge>Needs restart</Badge>}
          {missing && <Badge tone="warn">Not on this server</Badge>}
          {liveDiffers && <Badge tone="warn">Server now: {c.live}</Badge>}
        </div>
        <p className="mt-0.5 text-sm text-neutral-400">{c.description}</p>
        <p className="text-xs text-neutral-600">Default: {c.default === '' ? '(empty)' : c.default}</p>
        <ErrorBox message={error} />
      </div>
      <div className="flex items-start gap-2">
        {c.type === 'bool' ? (
          <select
            value={asBool(value) ? 'true' : 'false'}
            disabled={busy || missing}
            onChange={(e) => {
              setValue(e.target.value);
              void save(e.target.value);
            }}
            className="rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm"
            aria-label={c.label}
          >
            <option value="true">On</option>
            <option value="false">Off</option>
          </select>
        ) : (
          <>
            <TextInput
              type={c.type === 'text' ? 'text' : 'number'}
              step={c.type === 'float' ? 'any' : 1}
              min={c.min}
              max={c.max}
              value={value}
              disabled={busy || missing}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && dirty && void save(value)}
              className={c.type === 'text' ? 'w-56' : 'w-28'}
              aria-label={c.label}
            />
            {dirty && (
              <Button variant="primary" disabled={busy} onClick={() => void save(value)}>
                Save
              </Button>
            )}
          </>
        )}
        {c.saved !== null && (
          <Button
            disabled={busy}
            title="Remove from server.cfg and go back to the default"
            onClick={() => void run(() => api.resetConvar(c.name)).then((ok) => ok && onSaved(`${c.label} reset to default.`))}
          >
            Reset
          </Button>
        )}
      </div>
    </li>
  );
}

function RawEditor({ onSaved }: { onSaved: (msg: string) => void }) {
  const [raw, setRaw] = useState<{ custom: string; managed: string } | null>(null);
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  const load = useCallback(() => {
    api
      .rawConfig()
      .then((r) => {
        setRaw(r);
        setText(r.custom);
      })
      .catch(() => {});
  }, []);
  useEffect(load, [load]);
  if (!raw) return null;

  return (
    <Card title="server.cfg (advanced)">
      <p className="mb-3 text-sm text-neutral-400">
        Your own lines go here, one setting per line (<code>name value</code>). They're read every time the server starts.
        Lines starting with <code>#</code> are comments.
      </p>
      <details className="mb-3 text-sm">
        <summary className="cursor-pointer text-neutral-500 hover:text-neutral-300">Show the part RustDeck manages (read-only)</summary>
        <pre className="mt-2 overflow-auto rounded-lg bg-black/40 p-3 text-xs text-neutral-500">{raw.managed}</pre>
      </details>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
        rows={12}
        className="w-full rounded-lg border border-neutral-800 bg-black/60 p-3 font-mono text-xs leading-5 outline-none focus:border-neutral-600"
        aria-label="Custom server.cfg lines"
      />
      <div className="mt-3 flex items-center gap-2">
        <Button variant="primary" disabled={busy || text === raw.custom} onClick={() => void run(() => api.saveRawConfig(text)).then((ok) => ok && (load(), onSaved('server.cfg saved. It applies on the next server start.')))}>
          Save server.cfg
        </Button>
        <Button disabled={busy || text === raw.custom} onClick={() => setText(raw.custom)}>
          Undo changes
        </Button>
      </div>
      {error && <pre className="mt-3 whitespace-pre-wrap rounded-lg border border-red-900 bg-red-950/50 p-3 text-sm text-red-200">{error}</pre>}
    </Card>
  );
}

export function ConfigPage({ status }: { status: Status }) {
  const [data, setData] = useState<{ online: boolean; convars: ConvarInfo[] } | null>(null);
  const [filter, setFilter] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(() => {
    api.convars().then(setData).catch(() => {});
  }, []);
  useEffect(load, [load, status.server.state, status.server.rconConnected]);

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const out = new Map<string, ConvarInfo[]>();
    for (const c of data?.convars ?? []) {
      if (q && !`${c.label} ${c.name} ${c.description}`.toLowerCase().includes(q)) continue;
      (out.get(c.category) ?? out.set(c.category, []).get(c.category)!).push(c);
    }
    return [...out];
  }, [data, filter]);

  const saved = (m: string) => {
    setMsg(m);
    load();
  };

  return (
    <div className="space-y-6">
      {data && (
        <Notice tone={data.online ? 'ok' : 'info'}>
          {data.online
            ? 'The server is online: changes apply immediately and are saved for future starts.'
            : 'The server is offline: changes are saved and apply the next time it starts. (Start it to see live values and which settings this Rust version has.)'}
        </Notice>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <TextInput value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search settings… (e.g. decay, team, damage)" className="max-w-md" />
        {msg && <span className="text-sm text-emerald-300">{msg}</span>}
      </div>
      {!data ? (
        <p className="text-neutral-400">Loading settings…</p>
      ) : (
        groups.map(([category, list]) => (
          <Card key={category} title={category}>
            <ul className="divide-y divide-neutral-800">
              {list.map((c) => (
                <ConvarRow key={c.name} c={c} onSaved={saved} />
              ))}
            </ul>
          </Card>
        ))
      )}
      {data && groups.length === 0 && <p className="text-sm text-neutral-500">Nothing matches. Try the raw editor below for other settings.</p>}
      <RawEditor onSaved={saved} />
    </div>
  );
}
