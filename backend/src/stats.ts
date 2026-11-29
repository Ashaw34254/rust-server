import { EventEmitter } from 'node:events';
import { addSample, type MetricPoint } from './history.js';
import { ProcessMeter } from './procStats.js';
import { rcon } from './rconClient.js';

export interface Sample {
  ts: number;
  players: number;
  maxPlayers: number;
  queued: number;
  joining: number;
  fps: number;
  entities: number;
  /** Uptime reported by the game, in seconds. */
  uptime: number;
  map: string;
  networkIn: number;
  networkOut: number;
  cpuPercent: number | null;
  ramBytes: number | null;
}

export interface Player {
  steamId: string;
  name: string;
  ping: number;
  connectedSeconds: number;
  health: number;
}

export type HistoryPoint = MetricPoint;

const TICK_MS = 5000;
const HISTORY_EVERY_MS = 30_000;

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** Polls serverinfo, playerlist and process usage while the server is online. */
class StatsCollector extends EventEmitter {
  latest: Sample | null = null;
  players: Player[] = [];

  private timer: NodeJS.Timeout | null = null;
  private meter: ProcessMeter | null = null;
  private proc: { cpuPercent: number | null; ramBytes: number } | null = null;
  private tickCount = 0;
  private lastHistoryAt = 0;
  private busy = false;

  start(pid: number): void {
    this.stop();
    this.meter = new ProcessMeter(pid);
    this.tickCount = 0;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.meter = null;
    this.proc = null;
    if (this.latest || this.players.length) {
      this.latest = null;
      this.players = [];
      this.emit('update');
    }
  }

  private async tick(): Promise<void> {
    if (this.busy || !rcon.connected) return;
    this.busy = true;
    const n = this.tickCount++;
    try {
      const meter = this.meter;
      const [info, procUsage, players] = await Promise.all([
        rcon.command('serverinfo', 4000).catch(() => null),
        n % 2 === 0 && meter ? meter.sample() : Promise.resolve(undefined),
        n % 3 === 0 ? rcon.command('playerlist', 4000).catch(() => null) : Promise.resolve(null),
      ]);
      if (!this.timer) return; // stopped while waiting
      if (procUsage !== undefined) this.proc = procUsage;
      if (players !== null) {
        const parsed = parsePlayers(players);
        if (parsed) {
          this.players = parsed;
          this.emit('players', parsed);
        }
      }
      if (info !== null) {
        const parsed = parseServerInfo(info);
        if (parsed) {
          this.latest = { ...parsed, cpuPercent: this.proc?.cpuPercent ?? null, ramBytes: this.proc?.ramBytes ?? null };
          this.recordHistory(this.latest);
        }
      }
      this.emit('update');
    } finally {
      this.busy = false;
    }
  }

  private recordHistory(s: Sample): void {
    if (s.ts - this.lastHistoryAt < HISTORY_EVERY_MS) return;
    this.lastHistoryAt = s.ts;
    const point: HistoryPoint = {
      ts: s.ts,
      players: s.players,
      fps: Math.round(s.fps * 10) / 10,
      cpu: s.cpuPercent,
      ramMb: s.ramBytes === null ? null : Math.round(s.ramBytes / 1024 ** 2),
      entities: s.entities,
    };
    addSample(point); // stored in SQLite, so charts survive RustDeck restarts
    this.emit('history', point);
  }
}

function parseServerInfo(raw: string): Omit<Sample, 'cpuPercent' | 'ramBytes'> | null {
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    return {
      ts: Date.now(),
      players: num(j.Players),
      maxPlayers: num(j.MaxPlayers),
      queued: num(j.Queued),
      joining: num(j.Joining),
      fps: num(j.Framerate),
      entities: num(j.EntityCount),
      uptime: num(j.Uptime),
      map: String(j.Map ?? ''),
      networkIn: num(j.NetworkIn),
      networkOut: num(j.NetworkOut),
    };
  } catch {
    return null;
  }
}

function parsePlayers(raw: string): Player[] | null {
  try {
    const list = JSON.parse(raw) as Record<string, unknown>[];
    if (!Array.isArray(list)) return null;
    return list.map((p) => ({
      steamId: String(p.SteamID ?? ''),
      name: String(p.DisplayName ?? 'Unknown'),
      ping: num(p.Ping),
      connectedSeconds: num(p.ConnectedSeconds),
      health: Math.round(num(p.Health)),
    }));
  } catch {
    return null;
  }
}

export const stats = new StatsCollector();
