import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { alert } from './alerts.js';
import { errorMessage } from './errors.js';
import { log } from './logs.js';
import { paths } from './paths.js';

/**
 * Long-term history in <data folder>/rustdeck.db (SQLite, built into Node):
 *  - metrics:    a sample every 30 s for the last 24 h
 *  - metrics_5m: 5-minute averages for 30 days (older samples are folded into it)
 *  - ops:        results of restarts, wipes, updates, backups…
 *  - sessions:   when each player joined and left (90 days)
 * It also watches for performance problems and sends alerts.
 */
export interface MetricPoint {
  ts: number;
  players: number;
  fps: number;
  cpu: number | null;
  ramMb: number | null;
  entities: number;
}

let db: DatabaseSync | null = null;
let openFor = '';

function open(): DatabaseSync {
  if (db && openFor === paths.home) return db;
  db?.close();
  fs.mkdirSync(paths.home, { recursive: true });
  db = new DatabaseSync(path.join(paths.home, 'rustdeck.db'));
  openFor = paths.home;
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS metrics (ts INTEGER PRIMARY KEY, players INTEGER, fps REAL, cpu REAL, ram_mb REAL, entities INTEGER);
    CREATE TABLE IF NOT EXISTS metrics_5m (ts INTEGER PRIMARY KEY, players INTEGER, fps REAL, cpu REAL, ram_mb REAL, entities INTEGER);
    CREATE TABLE IF NOT EXISTS ops (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, label TEXT, ok INTEGER, message TEXT);
    CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, steam_id TEXT, name TEXT, joined INTEGER, left_at INTEGER);
    CREATE INDEX IF NOT EXISTS sessions_steam ON sessions (steam_id, joined);
    CREATE INDEX IF NOT EXISTS sessions_open ON sessions (left_at);
    CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, steam_id TEXT, name TEXT, channel TEXT, message TEXT);
    CREATE INDEX IF NOT EXISTS chat_steam ON chat (steam_id, ts);
    CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, steam_id TEXT, author TEXT, kind TEXT, text TEXT);
    CREATE INDEX IF NOT EXISTS notes_steam ON notes (steam_id, ts);
    CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, reporter_id TEXT, reporter_name TEXT,
      target_id TEXT, target_name TEXT, type TEXT, subject TEXT, message TEXT, closed_at INTEGER, closed_by TEXT);
    CREATE INDEX IF NOT EXISTS reports_target ON reports (target_id, ts);
    CREATE INDEX IF NOT EXISTS reports_open ON reports (closed_at, ts);
  `);
  return db;
}

/** History must never break the dashboard: failures are logged once and skipped. */
let warned = false;
function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch (err) {
    if (!warned) {
      warned = true;
      log('rustdeck', `History database problem: ${errorMessage(err)}`);
    }
    return fallback;
  }
}

// ---------- metrics ----------

const DAY = 86_400_000;
const FIVE_MIN = 5 * 60_000;

export function addSample(p: MetricPoint): void {
  safe(() => {
    open()
      .prepare('INSERT OR REPLACE INTO metrics (ts, players, fps, cpu, ram_mb, entities) VALUES (?, ?, ?, ?, ?, ?)')
      .run(p.ts, p.players, p.fps, p.cpu, p.ramMb, p.entities);
  }, undefined);
  checkPerformance(p);
}

/** Folds samples older than 24 h into 5-minute averages, and drops data past 30 days. */
export function compact(now = Date.now()): void {
  safe(() => {
    const d = open();
    const cutoff = now - DAY;
    d.exec('BEGIN');
    try {
      d.prepare(
        `INSERT OR REPLACE INTO metrics_5m (ts, players, fps, cpu, ram_mb, entities)
         SELECT (ts / ${FIVE_MIN}) * ${FIVE_MIN}, MAX(players), AVG(fps), AVG(cpu), MAX(ram_mb), MAX(entities)
         FROM metrics WHERE ts < ? GROUP BY ts / ${FIVE_MIN}`,
      ).run(cutoff);
      d.prepare('DELETE FROM metrics WHERE ts < ?').run(cutoff);
      d.prepare('DELETE FROM metrics_5m WHERE ts < ?').run(now - 30 * DAY);
      d.prepare('DELETE FROM sessions WHERE joined < ?').run(now - 90 * DAY);
      d.prepare('DELETE FROM chat WHERE ts < ?').run(now - 30 * DAY);
      // Staff notes, warnings and ban records are kept forever: they are the player's record.
      d.prepare('DELETE FROM ops WHERE id NOT IN (SELECT id FROM ops ORDER BY id DESC LIMIT 1000)').run();
      d.exec('COMMIT');
    } catch (err) {
      d.exec('ROLLBACK');
      throw err;
    }
  }, undefined);
}
setInterval(() => compact(), 60 * 60_000).unref();

export type Range = '24h' | '7d' | '30d';
const RANGES: Record<Range, { span: number; bucket: number }> = {
  '24h': { span: DAY, bucket: 2 * 60_000 },
  '7d': { span: 7 * DAY, bucket: 30 * 60_000 },
  '30d': { span: 30 * DAY, bucket: 2 * 3_600_000 },
};

/**
 * Chart data for a range, at most a few hundred points: players = peak per bucket, the rest are
 * averages (memory = peak). Gaps (server offline) stay gaps.
 */
export function metricsFor(range: Range, now = Date.now()): MetricPoint[] {
  const { span, bucket } = RANGES[range] ?? RANGES['24h'];
  return safe(() => {
    const rows = open()
      .prepare(
        `SELECT (ts / ${bucket}) * ${bucket} AS ts, MAX(players) AS players, AVG(fps) AS fps, AVG(cpu) AS cpu,
                MAX(ram_mb) AS ramMb, MAX(entities) AS entities
         FROM (SELECT * FROM metrics WHERE ts >= ? UNION ALL SELECT * FROM metrics_5m WHERE ts >= ? AND ts < ?)
         GROUP BY ts / ${bucket} ORDER BY ts`,
      )
      .all(now - span, now - span, now - DAY) as unknown as MetricPoint[];
    return rows.map((r) => ({
      ts: Number(r.ts),
      players: Number(r.players),
      fps: Math.round(Number(r.fps) * 10) / 10,
      cpu: r.cpu === null ? null : Math.round(Number(r.cpu) * 10) / 10,
      ramMb: r.ramMb === null ? null : Math.round(Number(r.ramMb)),
      entities: Number(r.entities),
    }));
  }, []);
}

// ---------- operations ----------

export function addOp(label: string, ok: boolean, message: string): void {
  safe(() => open().prepare('INSERT INTO ops (ts, label, ok, message) VALUES (?, ?, ?, ?)').run(Date.now(), label, ok ? 1 : 0, message), undefined);
}

export function recentOps(limit = 100) {
  return safe(
    () =>
      (open().prepare('SELECT ts, label, ok, message FROM ops ORDER BY id DESC LIMIT ?').all(limit) as { ts: number; label: string; ok: number; message: string }[]).map(
        (r) => ({ ts: Number(r.ts), label: r.label, ok: r.ok === 1, message: r.message }),
      ),
    [],
  );
}

// ---------- player sessions ----------

/** Called with each playerlist poll: opens sessions for new players, closes them for leavers. */
export function trackSessions(online: { steamId: string; name: string }[], now = Date.now()): void {
  safe(() => {
    const d = open();
    const open_ = d.prepare('SELECT id, steam_id FROM sessions WHERE left_at IS NULL').all() as { id: number; steam_id: string }[];
    const openIds = new Set(open_.map((s) => s.steam_id));
    const onlineIds = new Set(online.map((p) => p.steamId));
    const close = d.prepare('UPDATE sessions SET left_at = ? WHERE id = ?');
    for (const s of open_) if (!onlineIds.has(s.steam_id)) close.run(now, s.id);
    const add = d.prepare('INSERT INTO sessions (steam_id, name, joined, left_at) VALUES (?, ?, ?, NULL)');
    for (const p of online) if (!openIds.has(p.steamId)) add.run(p.steamId, p.name, now);
  }, undefined);
}

/** The server stopped: everyone still "online" left now. */
export function closeAllSessions(now = Date.now()): void {
  safe(() => open().prepare('UPDATE sessions SET left_at = ? WHERE left_at IS NULL').run(now), undefined);
}

export function sessionsFor(steamId: string, limit = 50) {
  return safe(
    () =>
      (open()
        .prepare('SELECT name, joined, left_at AS leftAt FROM sessions WHERE steam_id = ? ORDER BY joined DESC LIMIT ?')
        .all(steamId, limit) as { name: string; joined: number; leftAt: number | null }[]).map((r) => ({
        name: r.name,
        joined: Number(r.joined),
        leftAt: r.leftAt === null ? null : Number(r.leftAt),
      })),
    [],
  );
}

/** Unique players per day, for the last N days. */
export function uniquePlayersPerDay(days = 30, now = Date.now()) {
  return safe(
    () =>
      (open()
        .prepare(
          `SELECT (joined / ${DAY}) * ${DAY} AS day, COUNT(DISTINCT steam_id) AS players
           FROM sessions WHERE joined >= ? GROUP BY joined / ${DAY} ORDER BY day`,
        )
        .all(now - days * DAY) as { day: number; players: number }[]).map((r) => ({ ts: Number(r.day), players: Number(r.players) })),
    [],
  );
}

// ---------- chat ----------

export function addChat(steamId: string, name: string, channel: string, message: string, ts = Date.now()): void {
  if (!/^7656119\d{10}$/.test(steamId)) return; // server/RCON messages have no player
  safe(() => open().prepare('INSERT INTO chat (ts, steam_id, name, channel, message) VALUES (?, ?, ?, ?, ?)').run(ts, steamId, name, channel, message.slice(0, 500)), undefined);
}

export function chatFor(steamId: string, limit = 200) {
  return safe(
    () =>
      (open().prepare('SELECT ts, name, channel, message FROM chat WHERE steam_id = ? ORDER BY ts DESC LIMIT ?').all(steamId, limit) as {
        ts: number;
        name: string;
        channel: string;
        message: string;
      }[]).map((r) => ({ ...r, ts: Number(r.ts) })),
    [],
  );
}

/** Chat search for moderators: text (case-insensitive), player, channel, and paging back in time. */
export function searchChat(q: { text?: string; steamId?: string; channel?: string; before?: number; limit?: number }) {
  return safe(() => {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (q.text) {
      where.push("message LIKE ? ESCAPE '\\'");
      args.push(`%${q.text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    }
    if (q.steamId) {
      where.push('steam_id = ?');
      args.push(q.steamId);
    }
    if (q.channel) {
      where.push('channel = ?');
      args.push(q.channel);
    }
    if (q.before) {
      where.push('ts < ?');
      args.push(q.before);
    }
    const sql = `SELECT ts, steam_id AS steamId, name, channel, message FROM chat ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ts DESC LIMIT ?`;
    return (open().prepare(sql).all(...args, Math.min(500, q.limit ?? 200)) as { ts: number; steamId: string; name: string; channel: string; message: string }[]).map((r) => ({
      ...r,
      ts: Number(r.ts),
    }));
  }, []);
}

// ---------- staff notes / warnings / moderation record ----------

export type NoteKind = 'note' | 'warning' | 'kick' | 'ban' | 'unban' | 'mute' | 'unmute';

export function addNote(steamId: string, author: string, kind: NoteKind, text: string): number | null {
  return safe(() => {
    const r = open()
      .prepare('INSERT INTO notes (ts, steam_id, author, kind, text) VALUES (?, ?, ?, ?, ?)')
      .run(Date.now(), steamId, author.slice(0, 40), kind, text.slice(0, 1000));
    return Number(r.lastInsertRowid);
  }, null);
}

export function notesFor(steamId: string) {
  return safe(
    () =>
      (open().prepare('SELECT id, ts, author, kind, text FROM notes WHERE steam_id = ? ORDER BY ts DESC').all(steamId) as {
        id: number;
        ts: number;
        author: string;
        kind: NoteKind;
        text: string;
      }[]).map((r) => ({ ...r, id: Number(r.id), ts: Number(r.ts) })),
    [],
  );
}

/** Only staff-written notes and warnings can be deleted. The automatic kick/ban records stay. */
export function deleteNote(steamId: string, id: number): boolean {
  return safe(() => open().prepare("DELETE FROM notes WHERE id = ? AND steam_id = ? AND kind IN ('note', 'warning')").run(id, steamId).changes > 0, false);
}

export function warningCount(steamId: string): number {
  return safe(() => Number((open().prepare("SELECT COUNT(*) AS n FROM notes WHERE steam_id = ? AND kind = 'warning'").get(steamId) as { n: number }).n), 0);
}

// ---------- F7 player reports ----------

export interface Report {
  id: number;
  ts: number;
  reporterId: string;
  reporterName: string;
  targetId: string;
  targetName: string;
  type: string;
  subject: string;
  message: string;
  closedAt: number | null;
  closedBy: string | null;
}

export function addReport(r: Omit<Report, 'id' | 'closedAt' | 'closedBy'>): number | null {
  return safe(() => {
    const res = open()
      .prepare('INSERT INTO reports (ts, reporter_id, reporter_name, target_id, target_name, type, subject, message) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(r.ts, r.reporterId, r.reporterName.slice(0, 64), r.targetId, r.targetName.slice(0, 64), r.type.slice(0, 40), r.subject.slice(0, 200), r.message.slice(0, 2000));
    return Number(res.lastInsertRowid);
  }, null);
}

const REPORT_COLS = `id, ts, reporter_id AS reporterId, reporter_name AS reporterName, target_id AS targetId, target_name AS targetName,
  type, subject, message, closed_at AS closedAt, closed_by AS closedBy`;
const toReport = (r: Record<string, unknown>): Report => ({
  ...(r as unknown as Report),
  id: Number(r.id),
  ts: Number(r.ts),
  closedAt: r.closedAt === null ? null : Number(r.closedAt),
});

export function listReports(filter: { open?: boolean; targetId?: string; limit?: number } = {}): Report[] {
  return safe(() => {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.open) where.push('closed_at IS NULL');
    if (filter.targetId) {
      where.push('target_id = ?');
      args.push(filter.targetId);
    }
    const sql = `SELECT ${REPORT_COLS} FROM reports ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ts DESC LIMIT ?`;
    return (open().prepare(sql).all(...args, filter.limit ?? 300) as Record<string, unknown>[]).map(toReport);
  }, []);
}

export function setReportClosed(id: number, closed: boolean, by: string): boolean {
  return safe(
    () =>
      open()
        .prepare('UPDATE reports SET closed_at = ?, closed_by = ? WHERE id = ?')
        .run(closed ? Date.now() : null, closed ? by.slice(0, 40) : null, id).changes > 0,
    false,
  );
}

/** How many different players reported this one in the last `days` days. */
export function reportersAgainst(targetId: string, days = 30): number {
  return safe(
    () =>
      Number(
        (open().prepare('SELECT COUNT(DISTINCT reporter_id) AS n FROM reports WHERE target_id = ? AND ts >= ?').get(targetId, Date.now() - days * DAY) as { n: number }).n,
      ),
    0,
  );
}

export function openReportCount(): number {
  return safe(() => Number((open().prepare('SELECT COUNT(*) AS n FROM reports WHERE closed_at IS NULL').get() as { n: number }).n), 0);
}

// ---------- performance alerts ----------

/**
 * Watches for trouble and alerts (each kind at most once an hour):
 *  - FPS under 15 for 5 minutes straight (players feel lag)
 *  - the server using more than 90% of this machine's memory
 *  - under 5 GB free disk on the data drive (updates and backups will fail)
 */
const lastAlert = new Map<string, number>();
const lowFpsSince: { ts: number | null } = { ts: null };

function perfAlert(kind: string, title: string, description: string): void {
  if (Date.now() - (lastAlert.get(kind) ?? 0) < 3_600_000) return;
  lastAlert.set(kind, Date.now());
  log('rustdeck', `▲ ${title}: ${description}`);
  alert('performance', { title, description, tone: 'warn' });
}

function checkPerformance(p: MetricPoint): void {
  if (p.fps > 0 && p.fps < 15) {
    lowFpsSince.ts ??= p.ts;
    if (p.ts - lowFpsSince.ts >= 5 * 60_000) {
      perfAlert(
        'fps',
        'Server FPS is low',
        `Server FPS has been under 15 for 5 minutes (now ${Math.round(p.fps)}). Players will feel lag. Common fixes: restart the server, look for a heavy plugin, or lower max players / map size.`,
      );
    }
  } else {
    lowFpsSince.ts = null;
  }

  const totalMb = os.totalmem() / 1024 ** 2;
  if (p.ramMb && p.ramMb > totalMb * 0.9) {
    perfAlert(
      'ram',
      'Server memory almost full',
      `Rust is using ${Math.round(p.ramMb / 1024)} GB of ${Math.round(totalMb / 1024)} GB. If it runs out, the server can crash. A restart frees memory. Long-term: a smaller map or more RAM.`,
    );
  }
}

setInterval(() => {
  fs.promises
    .statfs(path.parse(paths.home).root)
    .then((s) => {
      const freeGb = (s.bavail * s.bsize) / 1024 ** 3;
      if (freeGb < 5) {
        perfAlert('disk', 'Disk space low', `Only ${freeGb.toFixed(1)} GB is free. Rust updates and backups will start failing. Delete old backups or free up space.`);
      }
    })
    .catch(() => {});
}, 15 * 60_000).unref();
