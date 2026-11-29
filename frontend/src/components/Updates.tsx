import { useEffect, useState } from 'react';
import { api } from '../api';
import type { UpdateInfo } from '../types';
import { Badge, Button, ErrorBox, Notice, TextInput, useAction } from '../ui';

/** Owner-only: RustDeck's own updates from GitHub Releases. */
export function UpdatesPanel() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [token, setToken] = useState('');
  const [tokenHint, setTokenHint] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const { busy, error, run } = useAction();

  useEffect(() => {
    api.updateState().then(setInfo).catch(() => {});
    api.integrations().then((i) => setTokenHint(i.githubToken)).catch(() => {});
  }, []);

  // While installing, RustDeck restarts. Poll until the new version answers, then reload.
  useEffect(() => {
    if (!installing || !info?.latest) return;
    const want = info.latest.version;
    const t = window.setInterval(() => {
      fetch('/api/health')
        .then((r) => r.json())
        .then((h: { version?: string }) => h.version === want && window.location.reload())
        .catch(() => {});
    }, 3000);
    return () => window.clearInterval(t);
  }, [installing, info]);

  if (!info) return <p className="text-sm text-neutral-500">Loading…</p>;

  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <span>
          You have <b>RustDeck {info.current}</b>
        </span>
        {info.updateAvailable && info.latest ? <Badge tone="info">{info.latest.version} is available</Badge> : info.latest && <Badge tone="ok">Up to date</Badge>}
        <Button className="ml-auto" disabled={busy || installing} onClick={() => void run(async () => setInfo(await api.checkUpdate()))}>
          Check now
        </Button>
      </div>
      {info.checkedAt && <p className="text-xs text-neutral-500">Last checked {new Date(info.checkedAt).toLocaleString()} from github.com/{info.repo}</p>}
      {info.error && <Notice tone="warn">{info.error}</Notice>}

      {info.updateAvailable && info.latest && (
        <div className="rounded-xl border border-neutral-800 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{info.latest.name}</span>
            <span className="text-xs text-neutral-500">{new Date(info.latest.publishedAt).toLocaleDateString()}</span>
            <a className="text-xs text-sky-300 underline" href={info.latest.url} target="_blank" rel="noreferrer">
              Release page
            </a>
          </div>
          {info.latest.notes && <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap text-xs text-neutral-400">{info.latest.notes}</pre>}
          <div className="mt-3">
            {installing ? (
              <Notice tone="info">Installing… The dashboard reconnects by itself when the new version is running (about a minute). Your Rust server keeps running.</Notice>
            ) : info.canSelfUpdate ? (
              <Button variant="primary" disabled={busy} onClick={() => void run(api.installUpdate).then((ok) => ok && setInstalling(true))}>
                Update to {info.latest.version}
              </Button>
            ) : (
              <p className="text-neutral-400">
                This copy updates from git: run <code>git pull</code>, then <code>npm run build</code> (on a Linux install, run{' '}
                <code>sudo ./packaging/install-linux.sh</code> again instead).
              </p>
            )}
          </div>
        </div>
      )}

      <div className="border-t border-neutral-800 pt-4">
        <div className="font-medium">GitHub token (private repositories only)</div>
        <p className="mt-1 text-neutral-400">
          If the repository is private, RustDeck needs a read-only token to see releases. On GitHub: Settings → Developer
          settings → Fine-grained tokens → only this repository → Contents: Read-only.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <TextInput value={token} onChange={(e) => setToken(e.target.value)} placeholder={tokenHint ? `Saved (${tokenHint})` : 'github_pat_…'} className="max-w-sm font-mono" autoComplete="off" />
          <Button
            disabled={busy || !token.trim()}
            onClick={() =>
              void run(async () => {
                const i = await api.saveIntegrations({ githubToken: token.trim() });
                setTokenHint(i.githubToken);
                setToken('');
                setInfo(await api.checkUpdate());
              })
            }
          >
            Save token
          </Button>
          {tokenHint && (
            <Button disabled={busy} onClick={() => void run(async () => setTokenHint((await api.saveIntegrations({ githubToken: '' })).githubToken))}>
              Remove
            </Button>
          )}
        </div>
      </div>
      <ErrorBox message={error} />
    </div>
  );
}
