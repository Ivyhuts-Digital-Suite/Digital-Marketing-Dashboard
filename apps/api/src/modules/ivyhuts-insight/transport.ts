import http from 'node:http';
import https from 'node:https';
import { resolveAllowed, type Resolver } from './address';

export interface InsightResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** One GET request. Implementations never follow redirects, so the secret never reaches another host. */
export type InsightTransport = (url: string, options: { headers: Record<string, string>; timeoutMs: number; maxBytes: number }) => Promise<InsightResponse>;

export class TransportError extends Error {
  constructor(readonly kind: 'TIMEOUT' | 'NETWORK' | 'TOO_LARGE' | 'UNSAFE') {
    super(kind);
    this.name = 'TransportError';
  }
}

/**
 * The real transport. The host is resolved and checked, and the connection is made to exactly the checked address,
 * so a DNS answer that changes between the check and the connection cannot redirect the request inwards.
 */
export function insightTransport(production: boolean, resolver?: Resolver): InsightTransport {
  return async (raw, { headers, timeoutMs, maxBytes }) => {
    const url = new URL(raw);
    const pinned = await resolveAllowed(url.hostname, production, resolver).catch(() => {
      throw new TransportError('UNSAFE');
    });
    const secure = url.protocol === 'https:';
    return new Promise<InsightResponse>((resolve, reject) => {
      const lookup = ((_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) =>
        options?.all ? callback(null, [pinned]) : callback(null, pinned.address, pinned.family)) as never;
      const request = (secure ? https : http).request(url, { method: 'GET', headers, lookup, timeout: timeoutMs }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            reject(new TransportError('TOO_LARGE'));
          } else chunks.push(chunk);
        });
        res.on('end', () => {
          clearTimeout(deadline);
          resolve({ status: res.statusCode ?? 0, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v ?? '')])), body: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('error', () => reject(new TransportError('NETWORK')));
      });
      // `timeout` above only covers an idle socket; this bounds the whole request.
      const deadline = setTimeout(() => request.destroy(new TransportError('TIMEOUT')), timeoutMs);
      request.on('timeout', () => request.destroy(new TransportError('TIMEOUT')));
      request.on('error', (e) => {
        clearTimeout(deadline);
        reject(e instanceof TransportError ? e : new TransportError('NETWORK'));
      });
      request.end();
    });
  };
}

/** A transport over a `fetch` implementation (tests inject a synthetic provider). Redirects are refused. */
export function fetchTransport(fetchImpl: typeof fetch): InsightTransport {
  return async (url, { headers, timeoutMs, maxBytes }) => {
    let res: Response;
    try {
      res = await fetchImpl(url, { method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new TransportError((e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK');
    }
    const body = await res.text();
    if (body.length > maxBytes) throw new TransportError('TOO_LARGE');
    return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body };
  };
}
