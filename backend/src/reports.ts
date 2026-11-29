import { alert, plain } from './alerts.js';
import { HttpError } from './errors.js';
import { addReport, listReports, openReportCount, reportersAgainst, setReportClosed, type Report } from './history.js';
import { log, logBus, type LogLine } from './logs.js';
import { rcon, type RconBroadcast } from './rconClient.js';
import { refreshAfterReport, screeningFor } from './screening.js';
import { stats } from './stats.js';

/**
 * F7 reports from players. Rust sends each one to RCON as a "Report" message with JSON
 * (PlayerId, PlayerName, TargetId, TargetName, Subject, Message, Type). Cheat reports made with
 * the older `cheatreport` command only show up as a log line ("<name>[<id>] reported <id>: <text>"),
 * so those are picked up too. Reports are kept until a moderator closes them.
 */
const STEAM_ID = /^7656119\d{10}$/;
const nameOf = (id: string) => stats.players.find((p) => p.steamId === id)?.name ?? id;

function record(r: Omit<Report, 'id' | 'closedAt' | 'closedBy'>): void {
  if (!STEAM_ID.test(r.targetId) || !STEAM_ID.test(r.reporterId) || r.targetId === r.reporterId) return;
  // Rust can send the same report twice (RCON + log line): skip exact repeats within a minute.
  const recent = listReports({ targetId: r.targetId, limit: 5 });
  if (recent.some((x) => x.reporterId === r.reporterId && Math.abs(x.ts - r.ts) < 60_000 && (x.message === r.message || !r.message || !x.message))) return;
  addReport(r);
  refreshAfterReport(r.targetId, r.targetName);
  const reporters = reportersAgainst(r.targetId);
  log('rustdeck', `F7 report: ${r.reporterName} reported ${r.targetName} (${r.targetId})${r.type ? ` for ${r.type}` : ''}: ${r.subject || r.message}`);
  alert('reports', {
    title: `F7 report: ${plain(r.targetName)}`,
    description: plain([r.subject, r.message].filter(Boolean).join('\n') || '(no text)'),
    tone: reporters >= 2 ? 'bad' : 'warn',
    fields: [
      { name: 'Reported player', value: `${plain(r.targetName)} (${r.targetId})` },
      { name: 'By', value: `${plain(r.reporterName)} (${r.reporterId})`, inline: true },
      ...(r.type ? [{ name: 'Type', value: plain(r.type), inline: true }] : []),
      ...(reporters >= 2 ? [{ name: 'Reporters (30 days)', value: String(reporters), inline: true }] : []),
    ],
  });
}

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v)).trim();

rcon.on('broadcast', (b: RconBroadcast) => {
  if (b.type !== 'Report') return;
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(b.message) as Record<string, unknown>;
  } catch {
    return;
  }
  const get = (...keys: string[]) => str(keys.map((k) => j[k] ?? j[k.toLowerCase()] ?? j[k[0].toLowerCase() + k.slice(1)]).find((v) => v !== undefined));
  const reporterId = get('PlayerId', 'ReporterId', 'SteamId');
  const targetId = get('TargetId', 'TargetSteamId');
  record({
    ts: Date.now(),
    reporterId,
    reporterName: get('PlayerName', 'ReporterName') || nameOf(reporterId),
    targetId,
    targetName: get('TargetName') || nameOf(targetId),
    type: get('Type'),
    subject: get('Subject'),
    message: get('Message'),
  });
});

const CHEAT_REPORT = /^(.*?)\[(7656119\d{10})\] reported (7656119\d{10}):?\s*(.*)$/;
logBus.on('line', (line: LogLine) => {
  if (line.source !== 'server' || /^\[RCON\]/i.test(line.text)) return;
  const m = CHEAT_REPORT.exec(line.text.trim());
  if (!m) return;
  record({ ts: line.ts, reporterId: m[2], reporterName: m[1].trim() || nameOf(m[2]), targetId: m[3], targetName: nameOf(m[3]), type: 'cheat', subject: 'Cheat report', message: m[4] });
});

// ---------- API ----------

export function reportsView(all: boolean) {
  const reports = listReports({ open: !all, limit: all ? 500 : 300 });
  const counts = new Map<string, number>();
  return {
    open: openReportCount(),
    reports: reports.map((r) => {
      if (!counts.has(r.targetId)) counts.set(r.targetId, reportersAgainst(r.targetId));
      return { ...r, reportersAgainst: counts.get(r.targetId)!, targetFlags: screeningFor(r.targetId)?.flags ?? [], targetOnline: stats.players.some((p) => p.steamId === r.targetId) };
    }),
  };
}

export function closeReport(idIn: unknown, closed: boolean, by: string): void {
  const id = Number(idIn);
  if (!Number.isInteger(id) || !setReportClosed(id, closed, by)) throw new HttpError(404, 'That report no longer exists.');
}

export function reportsAgainst(steamId: string) {
  return listReports({ targetId: steamId, limit: 100 });
}
