import type { GooglePageCheck } from '@mp/shared';
import { BlockedAddressError, type PageResponse, type PageTransport } from './page-transport';

const MAX_BYTES = 600_000;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 10_000;

const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_m, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' })[e]!).replace(/\s+/g, ' ').trim();
const stripTags = (s: string) => decode(s.replace(/<[^>]*>/g, ' '));
const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(2).find((x) => x !== undefined) ?? null;

/** What can honestly be read from a page's source: no script is run, so content added by scripts is not seen. */
export function observeHtml(html: string) {
  const metas = html.match(/<meta\b[^>]*>/gi) ?? [];
  const meta = (name: string) => metas.find((m) => (attr(m, 'name') ?? '').toLowerCase() === name);
  const description = meta('description');
  const body = html.replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const text = stripTags(body.replace(/<head\b[\s\S]*?<\/head>/i, ' '));
  return {
    title: title ? stripTags(title).slice(0, 200) || null : null,
    metaDescription: description ? decode(attr(description, 'content') ?? '').slice(0, 400) || null : null,
    headings: [...body.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => stripTags(m[1]!).slice(0, 200)).filter(Boolean).slice(0, 5),
    hasViewport: Boolean(meta('viewport')),
    hasForm: /<form\b/i.test(body),
    noindex: /noindex/i.test(attr(meta('robots') ?? '', 'content') ?? ''),
    wordCount: text ? text.split(' ').length : 0,
    excerpt: text.slice(0, 1500),
  };
}

/** What may be requested at all. Where it may connect to is enforced by the transport. */
function assertRequestable(raw: string, options: { requireHttps: boolean; anyPort: (url: URL) => boolean }): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('This is not a valid web address.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only web addresses can be checked.');
  if (options.requireHttps && url.protocol !== 'https:') throw new Error('Only https pages can be checked.');
  if (url.username || url.password) throw new Error('Addresses with a user name cannot be checked.');
  if (url.port && !['80', '443'].includes(url.port) && !options.anyPort(url)) throw new Error('Only standard web ports can be checked.');
  return url;
}

/** Reads at most `MAX_BYTES` of the decoded body, then drops the connection. */
async function readLimited(res: PageResponse): Promise<{ text: string; bytes: number }> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for await (const chunk of res.body) {
      chunks.push(chunk as Buffer);
      bytes += (chunk as Buffer).byteLength;
      if (bytes >= MAX_BYTES) break;
    }
  } finally {
    res.body.destroy();
  }
  return { text: Buffer.concat(chunks).subarray(0, MAX_BYTES).toString('utf8'), bytes: Math.min(bytes, MAX_BYTES) };
}

export interface InspectOptions {
  transport: PageTransport;
  /** True in production. */
  requireHttps: boolean;
  /** The same narrow test exception as the transport's, for a synthetic site on an unusual port. */
  anyPort?: (url: URL) => boolean;
  timeoutMs?: number;
  now?: () => number;
}

/**
 * Requests one page once and records what was seen. Every redirect target goes through the same rules and the same
 * transport, and one deadline covers the whole exchange.
 */
export async function inspectPage(url: string, options: InspectOptions): Promise<GooglePageCheck> {
  const now = options.now ?? Date.now;
  const base: GooglePageCheck = { url, checkedAt: new Date().toISOString(), ok: false, error: null, status: null, finalUrl: null, https: false, title: null, metaDescription: null, headings: [], hasViewport: false, hasForm: false, noindex: false, wordCount: 0, bytes: 0, responseMs: null, excerpt: '' };
  const deadline = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
  try {
    let target = url;
    const started = now();
    for (let hop = 0; ; hop += 1) {
      const parsed = assertRequestable(target, { requireHttps: options.requireHttps, anyPort: options.anyPort ?? (() => false) });
      const res = await options.transport(parsed, deadline);
      const header = (name: string) => String(res.headers[name] ?? '');
      if (res.status >= 300 && res.status < 400) {
        const next = header('location');
        res.body.destroy();
        if (!next || hop >= MAX_REDIRECTS) return { ...base, status: res.status, finalUrl: target, error: 'Too many redirects.' };
        target = new URL(next, parsed).toString();
        continue;
      }
      const responseMs = Math.max(0, Math.round(now() - started));
      const seen = { status: res.status, finalUrl: target, https: parsed.protocol === 'https:', responseMs };
      if (res.status < 200 || res.status >= 300) {
        res.body.destroy();
        return { ...base, ...seen, error: `The page answered with status ${res.status}.` };
      }
      if (!/^\s*(text\/html|application\/xhtml\+xml)\s*(;|$)/i.test(header('content-type'))) {
        res.body.destroy();
        return { ...base, ...seen, error: 'The address is not a web page.' };
      }
      const { text, bytes } = await readLimited(res);
      return { ...base, ...seen, ok: true, bytes, ...observeHtml(text) };
    }
  } catch (e) {
    // Network errors are not repeated to the member: their text can describe the server's own network.
    const ours = e instanceof BlockedAddressError || (e instanceof Error && /^(This is not|Only |Addresses with|The page uses)/.test(e.message));
    const message = deadline.aborted ? 'The page took too long to answer.' : ours ? (e as Error).message : 'The page could not be reached.';
    return { ...base, error: message };
  }
}
