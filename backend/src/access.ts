import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { generate } from 'selfsigned';
import { HttpError } from './errors.js';
import { configDir } from './paths.js';

/**
 * Login and remote access. Everything here is machine-wide (configDir), not per data folder.
 * - Password: scrypt hash.
 * - Sessions: stateless signed cookies. Changing the password or "sign out everywhere"
 *   bumps `sessionVersion`, which invalidates every existing cookie.
 * - Remote access: an HTTPS listener on 0.0.0.0 with a self-signed certificate.
 */
interface AccessConfig {
  passwordHash: string | null;
  secret: string;
  sessionVersion: number;
  remoteEnabled: boolean;
  remotePort: number;
}

const accessFile = () => path.join(configDir, 'access.json');
const certFile = () => path.join(configDir, 'dashboard-cert.pem');
const keyFile = () => path.join(configDir, 'dashboard-key.pem');

export const SESSION_COOKIE = 'rustdeck_session';
const SESSION_DAYS = 14;
const MIN_PASSWORD = 10;

let config: AccessConfig;

function save(): void {
  fs.mkdirSync(configDir, { recursive: true });
  const tmp = `${accessFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, accessFile());
}

export function loadAccess(): void {
  let stored: Partial<AccessConfig> = {};
  try {
    stored = JSON.parse(fs.readFileSync(accessFile(), 'utf8')) as Partial<AccessConfig>;
  } catch {
    // first run
  }
  config = {
    passwordHash: stored.passwordHash ?? null,
    secret: stored.secret ?? crypto.randomBytes(32).toString('base64url'),
    sessionVersion: stored.sessionVersion ?? 1,
    remoteEnabled: stored.remoteEnabled ?? false,
    remotePort: stored.remotePort ?? 8443,
  };
  // Remote access without a password must never be on.
  if (!config.passwordHash) config.remoteEnabled = false;
  save();
}

export function accessState() {
  return {
    passwordSet: config.passwordHash !== null,
    remoteEnabled: config.remoteEnabled,
    remotePort: config.remotePort,
  };
}

// ---------- passwords ----------

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function checkPassword(password: string): boolean {
  if (!config.passwordHash) return false;
  const [, saltHex, hashHex] = config.passwordHash.split('$');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

export function validateNewPassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    throw new HttpError(400, `The password must be at least ${MIN_PASSWORD} characters.`);
  }
  if (password.length > 200) throw new HttpError(400, 'The password is too long.');
  return password;
}

/** First-time setup (no password yet) or a change, which needs the current password. */
export function setPassword(newPassword: unknown, currentPassword: unknown): void {
  const pw = validateNewPassword(newPassword);
  if (config.passwordHash && (typeof currentPassword !== 'string' || !checkPassword(currentPassword))) {
    throw new HttpError(403, 'The current password is wrong.');
  }
  config.passwordHash = hashPassword(pw);
  config.sessionVersion++;
  save();
}

// ---------- login rate limiting ----------

const failures = new Map<string, { count: number; first: number }>();
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 5;

export function login(password: unknown, ip: string): string {
  const now = Date.now();
  const f = failures.get(ip);
  if (f && now - f.first < WINDOW_MS && f.count >= MAX_FAILURES) {
    const mins = Math.ceil((WINDOW_MS - (now - f.first)) / 60_000);
    throw new HttpError(429, `Too many wrong passwords. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
  }
  if (typeof password !== 'string' || !checkPassword(password)) {
    if (!f || now - f.first >= WINDOW_MS) failures.set(ip, { count: 1, first: now });
    else f.count++;
    throw new HttpError(401, 'Wrong password.');
  }
  failures.delete(ip);
  return createSession();
}

// ---------- sessions ----------

function sign(payload: string): string {
  return crypto.createHmac('sha256', config.secret).update(payload).digest('base64url');
}

function createSession(): string {
  const payload = Buffer.from(
    JSON.stringify({ v: config.sessionVersion, exp: Date.now() + SESSION_DAYS * 86_400_000 }),
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

export function verifySession(token: string | undefined): boolean {
  if (!token || !config.passwordHash) return false;
  const [payload, mac] = token.split('.');
  if (!payload || !mac) return false;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return false;
  try {
    const { v, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { v: number; exp: number };
    return v === config.sessionVersion && exp > Date.now();
  } catch {
    return false;
  }
}

export function signOutEverywhere(): void {
  config.sessionVersion++;
  save();
}

export function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`;
}

export function clearedCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return undefined;
}

// ---------- remote access + certificate ----------

export function setRemote(enabled: boolean, port: unknown): void {
  if (enabled && !config.passwordHash) throw new HttpError(400, 'Set an admin password before turning on remote access.');
  const p = Number(port ?? config.remotePort);
  if (!Number.isInteger(p) || p < 1024 || p > 65535) throw new HttpError(400, 'The dashboard port must be 1024–65535.');
  config.remoteEnabled = enabled;
  config.remotePort = p;
  save();
}

export interface Tls {
  cert: string;
  key: string;
  fingerprint: string;
}

/** Loads the dashboard certificate, creating a self-signed one (valid 5 years) if needed. */
export async function ensureCertificate(ips: string[], forceNew = false): Promise<Tls> {
  if (!forceNew && fs.existsSync(certFile()) && fs.existsSync(keyFile())) {
    const cert = fs.readFileSync(certFile(), 'utf8');
    const x509 = new crypto.X509Certificate(cert);
    if (new Date(x509.validTo).getTime() > Date.now() + 7 * 86_400_000) {
      return { cert, key: fs.readFileSync(keyFile(), 'utf8'), fingerprint: x509.fingerprint256 };
    }
  }
  const altNames = [
    { type: 2 as const, value: 'localhost' },
    ...[...new Set(['127.0.0.1', ...ips])].map((ip) => ({ type: 7 as const, ip })),
  ];
  const now = new Date();
  const pems = await generate([{ name: 'commonName', value: 'RustDeck dashboard' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notBeforeDate: now,
    notAfterDate: new Date(now.getTime() + 5 * 365 * 86_400_000),
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames },
    ],
  });
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(certFile(), pems.cert);
  fs.writeFileSync(keyFile(), pems.private, { mode: 0o600 });
  return { cert: pems.cert, key: pems.private, fingerprint: new crypto.X509Certificate(pems.cert).fingerprint256 };
}
