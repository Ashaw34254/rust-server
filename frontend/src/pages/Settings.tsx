import { useEffect, useState } from 'react';
import { api } from '../api';
import { ListingPanel } from '../components/Listing';
import { NetworkPanel } from '../components/Network';
import { RemoteAccessPanel } from '../components/RemoteAccess';
import { ServersPanel } from '../components/Servers';
import { AuditPanel, MyAccountPanel, TeamPanel } from '../components/Team';
import { UpdatesPanel } from '../components/Updates';
import type { Settings, Status, UserRole } from '../types';
import { Button, Card, Field, inputClass } from '../ui';

const randomSeed = () => Math.floor(Math.random() * 2147483646) + 1;
const randomPassword = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export function SettingsPage({
  status,
  onAuthChange,
  user,
  onSwitchServer,
}: {
  status: Status;
  onAuthChange: () => void;
  user: { username: string; role: UserRole };
  onSwitchServer: (id: string) => void;
}) {
  const isOwner = user.role === 'owner';
  const [form, setForm] = useState<Settings | null>(null);
  const [saved, setSaved] = useState<Settings | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    api
      .settings()
      .then((s) => {
        setForm(s);
        setSaved(s);
      })
      .catch((e: Error) => setMessage({ ok: false, text: e.message }));
  }, []);

  if (!form) return <p className="text-neutral-400">{message?.text ?? 'Loading settings…'}</p>;

  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setForm({ ...form, [key]: value });
  const text = (key: keyof Settings) => ({
    value: String(form[key]),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set(key, e.target.value as never),
    className: inputClass,
  });
  const num = (key: keyof Settings) => ({
    type: 'number',
    value: String(form[key]),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(key, Number(e.target.value) as never),
    className: inputClass,
  });

  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const running = status.server.state !== 'stopped' && status.server.state !== 'crashed';

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const res = await api.saveSettings(form);
      setForm(res.settings);
      setSaved(res.settings);
      setMessage({
        ok: true,
        text: res.restartRequired ? 'Saved. Restart the server to apply the changes.' : 'Saved.',
      });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 pb-24">
      <Card title="Server listing">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Server name" hint="Shown in the Rust server browser.">
            <input {...text('hostname')} maxLength={64} />
          </Field>
          <Field label="Max players">
            <input {...num('maxPlayers')} min={1} max={500} />
          </Field>
          <div className="md:col-span-2">
            <Field label="Description" hint='Use "\n" for a new line.'>
              <textarea {...text('description')} rows={3} maxLength={500} />
            </Field>
          </div>
          <Field label="Website URL" hint="Optional.">
            <input {...text('url')} placeholder="https://…" />
          </Field>
          <Field label="Header image URL" hint="Optional. 512×256 PNG or JPG.">
            <input {...text('headerImage')} placeholder="https://…" />
          </Field>
          <label className="flex items-center gap-3 text-sm">
            <input type="checkbox" checked={form.pve} onChange={(e) => set('pve', e.target.checked)} />
            PvE mode (players cannot hurt each other)
          </label>
        </div>
      </Card>

      <Card title="Listing sites and vote rewards">
        <ListingPanel isOwner={isOwner} />
      </Card>

      <Card title="Map">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label={`Map size: ${form.worldSize}`} hint="3000 = small (fewer players, less RAM), 4000 = medium, 4500+ = large.">
            <input
              type="range"
              min={1000}
              max={6000}
              step={250}
              value={form.worldSize}
              onChange={(e) => set('worldSize', Number(e.target.value))}
              className="w-full accent-rust-500"
            />
          </Field>
          <Field label="Seed" hint="Each seed makes a different map. Changing it needs a map wipe to take effect.">
            <div className="flex gap-2">
              <input {...num('seed')} min={0} />
              <Button onClick={() => set('seed', randomSeed())}>Random</Button>
            </div>
          </Field>
          <div className="md:col-span-2">
            <Field
              label="Custom map (optional)"
              hint={
                form.levelUrl
                  ? 'Using a custom map: the size and seed above are ignored. A new map needs a map wipe (Schedule → Wipe).'
                  : 'Paste a direct download link to a .map file (e.g. from RustMaps or a custom map maker) to use it instead of a generated map.'
              }
            >
              <input
                {...text('levelUrl')}
                placeholder="https://…/mymap.map"
                className={`${inputClass} font-mono`}
                aria-label="Custom map URL"
              />
            </Field>
          </div>
        </div>
      </Card>

      <Card title="Network">
        <div className="grid gap-4 md:grid-cols-4">
          <Field label="Game port (UDP)" hint="Forward this on your router.">
            <input {...num('port')} />
          </Field>
          <Field label="Query port (UDP)" hint="Server browser listing.">
            <input {...num('queryPort')} />
          </Field>
          <Field label="RCON port (TCP)" hint="Only reachable from this PC.">
            <input {...num('rconPort')} />
          </Field>
          <Field label="Rust+ app port (TCP)" hint="For the Rust+ phone app.">
            <input {...num('appPort')} />
          </Field>
        </div>
      </Card>

      <Card title="Advanced">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Identity (save folder name)" hint="Saves go in server/<identity>. Changing this starts a fresh world.">
            <input {...text('identity')} disabled={running} />
          </Field>
          <Field label="Auto-save interval (seconds)">
            <input {...num('saveInterval')} min={60} max={3600} />
          </Field>
          <Field label="RCON password" hint="Generated for you. RustDeck uses it to control the server.">
            <div className="flex gap-2">
              <input {...text('rconPassword')} type={showPassword ? 'text' : 'password'} />
              <Button onClick={() => setShowPassword(!showPassword)}>{showPassword ? 'Hide' : 'Show'}</Button>
              <Button onClick={() => set('rconPassword', randomPassword())}>New</Button>
            </div>
          </Field>
          <Field label="Update branch" hint="Staging gets test builds early. Most servers use Public.">
            <select
              value={form.branch}
              onChange={(e) => set('branch', e.target.value as Settings['branch'])}
              className={inputClass}
            >
              <option value="public">Public (recommended)</option>
              <option value="staging">Staging</option>
            </select>
          </Field>
          <label className="flex items-center gap-3 text-sm">
            <input type="checkbox" checked={form.autoRestart} onChange={(e) => set('autoRestart', e.target.checked)} />
            Restart automatically if the server crashes
          </label>
          <label className="flex items-center gap-3 text-sm">
            <input type="checkbox" checked={form.autoStart} onChange={(e) => set('autoStart', e.target.checked)} />
            Start the server automatically when RustDeck starts
          </label>
        </div>
      </Card>

      <Card
        title="Firewall & connections"
        actions={
          <select
            value={form.hostType}
            onChange={(e) => set('hostType', e.target.value as Settings['hostType'])}
            className="rounded-lg border border-neutral-800 bg-neutral-950 px-2 py-1 text-sm"
            aria-label="Where RustDeck runs"
          >
            <option value="vps">Running on a VPS</option>
            <option value="home">Running on a home PC</option>
          </select>
        }
      >
        <NetworkPanel key={form.hostType} hostType={form.hostType} />
      </Card>

      <Card title="My account">
        <MyAccountPanel username={user.username} role={user.role} onAuthChange={onAuthChange} />
      </Card>

      {isOwner && (
        <>
          <Card title="Team">
            <TeamPanel me={user.username} />
          </Card>
          <Card title="RustDeck updates">
            <UpdatesPanel />
          </Card>
          <Card title="Login & remote dashboard">
            <RemoteAccessPanel onAuthChange={onAuthChange} />
          </Card>
          <Card title="Servers">
            <ServersPanel onSwitch={onSwitchServer} />
          </Card>
        </>
      )}

      <Card title="Activity log (who changed what)">
        <AuditPanel />
      </Card>

      {isOwner && (
      <Card title="Setup wizard">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-sm text-neutral-400">Walk through the guided setup again (data folder, network, remote access…).</p>
          <Button
            disabled={running}
            title={running ? 'Stop the server first' : undefined}
            onClick={() => void api.saveSettings({ setupComplete: false })}
          >
            Run setup again
          </Button>
        </div>
      </Card>
      )}

      <div className="fixed inset-x-0 bottom-0 border-t border-neutral-800 bg-neutral-900/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-6 py-3">
          {message && <span className={`text-sm ${message.ok ? 'text-emerald-300' : 'text-red-300'}`}>{message.text}</span>}
          <div className="ml-auto flex gap-2">
            <Button disabled={!dirty || saving} onClick={() => saved && setForm(saved)}>
              Discard
            </Button>
            <Button variant="primary" disabled={!dirty || saving} onClick={save}>
              {saving ? 'Saving…' : 'Save settings'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
