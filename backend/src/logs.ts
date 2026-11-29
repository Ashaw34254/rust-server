import { EventEmitter } from 'node:events';

export type LogSource = 'server' | 'steamcmd' | 'rustdeck' | 'chat' | 'command';

export interface LogLine {
  id: number;
  ts: number;
  source: LogSource;
  text: string;
}

const MAX_LINES = 3000;
const lines: LogLine[] = [];
let nextId = 1;

export const logBus = new EventEmitter();
logBus.setMaxListeners(100);

export function log(source: LogSource, text: string): void {
  const line: LogLine = { id: nextId++, ts: Date.now(), source, text };
  lines.push(line);
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
  logBus.emit('line', line);
}

export function recentLogs(limit = 1500): LogLine[] {
  return lines.slice(-limit);
}
