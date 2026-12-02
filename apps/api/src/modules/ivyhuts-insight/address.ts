import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';
import { INSIGHT_BASE_PATH } from '@mp/shared';
import { Errors } from '../../lib/errors';
import { isNonPublicAddress } from '../settings/url-safety';

/**
 * Where the Insight API secret may be sent. The secret travels only to a public address over HTTPS. Outside
 * production one exception exists for local development: the machine itself (loopback), where http is allowed.
 * Private networks, link-local addresses (cloud metadata) and other internal hosts are always refused.
 */

export const isLoopbackAddress = (a: string) => a === '::1' || a.startsWith('127.') || a.toLowerCase().startsWith('::ffff:127.');

export function addressAllowed(address: string, production: boolean): boolean {
  if (!isNonPublicAddress(address)) return true;
  return !production && isLoopbackAddress(address);
}

const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
const isLocalName = (host: string) => host === 'localhost' || host === '::1' || /^127\./.test(host);

/** The configured address as `origin + /api/integrations/pulse-grow`. Accepts the site address or the full API base path. */
export function normalizeInsightBaseUrl(raw: string, production: boolean): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw Errors.badRequest('Enter a full address, for example https://insight.example.com');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw Errors.badRequest('The address must use https');
  if (url.username || url.password || url.search || url.hash) throw Errors.badRequest('The address must not contain a user name, password, query or fragment');
  const host = hostOf(url);
  const local = isLocalName(host);
  if (url.protocol !== 'https:' && (production || !local)) throw Errors.badRequest('The address must use https');
  if (local && production) throw Errors.badRequest('The address must be a public host');
  if (net.isIP(host) && !addressAllowed(host, production)) throw Errors.badRequest('The address must be a public host');
  if (!local && !net.isIP(host) && (!host.includes('.') || /\.(local|internal|localhost|lan|home|corp)$/.test(host))) throw Errors.badRequest('The address must be a public host');
  const path = url.pathname.replace(/\/+$/, '');
  if (path && path !== INSIGHT_BASE_PATH) throw Errors.badRequest(`Enter the site address, or the API base path ending in ${INSIGHT_BASE_PATH}`);
  return `${url.origin}${INSIGHT_BASE_PATH}`;
}

export type Resolver = (host: string) => Promise<Array<{ address: string; family: number }>>;
export const systemResolver: Resolver = (host) => dnsLookup(host, { all: true });

/** Resolves the host and refuses it when any of its addresses is not allowed. */
export async function resolveAllowed(host: string, production: boolean, resolver: Resolver = systemResolver): Promise<{ address: string; family: number }> {
  const bare = host.replace(/^\[|\]$/g, '');
  const found = net.isIP(bare) ? [{ address: bare, family: net.isIPv6(bare) ? 6 : 4 }] : await resolver(bare).catch(() => []);
  if (!found.length) throw Errors.badRequest('The address could not be resolved');
  if (found.some((a) => !addressAllowed(a.address, production))) throw Errors.badRequest('The address must resolve to a public host');
  return found[0]!;
}
