import fs from 'node:fs';
import path from 'node:path';
import { paths } from './paths.js';

/** The activity log: every change, who made it and from where (<home>/audit.log, one JSON object per line). */
const auditFile = () => path.join(paths.home, 'audit.log');

export function audit(entry: { user: string; action: string; ip: string; ok?: boolean }): void {
  try {
    fs.appendFileSync(auditFile(), JSON.stringify({ ts: Date.now(), ok: true, ...entry }) + '\n');
  } catch {
    // auditing must never break a request
  }
}

export function readAudit(limit = 300) {
  try {
    const lines = fs.readFileSync(auditFile(), 'utf8').trim().split('\n');
    return lines
      .slice(-limit)
      .reverse()
      .map((l) => JSON.parse(l) as { ts: number; user: string; action: string; ip: string; ok: boolean });
  } catch {
    return [];
  }
}
