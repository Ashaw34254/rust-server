import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { OpRecord, Status, Task, TaskAction, TaskWhen } from '../types';
import { Badge, Button, Card, ErrorBox, Field, Modal, Notice, TextInput, inputClass, useAction } from '../ui';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WARN_OPTIONS = [0, 1, 5, 10, 15, 30, 60];

function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

const fmtWhen = (ts: number) =>
  new Date(ts).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const mmss = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function describeWhen(w: TaskWhen): string {
  if (w.kind === 'forcewipe') return 'First Thursday of each month (when Facepunch releases the update)';
  if (w.kind === 'interval') return `Every ${w.hours} hour${w.hours === 1 ? '' : 's'}`;
  const days = w.days.length === 0 || w.days.length === 7 ? 'Every day' : [...w.days].sort().map((d) => DAYS[d]).join(', ');
  return `${days} at ${w.time}`;
}

function describeAction(a: TaskAction): string {
  const warn = 'warnMinutes' in a && a.warnMinutes > 0 ? ` (${a.warnMinutes} min warning)` : '';
  switch (a.type) {
    case 'restart':
      return `Restart${warn}`;
    case 'backup':
      return 'Backup';
    case 'update':
      return `Update if a new Rust build is out${warn}`;
    case 'wipe':
      return `${a.blueprints ? 'Full wipe (map + blueprints)' : 'Map wipe'}${a.update ? ', update Rust' : ''}${a.newSeed ? ', new map seed' : ''}${warn}`;
    case 'say':
      return `Chat message: "${a.message}"`;
    case 'command':
      return `Console command: ${a.command}`;
  }
}

/** Shown on every page while a restart/wipe/update/backup is running or counting down. */
export function OpBanner({ status }: { status: Status }) {
  const now = useNow();
  const cancel = useAction();
  const [dismissedAt, setDismissedAt] = useState(0);
  const op = status.op;
  const last = status.lastOp;

  if (op) {
    return (
      <div className="border-b border-amber-900/60 bg-amber-950/40">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-6 py-2 text-sm text-amber-100">
          <span className="font-semibold">{op.label}</span>
          <span className="text-amber-200/80">{op.phase}</span>
          {op.actionAt && <span className="font-mono tabular-nums">in {mmss(op.actionAt - now)}</span>}
          {op.cancellable && (
            <Button className="ml-auto" disabled={cancel.busy} onClick={() => void cancel.run(api.cancelOp)}>
              Cancel
            </Button>
          )}
          {cancel.error && <span className="text-red-300">{cancel.error}</span>}
        </div>
      </div>
    );
  }
  if (last && now - last.at < 5 * 60_000 && last.at > dismissedAt) {
    return (
      <div className={`border-b ${last.ok ? 'border-emerald-900/60 bg-emerald-950/30' : 'border-red-900/60 bg-red-950/40'}`}>
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-6 py-2 text-sm">
          <span aria-hidden>{last.ok ? '✓' : '■'}</span>
          <span className="font-semibold">{last.label}</span>
          <span className="text-neutral-300">{last.message}</span>
          <button className="ml-auto text-neutral-500 hover:text-white" onClick={() => setDismissedAt(Date.now())} aria-label="Dismiss">
            ✕
          </button>
        </div>
      </div>
    );
  }
  return null;
}

function WarnSelect({ value, onChange, label = 'Warn players first' }: { value: number; onChange: (v: number) => void; label?: string }) {
  return (
    <label className="flex items-center gap-2 text-sm text-neutral-400">
      {label}
      <select value={value} onChange={(e) => onChange(Number(e.target.value))} className="rounded-lg border border-neutral-800 bg-neutral-950 px-2 py-1.5 text-sm text-neutral-100">
        {WARN_OPTIONS.map((m) => (
          <option key={m} value={m}>
            {m === 0 ? 'no warning' : `${m} min`}
          </option>
        ))}
      </select>
    </label>
  );
}

function WipeDialog({ onClose, serverRunning }: { onClose: () => void; serverRunning: boolean }) {
  const [blueprints, setBlueprints] = useState(false);
  const [newSeed, setNewSeed] = useState(true);
  const [update, setUpdate] = useState(false);
  const [warn, setWarn] = useState(serverRunning ? 10 : 0);
  const [confirmText, setConfirmText] = useState('');
  const { busy, error, run } = useAction();

  return (
    <Modal title="Wipe the server" onClose={onClose}>
      <div className="space-y-4 text-sm">
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            { bp: false, title: 'Map wipe', text: 'New map. Everyone keeps the blueprints they learned.' },
            { bp: true, title: 'Full wipe', text: 'New map and all blueprints reset. A completely fresh start.' },
          ].map((o) => (
            <label key={o.title} className={`cursor-pointer rounded-xl border p-4 ${blueprints === o.bp ? 'border-rust-500 bg-rust-500/10' : 'border-neutral-800 hover:border-neutral-600'}`}>
              <input type="radio" className="sr-only" checked={blueprints === o.bp} onChange={() => setBlueprints(o.bp)} />
              <div className="font-medium">{o.title}</div>
              <div className="mt-1 text-neutral-400">{o.text}</div>
            </label>
          ))}
        </div>
        <label className="flex items-center gap-3">
          <input type="checkbox" checked={newSeed} onChange={(e) => setNewSeed(e.target.checked)} />
          Use a new random map seed (otherwise the same map comes back, freshly reset)
        </label>
        <label className="flex items-center gap-3">
          <input type="checkbox" checked={update} onChange={(e) => setUpdate(e.target.checked)} />
          Also update Rust (and reinstall Oxide/Carbon) first
        </label>
        {serverRunning && <WarnSelect value={warn} onChange={setWarn} />}
        <Notice tone="info">A backup is made automatically before anything is deleted, so you can undo this from the Backups tab.</Notice>
        <Field label='Type "wipe" to confirm'>
          <TextInput value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoFocus />
        </Field>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            disabled={busy || confirmText.trim().toLowerCase() !== 'wipe'}
            onClick={() => void run(() => api.wipeOp({ blueprints, newSeed, update, warnMinutes: warn })).then((ok) => ok && onClose())}
          >
            {blueprints ? 'Full wipe' : 'Map wipe'}
          </Button>
        </div>
        <ErrorBox message={error} />
      </div>
    </Modal>
  );
}

function QuickActions({ status }: { status: Status }) {
  const [warn, setWarn] = useState(5);
  const [message, setMessage] = useState('');
  const [wiping, setWiping] = useState(false);
  const { busy, error, run } = useAction();
  const online = status.server.state === 'online';
  const running = status.server.state !== 'stopped' && status.server.state !== 'crashed';
  const blocked = !!status.op || !!status.job;

  return (
    <Card title="Do it now">
      <div className="flex flex-wrap items-center gap-3">
        <WarnSelect value={warn} onChange={setWarn} />
        <Button disabled={busy || blocked || !online} onClick={() => void run(() => api.restartOp(warn))}>
          Restart
        </Button>
        <Button disabled={busy || blocked || !status.installed} onClick={() => void run(() => api.updateOp(warn))}>
          Update if available
        </Button>
        <Button variant="danger" disabled={busy || blocked || !status.installed} onClick={() => setWiping(true)}>
          Wipe…
        </Button>
      </div>
      <form
        className="mt-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => api.announce(message)).then((ok) => ok && setMessage(''));
        }}
      >
        <TextInput value={message} onChange={(e) => setMessage(e.target.value)} maxLength={300} placeholder={online ? 'Send a chat message to everyone…' : 'The server is offline'} disabled={!online} />
        <Button type="submit" disabled={busy || !online || !message.trim()}>
          Announce
        </Button>
      </form>
      <ErrorBox message={error} />
      {wiping && <WipeDialog onClose={() => setWiping(false)} serverRunning={running} />}
    </Card>
  );
}

function ForceWipeCard({ task, reload }: { task: Task | undefined; reload: () => void }) {
  const { busy, error, run } = useAction();
  if (!task || task.action.type !== 'wipe') return null;
  const a = task.action;
  const save = (patch: Partial<Task>) => run(() => api.updateTask(task.id, patch)).then(reload);

  return (
    <Card
      title="Force wipe day"
      actions={
        <Button variant={task.enabled ? 'secondary' : 'primary'} disabled={busy} onClick={() => void save({ enabled: !task.enabled })}>
          {task.enabled ? 'Turn off' : 'Turn on'}
        </Button>
      }
    >
      <p className="text-sm text-neutral-300">
        Facepunch forces every server to wipe on the <b>first Thursday of each month</b>, when they release the monthly
        update (around 2 PM US Eastern). With this on, RustDeck watches for the update and then: warns players → stops →
        backs up → updates Rust{task.action.type === 'wipe' ? ' and your plugin framework' : ''} → wipes → starts again.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
        <span>
          Status: {task.enabled ? <Badge tone="ok">On</Badge> : <Badge>Off</Badge>}
          {task.enabled && task.nextRun && <span className="ml-2 text-neutral-400">next: {fmtWhen(task.nextRun)} (starts watching)</span>}
        </span>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={a.blueprints} disabled={busy} onChange={(e) => void save({ action: { ...a, blueprints: e.target.checked } })} />
          Also wipe blueprints
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={a.newSeed} disabled={busy} onChange={(e) => void save({ action: { ...a, newSeed: e.target.checked } })} />
          New map seed
        </label>
        <WarnSelect value={a.warnMinutes} onChange={(v) => void save({ action: { ...a, warnMinutes: v } })} label="Warning" />
      </div>
      {task.lastResult && (
        <p className={`mt-3 text-sm ${task.lastResult.ok ? 'text-neutral-400' : 'text-red-300'}`}>
          Last time ({new Date(task.lastResult.at).toLocaleDateString()}): {task.lastResult.message}
        </p>
      )}
      <ErrorBox message={error} />
    </Card>
  );
}

const blankTask = (): Omit<Task, 'id' | 'createdAt' | 'lastRun' | 'lastResult' | 'nextRun'> => ({
  name: 'Daily restart',
  enabled: true,
  when: { kind: 'daily', time: '05:00', days: [] },
  action: { type: 'restart', warnMinutes: 10 },
});

function TaskEditor({ task, onClose, onSaved }: { task: Task | null; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState(() => (task ? { name: task.name, enabled: task.enabled, when: task.when, action: task.action } : blankTask()));
  const { busy, error, run } = useAction();
  const w = draft.when;
  const a = draft.action;

  const setAction = (type: TaskAction['type']) => {
    const next: Record<TaskAction['type'], TaskAction> = {
      restart: { type: 'restart', warnMinutes: 10 },
      backup: { type: 'backup' },
      update: { type: 'update', warnMinutes: 10 },
      wipe: { type: 'wipe', blueprints: false, newSeed: true, warnMinutes: 15, update: false },
      say: { type: 'say', message: '' },
      command: { type: 'command', command: '' },
    };
    setDraft({ ...draft, action: next[type] });
  };

  const save = () => run(() => (task ? api.updateTask(task.id, draft) : api.createTask(draft))).then((ok) => ok && (onSaved(), onClose()));

  return (
    <Modal title={task ? 'Edit task' : 'New scheduled task'} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <Field label="Name">
          <TextInput value={draft.name} maxLength={60} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </Field>

        <Field label="What to do">
          <select value={a.type} onChange={(e) => setAction(e.target.value as TaskAction['type'])} className={inputClass} disabled={w.kind === 'forcewipe'}>
            <option value="restart">Restart the server</option>
            <option value="backup">Make a backup</option>
            <option value="update">Update Rust if a new build is out</option>
            <option value="wipe">Wipe</option>
            <option value="say">Send a chat message</option>
            <option value="command">Run a console command</option>
          </select>
        </Field>
        {'warnMinutes' in a && <WarnSelect value={a.warnMinutes} onChange={(v) => setDraft({ ...draft, action: { ...a, warnMinutes: v } as TaskAction })} />}
        {a.type === 'wipe' && (
          <div className="flex flex-wrap gap-4">
            {(['blueprints', 'newSeed', 'update'] as const).map((k) => (
              <label key={k} className="flex items-center gap-2">
                <input type="checkbox" checked={a[k]} onChange={(e) => setDraft({ ...draft, action: { ...a, [k]: e.target.checked } })} />
                {k === 'blueprints' ? 'Wipe blueprints too' : k === 'newSeed' ? 'New map seed' : 'Update Rust first'}
              </label>
            ))}
          </div>
        )}
        {a.type === 'say' && (
          <Field label="Message">
            <TextInput value={a.message} maxLength={300} onChange={(e) => setDraft({ ...draft, action: { ...a, message: e.target.value } })} placeholder="Join our Discord: …" />
          </Field>
        )}
        {a.type === 'command' && (
          <Field label="Command">
            <TextInput value={a.command} maxLength={500} onChange={(e) => setDraft({ ...draft, action: { ...a, command: e.target.value } })} placeholder="e.g. env.time 9" className="font-mono" />
          </Field>
        )}

        {w.kind !== 'forcewipe' && (
          <Field label="When">
            <div className="space-y-3">
              <div className="flex gap-2">
                <select
                  value={w.kind}
                  onChange={(e) => setDraft({ ...draft, when: e.target.value === 'daily' ? { kind: 'daily', time: '05:00', days: [] } : { kind: 'interval', hours: 6 } })}
                  className={inputClass}
                >
                  <option value="daily">At a time of day</option>
                  <option value="interval">Every few hours</option>
                </select>
                {w.kind === 'daily' ? (
                  <TextInput type="time" value={w.time} onChange={(e) => setDraft({ ...draft, when: { ...w, time: e.target.value } })} className="w-36" />
                ) : (
                  <label className="flex items-center gap-2 whitespace-nowrap">
                    every
                    <TextInput type="number" min={0.25} step={0.25} value={w.hours} onChange={(e) => setDraft({ ...draft, when: { ...w, hours: Number(e.target.value) } })} className="w-24" />
                    hours
                  </label>
                )}
              </div>
              {w.kind === 'daily' && (
                <div className="flex flex-wrap gap-1.5">
                  {DAYS.map((d, i) => {
                    const on = w.days.length === 0 || w.days.includes(i);
                    return (
                      <button
                        key={d}
                        type="button"
                        onClick={() => {
                          const current = w.days.length === 0 ? [0, 1, 2, 3, 4, 5, 6] : w.days;
                          const next = on ? current.filter((x) => x !== i) : [...current, i];
                          setDraft({ ...draft, when: { ...w, days: next.length === 7 ? [] : next } });
                        }}
                        className={`rounded-lg px-3 py-1 ${on ? 'bg-rust-500 text-white' : 'bg-neutral-800 text-neutral-400'}`}
                        aria-pressed={on}
                      >
                        {d}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </Field>
        )}

        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || !draft.name.trim()} onClick={() => void save()}>
            Save
          </Button>
        </div>
        <ErrorBox message={error} />
      </div>
    </Modal>
  );
}

/** Every restart, wipe, update, backup and restore, kept in the history database. */
function OpsHistoryCard({ refreshKey }: { refreshKey: number }) {
  const [ops, setOps] = useState<OpRecord[] | null>(null);
  useEffect(() => {
    api.opsHistory().then(setOps).catch(() => setOps([]));
  }, [refreshKey]);
  return (
    <Card title="History">
      {!ops ? (
        <p className="text-sm text-neutral-500">Loading…</p>
      ) : ops.length === 0 ? (
        <p className="text-sm text-neutral-500">Nothing has run yet.</p>
      ) : (
        <ul className="max-h-80 divide-y divide-neutral-800 overflow-auto text-sm">
          {ops.map((o, i) => (
            <li key={i} className="flex gap-3 py-2">
              <span className={o.ok ? 'text-emerald-400' : 'text-red-400'} aria-label={o.ok ? 'succeeded' : 'failed'}>
                {o.ok ? '✓' : '■'}
              </span>
              <span className="w-36 shrink-0 text-neutral-500">{fmtWhen(o.ts)}</span>
              <span className="min-w-0">
                <span className="font-medium">{o.label}</span> <span className="text-neutral-400">{o.message}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function SchedulePage({ status }: { status: Status }) {
  const [data, setData] = useState<{ tasks: Task[]; timeZone: string; utcOffsetMinutes: number } | null>(null);
  const [editing, setEditing] = useState<Task | null | 'new'>(null);
  const { busy, error, run } = useAction();

  const reload = useCallback(() => {
    api.schedule().then(setData).catch(() => {});
  }, []);
  useEffect(reload, [reload, status.op?.label, status.lastOp?.at]);

  if (!data) return <p className="text-neutral-400">Loading…</p>;
  const forceWipe = data.tasks.find((t) => t.when.kind === 'forcewipe');
  const others = data.tasks.filter((t) => t !== forceWipe);
  const offset = data.utcOffsetMinutes;
  const tzLabel = `${data.timeZone} (UTC${offset >= 0 ? '+' : '-'}${Math.floor(Math.abs(offset) / 60)}${Math.abs(offset) % 60 ? `:${String(Math.abs(offset) % 60).padStart(2, '0')}` : ''})`;

  return (
    <div className="space-y-6">
      <QuickActions status={status} />
      <ForceWipeCard task={forceWipe} reload={reload} />

      <Card
        title="Scheduled tasks"
        actions={
          <Button variant="primary" onClick={() => setEditing('new')}>
            Add task
          </Button>
        }
      >
        <p className="mb-3 text-xs text-neutral-500">Times use the server's time zone: {tzLabel}.</p>
        {others.length === 0 ? (
          <p className="text-sm text-neutral-500">No tasks yet.</p>
        ) : (
          <ul className="divide-y divide-neutral-800">
            {others.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 py-3">
                <label className="flex items-center" title={t.enabled ? 'On' : 'Off'}>
                  <input
                    type="checkbox"
                    checked={t.enabled}
                    disabled={busy}
                    onChange={(e) => void run(() => api.updateTask(t.id, { enabled: e.target.checked })).then(reload)}
                    aria-label={`${t.name} enabled`}
                  />
                </label>
                <div className="min-w-0 flex-1">
                  <div className={`font-medium ${t.enabled ? '' : 'text-neutral-500'}`}>{t.name}</div>
                  <div className="text-sm text-neutral-400">
                    {describeAction(t.action)} · {describeWhen(t.when)}
                  </div>
                  <div className="text-xs text-neutral-500">
                    {t.enabled && t.nextRun ? `Next: ${fmtWhen(t.nextRun)}` : 'Off'}
                    {t.lastResult && (
                      <span className={t.lastResult.ok ? '' : 'text-red-300'}>
                        {' '}
                        · Last: {fmtWhen(t.lastResult.at)}, {t.lastResult.message}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex gap-1.5">
                  <Button disabled={busy || !!status.op || !!status.job} onClick={() => void run(() => api.runTask(t.id)).then(reload)}>
                    Run now
                  </Button>
                  <Button onClick={() => setEditing(t)}>Edit</Button>
                  <Button variant="danger" disabled={busy} onClick={() => confirm(`Delete "${t.name}"?`) && void run(() => api.deleteTask(t.id)).then(reload)}>
                    Delete
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <ErrorBox message={error} />
      </Card>

      <OpsHistoryCard refreshKey={status.lastOp?.at ?? 0} />

      {editing && <TaskEditor task={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={reload} />}
    </div>
  );
}
