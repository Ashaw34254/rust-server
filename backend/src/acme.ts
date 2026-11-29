import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { errorMessage, HttpError } from './errors.js';
import { log } from './logs.js';
import { configDir } from './paths.js';

/**
 * A certificate from Let's Encrypt for your own domain, so browsers trust the remote dashboard
 * without a warning. Uses the ACME protocol (RFC 8555) with the HTTP-01 challenge: during issuance
 * RustDeck briefly answers on port 80, so the domain must point at this server and TCP 80 must be
 * open. The certificate is renewed when it has under 30 days left.
 */
const DIRECTORY = process.env.RUSTDECK_ACME_DIRECTORY ?? 'https://acme-v02.api.letsencrypt.org/directory';
const STAGING_DIRECTORY = 'https://acme-staging-v02.api.letsencrypt.org/directory';
const HTTP_PORT = Number(process.env.RUSTDECK_ACME_HTTP_PORT) || 80;
const RENEW_DAYS = Number(process.env.RUSTDECK_ACME_RENEW_DAYS) || 30;

interface AcmeConfig {
  domain: string | null;
  email: string | null;
  /** Let's Encrypt's test service (untrusted certificates, generous limits). */
  staging: boolean;
  accountKey: string | null;
  accountUrl: string | null;
  accountFor: string | null;
  lastError: string | null;
  lastAttempt: number | null;
}

const file = () => path.join(configDir, 'acme.json');
export const acmeCertFile = () => path.join(configDir, 'domain-cert.pem');
export const acmeKeyFile = () => path.join(configDir, 'domain-key.pem');

let cfg: AcmeConfig | null = null;
function config(): AcmeConfig {
  if (!cfg) {
    try {
      cfg = JSON.parse(fs.readFileSync(file(), 'utf8')) as AcmeConfig;
    } catch {
      cfg = { domain: null, email: null, staging: false, accountKey: null, accountUrl: null, accountFor: null, lastError: null, lastAttempt: null };
    }
  }
  return cfg;
}
function save(): void {
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

// ---------- small helpers ----------

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** The JWK thumbprint of the account key (RFC 7638), part of every challenge answer. */
function thumbprint(key: crypto.KeyObject): string {
  const j = key.export({ format: 'jwk' }) as { crv: string; kty: string; x: string; y: string };
  return b64u(crypto.createHash('sha256').update(JSON.stringify({ crv: j.crv, kty: j.kty, x: j.x, y: j.y })).digest());
}

// Minimal DER encoding, enough for a certificate signing request.
function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const n = body.length;
  const len = n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
}
const seq = (...p: Buffer[]) => der(0x30, ...p);
const set = (...p: Buffer[]) => der(0x31, ...p);
function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const bytes = [a * 40 + b];
  for (const v of rest) {
    const chunk = [v & 0x7f];
    for (let x = v >> 7; x > 0; x >>= 7) chunk.unshift((x & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return der(0x06, Buffer.from(bytes));
}

/** A PKCS#10 CSR for one domain, signed with the certificate's EC P-256 key. */
export function buildCsr(domain: string, key: crypto.KeyObject): Buffer {
  const spki = crypto.createPublicKey(key).export({ format: 'der', type: 'spki' });
  const subject = seq(set(seq(oid('2.5.4.3'), der(0x0c, Buffer.from(domain)))));
  const san = seq(oid('2.5.29.17'), der(0x04, seq(der(0x82, Buffer.from(domain)))));
  const extRequest = seq(oid('1.2.840.113549.1.9.14'), set(seq(san)));
  const info = seq(der(0x02, Buffer.from([0])), subject, spki, der(0xa0, extRequest));
  const sig = crypto.sign('sha256', info, key); // DER-encoded ECDSA signature
  return seq(info, seq(oid('1.2.840.10045.4.3.2')), der(0x03, Buffer.concat([Buffer.from([0]), sig])));
}

// ---------- the ACME client ----------

class Acme {
  private dir: Record<string, string> | null = null;
  private nonce: string | null = null;
  kid: string | null = null;

  constructor(
    private directoryUrl: string,
    private key: crypto.KeyObject,
  ) {}

  private async directory() {
    if (!this.dir) {
      const res = await fetch(this.directoryUrl, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`Could not reach Let's Encrypt (HTTP ${res.status}).`);
      this.dir = (await res.json()) as Record<string, string>;
    }
    return this.dir;
  }

  private async newNonce(): Promise<string> {
    const res = await fetch((await this.directory()).newNonce, { method: 'HEAD', signal: AbortSignal.timeout(20_000) });
    const n = res.headers.get('replay-nonce');
    if (!n) throw new Error('Let’s Encrypt did not send a nonce.');
    return n;
  }

  /** A signed POST (payload undefined = POST-as-GET). Retries once on a stale nonce. */
  async post(url: string, payload: unknown, accept?: string): Promise<{ res: Response; body: string }> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const nonce = this.nonce ?? (await this.newNonce());
      this.nonce = null;
      const jwk = this.key.export({ format: 'jwk' }) as { crv: string; kty: string; x: string; y: string };
      const protectedHeader = { alg: 'ES256', nonce, url, ...(this.kid ? { kid: this.kid } : { jwk: { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y } }) };
      const p = b64u(JSON.stringify(protectedHeader));
      const pl = payload === undefined ? '' : b64u(JSON.stringify(payload));
      const signature = b64u(crypto.sign('sha256', Buffer.from(`${p}.${pl}`), { key: this.key, dsaEncoding: 'ieee-p1363' }));
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/jose+json', ...(accept ? { accept } : {}) },
        body: JSON.stringify({ protected: p, payload: pl, signature }),
        signal: AbortSignal.timeout(30_000),
      });
      this.nonce = res.headers.get('replay-nonce');
      const body = await res.text();
      if (res.ok) return { res, body };
      let problem: { type?: string; detail?: string } = {};
      try {
        problem = JSON.parse(body) as typeof problem;
      } catch {
        // not JSON
      }
      if (problem.type === 'urn:ietf:params:acme:error:badNonce') continue;
      throw new Error(friendly(problem.type, problem.detail ?? `HTTP ${res.status}`));
    }
    throw new Error('Let’s Encrypt kept rejecting the request nonce.');
  }

  async account(email: string | null): Promise<string> {
    const { res } = await this.post((await this.directory()).newAccount, { termsOfServiceAgreed: true, ...(email ? { contact: [`mailto:${email}`] } : {}) });
    this.kid = res.headers.get('location');
    if (!this.kid) throw new Error('Let’s Encrypt did not return an account.');
    return this.kid;
  }

  async newOrder(domain: string) {
    const { res, body } = await this.post((await this.directory()).newOrder, { identifiers: [{ type: 'dns', value: domain }] });
    return { url: res.headers.get('location')!, ...(JSON.parse(body) as { status: string; authorizations: string[]; finalize: string; certificate?: string }) };
  }

  async get<T>(url: string): Promise<T> {
    return JSON.parse((await this.post(url, undefined)).body) as T;
  }

  thumbprint(): string {
    return thumbprint(this.key);
  }
}

function friendly(type: string | undefined, detail: string): string {
  const t = (type ?? '').replace('urn:ietf:params:acme:error:', '');
  if (t === 'rateLimited') return `Let's Encrypt rate limit: ${detail}. Try again later.`;
  if (t === 'connection' || t === 'unauthorized' || t === 'incorrectResponse')
    return `Let's Encrypt could not reach this server on port 80 for your domain (${detail}). Check that the domain points here and TCP 80 is open in your VPS firewall.`;
  if (t === 'dns') return `DNS problem: ${detail}. Check the domain's A record.`;
  if (t === 'rejectedIdentifier') return `Let's Encrypt won't issue for that name: ${detail}`;
  return `Let's Encrypt: ${detail}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T extends { status: string }>(acme: Acme, url: string, done: (x: T) => boolean, what: string): Promise<T> {
  for (let i = 0; i < 60; i++) {
    const x = await acme.get<T>(url);
    if (done(x)) return x;
    if (x.status === 'invalid') {
      const err = (x as unknown as { challenges?: { error?: { type?: string; detail?: string } }[]; error?: { type?: string; detail?: string } });
      const e = err.challenges?.find((c) => c.error)?.error ?? err.error;
      throw new Error(friendly(e?.type, e?.detail ?? `${what} failed`));
    }
    await sleep(Number(process.env.RUSTDECK_ACME_POLL_MS) || 2000);
  }
  throw new Error(`Timed out waiting for Let's Encrypt (${what}).`);
}

/** Answers HTTP-01 challenges on port 80 while a certificate is being issued. */
async function challengeServer(answers: Map<string, string>): Promise<http.Server> {
  const srv = http.createServer((req, res) => {
    const m = /^\/\.well-known\/acme-challenge\/([\w-]+)$/.exec((req.url ?? '').split('?')[0]);
    const answer = m && answers.get(m[1]);
    if (!answer) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' }).end(answer);
  });
  await new Promise<void>((resolve, reject) => {
    srv.once('error', (err: NodeJS.ErrnoException) =>
      reject(
        new Error(
          err.code === 'EADDRINUSE'
            ? `Port ${HTTP_PORT} is in use by another program (IIS or another web server?). Let's Encrypt needs it for a moment.`
            : err.code === 'EACCES'
              ? `RustDeck isn't allowed to use port ${HTTP_PORT}. Run it as Administrator (the installed service already is).`
              : `Could not open port ${HTTP_PORT}: ${err.message}`,
        ),
      ),
    );
    srv.listen(HTTP_PORT, '0.0.0.0', () => resolve());
  });
  return srv;
}

// ---------- public API ----------

export interface DomainCert {
  cert: string;
  key: string;
  expires: number;
  issuer: string;
}

export function domainCertificate(): DomainCert | null {
  const c = config();
  if (!c.domain) return null;
  try {
    const cert = fs.readFileSync(acmeCertFile(), 'utf8');
    const x = new crypto.X509Certificate(cert);
    if (!x.checkHost(c.domain)) return null; // it's for a domain we no longer use
    return { cert, key: fs.readFileSync(acmeKeyFile(), 'utf8'), expires: Date.parse(x.validTo), issuer: x.issuer.split('\n').find((l) => l.startsWith('O='))?.slice(2) ?? x.issuer };
  } catch {
    return null;
  }
}

export function domainState() {
  const c = config();
  const d = domainCertificate();
  return {
    domain: c.domain,
    email: c.email,
    staging: c.staging,
    active: d !== null && d.expires > Date.now(),
    expires: d?.expires ?? null,
    issuer: d?.issuer ?? null,
    lastError: c.lastError,
    lastAttempt: c.lastAttempt,
    busy: issuing !== null,
  };
}

const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Checks that the domain resolves to this server's public address, to fail early with a clear message. */
async function checkDns(domain: string, publicIp: string | null): Promise<void> {
  if (process.env.RUSTDECK_ACME_SKIP_DNS_CHECK === '1') return;
  let addrs: string[];
  try {
    addrs = (await dns.lookup(domain, { all: true })).map((a) => a.address);
  } catch {
    throw new HttpError(400, `${domain} doesn't resolve yet. Add an A record pointing to ${publicIp ?? 'this server'} at your DNS provider, wait a few minutes, then try again.`);
  }
  if (publicIp && !addrs.includes(publicIp)) {
    throw new HttpError(400, `${domain} points to ${addrs.join(', ')}, not to this server (${publicIp}). Fix the A record, wait a few minutes, then try again.`);
  }
}

let issuing: Promise<DomainCert> | null = null;

/** Gets (or renews) the certificate. One at a time. */
export function issueCertificate(): Promise<DomainCert> {
  issuing ??= (async () => {
    const c = config();
    if (!c.domain) throw new HttpError(400, 'Set a domain first.');
    c.lastAttempt = Date.now();
    let srv: http.Server | null = null;
    try {
      const directoryUrl = c.staging ? STAGING_DIRECTORY : DIRECTORY;
      if (!c.accountKey || c.accountFor !== directoryUrl) {
        c.accountKey = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }) as string;
        c.accountUrl = null;
        c.accountFor = directoryUrl;
        save();
      }
      const acme = new Acme(directoryUrl, crypto.createPrivateKey(c.accountKey));
      c.accountUrl = await acme.account(c.email);
      save();
      log('rustdeck', `Asking Let's Encrypt for a certificate for ${c.domain}…`);
      const order = await acme.newOrder(c.domain);

      const answers = new Map<string, string>();
      srv = await challengeServer(answers);
      for (const authzUrl of order.authorizations) {
        const authz = await acme.get<{ status: string; challenges: { type: string; url: string; token: string; status: string }[] }>(authzUrl);
        if (authz.status === 'valid') continue;
        const ch = authz.challenges.find((x) => x.type === 'http-01');
        if (!ch) throw new Error('Let’s Encrypt offered no HTTP challenge.');
        answers.set(ch.token, `${ch.token}.${acme.thumbprint()}`);
        await acme.post(ch.url, {});
        await poll(acme, authzUrl, (a) => a.status === 'valid', 'domain check');
      }

      const certKey = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
      await acme.post(order.finalize, { csr: b64u(buildCsr(c.domain, certKey)) });
      const done = await poll<{ status: string; certificate?: string }>(acme, order.url, (o) => o.status === 'valid' && !!o.certificate, 'issuing');
      const chain = (await acme.post(done.certificate!, undefined, 'application/pem-certificate-chain')).body;

      const x = new crypto.X509Certificate(chain);
      if (!x.checkHost(c.domain)) throw new Error('The certificate Let’s Encrypt returned is not for this domain.');
      fs.writeFileSync(acmeKeyFile(), certKey.export({ format: 'pem', type: 'pkcs8' }) as string, { mode: 0o600 });
      fs.writeFileSync(acmeCertFile(), chain);
      c.lastError = null;
      save();
      log('rustdeck', `Let's Encrypt certificate for ${c.domain} saved (valid until ${new Date(x.validTo).toDateString()}).`);
      return domainCertificate()!;
    } catch (err) {
      c.lastError = errorMessage(err);
      save();
      log('rustdeck', `Let's Encrypt failed: ${c.lastError}`);
      throw err instanceof HttpError ? err : new HttpError(502, c.lastError);
    } finally {
      srv?.close();
      srv?.closeAllConnections();
    }
  })().finally(() => {
    issuing = null;
  });
  return issuing;
}

/** Saves the domain settings (after checking DNS) and gets a certificate. null domain = go back to self-signed. */
export async function setDomain(body: { domain?: unknown; email?: unknown; staging?: unknown }, publicIp: string | null): Promise<void> {
  const c = config();
  const domain = String(body.domain ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (!domain) {
    c.domain = null;
    c.lastError = null;
    save();
    fs.rmSync(acmeCertFile(), { force: true });
    fs.rmSync(acmeKeyFile(), { force: true });
    log('rustdeck', 'Stopped using a Let’s Encrypt certificate; back to the self-made one.');
    return;
  }
  if (!DOMAIN_RE.test(domain)) throw new HttpError(400, 'Enter a domain name like dash.example.com (no https://, no port).');
  const email = String(body.email ?? '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'That email address does not look right.');
  await checkDns(domain, publicIp);
  c.domain = domain;
  c.email = email || null;
  c.staging = body.staging === true;
  save();
  await issueCertificate();
}

/** True when the certificate should be renewed now. */
export function needsRenewal(): boolean {
  const c = config();
  if (!c.domain) return false;
  const d = domainCertificate();
  if (!d) return true;
  // After a failure, wait 6 hours before trying again (Let's Encrypt limits failed attempts).
  if (c.lastError && c.lastAttempt && Date.now() - c.lastAttempt < 6 * 3_600_000) return false;
  return d.expires - Date.now() < RENEW_DAYS * 86_400_000;
}
