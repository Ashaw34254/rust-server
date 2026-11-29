import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { openProfile } from '../components/PlayerProfile';
import type { ChatLine, ChatModConfig, MuteInfo, UserRole } from '../types';
import { ROLE_RANK } from '../types';
import { Badge, Button, Card, ErrorBox, Field, TextInput, inputClass, useAction } from '../ui';

const when = (ts: number) => new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function SearchCard() {
  const [text, setText] = useState('');
  const [steamId, setSteamId] = useState('');
  const [channel, setChannel] = useState('');
  const [lines, setLines] = useState<ChatLine[] | null>(null);
  const [more, setMore] = useState(false);
  const { busy, error, run } = useAction();
  const PAGE = 200;

  const search = (before?: number) =>
    run(async () => {
      const found = await api.chatSearch({ q: text.trim(), steamId: steamId.trim(), channel, before });
      setLines((prev) => (before && prev ? [...prev, ...found] : found));
      setMore(found.length === PAGE);
    });
  useEffect(() => {
    void search(); // first load only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Card title="Chat log">
      <form
        className="mb-4 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <div className="min-w-48 flex-1">
          <Field label="Contains">
            <TextInput value={text} onChange={(e) => setText(e.target.value)} placeholder="Any words" />
          </Field>
        </div>
        <div className="w-52">
          <Field label="Player SteamID">
            <TextInput value={steamId} onChange={(e) => setSteamId(e.target.value.replace(/\D/g, ''))} placeholder="7656119…" inputMode="numeric" />
          </Field>
        </div>
        <div className="w-32">
          <Field label="Channel">
            <select value={channel} onChange={(e) => setChannel(e.target.value)} className={inputClass}>
              <option value="">All</option>
              <option value="Global">Global</option>
              <option value="Team">Team</option>
            </select>
          </Field>
        </div>
        <Button variant="primary" type="submit" disabled={busy}>
          Search
        </Button>
      </form>
      {lines &&
        (lines.length === 0 ? (
          <p className="text-sm text-neutral-500">No messages found. Chat is kept for 30 days.</p>
        ) : (
          <>
            <ul className="max-h-[32rem] space-y-1 overflow-auto font-mono text-xs">
              {lines.map((l, i) => (
                <li key={`${l.ts}-${i}`} className="break-words">
                  <span className="text-neutral-600">{when(l.ts)}</span> <span className="text-neutral-500">[{l.channel}]</span>{' '}
                  <button className="text-sky-300 hover:underline" onClick={() => openProfile(l.steamId)}>
                    {l.name}
                  </button>
                  : <span className="whitespace-pre-wrap text-neutral-200">{l.message}</span>
                </li>
              ))}
            </ul>
            {more && (
              <Button className="mt-3" disabled={busy} onClick={() => void search(lines[lines.length - 1].ts)}>
                Older messages
              </Button>
            )}
          </>
        ))}
      <ErrorBox message={error} />
    </Card>
  );
}

function MutesCard() {
  const [mutes, setMutes] = useState<MuteInfo[] | null>(null);
  const { busy, error, run } = useAction();
  const reload = useCallback(() => {
    api.mutes().then(setMutes).catch(() => {});
  }, []);
  useEffect(() => {
    reload();
    const t = window.setInterval(reload, 30_000);
    return () => window.clearInterval(t);
  }, [reload]);
  if (!mutes) return null;
  return (
    <Card title={`Muted players (${mutes.length})`}>
      {mutes.length === 0 ? (
        <p className="text-sm text-neutral-500">Nobody is muted. Mute someone from their profile, or let the chat filter do it.</p>
      ) : (
        <ul className="divide-y divide-neutral-800 text-sm">
          {mutes.map((m) => (
            <li key={m.steamId} className="flex flex-wrap items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <button className="font-medium text-sky-300 hover:underline" onClick={() => openProfile(m.steamId)}>
                  {m.name}
                </button>{' '}
                <span className="text-neutral-400">{m.reason}</span>
                <p className="text-xs text-neutral-500">
                  by {m.by} · {m.until ? `until ${when(m.until)}` : 'until unmuted'}
                </p>
              </div>
              <Button disabled={busy} onClick={() => void run(() => api.unmute(m.steamId)).then(reload)}>
                Unmute
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ErrorBox message={error} />
    </Card>
  );
}

function FilterCard() {
  const [cfg, setCfg] = useState<ChatModConfig | null>(null);
  const [words, setWords] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => {
    api
      .chatMod()
      .then((c) => {
        setCfg(c);
        setWords(c.words.join('\n'));
      })
      .catch(() => {});
  }, []);
  if (!cfg) return null;
  const num = (v: string) => Math.max(0, Math.round(Number(v) || 0));
  const save = () =>
    run(async () => {
      const saved = await api.saveChatMod({ ...cfg, words: words.split('\n').map((w) => w.trim()).filter(Boolean) });
      setCfg(saved);
      setWords(saved.words.join('\n'));
      setMsg('Saved.');
    });

  return (
    <Card title="Chat filter" actions={<Badge tone={cfg.enabled ? 'ok' : 'neutral'}>{cfg.enabled ? 'On' : 'Off'}</Badge>}>
      <div className="space-y-4 text-sm">
        <p className="text-neutral-400">
          Rust shows a message before RustDeck sees it, so the filter can't hide it. It acts afterwards instead: a filtered word counts as a
          strike, and enough strikes mute or kick the player. Filtered messages are never copied to Discord. Owners and moderators set in
          Rust (Players tab) can be left out.
        </p>
        <label className="flex items-center gap-3">
          <input type="checkbox" checked={cfg.enabled} onChange={(e) => setCfg({ ...cfg, enabled: e.target.checked })} />
          Use the chat filter
        </label>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Filtered words" hint='One per line. Whole words only, so "ass" does not match "class". Use * for any letters, e.g. "fuck*". Look-alikes like "sh1t" match too.'>
            <textarea value={words} onChange={(e) => setWords(e.target.value)} rows={8} className={`${inputClass} font-mono`} spellCheck={false} />
          </Field>
          <div className="space-y-3">
            <Field label="Then">
              <select value={cfg.action} onChange={(e) => setCfg({ ...cfg, action: e.target.value as ChatModConfig['action'] })} className={inputClass}>
                <option value="mute">Mute the player</option>
                <option value="kick">Kick the player</option>
                <option value="log">Only note it on their profile and alert staff</option>
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="After this many strikes">
                <TextInput type="number" min={1} max={10} value={cfg.strikes} onChange={(e) => setCfg({ ...cfg, strikes: num(e.target.value) })} />
              </Field>
              <Field label="Within (minutes)">
                <TextInput type="number" min={1} max={1440} value={cfg.strikeWindowMinutes} onChange={(e) => setCfg({ ...cfg, strikeWindowMinutes: num(e.target.value) })} />
              </Field>
              <Field label="Mute length (minutes)">
                <TextInput type="number" min={1} max={10080} value={cfg.muteMinutes} onChange={(e) => setCfg({ ...cfg, muteMinutes: num(e.target.value) })} />
              </Field>
            </div>
            <label className="flex items-start gap-3">
              <input type="checkbox" className="mt-0.5" checked={cfg.spam.enabled} onChange={(e) => setCfg({ ...cfg, spam: { ...cfg.spam, enabled: e.target.checked } })} />
              <span>
                Also act on spam: the same message{' '}
                <input
                  type="number"
                  min={2}
                  max={20}
                  value={cfg.spam.repeats}
                  onChange={(e) => setCfg({ ...cfg, spam: { ...cfg.spam, repeats: num(e.target.value) } })}
                  className="w-14 rounded border border-neutral-800 bg-neutral-950 px-1"
                />{' '}
                times within{' '}
                <input
                  type="number"
                  min={5}
                  max={300}
                  value={cfg.spam.seconds}
                  onChange={(e) => setCfg({ ...cfg, spam: { ...cfg.spam, seconds: num(e.target.value) } })}
                  className="w-16 rounded border border-neutral-800 bg-neutral-950 px-1"
                />{' '}
                seconds
              </span>
            </label>
            <label className="flex items-center gap-3">
              <input type="checkbox" checked={cfg.announce} onChange={(e) => setCfg({ ...cfg, announce: e.target.checked })} />
              Say in chat when someone is muted
            </label>
            <label className="flex items-center gap-3">
              <input type="checkbox" checked={cfg.exemptStaff} onChange={(e) => setCfg({ ...cfg, exemptStaff: e.target.checked })} />
              Never filter Rust owners and moderators
            </label>
          </div>
        </div>
        <Button variant="primary" disabled={busy} onClick={() => void save()}>
          Save filter
        </Button>
        {msg && <p className="text-emerald-300">{msg}</p>}
        <ErrorBox message={error} />
      </div>
    </Card>
  );
}

export function ChatPage({ role }: { role: UserRole }) {
  return (
    <div className="space-y-6">
      <SearchCard />
      <MutesCard />
      {ROLE_RANK[role] >= ROLE_RANK.admin && <FilterCard />}
    </div>
  );
}
