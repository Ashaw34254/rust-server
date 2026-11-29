import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { AccessInfo, DomainState } from '../types';
import { Button, CopyText, ErrorBox, Field, Notice, TextInput, useAction } from '../ui';

function PasswordForm({ mode, onDone }: { mode: 'create' | 'change'; onDone: () => void }) {
  const [username, setUsername] = useState('admin');
  const [current, setCurrent] = useState('');
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const { busy, error, setError, run } = useAction();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pw !== confirm) return setError('The two passwords do not match.');
    if (await run(() => (mode === 'create' ? api.setupOwner(username.trim(), pw) : api.changeMyPassword(current, pw)))) {
      if (mode === 'create') localStorage.setItem('rustdeck.lastUser', username.trim());
      setCurrent('');
      setPw('');
      setConfirm('');
      onDone();
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      {mode === 'create' && (
        <Field label="Your username" hint="You'll be the owner. You can add other admins later.">
          <TextInput autoComplete="username" autoCapitalize="none" value={username} onChange={(e) => setUsername(e.target.value)} />
        </Field>
      )}
      {mode === 'change' && (
        <Field label="Current password">
          <TextInput type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={mode === 'create' ? 'Password' : 'New password'} hint="At least 10 characters.">
          <TextInput type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
        </Field>
        <Field label="Type it again">
          <TextInput type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
      </div>
      <Button variant="primary" type="submit" disabled={busy || pw.length < 10}>
        {mode === 'create' ? 'Create owner account' : 'Change password'}
      </Button>
      <ErrorBox message={error} />
    </form>
  );
}

/** Admin password, HTTPS remote dashboard, and sign-out controls. Used by the wizard and Settings. */
export function RemoteAccessPanel({ onAuthChange }: { onAuthChange: () => void }) {
  const [info, setInfo] = useState<AccessInfo | null>(null);
  const [port, setPort] = useState(8443);
  const [showChange, setShowChange] = useState(false);
  const { busy, error, run } = useAction();

  const load = useCallback(() => {
    api
      .access()
      .then((a) => {
        setInfo(a);
        setPort(a.remotePort);
      })
      .catch(() => {});
  }, []);
  useEffect(load, [load]);

  if (!info) return <p className="text-sm text-neutral-500">Loading…</p>;

  if (!info.passwordSet) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-neutral-300">
          Create the owner account that protects the dashboard. You'll use it to sign in from your own computer once remote
          access is on.
        </p>
        <PasswordForm
          mode="create"
          onDone={() => {
            load();
            onAuthChange();
          }}
        />
      </div>
    );
  }

  const d = info.domain;
  const url = `https://${d.active && d.domain ? d.domain : (info.publicIp ?? '<server-ip>')}:${info.remotePort}`;
  const toggle = (enabled: boolean) => run(() => api.setRemote(enabled, port)).then(load);

  return (
    <div className="space-y-5">
      <Notice tone="ok">Sign-in is on. Every browser has to sign in with a RustDeck account (add team members under Team).</Notice>

      <div className="rounded-xl border border-neutral-800 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex-1">
            <div className="font-medium">Remote dashboard (HTTPS)</div>
            <div className="text-sm text-neutral-400">
              {info.remoteEnabled
                ? info.listening
                  ? 'On. You can sign in from any browser.'
                  : 'On, but not running yet. See the error below.'
                : 'Off. The dashboard only works on this machine.'}
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm text-neutral-400">
            Port
            <TextInput
              type="number"
              value={port}
              min={1024}
              max={65535}
              onChange={(e) => setPort(Number(e.target.value))}
              className="w-24"
              disabled={busy}
            />
          </label>
          {info.remoteEnabled ? (
            <>
              {port !== info.remotePort && (
                <Button disabled={busy} onClick={() => void toggle(true)}>
                  Apply port
                </Button>
              )}
              <Button variant="danger" disabled={busy} onClick={() => void toggle(false)}>
                Turn off
              </Button>
            </>
          ) : (
            <Button variant="primary" disabled={busy} onClick={() => void toggle(true)}>
              Turn on
            </Button>
          )}
        </div>

        {info.remoteEnabled && info.listening && (
          <div className="mt-4 space-y-3 border-t border-neutral-800 pt-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-neutral-400">Open this from your own computer:</span>
              <CopyText text={url} />
            </div>
            {d.active ? (
              <Notice tone="ok">
                Using a {d.issuer ?? "Let's Encrypt"} certificate for <b>{d.domain}</b>. Browsers trust it, so there's no warning.
              </Notice>
            ) : (
              <Notice tone="info">
                The first time, your browser will say the connection is "not private". That's because RustDeck made its own
                certificate instead of buying one. The connection is still encrypted. Click <b>Advanced → Continue</b>. To be
                sure it's really your server, the certificate fingerprint should be:
                <div className="mt-2 break-all font-mono text-xs text-neutral-400">{info.fingerprint}</div>
              </Notice>
            )}
            <p className="text-xs text-neutral-500">
              Port {info.remotePort} (TCP) also has to be open in Windows Firewall and in your VPS provider's firewall. The
              Network step handles Windows Firewall for you.
            </p>
            {!d.active && (
              <Button disabled={busy} onClick={() => void run(() => api.newCertificate()).then(load)}>
                Make a new certificate
              </Button>
            )}
            <DomainForm d={d} publicIp={info.publicIp} onDone={load} />
          </div>
        )}
        <ErrorBox message={error ?? info.error} />
      </div>

      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setShowChange(!showChange)}>{showChange ? 'Cancel' : 'Change my password'}</Button>
        <Button
          onClick={() =>
            void run(async () => {
              await api.signOutAll();
              onAuthChange();
            })
          }
        >
          Sign out everywhere
        </Button>
      </div>
      {showChange && (
        <PasswordForm
          mode="change"
          onDone={() => {
            setShowChange(false);
            onAuthChange();
          }}
        />
      )}
    </div>
  );
}

/** Let's Encrypt for the owner's own domain, so browsers trust the dashboard. */
function DomainForm({ d, publicIp, onDone }: { d: DomainState; publicIp: string | null; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [domain, setDomain] = useState(d.domain ?? '');
  const [email, setEmail] = useState(d.email ?? '');
  const [staging, setStaging] = useState(d.staging);
  const { busy, error, run } = useAction();
  const when = (ts: number) => new Date(ts).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });

  if (d.domain && !open) {
    return (
      <div className="space-y-2 rounded-lg border border-neutral-800 p-3">
        <div className="font-medium">Your domain: {d.domain}</div>
        <p className="text-neutral-400">
          {d.active && d.expires
            ? `Certificate valid until ${when(d.expires)}. RustDeck renews it about 30 days before then.`
            : 'No working certificate yet.'}
        </p>
        {d.lastError && <Notice tone="bad">Last attempt failed: {d.lastError}</Notice>}
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => void run(() => api.setDomain({ domain: d.domain!, email: d.email ?? '', staging: d.staging })).then(onDone)}>
            {busy ? 'Asking Let’s Encrypt…' : d.active ? 'Renew now' : 'Try again'}
          </Button>
          <Button disabled={busy} onClick={() => setOpen(true)}>
            Change
          </Button>
          <Button variant="danger" disabled={busy} onClick={() => confirm('Stop using your domain and go back to the self-made certificate?') && void run(() => api.setDomain({ domain: '' })).then(onDone)}>
            Stop using it
          </Button>
        </div>
        <ErrorBox message={error} />
      </div>
    );
  }
  if (!open) {
    return (
      <Button onClick={() => setOpen(true)} title="Get a free Let's Encrypt certificate so there's no browser warning">
        Use my own domain (no browser warning)
      </Button>
    );
  }
  return (
    <div className="space-y-3 rounded-lg border border-neutral-800 p-3">
      <div className="font-medium">Use your own domain</div>
      <ol className="list-decimal space-y-1 pl-5 text-neutral-400">
        <li>
          At your domain's DNS provider, add an <b>A record</b> (e.g. <code>dash.yourdomain.com</code>) pointing to{' '}
          <b>{publicIp ?? 'this server’s public IP'}</b>.
        </li>
        <li>
          Open <b>TCP 80</b> in your VPS provider's firewall (Windows Firewall is handled in Network). Let's Encrypt checks the domain
          through it, now and at every renewal.
        </li>
        <li>Fill this in. RustDeck gets a free certificate from Let's Encrypt and renews it by itself.</li>
      </ol>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Domain">
          <TextInput value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="dash.example.com" autoCapitalize="none" />
        </Field>
        <Field label="Email (optional)" hint="Let's Encrypt only emails about problems with the certificate.">
          <TextInput type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
      </div>
      <label className="flex items-center gap-3 text-neutral-400">
        <input type="checkbox" checked={staging} onChange={(e) => setStaging(e.target.checked)} />
        Test mode (Let's Encrypt staging: browsers still warn, but you can retry as often as you like)
      </label>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={busy || !domain.trim()}
          onClick={() =>
            void run(() => api.setDomain({ domain: domain.trim(), email: email.trim(), staging })).then((ok) => {
              if (ok) setOpen(false);
              onDone();
            })
          }
        >
          {busy ? 'Asking Let’s Encrypt…' : 'Get certificate'}
        </Button>
        <Button disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      <ErrorBox message={error} />
    </div>
  );
}
