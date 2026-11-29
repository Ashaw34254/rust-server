import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { openProfile } from '../components/PlayerProfile';
import { AllServersToggle } from '../components/Servers';
import { ROLE_RANK, type PlayersOverview, type Role, type UserRole } from '../types';
import { Badge, Button, Card, CopyText, ErrorBox, Field, Modal, Notice, TextInput, formatDuration, inputClass, useAction } from '../ui';

const DURATIONS = [
  { hours: 0, label: 'Permanent' },
  { hours: 1, label: '1 hour' },
  { hours: 6, label: '6 hours' },
  { hours: 24, label: '1 day' },
  { hours: 72, label: '3 days' },
  { hours: 168, label: '1 week' },
  { hours: 720, label: '30 days' },
];

const STEAM_ID = /^7656119\d{10}$/;

type Target = { steamId: string; name: string };
type Dialog = { kind: 'kick' | 'ban'; target: Target } | { kind: 'role'; target: Target; current: Role | null } | null;

function RoleBadge({ role }: { role: Role | null }) {
  if (!role) return null;
  return <Badge tone={role === 'owner' ? 'warn' : 'info'}>{role === 'owner' ? 'Owner' : 'Moderator'}</Badge>;
}

function ActionDialog({ dialog, onClose, onDone }: { dialog: NonNullable<Dialog>; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [hours, setHours] = useState(0);
  const [everywhere, setEverywhere] = useState(true);
  const [role, setRole] = useState<Role | 'none'>(dialog.kind === 'role' ? (dialog.current ?? 'none') : 'none');
  const { busy, error, run } = useAction();
  const { steamId, name } = dialog.target;

  const submit = async () => {
    const ok = await run(() =>
      dialog.kind === 'kick'
        ? api.kick(steamId, reason)
        : dialog.kind === 'ban'
          ? api.ban(steamId, reason, hours, name, everywhere)
          : api.setRole(steamId, role, name),
    );
    if (ok) {
      onDone();
      onClose();
    }
  };

  const title = dialog.kind === 'kick' ? `Kick ${name}` : dialog.kind === 'ban' ? `Ban ${name}` : `Admin rights for ${name}`;
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-4">
        <p className="font-mono text-xs text-neutral-500">{steamId}</p>
        {dialog.kind !== 'role' && (
          <Field label="Reason" hint="Shown to the player.">
            <TextInput autoFocus value={reason} maxLength={120} onChange={(e) => setReason(e.target.value)} placeholder={dialog.kind === 'kick' ? 'Please read the rules' : 'Cheating'} />
          </Field>
        )}
        {dialog.kind === 'ban' && (
          <Field label="How long">
            <select value={hours} onChange={(e) => setHours(Number(e.target.value))} className={inputClass}>
              {DURATIONS.map((d) => (
                <option key={d.hours} value={d.hours}>
                  {d.label}
                </option>
              ))}
            </select>
          </Field>
        )}
        {dialog.kind === 'ban' && <AllServersToggle value={everywhere} onChange={setEverywhere} />}
        {dialog.kind === 'ban' && hours > 0 && (
          <p className="text-xs text-neutral-500">RustDeck lifts temporary bans by itself when the time is up (while RustDeck is running).</p>
        )}
        {dialog.kind === 'role' && (
          <fieldset className="space-y-2">
            {[
              { id: 'owner', title: 'Owner', text: 'Full admin: every command, noclip, god mode, spawning items.' },
              { id: 'moderator', title: 'Moderator', text: 'Can kick, ban and use most admin commands.' },
              { id: 'none', title: 'Normal player', text: 'No admin rights.' },
            ].map((o) => (
              <label
                key={o.id}
                className={`block cursor-pointer rounded-xl border p-3 ${role === o.id ? 'border-rust-500 bg-rust-500/10' : 'border-neutral-800 hover:border-neutral-600'}`}
              >
                <input type="radio" name="role" className="sr-only" checked={role === o.id} onChange={() => setRole(o.id as Role | 'none')} />
                <div className="font-medium">{o.title}</div>
                <div className="text-sm text-neutral-400">{o.text}</div>
              </label>
            ))}
            <p className="text-xs text-neutral-500">The player has to reconnect before new rights apply.</p>
          </fieldset>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant={dialog.kind === 'role' ? 'primary' : 'danger'} disabled={busy} onClick={() => void submit()}>
            {dialog.kind === 'kick' ? 'Kick' : dialog.kind === 'ban' ? 'Ban' : 'Save'}
          </Button>
        </div>
        <ErrorBox message={error} />
      </div>
    </Modal>
  );
}

function AddBySteamId({ kind, onDone }: { kind: 'ban' | 'admin'; onDone: (t: Target) => void }) {
  const [id, setId] = useState('');
  const valid = STEAM_ID.test(id.trim());
  return (
    <form
      className="mt-4 flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onDone({ steamId: id.trim(), name: id.trim() });
        setId('');
      }}
    >
      <TextInput value={id} onChange={(e) => setId(e.target.value)} placeholder="SteamID64, e.g. 76561198000000000" aria-label="SteamID64" />
      <Button type="submit" disabled={!valid}>
        {kind === 'ban' ? 'Ban by SteamID' : 'Add admin'}
      </Button>
    </form>
  );
}

const ago = (ts: number) => {
  const s = (Date.now() - ts) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};

function FlagBadges({ flags, steam }: { flags: string[]; steam: PlayersOverview['online'][number]['steam'] }) {
  return (
    <>
      {flags.length > 0 && (
        <span title={flags.join('\n')}>
          <Badge tone="warn">▲ {flags.length === 1 ? flags[0].slice(0, 40) : `${flags.length} flags`}</Badge>
        </span>
      )}
      {steam && steam.rustHours !== null && <span className="ml-1 text-xs text-neutral-500">{steam.rustHours} h</span>}
    </>
  );
}

export function PlayersPage({ role }: { role: UserRole }) {
  const canManageRoles = ROLE_RANK[role] >= ROLE_RANK.admin;
  const [data, setData] = useState<PlayersOverview | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [search, setSearch] = useState('');
  const load = useAction();
  const quick = useAction();

  const refresh = useCallback(() => {
    api.players().then(setData).catch(() => {});
  }, []);
  useEffect(() => {
    void load.run(async () => setData(await api.players()));
    const t = window.setInterval(refresh, 10_000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);

  const history = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = data?.history ?? [];
    return q
      ? list.filter((h) => h.steamId.includes(q) || h.name.toLowerCase().includes(q) || h.aliases.some((a) => a.toLowerCase().includes(q)))
      : list;
  }, [data, search]);

  if (!data) return <p className="text-neutral-400">{load.error ?? 'Loading players…'}</p>;
  const roleOf = (id: string) => data.roles.find((r) => r.steamId === id)?.role ?? null;

  return (
    <div className="space-y-6">
      <Card title={`Online now (${data.online.length})`}>
        {!data.serverOnline ? (
          <p className="text-sm text-neutral-500">The server is offline. You can still ban, unban and manage admins below.</p>
        ) : data.online.length === 0 ? (
          <p className="text-sm text-neutral-500">Nobody is online right now.</p>
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-sm">
            <thead className="text-left text-xs text-neutral-500">
              <tr>
                <th className="pb-2 font-normal">Player</th>
                <th className="pb-2 font-normal">SteamID</th>
                <th className="pb-2 text-right font-normal">Ping</th>
                <th className="pb-2 text-right font-normal">Online for</th>
                <th className="pb-2" />
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {data.online.map((p) => (
                <tr key={p.steamId} className="border-t border-neutral-800">
                  <td className="py-2">
                    <button className="mr-2 hover:underline" onClick={() => openProfile(p.steamId)}>
                      {p.name}
                    </button>
                    <RoleBadge role={p.role} />
                    {p.sessions <= 1 && <Badge tone="info">New</Badge>} <FlagBadges flags={p.flags} steam={p.steam} />
                  </td>
                  <td className="py-2">
                    <CopyText text={p.steamId} />
                  </td>
                  <td className="py-2 text-right text-neutral-400">{p.ping} ms</td>
                  <td className="py-2 text-right text-neutral-400">{formatDuration(p.connectedSeconds * 1000)}</td>
                  {/* Sticky on the right so Kick/Ban stay visible while the table scrolls on phones. */}
                  <td className="sticky right-0 bg-neutral-900 py-2 pl-2">
                    <div className="flex justify-end gap-1.5">
                      {canManageRoles && <Button onClick={() => setDialog({ kind: 'role', target: p, current: p.role })}>Admin…</Button>}
                      <Button onClick={() => setDialog({ kind: 'kick', target: p })}>Kick</Button>
                      <Button variant="danger" onClick={() => setDialog({ kind: 'ban', target: p })}>
                        Ban
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title={`Bans (${data.bans.length})`}>
          {data.bans.length === 0 ? (
            <p className="text-sm text-neutral-500">No one is banned.</p>
          ) : (
            <ul className="divide-y divide-neutral-800 text-sm">
              {data.bans.map((b) => (
                <li key={b.steamId} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div>
                      {b.name} <span className="font-mono text-xs text-neutral-500">{b.steamId}</span>
                    </div>
                    <div className="text-xs text-neutral-400">
                      {b.reason || 'No reason'} · {b.until ? `until ${new Date(b.until).toLocaleString()}` : 'permanent'}
                    </div>
                  </div>
                  <Button disabled={quick.busy} onClick={() => void quick.run(() => api.unban(b.steamId)).then(refresh)}>
                    Unban
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <AddBySteamId kind="ban" onDone={(t) => setDialog({ kind: 'ban', target: t })} />
        </Card>

        <Card title={`Admins (${data.roles.length})`}>
          {data.roles.length === 0 ? (
            <p className="text-sm text-neutral-500">No owners or moderators yet. Add yourself so you can use admin commands in-game.</p>
          ) : (
            <ul className="divide-y divide-neutral-800 text-sm">
              {data.roles.map((r) => (
                <li key={r.steamId} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    {r.name} <RoleBadge role={r.role} />
                    <div className="font-mono text-xs text-neutral-500">{r.steamId}</div>
                  </div>
                  {canManageRoles && (
                    <Button disabled={quick.busy} onClick={() => void quick.run(() => api.setRole(r.steamId, 'none', r.name)).then(refresh)}>
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {canManageRoles && <AddBySteamId kind="admin" onDone={(t) => setDialog({ kind: 'role', target: t, current: roleOf(t.steamId) })} />}
          <p className="mt-2 text-xs text-neutral-500">
            Find your SteamID64 on your Steam profile page URL, or on steamid.io.
          </p>
        </Card>
      </div>
      <ErrorBox message={quick.error} />

      <Card
        title={`Player history (${data.history.length})`}
        actions={<TextInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or SteamID…" className="w-64" />}
      >
        {data.history.length === 0 ? (
          <Notice tone="info">Players show up here once they've joined while RustDeck was running.</Notice>
        ) : (
          <div className="max-h-[480px] overflow-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="sticky top-0 bg-neutral-900 text-left text-xs text-neutral-500">
                <tr>
                  <th className="pb-2 font-normal">Player</th>
                  <th className="pb-2 font-normal">Last seen</th>
                  <th className="pb-2 font-normal">First seen</th>
                  <th className="pb-2 text-right font-normal">Play time</th>
                  <th className="pb-2 text-right font-normal">Visits</th>
                  <th className="pb-2" />
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {history.map((h) => (
                  <tr key={h.steamId} className="border-t border-neutral-800">
                    <td className="py-2">
                      <button
                        className="mr-2 hover:underline"
                        title={h.aliases.length ? `Also known as: ${h.aliases.join(', ')}` : 'Open profile'}
                        onClick={() => openProfile(h.steamId)}
                      >
                        {h.name}
                      </button>
                      <RoleBadge role={h.role} />
                      {h.banned && <Badge tone="bad">Banned</Badge>} <FlagBadges flags={h.flags} steam={h.steam} />
                      <div className="font-mono text-xs text-neutral-500">{h.steamId}</div>
                    </td>
                    <td className="py-2 text-neutral-400">{ago(h.lastSeen)}</td>
                    <td className="py-2 text-neutral-400">{new Date(h.firstSeen).toLocaleDateString()}</td>
                    <td className="py-2 text-right text-neutral-400">{formatDuration(h.playSeconds * 1000)}</td>
                    <td className="py-2 text-right text-neutral-400">{h.sessions}</td>
                    <td className="py-2">
                      <div className="flex justify-end gap-1.5">
                        {canManageRoles && <Button onClick={() => setDialog({ kind: 'role', target: h, current: h.role })}>Admin…</Button>}
                        {h.banned ? (
                          <Button disabled={quick.busy} onClick={() => void quick.run(() => api.unban(h.steamId)).then(refresh)}>
                            Unban
                          </Button>
                        ) : (
                          <Button variant="danger" onClick={() => setDialog({ kind: 'ban', target: h })}>
                            Ban
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {dialog && <ActionDialog dialog={dialog} onClose={() => setDialog(null)} onDone={refresh} />}
    </div>
  );
}
