import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { Errors } from '../../lib/errors';

/** True for loopback, private, link-local (cloud metadata), CGNAT and other non-public addresses. */
export function isNonPublicAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(address)) {
    const v = address.toLowerCase();
    if (v === '::1' || v === '::') return true;
    if (v.startsWith('::ffff:')) return isNonPublicAddress(v.slice(7));
    return v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb');
  }
  return true;
}

/**
 * Guards organization-supplied endpoints (for example an S3-compatible endpoint) against server-side
 * request forgery. In production the endpoint must be https and resolve only to public addresses;
 * development allows local services (MinIO) on loopback. The check is made when the value is saved and
 * when it is tested; it cannot defend against DNS rebinding after that, so private networks should
 * additionally be blocked at the network layer.
 */
export async function assertPublicHttpUrl(raw: string, strict: boolean): Promise<void> {
  const url = new URL(raw);
  if (strict && url.protocol !== 'https:') throw Errors.badRequest('The endpoint must use https in production');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (!addresses.length) throw Errors.badRequest('The endpoint host could not be resolved');
  if (strict && addresses.some(isNonPublicAddress)) throw Errors.badRequest('The endpoint must resolve to a public address');
  // Cloud metadata addresses are refused everywhere.
  if (addresses.some((a) => a === '169.254.169.254' || a.toLowerCase() === 'fd00:ec2::254')) throw Errors.badRequest('This endpoint address is not allowed');
}
