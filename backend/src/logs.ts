import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { configDir } from './paths.js';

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

/**
 * RustDeck's own messages also go to a file, because at boot RustDeck runs as a background task
 * with no console. The file is C:\ProgramData\RustDeck\rustdeck.log, rotated at 5 MB, with one old copy kept.
 * Game server output is not copied here: Rust writes its own log in the data folder.
 */
const LOG_FILE = path.join(configDir, 'rustdeck.log');
const MAX_FILE_BYTES = 5 * 1024 * 1024;
let fileOk = true;

export function writeLogFile(text: string): void {
  if (!fileOk) return;
  try {
    fs.mkdirSync(configDir, { recursive: true });
    try {
      if (fs.statSync(LOG_FILE).size > MAX_FILE_BYTES) fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
    } catch {
      // no file yet
    }
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${text}\n`);
  } catch {
    fileOk = false; // never let logging take RustDeck down
  }
}

export const logFilePath = LOG_FILE;

export function log(source: LogSource, text: string): void {
  const line: LogLine = { id: nextId++, ts: Date.now(), source, text };
  lines.push(line);
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
  if (source === 'rustdeck' || source === 'steamcmd') writeLogFile(`[${source}] ${text}`);
  logBus.emit('line', line);
}

export function recentLogs(limit = 1500): LogLine[] {
  return lines.slice(-limit);
}
