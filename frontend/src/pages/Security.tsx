import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { openProfile } from '../components/PlayerProfile';
import { AllServersToggle } from '../components/Servers';
import type { BanListsInfo, BanSource, FlaggedPlayer, IntegrationsInfo, ReportsInfo, UserRole } from '../types';
import { ROLE_RANK } from '../types';
import { Badge, Button, Card, CopyText, ErrorBox, Field, Modal, Notice, TextInput, inputClass, useAction } from '../ui';

const fmt = (ts: number) => new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// ---------- F7 reports ----------

function ReportsCard() {
  const [all, setAll] = useState(false);
  const [data, setData] = useState<ReportsInfo | null>(null);
  const { busy, error, run } = useAction();
  const reload = useCallback(() => {
    api.reports(all).then(setData).catch(() => {});
  }, [all]);
  useEffect(() => {
    reload();
    const t = window.setInterval(reload, 30_000);
    return () => window.clearInterval(t);
  }, [reload]);

  return (
    <Card
      title={`Player reports (F7)${data?.open ? ` · ${data.open} open` : ''}`}
      actions={
        <label className="flex items-center gap-2 text-sm text-neutral-400">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          Show closed
        </label>
      }
    >
      {!data ? (
        <p className="text-sm text-neutral-500">Loading…</p>
      ) : data.reports.length === 0 ? (
        <p className="text-sm text-neutral-500">
          {all ? 'No reports yet.' : 'No open reports.'} When a player presses F7 in-game and reports someone, it shows up here.
        </p>
      ) : (
        <ul className="divide-y divide-neutral-800">
          {data.reports.map((r) => (
            <li key={r.id} className={`py-3 text-sm ${r.closedAt ? 'opacity-60' : ''}`}>
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button className="font-medium text-sky-300 hover:underline" onClick={() => openProfile(r.targetId)}>
                      {r.targetName}
                    </button>
                    {r.targetOnline && <Badge tone="ok">Online</Badge>}
                    {r.type && <Badge>{r.type}</Badge>}
                    {r.reportersAgainst >= 2 && <Badge tone="bad">Reported by {r.reportersAgainst} players</Badge>}
                    {r.targetFlags
                      .filter((f) => !f.startsWith('Reported'))
                      .slice(0, 3)
                      .map((f) => (
                        <Badge key={f} tone="warn">
                          {f}
                        </Badge>
                      ))}
                  </div>
                  {(r.subject || r.message) && (
                    <p className="whitespace-pre-wrap text-neutral-200">
                      {r.subject && <b>{r.subject} </b>}
                      {r.message}
                    </p>
                  )}
                  <p className="text-xs text-neutral-500">
                    {fmt(r.ts)} · by{' '}
                    <button className="hover:underline" onClick={() => openProfile(r.reporterId)}>
                      {r.reporterName}
                    </button>
                    {r.closedAt && ` · closed by ${r.closedBy}`}
                  </p>
                </div>
                <Button disabled={busy} onClick={() => void run(() => api.closeReport(r.id, !r.closedAt)).then(reload)}>
                  {r.closedAt ? 'Reopen' : 'Close'}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <ErrorBox message={error} />
    </Card>
  );
}

// ---------- flagged players ----------

function BanDialog({ player, onClose, onDone }: { player: { steamId: string; name: string }; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('Cheating');
  const [hours, setHours] = useState(0);
  const { busy, error, run } = useAction();
  const [everywhere, setEverywhere] = useState(true);
  return (
    <Modal title={`Ban ${player.name}`} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <Field label="Reason (shown to the player)">
          <TextInput autoFocus value={reason} maxLength={120} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Field label="How long">
          <select value={hours} onChange={(e) => setHours(Number(e.target.value))} className={inputClass}>
            {[0, 24, 72, 168, 720].map((h) => (
              <option key={h} value={h}>
                {h === 0 ? 'Permanent' : h < 168 ? `${h / 24} day${h === 24 ? '' : 's'}` : h === 168 ? '1 week' : '30 days'}
              </option>
            ))}
          </select>
        </Field>
        <AllServersToggle value={everywhere} onChange={setEverywhere} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={busy} onClick={() => void run(() => api.ban(player.steamId, reason, hours, player.name, everywhere)).then((ok) => ok && (onDone(), onClose()))}>
            Ban
          </Button>
        </div>
        <ErrorBox message={error} />
      </div>
    </Modal>
  );
}

function FlaggedCard({ online, hasSteamKey }: { online: boolean; hasSteamKey: boolean }) {
  const [list, setList] = useState<FlaggedPlayer[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [combat, setCombat] = useState<{ name: string; text: string } | null>(null);
  const [banning, setBanning] = useState<FlaggedPlayer | null>(null);
  const { busy, error, run } = useAction();
  const load = useCallback(() => {
    api.flagged().then(setList).catch(() => setList([]));
  }, []);
  useEffect(() => {
    load();
    const t = window.setInterval(load, 15_000);
    return () => window.clearInterval(t);
  }, [load]);

  return (
    <Card title={`Flagged players${list ? ` (${list.length})` : ''}`}>
      <p className="mb-3 text-sm text-neutral-400">
        Players are flagged when they join with recent game or VAC bans on Steam, a brand-new account, a hit on one of your
        ban lists, or AntiHack violations in the server log. Nobody is kicked automatically. You decide.
      </p>
      {!hasSteamKey && <Notice tone="warn">Steam checks are off. Add a Steam Web API key below to check every joining player.</Notice>}
      {list && list.length === 0 && <p className="mt-3 text-sm text-neutral-500">No flagged players. 👍</p>}
      <ul className="mt-3 divide-y divide-neutral-800">
        {list?.map((p) => (
          <li key={p.steamId} className="py-3">
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button className="font-medium hover:underline" onClick={() => openProfile(p.steamId)}>
                    {p.name}
                  </button>
                  <a
                    href={p.steam?.profileUrl ?? `https://steamcommunity.com/profiles/${p.steamId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-xs text-sky-300 hover:underline"
                  >
                    {p.steamId}
                  </a>
                </div>
                <ul className="mt-1 space-y-0.5 text-sm">
                  {p.flags.map((f) => (
                    <li key={f} className="text-amber-200">
                      ▲ {f}
                    </li>
                  ))}
                </ul>
                {p.steam && (
                  <div className="mt-1 text-xs text-neutral-500">
                    Steam: {p.steam.visibility} profile
                    {p.steam.accountCreated && ` · account from ${new Date(p.steam.accountCreated).toLocaleDateString()}`}
                    {p.steam.rustHours !== null && ` · ${p.steam.rustHours} h in Rust`} · checked {fmt(p.steam.checkedAt)}
                  </div>
                )}
                {p.steamError && <div className="mt-1 text-xs text-red-300">Steam check failed: {p.steamError}</div>}
                {p.antihack.recent.length > 0 && (
                  <button className="mt-1 text-xs text-neutral-400 underline" onClick={() => setOpen(open === p.steamId ? null : p.steamId)}>
                    {open === p.steamId ? 'Hide' : 'Show'} AntiHack log ({p.antihack.recent.length})
                  </button>
                )}
                {open === p.steamId && (
                  <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-black/60 p-2 text-xs">
                    {p.antihack.recent.map((l) => `${fmt(l.ts)}  ${l.text}`).join('\n')}
                  </pre>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {hasSteamKey && (
                  <Button disabled={busy} onClick={() => void run(() => api.checkPlayer(p.steamId)).then(load)}>
                    Re-check
                  </Button>
                )}
                {online && (
                  <Button
                    disabled={busy}
                    onClick={() => void run(async () => setCombat({ name: p.name, text: (await api.combatlog(p.steamId)).text }))}
                    title="Recent hits this player gave and took: distance, body part, weapon"
                  >
                    Combat log
                  </Button>
                )}
                <Button variant="danger" onClick={() => setBanning(p)}>
                  Ban
                </Button>
              </div>
            </div>
          </li>
        ))}
      </ul>
      <ErrorBox message={error} />
      {combat && (
        <Modal title={`Combat log: ${combat.name}`} onClose={() => setCombat(null)}>
          <p className="mb-2 text-xs text-neutral-400">
            Look for many long-range headshots, hits through walls ("LOS" issues), or impossible distances.
          </p>
          <pre className="max-h-[60vh] overflow-auto rounded-lg bg-black/60 p-3 text-xs">{combat.text || 'No combat recorded yet.'}</pre>
        </Modal>
      )}
      {banning && <BanDialog player={banning} onClose={() => setBanning(null)} onDone={load} />}
    </Card>
  );
}

// ---------- ban lists ----------

const SOURCE_TYPES: { id: BanSource['type']; title: string; text: string }[] = [
  { id: 'rustdeck', title: 'Another RustDeck server', text: 'Paste the private share link from your other server or a friend’s server.' },
  { id: 'endpoint', title: 'Server Armour / ban-check URL', text: 'A URL in Rust’s official ban-check format, e.g. the centralized-ban URL from your Server Armour dashboard.' },
  { id: 'url', title: 'Ban list download URL', text: 'A web address of a JSON ban list. Re-downloaded every 15 minutes.' },
  { id: 'file', title: 'Import a file', text: 'Another server’s bans.cfg, or a CSV/JSON export from an admin tool.' },
];

function AddSourceDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [type, setType] = useState<BanSource['type']>('rustdeck');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();

  return (
    <Modal title="Add a ban list" onClose={onClose}>
      <div className="space-y-4 text-sm">
        <div className="grid gap-2 sm:grid-cols-2">
          {SOURCE_TYPES.map((t) => (
            <label key={t.id} className={`cursor-pointer rounded-xl border p-3 ${type === t.id ? 'border-rust-500 bg-rust-500/10' : 'border-neutral-800 hover:border-neutral-600'}`}>
              <input type="radio" className="sr-only" checked={type === t.id} onChange={() => setType(t.id)} />
              <div className="font-medium">{t.title}</div>
              <div className="text-xs text-neutral-400">{t.text}</div>
            </label>
          ))}
        </div>
        <Field label="Name">
          <TextInput value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder={type === 'endpoint' ? 'Server Armour' : 'Friend’s server'} />
        </Field>
        {type === 'file' ? (
          <Field label="File">
            <input
              type="file"
              accept=".cfg,.csv,.json,.txt"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  if (!name) setName(f.name.replace(/\.[^.]+$/, ''));
                  void f.text().then(setText);
                }
              }}
              className="text-sm"
            />
          </Field>
        ) : (
          <Field label={type === 'rustdeck' ? 'Share link' : 'URL'}>
            <TextInput value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" className="font-mono" />
          </Field>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={busy || (type === 'file' ? !text : !url.trim())}
            onClick={() => void run(() => api.addBanList({ name: name || 'Ban list', type, url, text })).then((ok) => ok && (onDone(), onClose()))}
          >
            {busy ? 'Adding…' : 'Add'}
          </Button>
        </div>
        <ErrorBox message={error} />
      </div>
    </Modal>
  );
}

function BanListsCard() {
  const [info, setInfo] = useState<BanListsInfo | null>(null);
  const [adding, setAdding] = useState(false);
  const { busy, error, run } = useAction();
  const load = useCallback(() => {
    api.banLists().then(setInfo).catch(() => {});
  }, []);
  useEffect(load, [load]);
  if (!info) return null;

  const typeLabel = (t: BanSource['type']) => SOURCE_TYPES.find((x) => x.id === t)?.title ?? t;

  return (
    <Card
      title="Ban lists"
      actions={
        <Button variant="primary" onClick={() => setAdding(true)}>
          Add ban list
        </Button>
      }
    >
      <p className="text-sm text-neutral-400">
        Uses Rust's official centralized-ban check: the server asks RustDeck about every joining player, and anyone on an
        enabled list is turned away. If RustDeck is ever down, players can still join. {info.totalBans.toLocaleString()} bans
        from synced lists right now.
      </p>
      {info.sources.length === 0 ? (
        <p className="mt-4 text-sm text-neutral-500">No ban lists yet.</p>
      ) : (
        <ul className="mt-4 divide-y divide-neutral-800">
          {info.sources.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
              <input
                type="checkbox"
                checked={s.enabled}
                disabled={busy}
                onChange={(e) => void run(() => api.updateBanList(s.id, { enabled: e.target.checked })).then(load)}
                aria-label={`${s.name} enabled`}
              />
              <div className="min-w-0 flex-1">
                <div className={s.enabled ? '' : 'text-neutral-500'}>
                  {s.name} <Badge>{typeLabel(s.type)}</Badge>
                </div>
                <div className="text-xs text-neutral-500">
                  {s.type === 'endpoint' ? 'Checked live for each joining player' : `${s.count.toLocaleString()} bans`}
                  {s.lastSync && s.type !== 'endpoint' && ` · updated ${fmt(s.lastSync)}`}
                  {s.lastError && <span className="text-red-300"> · {s.lastError}</span>}
                </div>
              </div>
              <div className="flex gap-1.5">
                {(s.type === 'rustdeck' || s.type === 'url') && (
                  <Button disabled={busy} onClick={() => void run(() => api.syncBanList(s.id)).then(load)}>
                    Update now
                  </Button>
                )}
                <Button variant="danger" disabled={busy} onClick={() => confirm(`Remove "${s.name}"?`) && void run(() => api.removeBanList(s.id)).then(load)}>
                  Remove
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <label className="mt-4 flex items-center gap-3 text-sm">
        <input type="checkbox" checked={info.kickOnline} disabled={busy} onChange={(e) => void run(() => api.setKickOnline(e.target.checked)).then(load)} />
        Also kick players who are already online when they show up on a list
      </label>

      <div className="mt-6 rounded-xl border border-neutral-800 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex-1">
            <div className="font-medium">Share your bans</div>
            <div className="text-sm text-neutral-400">
              Give a private link to your other servers or trusted friends running RustDeck. They get your {info.share.bansShared} ban
              {info.share.bansShared === 1 ? '' : 's'} (read-only).
            </div>
          </div>
          <Button disabled={busy} onClick={() => void run(() => api.setBanSharing(!info.share.enabled)).then(load)}>
            {info.share.enabled ? 'Stop sharing' : 'Start sharing'}
          </Button>
        </div>
        {info.share.enabled && (
          <div className="mt-3 space-y-2 text-sm">
            {info.share.link ? (
              <>
                <CopyText text={info.share.link} className="block w-full overflow-hidden text-ellipsis text-left" />
                <p className="text-xs text-neutral-500">
                  Anyone with this link can read your ban list. "Stop sharing" then "Start sharing" makes a new link and kills the old one.
                </p>
              </>
            ) : (
              <Notice tone="warn">Turn on the remote dashboard (Settings → Login & remote dashboard) so other servers can reach the link.</Notice>
            )}
          </div>
        )}
      </div>
      <ErrorBox message={error} />
      {adding && <AddSourceDialog onClose={() => setAdding(false)} onDone={load} />}
    </Card>
  );
}

// ---------- owner: Steam + Discord ----------

function IntegrationsCards({ info, reload }: { info: IntegrationsInfo; reload: () => void }) {
  const [key, setKey] = useState('');
  const [hook, setHook] = useState('');
  const [pubHook, setPubHook] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const save = (patch: Record<string, unknown>, done?: string) =>
    run(async () => {
      await api.saveIntegrations(patch);
      if (done) setMsg(done);
    }).then(reload);
  const s = info.screening;

  return (
    <>
      <Card title="Steam checks">
        <div className="space-y-4 text-sm">
          <p className="text-neutral-400">
            Get a free key at{' '}
            <a className="text-sky-300 underline" href="https://steamcommunity.com/dev/apikey" target="_blank" rel="noreferrer">
              steamcommunity.com/dev/apikey
            </a>{' '}
            (any domain name works, e.g. your server's IP). RustDeck uses it only to look up joining players' public ban
            records, account age and Rust hours.
          </p>
          <div className="flex flex-wrap gap-2">
            <TextInput
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={info.steamApiKey ? `Saved (${info.steamApiKey})` : 'Steam Web API key'}
              className="max-w-sm font-mono"
              autoComplete="off"
            />
            <Button variant="primary" disabled={busy || !key.trim()} onClick={() => void save({ steamApiKey: key.trim() }, 'Steam key saved and tested.').then(() => setKey(''))}>
              Save key
            </Button>
            {info.steamApiKey && (
              <Button disabled={busy} onClick={() => void save({ steamApiKey: '' }, 'Steam key removed.')}>
                Remove
              </Button>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Flag game bans newer than (days)" hint="Rust's EAC bans count as game bans. 0 = any age.">
              <TextInput type="number" min={0} defaultValue={s.gameBanDays} onBlur={(e) => void save({ screening: { gameBanDays: Number(e.target.value) } })} />
            </Field>
            <Field label="Flag Steam accounts younger than (days)" hint="Only visible on public profiles.">
              <TextInput type="number" min={0} defaultValue={s.newAccountDays} onBlur={(e) => void save({ screening: { newAccountDays: Number(e.target.value) } })} />
            </Field>
          </div>
          <label className="flex items-center gap-3">
            <input type="checkbox" checked={s.flagVac} onChange={(e) => void save({ screening: { flagVac: e.target.checked } })} />
            Flag VAC bans (from other games)
          </label>
          <label className="flex items-center gap-3">
            <input type="checkbox" checked={s.flagPrivateProfile} onChange={(e) => void save({ screening: { flagPrivateProfile: e.target.checked } })} />
            Flag private Steam profiles (many normal players have one, so this is noisy)
          </label>
        </div>
      </Card>

      <Card title="Discord alerts">
        <div className="space-y-4 text-sm">
          <p className="text-neutral-400">
            In Discord: Server Settings → Integrations → Webhooks → New Webhook → pick a private staff channel → Copy Webhook URL.
          </p>
          <div className="flex flex-wrap gap-2">
            <TextInput
              value={hook}
              onChange={(e) => setHook(e.target.value)}
              placeholder={info.discordWebhook ?? 'https://discord.com/api/webhooks/…'}
              className="max-w-xl font-mono"
              autoComplete="off"
            />
            <Button variant="primary" disabled={busy || !hook.trim()} onClick={() => void save({ discordWebhook: hook.trim() }, 'Webhook saved.').then(() => setHook(''))}>
              Save
            </Button>
            {info.discordWebhook && (
              <>
                <Button disabled={busy} onClick={() => void run(() => api.testDiscord('staff')).then((ok) => ok && setMsg('Test message sent. Check Discord.'))}>
                  Send test
                </Button>
                <Button disabled={busy} onClick={() => void save({ discordWebhook: '' }, 'Webhook removed.')}>
                  Remove
                </Button>
              </>
            )}
          </div>
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="mb-1 text-neutral-300">Send an alert when…</legend>
            {Object.entries(info.alertLabels).map(([k, label]) => (
              <label key={k} className="flex items-start gap-3">
                <input type="checkbox" className="mt-0.5" checked={info.alerts[k]} onChange={(e) => void save({ alerts: { [k]: e.target.checked } })} />
                {label}
              </label>
            ))}
          </fieldset>
        </div>
      </Card>

      <Card title="Wipe announcements (public)">
        <div className="space-y-4 text-sm">
          <p className="text-neutral-400">
            A second webhook for a channel your <b>players</b> see (e.g. #wipe-info). Every scheduled wipe, including force-wipe day,
            is announced 24 hours before, 1 hour before (also in-game), and when it's live, with the connect command. Discord shows
            the time in each player's own time zone.
          </p>
          <div className="flex flex-wrap gap-2">
            <TextInput
              value={pubHook}
              onChange={(e) => setPubHook(e.target.value)}
              placeholder={info.publicWebhook ?? 'https://discord.com/api/webhooks/… (public channel)'}
              className="max-w-xl font-mono"
              autoComplete="off"
            />
            <Button variant="primary" disabled={busy || !pubHook.trim()} onClick={() => void save({ publicWebhook: pubHook.trim() }, 'Public webhook saved.').then(() => setPubHook(''))}>
              Save
            </Button>
            {info.publicWebhook && (
              <>
                <Button disabled={busy} onClick={() => void run(() => api.testDiscord('public')).then((ok) => ok && setMsg('Test announcement sent.'))}>
                  Send test
                </Button>
                <Button disabled={busy} onClick={() => void save({ publicWebhook: '' }, 'Public webhook removed.')}>
                  Remove
                </Button>
              </>
            )}
          </div>
          <label className="flex items-center gap-3">
            <input type="checkbox" checked={info.announceWipes} onChange={(e) => void save({ announceWipes: e.target.checked })} />
            Announce scheduled wipes
          </label>
        </div>
      </Card>
      <DiscordBotCard info={info} reload={reload} />
      {msg && <p className="text-sm text-emerald-300">{msg}</p>}
      <ErrorBox message={error} />
    </>
  );
}

function DiscordBotCard({ info, reload }: { info: IntegrationsInfo; reload: () => void }) {
  const b = info.bot;
  const st = info.botStatus;
  const [token, setToken] = useState('');
  const [ids, setIds] = useState({ chatChannelId: b.chatChannelId ?? '', statusChannelId: b.statusChannelId ?? '', modRoleId: b.modRoleId ?? '', adminRoleId: b.adminRoleId ?? '' });
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const save = (bot: Record<string, unknown>, done?: string) =>
    run(async () => {
      await api.saveIntegrations({ bot });
      if (done) setMsg(done);
    }).then(reload);
  // The connection takes a moment: refresh while it's connecting.
  useEffect(() => {
    if (st.state !== 'connecting') return;
    const t = window.setTimeout(reload, 2000);
    return () => window.clearTimeout(t);
  }, [st.state, reload]);
  const tone = { off: 'neutral', connecting: 'warn', ready: 'ok', error: 'bad' } as const;
  const label = { off: 'Off', connecting: 'Connecting…', ready: `Connected${st.botName ? ` as ${st.botName}` : ''}`, error: 'Stopped' };
  const idField = (k: keyof typeof ids, title: string, hint: string) => (
    <Field label={title} hint={hint}>
      <TextInput value={ids[k]} onChange={(e) => setIds({ ...ids, [k]: e.target.value })} placeholder="e.g. 1234567890123456789" className="font-mono" inputMode="numeric" />
    </Field>
  );

  return (
    <Card title="Discord bot" actions={<Badge tone={tone[st.state]}>{label[st.state]}</Badge>}>
      <div className="space-y-4 text-sm">
        <p className="text-neutral-400">
          A bot can do more than webhooks: it mirrors in-game chat to a channel (and back), keeps a live status message up to date, and
          gives your staff slash commands: <code>/status</code>, <code>/players</code>, <code>/kick</code>, <code>/ban</code>,{' '}
          <code>/unban</code>, <code>/say</code> and <code>/restart</code>.
        </p>
        <ol className="list-decimal space-y-1 pl-5 text-neutral-400">
          <li>
            Open the{' '}
            <a className="text-sky-300 underline" href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">
              Discord Developer Portal
            </a>{' '}
            → New Application → <b>Bot</b> → Reset Token, and paste the token below.
          </li>
          <li>
            On the same page, switch on <b>Message Content Intent</b> (needed for the chat bridge).
          </li>
          <li>Save the token, then use the invite link to add the bot to your Discord server.</li>
          <li>
            In Discord, turn on Developer Mode (Settings → Advanced), then right-click channels and roles → <b>Copy ID</b>.
          </li>
        </ol>
        {st.error && <Notice tone="bad">{st.error}</Notice>}
        <div className="flex flex-wrap gap-2">
          <TextInput
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={b.token ? `Saved (${b.token})` : 'Bot token'}
            className="max-w-md font-mono"
            autoComplete="off"
          />
          <Button variant="primary" disabled={busy || !token.trim()} onClick={() => void save({ token: token.trim() }, 'Bot token saved. Connecting…').then(() => setToken(''))}>
            Save token
          </Button>
          {b.token && (
            <>
              <Button disabled={busy} onClick={() => void save({}, 'Reconnecting…')}>
                Reconnect
              </Button>
              <Button disabled={busy} onClick={() => void save({ token: '' }, 'Bot removed.')}>
                Remove
              </Button>
            </>
          )}
        </div>
        {st.inviteUrl && (
          <p>
            <a className="text-sky-300 underline" href={st.inviteUrl} target="_blank" rel="noreferrer">
              Invite the bot to your Discord server
            </a>
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {idField('chatChannelId', 'Chat channel ID', 'In-game global chat shows up here. Messages typed here are sent in-game. Team chat is never shared.')}
          {idField('statusChannelId', 'Status channel ID', 'One message here shows online/offline, players, map and next wipe, updated every minute.')}
          {idField('modRoleId', 'Moderator role ID', 'Can /kick, /ban, /unban and /say.')}
          {idField('adminRoleId', 'Admin role ID', 'Can also /restart. Members with Discord’s Administrator permission always can.')}
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <Button variant="primary" disabled={busy} onClick={() => void save(ids, 'Bot settings saved.')}>
            Save channels and roles
          </Button>
          <label className="flex items-center gap-3">
            <input type="checkbox" checked={b.bridgeChat} onChange={(e) => void save({ bridgeChat: e.target.checked })} />
            Bridge chat between the game and Discord
          </label>
        </div>
        {msg && <p className="text-emerald-300">{msg}</p>}
        <ErrorBox message={error} />
      </div>
    </Card>
  );
}

export function SecurityPage({ role, serverOnline }: { role: UserRole; serverOnline: boolean }) {
  const [integrations, setIntegrations] = useState<IntegrationsInfo | null>(null);
  const isOwner = role === 'owner';
  const reload = useCallback(() => {
    if (isOwner) api.integrations().then(setIntegrations).catch(() => {});
  }, [isOwner]);
  useEffect(reload, [reload]);

  return (
    <div className="space-y-6">
      <ReportsCard />
      <FlaggedCard online={serverOnline} hasSteamKey={isOwner ? !!integrations?.steamApiKey : true} />
      {ROLE_RANK[role] >= ROLE_RANK.admin && <BanListsCard />}
      {isOwner && integrations && <IntegrationsCards info={integrations} reload={reload} />}
    </div>
  );
}
