import { createHash, createHmac } from 'node:crypto';
import { mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Binary object storage for generated media (images, rendered videos). Keys are server-generated. */
export interface ObjectStorage {
  readonly kind: 'local' | 's3';
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<{ data: Buffer; contentType: string } | null>;
  delete(key: string): Promise<void>;
  /** Size in bytes, or null when there is no such object. */
  size(key: string): Promise<number | null>;
  /** Exactly `length` bytes from `start`, so large files are never held whole in memory. */
  readRange(key: string, start: number, length: number): Promise<Buffer>;
}

const SAFE_KEY = /^[a-z0-9][a-z0-9/_.-]{0,300}$/i;
function assertKey(key: string) {
  if (!SAFE_KEY.test(key) || key.includes('..')) throw new Error('Invalid storage key');
}

/** Local filesystem storage (development / single server). */
export class LocalStorage implements ObjectStorage {
  readonly kind = 'local' as const;
  private readonly root: string;
  constructor(dir: string) {
    this.root = path.resolve(dir);
  }
  private file(key: string) {
    assertKey(key);
    const full = path.resolve(this.root, key);
    if (!full.startsWith(this.root + path.sep)) throw new Error('Invalid storage key');
    return full;
  }
  async put(key: string, data: Buffer, contentType: string) {
    const f = this.file(key);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, data);
    await writeFile(`${f}.type`, contentType);
  }
  async get(key: string) {
    const f = this.file(key);
    try {
      const [data, contentType] = await Promise.all([readFile(f), readFile(`${f}.type`, 'utf8').catch(() => 'application/octet-stream')]);
      return { data, contentType };
    } catch {
      return null;
    }
  }
  async size(key: string) {
    const f = this.file(key);
    try {
      return (await stat(f)).size;
    } catch {
      return null;
    }
  }
  async readRange(key: string, start: number, length: number) {
    const handle = await open(this.file(key), 'r');
    try {
      const out = Buffer.alloc(length);
      let done = 0;
      while (done < length) {
        const { bytesRead } = await handle.read(out, done, length - done, start + done);
        if (!bytesRead) throw new Error('Storage read ended early');
        done += bytesRead;
      }
      return out;
    } finally {
      await handle.close();
    }
  }
  async delete(key: string) {
    const f = this.file(key);
    await rm(f, { force: true });
    await rm(`${f}.type`, { force: true });
  }
}

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest();
const encodeSegment = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * S3 or S3-compatible storage using AWS Signature Version 4 (no SDK dependency). Path-style
 * requests for custom endpoints (R2, MinIO), virtual-hosted style for AWS.
 */
export class S3Storage implements ObjectStorage {
  readonly kind = 's3' as const;
  constructor(
    private readonly cfg: { accessKey: string; secretKey: string; bucket: string; region: string; endpoint: string | null },
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Builds a signed request (exposed for tests). */
  sign(method: 'GET' | 'PUT' | 'DELETE' | 'HEAD', key: string, body: Buffer | null, contentType?: string, extra: Record<string, string> = {}) {
    assertKey(key);
    const base = this.cfg.endpoint ? new URL(this.cfg.endpoint) : new URL(this.cfg.region === "us-east-1" ? `https://${this.cfg.bucket}.s3.amazonaws.com` : `https://${this.cfg.bucket}.s3.${this.cfg.region}.amazonaws.com`);
    const canonicalUri = `${this.cfg.endpoint ? `${base.pathname.replace(/\/$/, '')}/${encodeSegment(this.cfg.bucket)}` : ''}/${key.split('/').map(encodeSegment).join('/')}`;
    const amzDate = this.now().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const day = amzDate.slice(0, 8);
    const payloadHash = sha256(body ?? '');
    const headers: Record<string, string> = { host: base.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate, ...(contentType && { 'content-type': contentType }), ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k.toLowerCase(), v])) };
    const names = Object.keys(headers).sort();
    const canonicalHeaders = names.map((n) => `${n}:${headers[n]!.trim()}\n`).join('');
    const signedHeaders = names.join(';');
    const canonicalRequest = [method, canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const scope = `${day}/${this.cfg.region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');
    const signingKey = hmac(hmac(hmac(hmac(`AWS4${this.cfg.secretKey}`, day), this.cfg.region), 's3'), 'aws4_request');
    const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');
    const authorization = `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    const { host: _h, ...sendHeaders } = headers;
    return { url: `${base.protocol}//${base.host}${canonicalUri}`, headers: { ...sendHeaders, authorization } };
  }

  async put(key: string, data: Buffer, contentType: string) {
    const r = this.sign('PUT', key, data, contentType);
    const res = await this.fetchImpl(r.url, { method: 'PUT', headers: r.headers, body: new Uint8Array(data), signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`Storage upload failed (${res.status})`);
  }
  async get(key: string) {
    const r = this.sign('GET', key, null);
    const res = await this.fetchImpl(r.url, { headers: r.headers, signal: AbortSignal.timeout(60_000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Storage download failed (${res.status})`);
    return { data: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') ?? 'application/octet-stream' };
  }
  async size(key: string) {
    const r = this.sign('HEAD', key, null);
    const res = await this.fetchImpl(r.url, { method: 'HEAD', headers: r.headers, signal: AbortSignal.timeout(30_000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Storage lookup failed (${res.status})`);
    const length = Number(res.headers.get('content-length'));
    return Number.isFinite(length) ? length : null;
  }
  async readRange(key: string, start: number, length: number) {
    if (!length) return Buffer.alloc(0);
    const r = this.sign('GET', key, null, undefined, { range: `bytes=${start}-${start + length - 1}` });
    const res = await this.fetchImpl(r.url, { headers: r.headers, signal: AbortSignal.timeout(120_000) });
    // A 200 would be the whole object: refuse it rather than upload the wrong bytes.
    if (res.status !== 206) throw new Error(`Storage download failed (${res.status})`);
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length !== length) throw new Error('Storage read ended early');
    return data;
  }
  async delete(key: string) {
    const r = this.sign('DELETE', key, null);
    const res = await this.fetchImpl(r.url, { method: 'DELETE', headers: r.headers, signal: AbortSignal.timeout(30_000) });
    if (!res.ok && res.status !== 404) throw new Error(`Storage delete failed (${res.status})`);
  }
}

export function createStorage(cfg: { provider: 'local'; dir: string } | { provider: 's3'; accessKey: string; secretKey: string; bucket: string; region: string; endpoint: string | null }): ObjectStorage {
  return cfg.provider === 's3' ? new S3Storage(cfg) : new LocalStorage(cfg.dir);
}
