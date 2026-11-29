import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { errorMessage, HttpError } from './errors.js';
import { isServerInstalled, jobs } from './installer.js';
import { log } from './logs.js';
import { announceOp, backupOp, commandOp, ops, restartOp, updateOp, wipeOp } from './ops.js';
import { paths } from './paths.js';

/**
 * Scheduled tasks, stored in <home>/schedule.json. Times are in the machine's local time zone,
 * except force-wipe day, which follows Facepunch: the first Thursday of the month. From
 * 18:00 UTC (2 PM US Eastern in summer) RustDeck waits for the new build, for up to 8 hours.
 */
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time must be HH:MM');
const warn = z.number().int().min(0).max(60);

const whenSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('daily'), time: hhmm, days: z.array(z.number().int().min(0).max(6)).max(7) }),
  z.object({ kind: z.literal('interval'), hours: z.number().min(0.25).max(24 * 31) }),
  z.object({ kind: z.literal('forcewipe') }),
]);

const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('restart'), warnMinutes: warn }),
  z.object({ type: z.literal('backup') }),
  z.object({ type: z.literal('wipe'), blueprints: z.boolean(), newSeed: z.boolean(), warnMinutes: warn, update: z.boolean() }),
  z.object({ type: z.literal('update'), warnMinutes: warn }),
  z.object({ type: z.literal('say'), message: z.string().min(1).max(300).regex(/^[^\r\n]*$/) }),
  z.object({ type: z.literal('command'), command: z.string().min(1).max(500).regex(/^[^\r\n]*$/) }),
]);

const taskInput = z.object({
  name: z.string().min(1).max(60),
  enabled: z.boolean(),
  when: whenSchema,
  action: actionSchema,
});

export type TaskInput = z.infer<typeof taskInput>;
export interface Task extends TaskInput {
  id: string;
  createdAt: number;
  lastRun: number | null;
  lastResult: { ok: boolean; message: string; at: number } | null;
}

const FORCEWIPE_UTC_HOUR = 18;
const FORCEWIPE_WAIT_MS = 8 * 3_600_000;
const scheduleFile = () => path.join(paths.home, 'schedule.json');

let tasks: Task[] = [];
let loadedFor = '';

function defaults(): Task[] {
  const base = { createdAt: Date.now(), lastRun: null, lastResult: null };
  return [
    { ...base, id: crypto.randomUUID(), name: 'Nightly backup', enabled: true, when: { kind: 'daily', time: '04:00', days: [] }, action: { type: 'backup' } },
    { ...base, id: crypto.randomUUID(), name: 'Daily restart', enabled: false, when: { kind: 'daily', time: '05:00', days: [] }, action: { type: 'restart', warnMinutes: 10 } },
    {
      ...base,
      id: crypto.randomUUID(),
      name: 'Force wipe day',
      enabled: false,
      when: { kind: 'forcewipe' },
      action: { type: 'wipe', blueprints: false, newSeed: true, warnMinutes: 15, update: true },
    },
    { ...base, id: crypto.randomUUID(), name: 'Check for Rust updates', enabled: false, when: { kind: 'interval', hours: 6 }, action: { type: 'update', warnMinutes: 10 } },
  ];
}

function ensureLoaded(): void {
  if (loadedFor === paths.home) return;
  loadedFor = paths.home;
  try {
    tasks = JSON.parse(fs.readFileSync(scheduleFile(), 'utf8')) as Task[];
  } catch {
    tasks = defaults();
    save();
  }
}

function save(): void {
  fs.mkdirSync(paths.home, { recursive: true });
  const tmp = `${scheduleFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(tasks, null, 2));
  fs.renameSync(tmp, scheduleFile());
}

// ---------- time slots ----------

function atLocal(day: Date, time: string): number {
  const [h, m] = time.split(':').map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0).getTime();
}

function firstThursdayUtc(year: number, month: number): number {
  const first = new Date(Date.UTC(year, month, 1));
  const offset = (4 - first.getUTCDay() + 7) % 7; // 4 = Thursday
  return Date.UTC(year, month, 1 + offset, FORCEWIPE_UTC_HOUR, 0, 0);
}

/** The most recent scheduled time at or before `now`, if any (for daily and force-wipe tasks). */
function prevSlot(task: Task, now: number): number | null {
  const w = task.when;
  if (w.kind === 'daily') {
    const today = new Date(now);
    for (let i = 0; i >= -7; i--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
      const t = atLocal(d, w.time);
      if (t <= now && (w.days.length === 0 || w.days.includes(d.getDay()))) return t;
    }
    return null;
  }
  if (w.kind === 'forcewipe') {
    const d = new Date(now);
    const thisMonth = firstThursdayUtc(d.getUTCFullYear(), d.getUTCMonth());
    return thisMonth <= now ? thisMonth : firstThursdayUtc(d.getUTCFullYear(), d.getUTCMonth() - 1);
  }
  return null;
}

export function nextRun(task: Task, now = Date.now()): number | null {
  const w = task.when;
  if (w.kind === 'interval') return (task.lastRun ?? task.createdAt) + w.hours * 3_600_000;
  if (w.kind === 'daily') {
    const today = new Date(now);
    for (let i = 0; i <= 7; i++) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
      const t = atLocal(d, w.time);
      if (t > now && (w.days.length === 0 || w.days.includes(d.getDay()))) return t;
    }
    return null;
  }
  const d = new Date(now);
  const thisMonth = firstThursdayUtc(d.getUTCFullYear(), d.getUTCMonth());
  return thisMonth > now ? thisMonth : firstThursdayUtc(d.getUTCFullYear(), d.getUTCMonth() + 1);
}

/** The slot that should run now, or null. Missed slots are skipped once they are too old. */
function dueSlot(task: Task, now: number): number | null {
  const since = Math.max(task.lastRun ?? 0, task.createdAt);
  if (task.when.kind === 'interval') {
    const next = nextRun(task, now)!;
    return now >= next ? now : null;
  }
  const slot = prevSlot(task, now);
  if (slot === null || slot <= since) return null;
  const lateLimit = task.when.kind === 'forcewipe' ? FORCEWIPE_WAIT_MS : 30 * 60_000;
  return now - slot <= lateLimit ? slot : null;
}

// ---------- running ----------

function startAction(task: Task, slot: number): Promise<void> | string {
  const a = task.action;
  switch (a.type) {
    case 'restart':
      return restartOp(a.warnMinutes, task.name);
    case 'backup':
      return backupOp('scheduled');
    case 'update':
      return updateOp(a.warnMinutes, task.name);
    case 'wipe':
      return wipeOp(
        task.when.kind === 'forcewipe'
          ? { ...a, update: true, waitForUpdateUntil: slot + FORCEWIPE_WAIT_MS }
          : a,
        task.name,
      );
    case 'say':
      announceOp(a.message);
      return 'Message sent.';
    case 'command':
      return commandOp(a.command).then(() => undefined);
  }
}

async function execute(task: Task, slot: number): Promise<void> {
  task.lastRun = slot;
  save();
  try {
    const r = startAction(task, slot);
    if (typeof r !== 'string') await r;
    task.lastResult =
      typeof r === 'string'
        ? { ok: true, message: r, at: Date.now() }
        : { ok: ops.last?.ok ?? true, message: ops.last?.message ?? 'Done.', at: Date.now() };
  } catch (err) {
    task.lastResult = { ok: false, message: errorMessage(err), at: Date.now() };
    log('rustdeck', `Scheduled task "${task.name}" failed: ${errorMessage(err)}`);
  }
  save();
}

function tick(): void {
  ensureLoaded();
  if (!isServerInstalled()) return;
  const now = Date.now();
  for (const task of tasks) {
    if (!task.enabled) continue;
    const slot = dueSlot(task, now);
    if (slot === null) continue;
    // Busy with something else: try again next tick (until the slot is too old).
    if (ops.current || jobs.current) continue;
    log('rustdeck', `Running scheduled task "${task.name}".`);
    void execute(task, slot);
    return; // one at a time
  }
}

setInterval(tick, 20_000).unref();

// ---------- API helpers ----------

export function listTasks() {
  ensureLoaded();
  return {
    tasks: tasks.map((t) => ({ ...t, nextRun: t.enabled ? nextRun(t) : null })),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    utcOffsetMinutes: -new Date().getTimezoneOffset(),
  };
}

function parseInput(body: unknown): TaskInput {
  const r = taskInput.safeParse(body);
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; '));
  if (r.data.when.kind === 'forcewipe' && r.data.action.type !== 'wipe') {
    throw new HttpError(400, 'Force-wipe day tasks must be wipes.');
  }
  return r.data;
}

export function createTask(body: unknown): Task {
  ensureLoaded();
  const task: Task = { ...parseInput(body), id: crypto.randomUUID(), createdAt: Date.now(), lastRun: null, lastResult: null };
  tasks.push(task);
  save();
  return task;
}

export function updateTask(id: string, body: unknown): Task {
  ensureLoaded();
  const task = tasks.find((t) => t.id === id);
  if (!task) throw new HttpError(404, 'That task no longer exists.');
  const input = parseInput({ ...task, ...(body as object) });
  const scheduleChanged = JSON.stringify(input.when) !== JSON.stringify(task.when) || (input.enabled && !task.enabled);
  Object.assign(task, input);
  // A changed or re-enabled schedule shouldn't fire for a slot that already passed.
  if (scheduleChanged) task.createdAt = Date.now();
  save();
  return task;
}

export function deleteTask(id: string): void {
  ensureLoaded();
  const before = tasks.length;
  tasks = tasks.filter((t) => t.id !== id);
  if (tasks.length === before) throw new HttpError(404, 'That task no longer exists.');
  save();
}

/** Runs a task right now (outside its schedule). Force-wipe tasks wipe without waiting for an update. */
export function runTaskNow(id: string): void {
  ensureLoaded();
  const task = tasks.find((t) => t.id === id);
  if (!task) throw new HttpError(404, 'That task no longer exists.');
  const copy: Task = task.when.kind === 'forcewipe' ? { ...task, when: { kind: 'daily', time: '00:00', days: [] } } : task;
  const r = startAction(copy, Date.now());
  if (typeof r !== 'string') {
    r.then(
      () => {
        task.lastResult = { ok: ops.last?.ok ?? true, message: ops.last?.message ?? 'Done.', at: Date.now() };
        save();
      },
      (err) => {
        task.lastResult = { ok: false, message: errorMessage(err), at: Date.now() };
        save();
      },
    );
  }
}
