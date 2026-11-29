import crypto from 'node:crypto';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';

/**
 * A small S3 client (AWS Signature Version 4) for any S3-compatible storage: Amazon S3,
 * Cloudflare R2, Backblaze B2, Wasabi, MinIO… Only what off-site backups need: put (single or
 * multipart), list, get, delete.
 */
export interface S3Target {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const sha256 = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) => crypto.createHmac('sha256', key).update(data).digest();
/** RFC 3986 encoding, which S3 expects (encodeURIComponent leaves !'()* alone). */
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export const EMPTY_SHA256 = sha256('');

/** Signs a request. `path` is already URI-encoded; `query` values are raw. Returns the headers to send. */
export function signV4(opts: {
  method: string;
  host: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  now?: Date;
}): Record<string, string> {
  const amzDate = (opts.now ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(opts.headers).map(([k, v]) => [k.toLowerCase(), v])),
    host: opts.host,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': opts.payloadHash,
  };
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n].trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalQuery = Object.keys(opts.query)
    .sort()
    .map((k) => `${rfc3986(k)}=${rfc3986(opts.query[k])}`)
    .join('&');
  const canonicalRequest = [opts.method, opts.path, canonicalQuery, canonicalHeaders, signedHeaders, opts.payloadHash].join('\n');
  const scope = `${date}/${opts.region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${opts.secretAccessKey}`, date), opts.region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(stringToSign).digest('hex');
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${opts.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/**
 * Always read a response to the end. An unread body leaves fetch's connection paused, and if the
 * server then closes it, Node's HTTP client fails an internal assertion and takes the process down.
 */
async function drain(res: Response): Promise<void> {
  await res.arrayBuffer().catch(() => {});
}

export class S3Error extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const xmlValue = (xml: string, tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml)?.[1] ?? null;
const unescapeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const FRIENDLY: Record<string, string> = {
  InvalidAccessKeyId: 'The access key ID is wrong.',
  SignatureDoesNotMatch: 'The secret access key is wrong (or the region doesn’t match the bucket).',
  NoSuchBucket: 'That bucket does not exist.',
  AccessDenied: 'Access denied: the key needs read, write, list and delete permission on this bucket.',
  AuthorizationHeaderMalformed: 'The region is wrong for this bucket.',
  PermanentRedirect: 'The bucket is in a different region (or needs a different endpoint).',
};

export class S3Client {
  constructor(private t: S3Target) {}

  /** Amazon uses bucket.s3.region.amazonaws.com. Everyone else (R2, B2, MinIO) works with /bucket/key. */
  private locate(key: string): { url: URL; path: string } {
    const base = new URL(this.t.endpoint);
    const encodedKey = key
      .split('/')
      .map((p) => rfc3986(p))
      .join('/');
    const prefix = base.pathname.replace(/\/$/, '');
    if (/(^|\.)amazonaws\.com$/.test(base.hostname)) {
      const host = `${this.t.bucket}.${base.hostname}`;
      const path = `${prefix}/${encodedKey}`;
      return { url: new URL(`${base.protocol}//${host}${path}`), path };
    }
    const path = `${prefix}/${rfc3986(this.t.bucket)}/${encodedKey}`;
    return { url: new URL(`${base.protocol}//${base.host}${path}`), path };
  }

  async request(
    method: string,
    key: string,
    opts: { query?: Record<string, string>; body?: Buffer; headers?: Record<string, string>; timeoutMs?: number } = {},
  ): Promise<Response> {
    const { url, path } = this.locate(key);
    const query = opts.query ?? {};
    const body = opts.body;
    const headers = signV4({
      method,
      host: url.host,
      path,
      query,
      headers: { ...(opts.headers ?? {}), ...(body ? { 'content-length': String(body.length) } : {}) },
      payloadHash: body ? sha256(body) : EMPTY_SHA256,
      region: this.t.region,
      accessKeyId: this.t.accessKeyId,
      secretAccessKey: this.t.secretAccessKey,
    });
    delete headers.host; // fetch sets it
    delete headers['content-length'];
    const qs = Object.keys(query).length
      ? `?${Object.entries(query)
          .map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`)
          .join('&')}`
      : '';
    const res = await fetch(`${url.origin}${path}${qs}`, {
      method,
      headers,
      body: body ? new Uint8Array(body) : undefined,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
    });
    if (method === 'DELETE' && res.status === 404) {
      await drain(res);
      return res;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const code = xmlValue(text, 'Code') ?? `HTTP${res.status}`;
      const msg = FRIENDLY[code] ?? xmlValue(text, 'Message') ?? `The storage answered HTTP ${res.status}.`;
      throw new S3Error(res.status, code, msg);
    }
    return res;
  }

  async put(key: string, body: Buffer, contentType = 'application/octet-stream'): Promise<void> {
    await drain(await this.request('PUT', key, { body, headers: { 'content-type': contentType }, timeoutMs: 15 * 60_000 }));
  }

  async delete(key: string): Promise<void> {
    await drain(await this.request('DELETE', key));
  }

  /**
   * Streams an object. Uses node:http(s) rather than fetch: with fetch, a large body that is read
   * slower than it arrives, from a server that closes the connection, can crash Node (undici bug).
   */
  get(key: string): Promise<IncomingMessage> {
    const { url, path } = this.locate(key);
    const headers = signV4({
      method: 'GET',
      host: url.host,
      path,
      query: {},
      headers: {},
      payloadHash: EMPTY_SHA256,
      region: this.t.region,
      accessKeyId: this.t.accessKeyId,
      secretAccessKey: this.t.secretAccessKey,
    });
    const lib = url.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
      const req = lib.request(url, { method: 'GET', headers }, (res) => {
        if ((res.statusCode ?? 0) < 300) return resolve(res);
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (text += c.slice(0, 4000)));
        res.on('end', () => {
          const code = xmlValue(text, 'Code') ?? `HTTP${res.statusCode}`;
          reject(new S3Error(res.statusCode ?? 0, code, FRIENDLY[code] ?? xmlValue(text, 'Message') ?? `The storage answered HTTP ${res.statusCode}.`));
        });
      });
      // No data for 2 minutes = give up (a whole download can take hours).
      req.setTimeout(120_000, () => req.destroy(new Error('The storage stopped sending data.')));
      req.on('error', reject);
      req.end();
    });
  }

  /** Every object under a prefix (follows continuation tokens). */
  async list(prefix: string): Promise<{ key: string; size: number; lastModified: number }[]> {
    const out: { key: string; size: number; lastModified: number }[] = [];
    let token: string | null = null;
    for (let page = 0; page < 100; page++) {
      const query: Record<string, string> = { 'list-type': '2', prefix };
      if (token) query['continuation-token'] = token;
      const xml = await (await this.request('GET', '', { query })).text();
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        out.push({
          key: unescapeXml(xmlValue(m[1], 'Key') ?? ''),
          size: Number(xmlValue(m[1], 'Size') ?? 0),
          lastModified: Date.parse(xmlValue(m[1], 'LastModified') ?? '') || 0,
        });
      }
      token = xmlValue(xml, 'IsTruncated') === 'true' ? xmlValue(xml, 'NextContinuationToken') : null;
      if (!token) break;
    }
    return out;
  }

  /** Multipart upload: parts are read one at a time, so memory use stays at one part. */
  async putMultipart(key: string, size: number, readPart: (start: number, end: number) => Promise<Buffer>, partSize: number, onProgress: (done: number) => void): Promise<void> {
    const created = await (await this.request('POST', key, { query: { uploads: '' }, headers: { 'content-type': 'application/zip' } })).text();
    const uploadId = xmlValue(created, 'UploadId');
    if (!uploadId) throw new Error('The storage did not start the upload.');
    const etags: string[] = [];
    try {
      for (let start = 0, n = 1; start < size; start += partSize, n++) {
        const body = await readPart(start, Math.min(size, start + partSize));
        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const res = await this.request('PUT', key, { query: { partNumber: String(n), uploadId }, body, timeoutMs: 15 * 60_000 });
            etags.push(res.headers.get('etag') ?? '');
            await drain(res);
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            if (err instanceof S3Error && err.status < 500) break; // no point retrying a 4xx
            await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
          }
        }
        if (lastErr) throw lastErr;
        onProgress(Math.min(size, start + partSize));
      }
      const xml = `<CompleteMultipartUpload>${etags.map((e, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${e}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
      const done = await (await this.request('POST', key, { query: { uploadId }, body: Buffer.from(xml), headers: { 'content-type': 'application/xml' } })).text();
      // S3 can answer 200 with an error inside the body.
      if (/<Error>/.test(done)) throw new S3Error(500, xmlValue(done, 'Code') ?? 'Error', xmlValue(done, 'Message') ?? 'Finishing the upload failed.');
    } catch (err) {
      await this.request('DELETE', key, { query: { uploadId } }).then(drain, () => {});
      throw err;
    }
  }
}
