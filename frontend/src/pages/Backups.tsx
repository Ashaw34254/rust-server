import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { BackupInfo, Status } from '../types';
import { Badge, Button, Card, ErrorBox, Notice, TextInput, useAction } from '../ui';

const REASON_LABEL: Record<BackupInfo['reason'], string> = {
  manual: 'Manual',
  scheduled: 'Scheduled',
  'pre-wipe': 'Before wipe',
  'pre-update': 'Before update',
  'pre-restore': 'Before restore',
};

const mb = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`);

export function BackupsPage({ status }: { status: Status }) {
  const [data, setData] = useState<{ backups: BackupInfo[]; keep: number; folder: string; freeBytes: number | null } | null>(null);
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
                  <span className="ml-2 text-neutral-500">{mb(b.size)}</span>
                </div>
                <div className="flex gap-1.5">
                  <a
                    href={`/api/backups/${encodeURIComponent(b.name)}/download`}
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
    </div>
  );
}
