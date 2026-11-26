import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { inspectPage, type InspectOptions } from '../src/modules/google-campaigns/page-check';
import { isPublicAddress, pageTransport, type PageTransport, type ResolvedAddress, type TransportOptions } from '../src/modules/google-campaigns/page-transport';
import { buildContext } from './helpers';

/**
 * The landing page checker against server-side request forgery. A local server stands in for "an internal service": every
 * refusal is proved by that server receiving no connection, not only by the message. Nothing leaves the machine.
 */
let server: Server;
let port = 0;
let connections = 0;
let seen: IncomingMessage[] = [];
let respond: (req: IncomingMessage, res: ServerResponse) => void;
const PAGE = '<html><head><title>Internal</title></head><body><h1>Secret</h1></body></html>';

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(req);
    respond(req, res);
  });
  server.on('connection', () => (connections += 1));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  connections = 0;
  seen = [];
  respond = (_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
});

const resolverFor = (...answers: ResolvedAddress[][]) => {
  const calls: string[] = [];
  const resolve = async (host: string) => {
    calls.push(host);
    return answers[Math.min(calls.length - 1, answers.length - 1)]!;
  };
  return { resolve, calls };
};
const v4 = (address: string) => ({ address, family: 4 });
const v6 = (address: string) => ({ address, family: 6 });
/** Lets one test host reach the local server, standing in for a public site. */
const toLocal: TransportOptions['allow'] = (url, address) => url.hostname === 'public.test' && address === '127.0.0.1';
const check = (url: string, transport: TransportOptions = {}, over: Partial<InspectOptions> = {}) =>
  inspectPage(url, { transport: pageTransport(transport), requireHttps: false, anyPort: () => true, timeoutMs: 3_000, ...over });

describe('which addresses are public', () => {
  it('refuses loopback, private, link-local, metadata and other reserved IPv4 addresses', () => {
    for (const a of ['127.0.0.1', '127.255.255.254', '0.0.0.0', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.0.1', '100.64.0.1', '100.100.100.200', '169.254.0.1', '169.254.169.254', '168.63.129.16', '192.0.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255']) expect(isPublicAddress(a), a).toBe(false);
    for (const a of ['8.8.8.8', '93.184.216.34', '172.32.0.1', '100.128.0.1']) expect(isPublicAddress(a), a).toBe(true);
  });

  it('refuses private, mapped, translated, tunnelled and link-local IPv6 addresses', () => {
    for (const a of ['::1', '::', '::127.0.0.1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001::1', '2001:db8::1', 'fc00::1', 'fd00:ec2::254', 'fe80::1', 'fe80::1%eth0', 'fec0::1', 'ff02::1', '100::1']) expect(isPublicAddress(a), a).toBe(false);
    for (const a of ['2606:4700:4700::1111', '2a00:1450:4009::200e']) expect(isPublicAddress(a), a).toBe(true);
    expect(isPublicAddress('not-an-address')).toBe(false);
  });
});

describe('literal addresses', () => {
  it('never connects to loopback, private, link-local or metadata addresses, however they are written', async () => {
    const urls = [`http://127.0.0.1:${port}/`, `http://127.1:${port}/`, `http://2130706433:${port}/`, `http://0x7f000001:${port}/`, `http://0177.0.0.1:${port}/`, `http://0.0.0.0:${port}/`, `http://[::1]:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, 'http://10.0.0.5/', 'http://192.168.1.1/', 'http://172.20.0.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[fd00:ec2::254]/', 'http://[fe80::1]/', 'http://100.100.100.200/'];
    for (const url of urls) {
      const r = await check(url);
      expect([r.ok, r.error], url).toEqual([false, 'This address is not a public website.']);
    }
    expect(connections).toBe(0);
  });

  it('refuses the same under the default configuration of a running server, outside production too', async () => {
    const { pageCheck, config } = buildContext();
    expect(config.isProduction).toBe(false);
    for (const url of ['http://127.0.0.1/', 'http://localhost/', 'http://169.254.169.254/']) {
      expect((await inspectPage(url, { ...pageCheck, requireHttps: false })).error, url).toBe('This address is not a public website.');
    }
    expect((await inspectPage(`http://127.0.0.1:${port}/`, { ...pageCheck, requireHttps: false })).error).toBe('Only standard web ports can be checked.');
    expect(connections).toBe(0);
  });
});

describe('host names and DNS rebinding', () => {
  it('refuses a name that resolves to a private address, or to any private address among several', async () => {
    for (const answers of [[v4('127.0.0.1')], [v4('10.1.2.3')], [v6('::1')], [v6('fd12::1')], [v4('169.254.169.254')], [v4('93.184.216.34'), v4('127.0.0.1')]]) {
      const dns = resolverFor(answers);
      const r = await check(`http://attacker.test:${port}/`, { resolve: dns.resolve });
      expect(r.error, JSON.stringify(answers)).toBe('This address is not a public website.');
    }
    expect(connections).toBe(0);
    expect((await check(`http://localhost:${port}/`)).error).toBe('This address is not a public website.');
    expect(connections).toBe(0);
  });

  it('connects to exactly the address it checked, resolving once', async () => {
    const dns = resolverFor([v4('127.0.0.1')], [v4('10.0.0.1')]);
    const r = await check(`http://public.test:${port}/rooms`, { resolve: dns.resolve, allow: toLocal });
    expect(r).toMatchObject({ ok: true, status: 200, title: 'Internal' });
    expect(dns.calls).toEqual(['public.test']);
    expect(seen[0]!.headers.host).toBe(`public.test:${port}`);
    expect(seen[0]!.headers.cookie).toBeUndefined();
  });

  it('checks the answer used for the connection when a name changes its answer', async () => {
    // First a harmless answer for the first hop, then the internal address for the next resolution of the same name.
    const dns = resolverFor([v4('127.0.0.1')], [v4('127.0.0.2')]);
    respond = (_req, res) => res.writeHead(302, { location: `http://public.test:${port}/again` }).end();
    const r = await check(`http://public.test:${port}/`, { resolve: dns.resolve, allow: toLocal });
    expect(r.error).toBe('This address is not a public website.');
    expect(dns.calls).toHaveLength(2);
    expect(connections).toBe(1);
  });

  it('reports a name that does not resolve without describing the network', async () => {
    expect((await check('http://nowhere.test/', { resolve: async () => [] })).error).toBe('The page could not be reached.');
  });
});

describe('redirects', () => {
  it('refuses a redirect to a private address, a metadata address, another scheme or a user name', async () => {
    for (const [location, message] of [[`http://127.0.0.1:${port}/admin`, /not a public website/], ['http://169.254.169.254/latest', /not a public website/], ['http://[::1]/', /not a public website/], ['http://internal.test/', /not a public website/], ['file:///etc/passwd', /Only web addresses/], ['http://user:pw@public.test/', /user name/]] as Array<[string, RegExp]>) {
      connections = 0;
      respond = (_req, res) => res.writeHead(302, { location }).end();
      const dns = { resolve: async (host: string) => [v4(host === 'public.test' ? '127.0.0.1' : '10.0.0.9')] };
      const r = await check(`http://public.test:${port}/`, { ...dns, allow: toLocal });
      expect(r.error, location).toMatch(message);
      expect(connections, location).toBe(1);
    }
  });

  it('follows a few redirects and stops a loop', async () => {
    const dns = { resolve: async () => [v4('127.0.0.1')], allow: toLocal };
    respond = (req, res) => (req.url === '/end' ? res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE) : res.writeHead(301, { location: '/end' }).end());
    expect(await check(`http://public.test:${port}/`, dns)).toMatchObject({ ok: true, finalUrl: `http://public.test:${port}/end` });
    connections = 0;
    respond = (_req, res) => res.writeHead(302, { location: '/again' }).end();
    expect((await check(`http://public.test:${port}/`, dns)).error).toBe('Too many redirects.');
    expect(connections).toBe(4);
  });
});

describe('limits and content', () => {
  const dns = { resolve: async () => [v4('127.0.0.1')], allow: toLocal };
  const url = () => `http://public.test:${port}/`;

  it('refuses addresses that are not web addresses, carry a user name, use odd ports, or are not https where required', async () => {
    for (const bad of ['not a url', '', 'ftp://93.184.216.34/', 'file:///etc/hosts', 'gopher://93.184.216.34/', 'http://a:b@93.184.216.34/']) expect((await check(bad)).ok, bad).toBe(false);
    expect((await check('http://93.184.216.34:6379/', {}, { anyPort: () => false })).error).toBe('Only standard web ports can be checked.');
    expect((await check('http://93.184.216.34/', {}, { requireHttps: true })).error).toBe('Only https pages can be checked.');
    expect(connections).toBe(0);
  });

  it('gives up on a page that does not answer, or that answers too slowly', async () => {
    respond = () => undefined;
    expect((await check(url(), dns, { timeoutMs: 300 })).error).toBe('The page took too long to answer.');
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.write('<html>');
    };
    expect(await check(url(), dns, { timeoutMs: 300 })).toMatchObject({ ok: false, error: 'The page took too long to answer.' });
  });

  it('reads no more than the limit from an oversized or endless page, compressed or not', async () => {
    const huge = `<html><head><title>Big</title></head><body>${'word '.repeat(600_000)}</body></html>`;
    respond = (_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(huge);
    expect(await check(url(), dns)).toMatchObject({ ok: true, bytes: 600_000, title: 'Big' });
    respond = (_req, res) => res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }).end(gzipSync(huge));
    expect(await check(url(), dns)).toMatchObject({ ok: true, bytes: 600_000, title: 'Big' });
    let timer: NodeJS.Timeout | undefined;
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      timer = setInterval(() => res.write('x'.repeat(100_000)), 1);
      res.on('close', () => clearInterval(timer));
    };
    expect(await check(url(), dns)).toMatchObject({ ok: true, bytes: 600_000 });
    clearInterval(timer);
  });

  it('refuses things that are not web pages, unknown encodings and error answers', async () => {
    respond = (_req, res) => res.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF');
    expect((await check(url(), dns)).error).toBe('The address is not a web page.');
    respond = (_req, res) => res.writeHead(200, { 'content-type': 'application/json; note=text/html' }).end('{}');
    expect((await check(url(), dns)).error).toBe('The address is not a web page.');
    respond = (_req, res) => res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'zstd' }).end('x');
    expect((await check(url(), dns)).error).toBe('The page uses an unsupported encoding.');
    respond = (_req, res) => res.writeHead(503, { 'content-type': 'text/html' }).end();
    expect(await check(url(), dns)).toMatchObject({ ok: false, status: 503 });
  });

  it('records timing from one request', async () => {
    let t = 0;
    const transport: PageTransport = async () => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Readable.from([Buffer.from(PAGE)]) });
    const r = await inspectPage('https://public.example/rooms', { transport, requireHttps: true, now: () => (t += 120) });
    expect(r).toMatchObject({ ok: true, https: true, responseMs: 120, error: null });
  });
});
