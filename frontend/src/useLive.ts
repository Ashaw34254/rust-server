import { useEffect, useState } from 'react';
import { serverQuery } from './api';
import type { HistoryPoint, LiveStats, LogLine, Status } from './types';

const MAX_LOGS = 3000;
const HISTORY_KEEP_MS = 24 * 60 * 60_000;

type Message =
  | { type: 'hello'; status: Status; logs: LogLine[]; stats: LiveStats; history: HistoryPoint[] }
  | { type: 'status'; status: Status }
  | { type: 'log'; line: LogLine }
  | { type: 'stats'; stats: LiveStats }
  | { type: 'history'; point: HistoryPoint };

const emptyStats: LiveStats = { sample: null, players: [] };

/** Live status, stats and logs from the backend over one WebSocket, reconnecting automatically. */
export function useLive() {
  const [status, setStatus] = useState<Status | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [stats, setStats] = useState<LiveStats>(emptyStats);
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let retry: number | undefined;
    const pending: LogLine[] = [];

    // Servers can print thousands of lines while booting, so render in batches.
    const flush = window.setInterval(() => {
      if (!pending.length) return;
      const batch = pending.splice(0);
      setLogs((prev) => {
        const next = prev.concat(batch);
        return next.length > MAX_LOGS ? next.slice(-MAX_LOGS) : next;
      });
    }, 200);

    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws${serverQuery()}`);
      ws.onopen = () => setConnected(true);
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data as string) as Message;
        switch (msg.type) {
          case 'hello':
            pending.length = 0;
            setStatus(msg.status);
            setLogs(msg.logs);
            setStats(msg.stats);
            setHistory(msg.history);
            break;
          case 'status':
            setStatus(msg.status);
            break;
          case 'log':
            pending.push(msg.line);
            break;
          case 'stats':
            setStats(msg.stats);
            break;
          case 'history':
            setHistory((prev) => [...prev.filter((p) => p.ts >= msg.point.ts - HISTORY_KEEP_MS), msg.point]);
            break;
        }
      };
      ws.onclose = () => {
        setConnected(false);
        if (!closed) retry = window.setTimeout(connect, 2000);
      };
    };
    connect();

    return () => {
      closed = true;
      window.clearInterval(flush);
      window.clearTimeout(retry);
      ws?.close();
    };
  }, []);

  return { status, logs, stats, history, connected };
}
