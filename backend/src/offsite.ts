import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { alert } from './alerts.js';
import { backupEvents, backupsDir, NAME_RE, type BackupInfo } from './backups.js';
import { errorMessage, HttpError } from './errors.js';
import { integrations } from './integrations.js';
import { log } from './logs.js';
import { S3Client } from './s3.js';

/**
 * Off-site copies of backups in S3-compatible storage. Each new backup is uploaded in the
 * background (large ones in 64 MB parts), then the oldest automatic copies beyond `keep` are
 * removed from the bucket. Copies can be downloaded back into the backups folder to restore.
 */
const PART = 64 * 1024 * 1024;

interface Record_ {
  uploadedAt?: number;
  error?: string;
  at: number;
}

const stateFile = () => path.join(backupsDir(), 'offsite.json');
let records: Record<string, Record_> = {};
let loadedFor = '';

function load(): void {
  if (loadedFor === stateFile()) return;
  loadedFor = stateFile();
  try {
    records = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as Record<string, Record_>;
  } catch {
    records = {};
  }
}

function save(): void {
  fs.mkdirSync(backupsDir(), { recursive: true });
  // Forget records of backups that no longer exist anywhere we'd show them (keeps the file small).
  const names = Object.keys(records).sort().reverse();
  for (const n of names.slice(500)) delete records[n];
  fs.writeFileSync(stateFile(), JSON.stringify(records, null, 2));
}

function configured() {
  const o = integrations().offsite;
  return Boolean(o.endpoint && o.bucket && o.accessKeyId && o.secretAccessKey);
}

function client(): S3Client {
  const o = integrations().offsite;
  if (!configured()) throw new HttpError(409, 'Set up off-site storage first.');
  return new S3Client({ endpoint: o.endpoint!, region: o.region, bucket: o.bucket!, accessKeyId: o.accessKeyId!, secretAccessKey: o.secretAccessKey! });
}

const keyFor = (name: string) => `${integrations().offsite.prefix}${name}`;

export const offsite = new EventEmitter();
let current: { name: string; kind: 'upload' | 'download'; done: number; size: number } | null = null;
const queue: string[] = [];

function setProgress(p: typeof current): void {
  current = p;
  offsite.emit('change');
}

export function offsiteState() {
  load();
  return { configured: configured(), enabled: integrations().offsite.enabled, current, queued: [...queue], records };
}

async function readPart(file: string, start: number, end: number): Promise<Buffer> {
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.alloc(end - start);
    let read = 0;
    while (read < buf.length) {
      const { bytesRead } = await fh.read(buf, read, buf.length - read, start + read);
      if (!bytesRead) throw new Error('The backup file got shorter while uploading.');
      read += bytesRead;
    }
    return buf;
  } finally {
    await fh.close();
  }
}

async function upload(name: string): Promise<void> {
  const file = path.join(backupsDir(), name);
  const size = fs.statSync(file).size;
  const s3 = client();
  setProgress({ name, kind: 'upload', done: 0, size });
  if (size <= PART) {
    await s3.put(keyFor(name), await readPart(file, 0, size), 'application/zip');
  } else {
    await s3.putMultipart(keyFor(name), size, (a, b) => readPart(file, a, b), PART, (done) => setProgress({ name, kind: 'upload', done, size }));
  }
  load();
  records[name] = { uploadedAt: Date.now(), at: Date.now() };
  save();
  log('rustdeck', `Off-site copy uploaded: ${name} (${(size / 1024 ** 2).toFixed(1)} MB).`);
  await prune(s3).catch((err) => log('rustdeck', `Off-site cleanup failed: ${errorMessage(err)}`));
}

/** Keeps the newest `keep` automatic backups in the bucket. Manual ones stay. Other files are never touched. */
async function prune(s3: S3Client): Promise<void> {
  const o = integrations().offsite;
  const auto = (await remoteBackups(s3)).filter((b) => b.reason !== 'manual');
  for (const old of auto.slice(o.keep)) {
    await s3.delete(keyFor(old.name));
    log('rustdeck', `Removed old off-site copy ${old.name}.`);
  }
}

async function pump(): Promise<void> {
  if (current) return;
  while (queue.length) {
    const name = queue.shift()!;
    try {
      if (!fs.existsSync(path.join(backupsDir(), name))) continue;
      await upload(name);
    } catch (err) {
      const message = errorMessage(err);
      load();
      records[name] = { ...records[name], error: message, at: Date.now() };
      save();
      log('rustdeck', `Off-site upload of ${name} failed: ${message}`);
      alert('backupFailed', { title: 'Off-site upload failed', description: `${name}: ${message}`, tone: 'bad' });
    } finally {
      setProgress(null);
    }
  }
}

export function queueUpload(nameIn: unknown): void {
  if (typeof nameIn !== 'string' || !NAME_RE.test(nameIn) || !fs.existsSync(path.join(backupsDir(), nameIn))) throw new HttpError(404, 'That backup no longer exists.');
  client(); // throws if not set up
  if (current?.name === nameIn || queue.includes(nameIn)) return;
  queue.push(nameIn);
  offsite.emit('change');
  void pump();
}

backupEvents.on('created', (b: BackupInfo) => {
  const o = integrations().offsite;
  if (!o.enabled || !configured() || (b.reason === 'manual' && !o.uploadManual)) return;
  queue.push(b.name);
  void pump();
});

async function remoteBackups(s3 = client()) {
  const prefix = integrations().offsite.prefix;
  return (await s3.list(prefix))
    .map((o) => ({ ...o, name: o.key.slice(prefix.length) }))
    .map((o) => ({ ...o, m: NAME_RE.exec(o.name) }))
    .filter((o) => o.m !== null)
    .map((o) => ({ name: o.name, size: o.size, lastModified: o.lastModified, reason: o.m![2] }))
    .sort((a, b) => b.name.localeCompare(a.name));
}

export async function listRemote() {
  const local = new Set(fs.existsSync(backupsDir()) ? fs.readdirSync(backupsDir()) : []);
  return (await remoteBackups()).map((b) => ({ ...b, local: local.has(b.name) }));
}

/** Writes, lists and deletes a small test file, so problems show up now instead of at 4 AM. */
export async function testOffsite(): Promise<string> {
  const s3 = client();
  const key = `${integrations().offsite.prefix}rustdeck-test-${Date.now()}.txt`;
  await s3.put(key, Buffer.from('RustDeck connection test. Safe to delete.\n'), 'text/plain');
  const found = (await s3.list(integrations().offsite.prefix)).some((o) => o.key === key);
  await s3.delete(key);
  if (!found) return 'Upload worked, but the test file did not show up in the listing. Check that the key can list the bucket.';
  return 'Upload, listing and delete all work.';
}

/** Copies an off-site backup into the local backups folder, where it can be restored. */
export async function downloadRemote(nameIn: unknown): Promise<void> {
  if (typeof nameIn !== 'string' || !NAME_RE.test(nameIn)) throw new HttpError(400, 'Unknown backup.');
  if (current) throw new HttpError(409, 'Wait for the current off-site transfer to finish.');
  const name = nameIn;
  const dest = path.join(backupsDir(), name);
  if (fs.existsSync(dest)) throw new HttpError(409, 'That backup is already on this machine.');
  const s3 = client();
  fs.mkdirSync(backupsDir(), { recursive: true });
  const tmp = `${dest}.part`;
  setProgress({ name, kind: 'download', done: 0, size: 0 });
  void (async () => {
    try {
      const body = await s3.get(keyFor(name));
      const size = Number(body.headers['content-length'] ?? 0);
      let done = 0;
      let lastEmit = 0;
      body.on('data', (chunk: Buffer) => {
        done += chunk.length;
        if (Date.now() - lastEmit > 1000) {
          lastEmit = Date.now();
          setProgress({ name, kind: 'download', done, size });
        }
      });
      await pipeline(body, fs.createWriteStream(tmp));
      fs.renameSync(tmp, dest);
      log('rustdeck', `Downloaded off-site backup ${name}. It can now be restored from the Backups list.`);
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      log('rustdeck', `Downloading off-site backup ${name} failed: ${errorMessage(err)}`);
    } finally {
      setProgress(null);
    }
  })();
}
