import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { LogLine, Status } from '../types';

const sources = [
  { id: 'all', label: 'All' },
  { id: 'server', label: 'Server' },
  { id: 'chat', label: 'Chat' },
  { id: 'command', label: 'Commands' },
  { id: 'steamcmd', label: 'SteamCMD' },
  { id: 'rustdeck', label: 'RustDeck' },
] as const;

const sourceColor: Record<LogLine['source'], string> = {
  server: 'text-neutral-200',
  chat: 'text-emerald-300',
  command: 'text-amber-200',
  steamcmd: 'text-sky-300',
  rustdeck: 'text-rust-500',
};

const SUGGESTIONS: [string, string][] = [
  ['say ', 'Message everyone in chat'],
  ['status', 'Server and player summary'],
  ['serverinfo', 'Stats as JSON'],
  ['playerlist', 'Online players as JSON'],
  ['server.save', 'Save the world now'],
  ['kick ', 'kick <name or SteamID> "reason"'],
  ['ban ', 'ban <name or SteamID> "reason"'],
  ['unban ', 'unban <SteamID>'],
  ['banlistex', 'List bans with reasons'],
  ['ownerid ', 'ownerid <SteamID> "name": make an admin'],
  ['moderatorid ', 'moderatorid <SteamID> "name": make a moderator'],
  ['env.time ', 'Set time of day (0–24)'],
  ['weather.load ', 'weather.load Clear / Storm / Fog'],
  ['global.teleport2me ', 'Teleport a player to you'],
  ['oxide.version', 'Show Oxide version'],
];

const HISTORY_KEY = 'rustdeck.commandHistory';

function CommandBar({ enabled }: { enabled: boolean }) {
  const [value, setValue] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]') as string[];
    } catch {
      return [];
    }
  });
  const [cursor, setCursor] = useState<number | null>(null);

  const send = async () => {
    const cmd = value.trim();
    if (!cmd || sending) return;
    setSending(true);
    setError(null);
    const next = [...history.filter((h) => h !== cmd), cmd].slice(-50);
    setHistory(next);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    setCursor(null);
    setValue('');
    try {
      await api.command(cmd);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void send();
    } else if (e.key === 'ArrowUp' && history.length) {
      e.preventDefault();
      const i = cursor === null ? history.length - 1 : Math.max(0, cursor - 1);
      setCursor(i);
      setValue(history[i]);
    } else if (e.key === 'ArrowDown' && cursor !== null) {
      e.preventDefault();
      const i = cursor + 1;
      if (i >= history.length) {
        setCursor(null);
        setValue('');
      } else {
        setCursor(i);
        setValue(history[i]);
      }
    }
  };

  return (
    <div>
      <div className="flex gap-2">
        <span className="grid place-items-center rounded-lg bg-neutral-900 px-3 font-mono text-sm text-neutral-500">&gt;</span>
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKeyDown}
          disabled={!enabled}
          list="rcon-suggestions"
          maxLength={500}
          placeholder={enabled ? 'Type a server command, e.g. say Hello everyone  (↑/↓ for history)' : 'Start the server to send commands'}
          className="flex-1 rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-2 font-mono text-sm outline-none focus:border-neutral-600 disabled:opacity-50"
          aria-label="Server command"
        />
        <datalist id="rcon-suggestions">
          {SUGGESTIONS.map(([cmd, hint]) => (
            <option key={cmd} value={cmd}>
              {hint}
            </option>
          ))}
        </datalist>
        <button
          onClick={() => void send()}
          disabled={!enabled || sending || !value.trim()}
          className="rounded-lg bg-rust-500 px-4 py-2 text-sm font-medium text-white hover:bg-rust-600 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {sending ? 'Sending…' : 'Send'}
        </button>
      </div>
      {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
    </div>
  );
}

export function ConsolePage({ logs, status, canSend }: { logs: LogLine[]; status: Status; canSend: boolean }) {
  const [source, setSource] = useState<(typeof sources)[number]['id']>('all');
  const [filter, setFilter] = useState('');
  const [follow, setFollow] = useState(true);
  const box = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return logs.filter((l) => (source === 'all' || l.source === source) && (!q || l.text.toLowerCase().includes(q)));
  }, [logs, source, filter]);

  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [shown, follow]);

  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (atBottom !== follow) setFollow(atBottom);
  };

  const online = status.server.state === 'online';
  const consoleReady = online && status.server.rconConnected;

  return (
    <div className="flex h-[calc(100vh-8.5rem)] flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {sources.map((s) => (
          <button
            key={s.id}
            onClick={() => setSource(s.id)}
            className={`rounded-lg px-3 py-1.5 text-sm ${source === s.id ? 'bg-neutral-700 text-white' : 'bg-neutral-900 text-neutral-400 hover:text-white'}`}
          >
            {s.label}
          </button>
        ))}
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter lines…"
          className="ml-auto w-64 rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm outline-none focus:border-neutral-600"
        />
        {!follow && (
          <button onClick={() => setFollow(true)} className="rounded-lg bg-rust-500 px-3 py-1.5 text-sm text-white">
            Jump to latest
          </button>
        )}
      </div>
      <div
        ref={box}
        onScroll={onScroll}
        className="flex-1 overflow-auto rounded-xl border border-neutral-800 bg-black/60 p-3 font-mono text-xs leading-5"
      >
        {shown.length === 0 ? (
          <p className="text-neutral-500">No log lines yet.</p>
        ) : (
          shown.map((l) => (
            <div key={l.id} className="flex gap-3 whitespace-pre-wrap break-all">
              <span className="shrink-0 text-neutral-600">{new Date(l.ts).toLocaleTimeString()}</span>
              <span className={sourceColor[l.source]}>{l.text}</span>
            </div>
          ))
        )}
      </div>
      {canSend ? (
        <CommandBar enabled={consoleReady} />
      ) : (
        <p className="text-xs text-neutral-500">Moderators can read the console. Sending commands needs the admin role.</p>
      )}
      {online && !status.server.rconConnected && (
        <p className="text-xs text-amber-300">
          ▲ The server is up but RustDeck can't reach its console (RCON). If you changed the RCON password, restart the server.
        </p>
      )}
    </div>
  );
}
