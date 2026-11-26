import { lookup } from 'node:dns/promises';
import http, { type IncomingHttpHeaders } from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

/**
 * The only way the server requests a page a person typed in. The address is validated inside the connection itself: the
 * name is resolved once, every answer must be a public internet address, and the socket connects to exactly what was
 * checked, so a name that changes its answer between check and use (DNS rebinding) cannot reach anything else.
 */
export interface PageResponse {
  status: number;
  headers: IncomingHttpHeaders;
  /** The decoded body. */
  body: Readable;
}
export type PageTransport = (url: URL, signal: AbortSignal) => Promise<PageResponse>;
export type ResolvedAddress = { address: string; family: number };

export class BlockedAddressError extends Error {
  constructor() {
    super('This address is not a public website.');
  }
}

const reserved4 = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  // The Azure platform address answers inside every Azure network although it looks public.
  ['168.63.129.16', 32],
] as Array<[string, number]>) reserved4.addSubnet(address, prefix, 'ipv4');
const global6 = new net.BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const reserved6 = new net.BlockList();
// Protocol assignments (including Teredo), documentation and 6to4, which can carry a private IPv4 address.
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as Array<[string, number]>) reserved6.addSubnet(address, prefix, 'ipv6');

/**
 * Whether an address is on the public internet. IPv6 is allowed only from the global unicast block, which excludes
 * loopback, mapped and compatible IPv4, NAT64, unique-local, link-local, site-local and multicast addresses.
 */
export function isPublicAddress(address: string): boolean {
  const bare = address.split('%')[0]!;
  if (net.isIPv4(bare)) return !reserved4.check(bare, 'ipv4');
  if (net.isIPv6(bare)) return global6.check(bare, 'ipv6') && !reserved6.check(bare, 'ipv6');
  return false;
}

export interface TransportOptions {
  resolve?: (host: string) => Promise<ResolvedAddress[]>;
  /**
   * An exception for one exact request, used only by tests and the local browser review to reach a synthetic site. No
   * configuration or request can set it.
   */
  allow?: (url: URL, address: string) => boolean;
}

const decoders: Record<string, () => NodeJS.ReadWriteStream> = { gzip: createGunzip, 'x-gzip': createGunzip, deflate: createInflate, br: createBrotliDecompress };

export function pageTransport(options: TransportOptions = {}): PageTransport {
  const resolver = options.resolve ?? ((host: string) => lookup(host, { all: true }));
  return (url, signal) =>
    new Promise<PageResponse>((resolve, reject) => {
      const host = url.hostname.replace(/^\[|\]$/g, '');
      const permitted = (address: string) => isPublicAddress(address) || Boolean(options.allow?.(url, address));
      // A literal address is connected to without any lookup, so it is checked here.
      if (net.isIP(host) && !permitted(host)) return reject(new BlockedAddressError());
      const checkedLookup: net.LookupFunction = (name, opts, callback) => {
        resolver(name).then(
          (answers) => {
            if (!answers.length) return callback(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }), '', 4);
            // One private answer refuses the whole name.
            if (answers.some((a) => !permitted(a.address))) return callback(new BlockedAddressError(), '', 4);
            if (opts.all) return (callback as unknown as (e: null, a: ResolvedAddress[]) => void)(null, answers);
            return callback(null, answers[0]!.address, answers[0]!.family);
          },
          (error: NodeJS.ErrnoException) => callback(error, '', 4),
        );
      };
      const request = (url.protocol === 'https:' ? https : http).request(
        url,
        { method: 'GET', lookup: checkedLookup, agent: false, signal, headers: { Accept: 'text/html', 'Accept-Encoding': 'identity', 'User-Agent': 'PulseGrow-PageCheck' } },
        (res) => {
          const encoding = String(res.headers['content-encoding'] ?? 'identity').toLowerCase();
          let body: Readable = res;
          if (encoding !== 'identity') {
            const decoder = decoders[encoding]?.();
            if (!decoder) {
              res.destroy();
              return reject(new Error('The page uses an unsupported encoding.'));
            }
            res.on('error', (e) => (decoder as unknown as Readable).destroy(e));
            body = res.pipe(decoder) as unknown as Readable;
            body.on('close', () => res.destroy());
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        },
      );
      // A second look at the address the socket actually reached.
      request.on('socket', (socket) => {
        socket.once('connect', () => {
          if (socket.remoteAddress && !permitted(socket.remoteAddress)) request.destroy(new BlockedAddressError());
        });
      });
      request.on('error', reject);
      request.end();
    });
}
