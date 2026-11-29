import { AllServersToggle } from './Servers';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { PlayerNote, PlayerProfile, UserRole } from '../types';
import { ROLE_RANK } from '../types';
import { Badge, Button, Card, CopyText, ErrorBox, Modal, TextInput, formatDuration, useAction } from '../ui';

/** Ask any page to open a player's profile (App switches to the Players tab). */
export function openProfile(steamId: string): void {
  window.dispatchEvent(new CustomEvent('rustdeck:profile', { detail: steamId }));
}

const when = (ts: number) => new Date(ts).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const NOTE_STYLE: Record<PlayerNote['kind'], { label: string; tone: 'neutral' | 'warn' | 'bad' | 'info' | 'ok' }> = {
  note: { label: 'Note', tone: 'neutral' },
  warning: { label: 'Warning', tone: 'warn' },
  kick: { label: 'Kicked', tone: 'warn' },
  ban: { label: 'Banned', tone: 'bad' },
  unban: { label: 'Unbanned', tone: 'ok' },
};

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-neutral-800 bg-neutral-900/60 px-4 py-3">
      <div className="text-xs text-neutral-500">{label}</div>
      <div className="mt-1 text-lg font-semibold">{value}</div>
    </div>
  );
}

function ModerationCard({ profile, role, onChange }: { profile: PlayerProfile; role: UserRole; onChange: (p: PlayerProfile) => void }) {
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  const add = (kind: 'note' | 'warning') =>
    run(async () => {
      onChange(await api.addNote(profile.steamId, kind, text));
      setText('');
    });

  return (
    <Card title={`Staff notes & record (${profile.notes.length})`}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void add('note');
        }}
        className="space-y-2"
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={1000}
          rows={2}
          placeholder="Only staff can see this. E.g. “Reported for toxic chat, talked to them in Discord.”"
          className="w-full rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-500"
          aria-label="Note text"
        />
        <div className="flex gap-2">
          <Button type="submit" disabled={busy || !text.trim()}>
            Add note
          </Button>
          <Button variant="danger" disabled={busy || !text.trim()} onClick={() => void add('warning')} title="Counts toward this player's warnings">
            Add warning
          </Button>
        </div>
      </form>
      <ErrorBox message={error} />
      {profile.notes.length === 0 ? (
        <p className="mt-4 text-sm text-neutral-500">Nothing on record.</p>
      ) : (
        <ul className="mt-4 space-y-2">
          {profile.notes.map((n) => (
            <li key={n.id} className="rounded-lg border border-neutral-800 px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
                <Badge tone={NOTE_STYLE[n.kind].tone}>{NOTE_STYLE[n.kind].label}</Badge>
                <span>{when(n.ts)}</span>
                <span>by {n.author}</span>
                {(n.kind === 'note' || n.kind === 'warning') && ROLE_RANK[role] >= ROLE_RANK.admin && (
                  <button
                    className="ml-auto text-neutral-500 hover:text-red-300"
                    disabled={busy}
                    onClick={() => confirm('Delete this note?') && void run(async () => onChange(await api.deleteNote(profile.steamId, n.id)))}
                  >
                    Delete
                  </button>
                )}
              </div>
              <p className="mt-1 whitespace-pre-wrap text-neutral-200">{n.text}</p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function PlayerProfileView({ steamId, role, onBack }: { steamId: string; role: UserRole; onBack: () => void }) {
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [dialog, setDialog] = useState<'kick' | 'ban' | 'mute' | null>(null);
  const [muteMinutes, setMuteMinutes] = useState(60);
  const [everywhere, setEverywhere] = useState(true);
  const [reason, setReason] = useState('');
  const [hours, setHours] = useState(0);
  const [combat, setCombat] = useState<string | null>(null);
  const load = useAction();
  const act = useAction();

  const reload = useCallback(() => {
    void load.run(async () => setProfile(await api.profile(steamId)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steamId]);
  useEffect(reload, [reload]);

  if (!profile) {
    return (
      <div className="space-y-4">
        <Button onClick={onBack}>← Back to players</Button>
        <p className="text-neutral-400">{load.error ?? 'Loading…'}</p>
      </div>
    );
  }
  const p = profile;
  const st = p.steam;

  return (
    <div className="space-y-6">
      <Button onClick={onBack}>← Back to players</Button>

      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold">
            {p.name}
            {p.online ? <Badge tone="ok">Online · {p.online.ping} ms</Badge> : <Badge>Offline</Badge>}
            {p.role && <Badge tone={p.role === 'owner' ? 'warn' : 'info'}>{p.role === 'owner' ? 'Owner' : 'Moderator'}</Badge>}
            {p.ban && <Badge tone="bad">Banned{p.ban.until ? ` until ${when(p.ban.until)}` : ''}</Badge>}
            {p.warnings > 0 && <Badge tone="warn">{p.warnings} warning{p.warnings === 1 ? '' : 's'}</Badge>}
            {p.mute && <Badge tone="warn">Muted{p.mute.until ? ` until ${when(p.mute.until)}` : ''}</Badge>}
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <CopyText text={p.steamId} />
            <a className="text-sky-300 underline" href={st?.profileUrl ?? `https://steamcommunity.com/profiles/${p.steamId}`} target="_blank" rel="noreferrer">
              Steam profile
            </a>
            {p.aliases.length > 0 && <span className="text-neutral-500">Also known as: {p.aliases.join(', ')}</span>}
          </div>
          {p.ban && <p className="mt-2 text-sm text-red-300">Ban reason: {p.ban.reason || 'none given'}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {p.online && ROLE_RANK[role] >= ROLE_RANK.moderator && (
            <>
              <Button disabled={act.busy} onClick={() => void act.run(async () => setCombat((await api.combatlog(p.steamId)).text))}>
                Combat log
              </Button>
              {!p.mute && <Button onClick={() => setDialog('mute')}>Mute</Button>}
              <Button onClick={() => setDialog('kick')}>Kick</Button>
            </>
          )}
          {p.mute && (
            <Button disabled={act.busy} onClick={() => void act.run(() => api.unmute(p.steamId)).then(reload)} title={p.mute.reason}>
              Unmute
            </Button>
          )}
          {p.ban ? (
            <Button disabled={act.busy} onClick={() => void act.run(() => api.unban(p.steamId)).then(reload)}>
              Unban
            </Button>
          ) : (
            <Button variant="danger" onClick={() => setDialog('ban')}>
              Ban
            </Button>
          )}
        </div>
      </div>
      <ErrorBox message={act.error} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="First seen" value={p.firstSeen ? new Date(p.firstSeen).toLocaleDateString() : '—'} />
        <Stat label="Last seen" value={p.online ? 'Now' : p.lastSeen ? new Date(p.lastSeen).toLocaleDateString() : '—'} />
        <Stat label="Time played here" value={formatDuration(p.playSeconds * 1000)} />
        <Stat label="Visits" value={String(p.visits)} />
      </div>

      {p.flags.length > 0 && (
        <Card title="Flags">
          <ul className="space-y-1 text-sm">
            {p.flags.map((f) => (
              <li key={f} className="text-amber-200">
                ▲ {f}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <ModerationCard profile={p} role={role} onChange={setProfile} />

        <div className="space-y-6">
          <Card title="Steam">
            {st ? (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                <dt className="text-neutral-500">Game bans</dt>
                <dd>{st.gameBans ? `${st.gameBans} (last ${st.daysSinceLastBan} days ago)` : 'None'}</dd>
                <dt className="text-neutral-500">VAC bans</dt>
                <dd>{st.vacBanned ? st.vacBans : 'None'}</dd>
                <dt className="text-neutral-500">Community ban</dt>
                <dd>{st.communityBanned ? 'Yes' : 'No'}</dd>
                <dt className="text-neutral-500">Account created</dt>
                <dd>{st.accountCreated ? new Date(st.accountCreated).toLocaleDateString() : 'Hidden'}</dd>
                <dt className="text-neutral-500">Rust hours (all servers)</dt>
                <dd>{st.rustHours ?? 'Hidden'}</dd>
                <dt className="text-neutral-500">Profile</dt>
                <dd>{st.visibility}</dd>
                <dt className="text-neutral-500">Checked</dt>
                <dd>{when(st.checkedAt)}</dd>
              </dl>
            ) : (
              <p className="text-sm text-neutral-500">{p.steamError ?? 'Not checked (add a Steam Web API key in Security to check players automatically).'}</p>
            )}
          </Card>

          <Card title={`Sessions (${p.sessions.length})`}>
            {p.sessions.length === 0 ? (
              <p className="text-sm text-neutral-500">No sessions recorded yet.</p>
            ) : (
              <ul className="max-h-64 space-y-1 overflow-auto text-sm">
                {p.sessions.map((s) => (
                  <li key={s.joined} className="flex justify-between gap-3">
                    <span className="text-neutral-400">{when(s.joined)}</span>
                    <span className="tabular-nums">{s.leftAt ? formatDuration(s.leftAt - s.joined) : <Badge tone="ok">playing now</Badge>}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      {p.reports.length > 0 && (
        <Card title={`F7 reports against this player (${p.reports.length})`}>
          <ul className="space-y-2 text-sm">
            {p.reports.map((r) => (
              <li key={r.id} className="rounded-lg border border-neutral-800 px-3 py-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
                  <span>{when(r.ts)}</span>
                  <span>
                    by{' '}
                    <button className="text-sky-300 hover:underline" onClick={() => openProfile(r.reporterId)}>
                      {r.reporterName}
                    </button>
                  </span>
                  {r.type && <Badge>{r.type}</Badge>}
                  {r.closedAt ? <Badge tone="ok">Closed by {r.closedBy}</Badge> : <Badge tone="warn">Open</Badge>}
                </div>
                {(r.subject || r.message) && (
                  <p className="mt-1 whitespace-pre-wrap text-neutral-200">
                    {r.subject && <b>{r.subject} </b>}
                    {r.message}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={`Chat (last ${p.chat.length})`}>
        {p.chat.length === 0 ? (
          <p className="text-sm text-neutral-500">No chat recorded in the last 30 days.</p>
        ) : (
          <ul className="max-h-80 space-y-1 overflow-auto font-mono text-xs">
            {p.chat.map((c, i) => (
              <li key={i}>
                <span className="text-neutral-600">{when(c.ts)}</span> <span className="text-neutral-500">[{c.channel}]</span>{' '}
                <span className="whitespace-pre-wrap text-neutral-200">{c.message}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {p.antihack.recent.length > 0 && (
        <Card title={`AntiHack (${p.antihack.count})`}>
          <pre className="max-h-48 overflow-auto text-xs">{p.antihack.recent.map((l) => `${when(l.ts)}  ${l.text}`).join('\n')}</pre>
        </Card>
      )}

      {dialog && (
        <Modal title={`${dialog === 'kick' ? 'Kick' : dialog === 'mute' ? 'Mute' : 'Ban'} ${p.name}`} onClose={() => setDialog(null)}>
          <div className="space-y-4 text-sm">
            <TextInput
              autoFocus
              value={reason}
              maxLength={120}
              onChange={(e) => setReason(e.target.value)}
              placeholder={dialog === 'mute' ? 'Reason (for staff)' : 'Reason (shown to the player)'}
            />
            {dialog === 'mute' && (
              <select value={muteMinutes} onChange={(e) => setMuteMinutes(Number(e.target.value))} className="w-full rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2">
                {[10, 60, 1440, 10080, 0].map((m) => (
                  <option key={m} value={m}>
                    {m === 0 ? 'Until unmuted' : m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : m === 1440 ? '1 day' : '1 week'}
                  </option>
                ))}
              </select>
            )}
            {dialog === 'ban' && (
              <select value={hours} onChange={(e) => setHours(Number(e.target.value))} className="w-full rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2">
                {[0, 1, 24, 72, 168, 720].map((h) => (
                  <option key={h} value={h}>
                    {h === 0 ? 'Permanent' : h === 1 ? '1 hour' : h < 168 ? `${h / 24} days` : h === 168 ? '1 week' : '30 days'}
                  </option>
                ))}
              </select>
            )}
            {dialog === 'ban' && <AllServersToggle value={everywhere} onChange={setEverywhere} />}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setDialog(null)}>Cancel</Button>
              <Button
                variant="danger"
                disabled={act.busy}
                onClick={() =>
                  void act
                    .run(() =>
                      dialog === 'kick'
                        ? api.kick(p.steamId, reason)
                        : dialog === 'mute'
                          ? api.mute(p.steamId, muteMinutes, reason)
                          : api.ban(p.steamId, reason, hours, p.name, everywhere),
                    )
                    .then((ok) => {
                      if (ok) {
                        setDialog(null);
                        setReason('');
                        reload();
                      }
                    })
                }
              >
                {dialog === 'kick' ? 'Kick' : dialog === 'mute' ? 'Mute' : 'Ban'}
              </Button>
            </div>
            <ErrorBox message={act.error} />
          </div>
        </Modal>
      )}
      {combat !== null && (
        <Modal title={`Combat log: ${p.name}`} onClose={() => setCombat(null)}>
          <pre className="max-h-[60vh] overflow-auto rounded-lg bg-black/60 p-3 text-xs">{combat || 'No combat recorded yet.'}</pre>
        </Modal>
      )}
    </div>
  );
}
