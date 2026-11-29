import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { Framework, ModsStatus, PluginInfo, Status, UmodPlugin } from '../types';
import { Badge, Button, Card, ErrorBox, Modal, Notice, ProgressBar, TextInput, useAction } from '../ui';

const FRAMEWORKS: { id: Framework; title: string; text: string }[] = [
  { id: 'vanilla', title: 'Vanilla', text: 'No plugins. Plain Rust.' },
  { id: 'oxide', title: 'Oxide (uMod)', text: 'The classic plugin system, with the biggest library.' },
  { id: 'carbon', title: 'Carbon', text: 'Faster, newer, runs most Oxide plugins.' },
];
const fwName = (f: string) => FRAMEWORKS.find((x) => x.id === f)?.title ?? f;

function FrameworkCard({ status, mods, reload }: { status: Status; mods: ModsStatus | null; reload: () => void }) {
  const { busy, error, run } = useAction();
  const running = status.server.state !== 'stopped' && status.server.state !== 'crashed';
  const job = status.job?.kind === 'mods' ? status.job : null;

  const choose = (fw: Framework) => run(() => api.saveSettings({ modFramework: fw })).then(reload);

  return (
    <Card title="Plugin framework">
      <div className="grid gap-3 md:grid-cols-3">
        {FRAMEWORKS.map((f) => (
          <button
            key={f.id}
            type="button"
            disabled={busy || !!status.job}
            onClick={() => f.id !== status.mods.desired && void choose(f.id)}
            className={`rounded-xl border p-4 text-left disabled:cursor-not-allowed ${
              status.mods.desired === f.id ? 'border-rust-500 bg-rust-500/10' : 'border-neutral-800 hover:border-neutral-600'
            }`}
            aria-pressed={status.mods.desired === f.id}
          >
            <div className="font-medium">{f.title}</div>
            <div className="mt-1 text-sm text-neutral-400">{f.text}</div>
          </button>
        ))}
      </div>

      <div className="mt-4 space-y-3 text-sm">
        {job ? (
          <div className="space-y-2">
            <div className="flex justify-between">
              <span>{job.phase}</span>
              <span className="text-neutral-400">{job.progress !== null ? `${job.progress}%` : ''}</span>
            </div>
            <ProgressBar value={job.progress} />
          </div>
        ) : !status.installed ? (
          <Notice tone="info">Your choice is saved. It's installed automatically after the Rust server download.</Notice>
        ) : mods && !mods.inSync ? (
          <Notice tone="warn">
            The server has {mods.active === 'mixed' ? 'both Oxide and Carbon' : fwName(mods.active)} installed but you picked{' '}
            {fwName(mods.desired)}.{' '}
            {running ? 'It switches over the next time the server starts (use Restart).' : 'Click below to switch now.'}
            {!running && (
              <div className="mt-2">
                <Button variant="primary" disabled={busy} onClick={() => void run(() => api.applyMods(false))}>
                  Install {fwName(mods.desired)} now
                </Button>
              </div>
            )}
            {mods.active === 'oxide' && mods.desired !== 'oxide' && (
              <p className="mt-2 text-xs opacity-80">Removing Oxide re-checks the game files with Steam. That can take a few minutes.</p>
            )}
          </Notice>
        ) : mods && mods.active !== 'vanilla' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone="ok">✓ {fwName(mods.active)} installed</Badge>
            <span className="text-neutral-400">
              Version {mods.installedVersion ?? 'unknown'}
              {mods.latestVersion && ` · latest ${mods.latestVersion}`}
            </span>
            {mods.updateAvailable && (
              <Button
                variant="primary"
                disabled={busy || running}
                title={running ? 'Stop the server first' : undefined}
                onClick={() => void run(() => api.applyMods(true))}
              >
                Update {fwName(mods.active)}
              </Button>
            )}
          </div>
        ) : (
          <p className="text-neutral-400">Running vanilla Rust.</p>
        )}
        <p className="text-xs text-neutral-500">
          Rust updates remove plugin frameworks. RustDeck puts yours back automatically after every update.
        </p>
      </div>
      <ErrorBox message={error ?? (status.job ? null : status.jobError)} />
    </Card>
  );
}

function ConfigEditor({ name, onClose }: { name: string; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const load = useAction();
  const save = useAction();

  useEffect(() => {
    void load.run(async () => setText((await api.pluginConfig(name)).text));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);

  const onChange = (v: string) => {
    setText(v);
    try {
      JSON.parse(v);
      setJsonError(null);
    } catch (e) {
      setJsonError((e as Error).message);
    }
  };

  return (
    <Modal title={`${name} config`} onClose={onClose}>
      {text === null ? (
        <>
          <p className="text-sm text-neutral-500">{load.busy ? 'Loading…' : ''}</p>
          <ErrorBox message={load.error} />
        </>
      ) : (
        <>
          <textarea
            value={text}
            onChange={(e) => onChange(e.target.value)}
            spellCheck={false}
            className="h-[50vh] w-full resize-y rounded-lg border border-neutral-800 bg-black/60 p-3 font-mono text-xs leading-5 outline-none focus:border-neutral-600"
            aria-label={`${name} config JSON`}
          />
          {jsonError && <p className="mt-2 text-sm text-red-300">▲ Not valid JSON: {jsonError}</p>}
          <div className="mt-4 flex items-center gap-2">
            <span className="text-xs text-neutral-500">Saving reloads the plugin if the server is online.</span>
            <div className="ml-auto flex gap-2">
              <Button onClick={onClose}>Cancel</Button>
              <Button
                variant="primary"
                disabled={save.busy || !!jsonError}
                onClick={() => void save.run(() => api.savePluginConfig(name, text)).then((ok) => ok && onClose())}
              >
                {save.busy ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </div>
          <ErrorBox message={save.error} />
        </>
      )}
    </Modal>
  );
}

function InstalledCard({
  plugins,
  online,
  reload,
}: {
  plugins: PluginInfo[];
  online: boolean;
  reload: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [updates, setUpdates] = useState<Record<string, { latest: string; url: string } | null> | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const { busy, error, run } = useAction();

  const upload = async (files: FileList | File[]) => {
    const list = [...files].filter((f) => f.name.endsWith('.cs'));
    if (!list.length) return setMessage('Only .cs plugin files can be uploaded.');
    await run(async () => {
      for (const f of list) await api.uploadPlugin(f.name.slice(0, -3), await f.text());
      setMessage(`Uploaded ${list.map((f) => f.name).join(', ')}.`);
    });
    reload();
  };

  const act = (fn: () => Promise<unknown>, msg?: string) =>
    run(async () => {
      await fn();
      if (msg) setMessage(msg);
    }).then(reload);

  const isNewer = (p: PluginInfo) => {
    const u = updates?.[p.name];
    return Boolean(u && p.version && u.latest !== p.version);
  };

  return (
    <Card
      title={`Installed plugins (${plugins.length})`}
      actions={
        <div className="flex gap-2">
          <Button
            disabled={busy || plugins.length === 0}
            onClick={() => void run(async () => setUpdates(await api.pluginUpdates()))}
          >
            Check for updates
          </Button>
          <Button variant="primary" onClick={() => fileInput.current?.click()}>
            Upload .cs
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept=".cs"
            multiple
            hidden
            onChange={(e) => e.target.files && void upload(e.target.files).finally(() => (e.target.value = ''))}
          />
        </div>
      }
    >
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void upload(e.dataTransfer.files);
        }}
        className={`rounded-xl ${dragging ? 'outline-2 outline-dashed outline-rust-500' : ''}`}
      >
        {plugins.length === 0 ? (
          <p className="rounded-xl border border-dashed border-neutral-700 p-8 text-center text-sm text-neutral-500">
            No plugins yet. Drop .cs files here, or find some on uMod below.
          </p>
        ) : (
          <ul className="divide-y divide-neutral-800">
            {plugins.map((p) => (
              <li key={p.name} className="flex flex-wrap items-start gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{p.title}</span>
                    {p.version && <span className="text-xs text-neutral-500">v{p.version}</span>}
                    {p.author && <span className="text-xs text-neutral-500">by {p.author}</span>}
                    {!p.enabled && <Badge>Disabled</Badge>}
                    {p.lastError && <Badge tone="bad">▲ Error</Badge>}
                    {isNewer(p) && <Badge tone="info">Update: v{updates![p.name]!.latest}</Badge>}
                    {updates && updates[p.name] === null && <Badge>Not on uMod</Badge>}
                  </div>
                  {p.description && <p className="mt-0.5 text-sm text-neutral-400">{p.description}</p>}
                  {p.lastError && <p className="mt-1 break-all font-mono text-xs text-red-300">{p.lastError}</p>}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {isNewer(p) && (
                    <Button variant="primary" disabled={busy} onClick={() => void act(() => api.installUmod(p.name), `${p.name} updated.`)}>
                      Update
                    </Button>
                  )}
                  {p.hasConfig && <Button onClick={() => setEditing(p.name)}>Config</Button>}
                  {p.enabled && online && (
                    <Button disabled={busy} onClick={() => void act(() => api.reloadPlugin(p.name), `${p.name} reloaded.`)}>
                      Reload
                    </Button>
                  )}
                  <Button disabled={busy} onClick={() => void act(() => api.setPluginEnabled(p.name, !p.enabled))}>
                    {p.enabled ? 'Disable' : 'Enable'}
                  </Button>
                  <Button
                    variant="danger"
                    disabled={busy}
                    onClick={() => confirm(`Delete ${p.name}.cs? Its config file is kept.`) && void act(() => api.deletePlugin(p.name))}
                  >
                    Delete
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {message && <p className="mt-3 text-sm text-emerald-300">{message}</p>}
      <ErrorBox message={error} />
      {editing && (
        <ConfigEditor
          name={editing}
          onClose={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </Card>
  );
}

function UmodCard({ installed, reload }: { installed: Set<string>; reload: () => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<UmodPlugin[] | null>(null);
  const [page, setPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const search = useAction();
  const install = useAction();
  const [installing, setInstalling] = useState<string | null>(null);

  const doSearch = useCallback(
    (q: string, p: number) =>
      void search.run(async () => {
        const r = await api.searchUmod(q, p);
        setResults(r.results);
        setLastPage(r.lastPage);
        setPage(p);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => doSearch('', 1), [doSearch]);

  return (
    <Card title="Get plugins from uMod">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          doSearch(query, 1);
        }}
      >
        <TextInput value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search, e.g. kits, teleport, clans, admin…" />
        <Button type="submit" variant="primary" disabled={search.busy}>
          Search
        </Button>
      </form>
      <p className="mt-2 text-xs text-neutral-500">
        Plugins are downloaded straight from umod.org and checked against uMod's checksum. Only install plugins you trust.
        They run with full access to your server.
      </p>
      <ErrorBox message={search.error ?? install.error} />
      {results && (
        <>
          <ul className="mt-4 divide-y divide-neutral-800">
            {results.length === 0 && <li className="py-3 text-sm text-neutral-500">No free plugins found.</li>}
            {results.map((r) => (
              <li key={r.name} className="flex items-start gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <a href={r.url} target="_blank" rel="noreferrer" className="font-medium hover:underline">
                      {r.title}
                    </a>
                    <span className="text-xs text-neutral-500">
                      v{r.version} by {r.author} · {r.downloads.toLocaleString()} downloads
                    </span>
                  </div>
                  <p className="mt-0.5 text-sm text-neutral-400">{r.description}</p>
                </div>
                {installed.has(r.name) ? (
                  <Badge tone="ok">Installed</Badge>
                ) : (
                  <Button
                    disabled={install.busy}
                    onClick={() => {
                      setInstalling(r.name);
                      void install.run(() => api.installUmod(r.name)).then(() => {
                        setInstalling(null);
                        reload();
                      });
                    }}
                  >
                    {installing === r.name ? 'Installing…' : 'Install'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {lastPage > 1 && (
            <div className="mt-3 flex items-center justify-center gap-3 text-sm">
              <Button disabled={page <= 1 || search.busy} onClick={() => doSearch(query, page - 1)}>
                Previous
              </Button>
              <span className="text-neutral-500">
                Page {page} of {lastPage}
              </span>
              <Button disabled={page >= lastPage || search.busy} onClick={() => doSearch(query, page + 1)}>
                Next
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

export function PluginsPage({ status }: { status: Status }) {
  const [mods, setMods] = useState<ModsStatus | null>(null);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);

  const reload = useCallback(() => {
    api.mods().then(setMods).catch(() => {});
    api.plugins().then((r) => setPlugins(r.plugins)).catch(() => setPlugins([]));
  }, []);
  // Refresh when the framework choice or job state changes.
  useEffect(reload, [reload, status.mods.desired, status.mods.active, status.job?.kind]);

  return (
    <div className="space-y-6">
      <FrameworkCard status={status} mods={mods} reload={reload} />
      {status.mods.desired !== 'vanilla' && (
        <>
          <InstalledCard plugins={plugins} online={status.server.state === 'online'} reload={reload} />
          <UmodCard installed={new Set(plugins.map((p) => p.name))} reload={reload} />
        </>
      )}
    </div>
  );
}
