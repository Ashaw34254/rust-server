import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { generate } from 'selfsigned';
import { HttpError } from './errors.js';
import { configDir } from './paths.js';

/**
 * Team logins and remote access. Everything here is machine-wide (configDir), not per data folder.
 * - Users have a role: owner > admin > moderator. Passwords are scrypt hashes.
 * - Sessions are stateless signed cookies { user, version, expiry }. A user's password change,
 *   role change or "sign out everywhere" bumps their version, which ends their sessions.
 * - Remote access is an HTTPS listener on 0.0.0.0 with a self-signed certificate.
 */
export type Role = 'owner' | 'admin' | 'moderator';
export const ROLE_RANK: Record<Role, number> = { moderator: 1, admin: 2, owner: 3 };

interface User {
  username: string;
  role: Role;
  passwordHash: string;
  sessionVersion: number;
  createdAt: number;
  lastLogin: number | null;
}

interface AccessConfig {
  users: User[];
  secret: string;
  remoteEnabled: boolean;
  remotePort: number;
}

export interface SessionUser {
  username: string;
  role: Role;
}

const accessFile = () => path.join(configDir, 'access.json');
const certFile = () => path.join(configDir, 'dashboard-cert.pem');
const keyFile = () => path.join(configDir, 'dashboard-key.pem');

export const SESSION_COOKIE = 'rustdeck_session';
const SESSION_DAYS = 14;
const MIN_PASSWORD = 10;
const USERNAME_RE = /^[A-Za-z0-9_.-]{2,32}$/;

let config: AccessConfig;

function save(): void {
  fs.mkdirSync(configDir, { recursive: true });
  const tmp = `${accessFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, accessFile());
}

export function loadAccess(): void {
  let stored: Partial<AccessConfig> & { passwordHash?: string | null; sessionVersion?: number } = {};
  try {
    stored = JSON.parse(fs.readFileSync(accessFile(), 'utf8'));
  } catch {
    // first run
  }
  const users: User[] = stored.users ?? [];
  // Earlier versions had a single password: it becomes the owner account "admin".
  if (!stored.users && stored.passwordHash) {
    users.push({
      username: 'admin',
      role: 'owner',
      passwordHash: stored.passwordHash,
      sessionVersion: stored.sessionVersion ?? 1,
      createdAt: Date.now(),
      lastLogin: null,
    });
  }
  config = {
    users,
    secret: stored.secret ?? crypto.randomBytes(32).toString('base64url'),
    remoteEnabled: stored.remoteEnabled ?? false,
    remotePort: stored.remotePort ?? 8443,
  };
  // Remote access without any account must never be on.
  if (!config.users.length) config.remoteEnabled = false;
  save();
}

export function accessState() {
  return {
    passwordSet: config.users.length > 0,
    remoteEnabled: config.remoteEnabled,
    remotePort: config.remotePort,
  };
}

// ---------- passwords + users ----------

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function checkHash(hashText: string, password: string): boolean {
  const [, saltHex, hashHex] = hashText.split('$');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// Compared against when the username doesn't exist, so timing doesn't reveal valid usernames.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

export function validateNewPassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    throw new HttpError(400, `The password must be at least ${MIN_PASSWORD} characters.`);
  }
  if (password.length > 200) throw new HttpError(400, 'The password is too long.');
  return password;
}

function checkUsername(name: unknown): string {
  if (typeof name !== 'string' || !USERNAME_RE.test(name.trim())) {
    throw new HttpError(400, 'Usernames are 2–32 letters, numbers, dots, dashes or underscores.');
  }
  return name.trim();
}

function checkRole(role: unknown): Role {
  if (role !== 'owner' && role !== 'admin' && role !== 'moderator') throw new HttpError(400, 'Role must be owner, admin or moderator.');
  return role;
}

const findUser = (username: string) => config.users.find((u) => u.username.toLowerCase() === username.toLowerCase());

/** Creates the very first account (an owner). Only allowed while no accounts exist. */
export function createFirstOwner(usernameIn: unknown, password: unknown): string {
  if (config.users.length) throw new HttpError(409, 'An account already exists. Sign in instead.');
  const username = usernameIn === undefined || usernameIn === '' ? 'admin' : checkUsername(usernameIn);
  config.users.push({ username, role: 'owner', passwordHash: hashPassword(validateNewPassword(password)), sessionVersion: 1, createdAt: Date.now(), lastLogin: null });
  save();
  return username;
}

export function listUsers() {
  return config.users.map(({ username, role, createdAt, lastLogin }) => ({ username, role, createdAt, lastLogin }));
}

export function createUser(usernameIn: unknown, password: unknown, roleIn: unknown): void {
  const username = checkUsername(usernameIn);
  if (findUser(username)) throw new HttpError(409, `There is already a user called ${username}.`);
  config.users.push({
    username,
    role: checkRole(roleIn),
    passwordHash: hashPassword(validateNewPassword(password)),
    sessionVersion: 1,
    createdAt: Date.now(),
    lastLogin: null,
  });
  save();
}

const owners = () => config.users.filter((u) => u.role === 'owner').length;

export function updateUser(usernameIn: string, patch: { role?: unknown; password?: unknown }): void {
  const user = findUser(usernameIn);
  if (!user) throw new HttpError(404, 'That user no longer exists.');
  if (patch.role !== undefined) {
    const role = checkRole(patch.role);
    if (user.role === 'owner' && role !== 'owner' && owners() === 1) throw new HttpError(409, 'There must always be at least one owner.');
    user.role = role;
  }
  if (patch.password !== undefined) user.passwordHash = hashPassword(validateNewPassword(patch.password));
  user.sessionVersion++; // role or password changes take effect on the next sign-in
  save();
}

export function deleteUser(usernameIn: string): void {
  const user = findUser(usernameIn);
  if (!user) throw new HttpError(404, 'That user no longer exists.');
  if (user.role === 'owner' && owners() === 1) throw new HttpError(409, 'You cannot remove the last owner.');
  config.users = config.users.filter((u) => u !== user);
  save();
}

/** A signed-in user changing their own password. */
export function changeOwnPassword(username: string, current: unknown, next: unknown): void {
  const user = findUser(username);
  if (!user || typeof current !== 'string' || !checkHash(user.passwordHash, current)) throw new HttpError(403, 'The current password is wrong.');
  user.passwordHash = hashPassword(validateNewPassword(next));
  user.sessionVersion++;
  save();
}

// ---------- login rate limiting ----------

const failures = new Map<string, { count: number; first: number }>();
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 5;

export function login(usernameIn: unknown, password: unknown, ip: string): { token: string; user: SessionUser } {
  const now = Date.now();
  const f = failures.get(ip);
  if (f && now - f.first < WINDOW_MS && f.count >= MAX_FAILURES) {
    const mins = Math.ceil((WINDOW_MS - (now - f.first)) / 60_000);
    throw new HttpError(429, `Too many failed sign-ins. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
  }
  const user = typeof usernameIn === 'string' ? findUser(usernameIn.trim()) : undefined;
  const ok = typeof password === 'string' && checkHash(user?.passwordHash ?? DUMMY_HASH, password) && !!user;
  if (!ok || !user) {
    if (!f || now - f.first >= WINDOW_MS) failures.set(ip, { count: 1, first: now });
    else f.count++;
    throw new HttpError(401, 'Wrong username or password.');
  }
  failures.delete(ip);
  user.lastLogin = now;
  save();
  return { token: createSession(user), user: { username: user.username, role: user.role } };
}

// ---------- sessions ----------

function sign(payload: string): string {
  return crypto.createHmac('sha256', config.secret).update(payload).digest('base64url');
}

function createSession(user: User): string {
  const payload = Buffer.from(
    JSON.stringify({ u: user.username, v: user.sessionVersion, exp: Date.now() + SESSION_DAYS * 86_400_000 }),
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

/** The signed-in user for a session cookie, or null. */
export function verifySession(token: string | undefined): SessionUser | null {
  if (!token) return null;
  const [payload, mac] = token.split('.');
  if (!payload || !mac) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const { u, v, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { u: string; v: number; exp: number };
    const user = findUser(u);
    if (!user || user.sessionVersion !== v || exp <= Date.now()) return null;
    return { username: user.username, role: user.role };
  } catch {
    return null;
  }
}

/** New cookie for a user (after they change their own password). */
export function sessionFor(username: string): string {
  const user = findUser(username);
  if (!user) throw new HttpError(404, 'Unknown user.');
  return createSession(user);
}

export function signOutEverywhere(username: string): void {
  const user = findUser(username);
  if (user) {
    user.sessionVersion++;
    save();
  }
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
  if (enabled && !config.users.length) throw new HttpError(400, 'Create an account before turning on remote access.');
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
