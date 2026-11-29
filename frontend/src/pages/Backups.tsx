import { useCallback, useEffect, useRef, useState } from 'react';
import { api, serverQuery } from '../api';
import type { BackupInfo, OffsiteConfig, OffsiteState, RemoteBackup, Status, UserRole } from '../types';
import { Badge, Button, Card, ErrorBox, Field, Notice, TextInput, useAction } from '../ui';

const REASON_LABEL: Record<BackupInfo['reason'], string> = {
  manual: 'Manual',
  scheduled: 'Scheduled',
  'pre-wipe': 'Before wipe',
  'pre-update': 'Before update',
  'pre-restore': 'Before restore',
};

const mb = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`);

function OffsiteBadge({ name, state }: { name: string; state: OffsiteState | null }) {
  if (!state?.configured) return null;
  const c = state.current;
  if (c?.name === name) {
    const pct = c.size ? Math.floor((c.done / c.size) * 100) : 0;
    return <Badge tone="info">{c.kind === 'upload' ? `Uploading ${pct}%` : `Downloading ${pct}%`}</Badge>;
  }
  if (state.queued.includes(name)) return <Badge tone="info">Waiting to upload</Badge>;
  const r = state.records[name];
  if (r?.uploadedAt) return <Badge tone="ok">☁ Off-site</Badge>;
  if (r?.error) return <span title={r.error}><Badge tone="bad">Off-site upload failed</Badge></span>;
  return null;
}

export function BackupsPage({ status, role }: { status: Status; role: UserRole }) {
  const [data, setData] = useState<{ backups: BackupInfo[]; keep: number; folder: string; freeBytes: number | null } | null>(null);
  const [off, setOff] = useState<OffsiteState | null>(null);
  const reloadOff = useCallback(() => {
    api.offsite().then(setOff).catch(() => {});
  }, []);
  useEffect(reloadOff, [reloadOff, status.lastOp?.at]);
  // While something is uploading or downloading, refresh every few seconds.
  const transferring = !!off?.current || !!off?.queued.length;
  useEffect(() => {
    if (!transferring) return;
    const t = window.setInterval(reloadOff, 3000);
    return () => window.clearInterval(t);
  }, [transferring, reloadOff]);
  const wasTransferring = useRef(false);
  const reloadRef = useRef<() => void>(() => {});
  useEffect(() => {
    // A download just finished: it is now in the local list.
    if (wasTransferring.current && !transferring) reloadRef.current();
    wasTransferring.current = transferring;
  }, [transferring]);
  const [keep, setKeep] = useState(14);
  const { busy, error, run } = useAction();

  const reload = useCallback(() => {
    api
      .backups()
      .then((d) => {
        setData(d);
        setKeep(d.keep);
      })
      .catch(() => {});
  }, []);
  reloadRef.current = reload;
  // Reload when a backup job or operation finishes.
  useEffect(reload, [reload, status.job?.kind, status.op?.label, status.lastOp?.at]);

  const running = status.server.state !== 'stopped' && status.server.state !== 'crashed';
  const busyElsewhere = !!status.op || !!status.job;

  if (!data) return <p className="text-neutral-400">Loading…</p>;
  const total = data.backups.reduce((s, b) => s + b.size, 0);

  return (
    <div className="space-y-6">
      <Card
        title={`Backups (${data.backups.length})`}
        actions={
          <Button variant="primary" disabled={busy || busyElsewhere || !status.installed} onClick={() => void run(api.createBackup)}>
            {status.job?.kind === 'backup' ? status.job.phase + '…' : 'Back up now'}
          </Button>
        }
      >
        <p className="mb-4 text-sm text-neutral-400">
          Each backup has the map, player data, and plugin configs and data, as a normal .zip file. RustDeck also makes one
          automatically before every wipe, update and restore. Using {mb(total)}
          {data.freeBytes !== null && `, ${mb(data.freeBytes)} free`}.
        </p>
        {data.backups.length === 0 ? (
          <Notice tone="info">No backups yet. The nightly backup task makes one every night, or click "Back up now".</Notice>
        ) : (
          <ul className="divide-y divide-neutral-800">
            {data.backups.map((b) => (
              <li key={b.name} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <span className="mr-2">{new Date(b.createdAt).toLocaleString()}</span>
                  <Badge tone={b.reason === 'manual' ? 'info' : 'neutral'}>{REASON_LABEL[b.reason]}</Badge>
                  <span className="mx-2 text-neutral-500">{mb(b.size)}</span>
                  <OffsiteBadge name={b.name} state={off} />
                </div>
                <div className="flex gap-1.5">
                  {off?.configured && !off.records[b.name]?.uploadedAt && off.current?.name !== b.name && !off.queued.includes(b.name) && (
                    <Button disabled={busy} onClick={() => void run(() => api.offsiteUpload(b.name)).then(reloadOff)} title="Copy this backup to off-site storage">
                      Upload
                    </Button>
                  )}
                  <a
                    href={`/api/backups/${encodeURIComponent(b.name)}/download${serverQuery()}`}
                    className="rounded-lg bg-neutral-800 px-4 py-2 text-sm font-medium hover:bg-neutral-700"
                    download
                  >
                    Download
                  </a>
                  <Button
                    disabled={busy || busyElsewhere || running}
                    title={running ? 'Stop the server first' : undefined}
                    onClick={() =>
                      confirm(`Restore the backup from ${new Date(b.createdAt).toLocaleString()}?\n\nThe current world is backed up first, so you can undo this.`) &&
                      void run(() => api.restoreBackup(b.name))
                    }
                  >
                    Restore
                  </Button>
                  <Button variant="danger" disabled={busy} onClick={() => confirm('Delete this backup for good?') && void run(() => api.deleteBackup(b.name)).then(reload)}>
                    Delete
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {running && data.backups.length > 0 && <p className="mt-3 text-xs text-neutral-500">Stop the server to restore a backup.</p>}
        <ErrorBox message={error} />
      </Card>

      <Card title="Keep">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-neutral-400">Keep the newest</span>
          <TextInput type="number" min={1} max={200} value={keep} onChange={(e) => setKeep(Number(e.target.value))} className="w-24" />
          <span className="text-neutral-400">automatic backups. Manual backups are never deleted automatically.</span>
          <Button disabled={busy || keep === data.keep} onClick={() => void run(() => api.saveSettings({ backupKeep: keep })).then(reload)}>
            Save
          </Button>
        </div>
        <p className="mt-2 text-xs text-neutral-500">Folder: {data.folder}</p>
      </Card>

      <OffsiteCard role={role} state={off} onChange={reloadOff} />
    </div>
  );
}

const PROVIDERS = [
  { name: 'Cloudflare R2', endpoint: 'https://<account-id>.r2.cloudflarestorage.com', region: 'auto' },
  { name: 'Backblaze B2', endpoint: 'https://s3.<region>.backblazeb2.com', region: 'us-west-004' },
  { name: 'Amazon S3', endpoint: 'https://s3.<region>.amazonaws.com', region: 'us-east-1' },
];

function OffsiteCard({ role, state, onChange }: { role: UserRole; state: OffsiteState | null; onChange: () => void }) {
  const isOwner = role === 'owner';
  const [cfg, setCfg] = useState<OffsiteConfig | null>(null);
  const [secret, setSecret] = useState('');
  const [remote, setRemote] = useState<RemoteBackup[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (isOwner) api.integrations().then((i) => setCfg(i.offsite)).catch(() => {});
  }, [isOwner]);

  const save = (patch: Partial<OffsiteConfig>, done: string) =>
    run(async () => {
      const i = await api.saveIntegrations({ offsite: patch });
      setCfg(i.offsite);
      setSecret('');
      setMsg(done);
      onChange();
    });
  const set = (k: keyof OffsiteConfig) => (e: { target: { value: string } }) => cfg && setCfg({ ...cfg, [k]: e.target.value });

  return (
    <Card
      title="Off-site copies"
      actions={state?.configured ? <Badge tone={state.enabled ? 'ok' : 'neutral'}>{state.enabled ? 'On' : 'Off'}</Badge> : undefined}
    >
      <div className="space-y-4 text-sm">
        <p className="text-neutral-400">
          A backup on the same VPS is lost if the VPS is. RustDeck can copy every new backup to S3-compatible storage (Cloudflare R2,
          Backblaze B2, Amazon S3, Wasabi, MinIO…) and keep the newest ones there. Create a bucket and an access key that can read, write,
          list and delete in it.
        </p>
        {isOwner && cfg && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Endpoint" hint={PROVIDERS.map((p) => `${p.name}: ${p.endpoint}`).join(' · ')}>
                <TextInput value={cfg.endpoint ?? ''} onChange={set('endpoint')} placeholder="https://…" className="font-mono" />
              </Field>
              <Field label="Region" hint="auto for R2. Otherwise the bucket's region, e.g. us-east-1 or eu-central-003.">
                <TextInput value={cfg.region} onChange={set('region')} className="font-mono" />
              </Field>
              <Field label="Bucket">
                <TextInput value={cfg.bucket ?? ''} onChange={set('bucket')} className="font-mono" />
              </Field>
              <Field label="Folder in the bucket" hint="Use a different folder for each server.">
                <TextInput value={cfg.prefix} onChange={set('prefix')} className="font-mono" />
              </Field>
              <Field label="Access key ID">
                <TextInput value={cfg.accessKeyId ?? ''} onChange={set('accessKeyId')} className="font-mono" autoComplete="off" />
              </Field>
              <Field label="Secret access key">
                <TextInput
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder={cfg.secretAccessKey ? `Saved (${cfg.secretAccessKey})` : ''}
                  className="font-mono"
                  autoComplete="off"
                />
              </Field>
              <Field label="Automatic backups to keep off-site" hint="Manual backups are never removed.">
                <TextInput type="number" min={1} max={1000} value={cfg.keep} onChange={(e) => setCfg({ ...cfg, keep: Number(e.target.value) })} />
              </Field>
            </div>
            <label className="flex items-center gap-3">
              <input type="checkbox" checked={cfg.uploadManual} onChange={(e) => setCfg({ ...cfg, uploadManual: e.target.checked })} />
              Also upload manual backups
            </label>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  void save(
                    {
                      endpoint: cfg.endpoint,
                      region: cfg.region,
                      bucket: cfg.bucket,
                      prefix: cfg.prefix,
                      accessKeyId: cfg.accessKeyId,
                      keep: cfg.keep,
                      uploadManual: cfg.uploadManual,
                      ...(secret.trim() ? { secretAccessKey: secret.trim() } : {}),
                    },
                    'Saved.',
                  )
                }
              >
                Save
              </Button>
              {state?.configured && (
                <>
                  <Button disabled={busy} onClick={() => void run(async () => setMsg((await api.offsiteTest()).message))}>
                    Test connection
                  </Button>
                  <Button disabled={busy} onClick={() => void save({ enabled: !cfg.enabled }, cfg.enabled ? 'Off-site copies are off.' : 'New backups will be copied off-site.')}>
                    {cfg.enabled ? 'Turn off' : 'Turn on'}
                  </Button>
                </>
              )}
            </div>
          </>
        )}
        {!isOwner && !state?.configured && <Notice>The server owner can set this up.</Notice>}
        {state?.configured && (
          <div className="space-y-3">
            <Button disabled={busy} onClick={() => void run(async () => setRemote(await api.offsiteRemote()))}>
              {remote ? 'Refresh off-site list' : 'Show what is off-site'}
            </Button>
            {remote &&
              (remote.length === 0 ? (
                <p className="text-neutral-500">Nothing in the bucket folder yet.</p>
              ) : (
                <ul className="divide-y divide-neutral-800">
                  {remote.map((r) => (
                    <li key={r.name} className="flex flex-wrap items-center gap-3 py-2">
                      <span className="min-w-0 flex-1 font-mono text-xs">{r.name}</span>
                      <span className="text-neutral-500">{mb(r.size)}</span>
                      {r.local ? (
                        <Badge>Also on this machine</Badge>
                      ) : (
                        <Button
                          disabled={busy || !!state.current}
                          onClick={() => void run(() => api.offsiteDownload(r.name)).then(() => setMsg('Downloading. It shows up in the Backups list above when done, ready to restore.'))}
                        >
                          Download to restore
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              ))}
          </div>
        )}
        {msg && <p className="text-emerald-300">{msg}</p>}
        <ErrorBox message={error} />
      </div>
    </Card>
  );
}
