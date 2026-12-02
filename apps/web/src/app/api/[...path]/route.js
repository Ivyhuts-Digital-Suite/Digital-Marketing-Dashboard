/**
 * Single-project Vercel deployment: serves the Express API (built by @mp/api) from the web app
 * by forwarding to it on a loopback port inside the same function. Locally, next.config.ts
 * rewrites /api/* to the standalone API first, so this is not used.
 */
import { createServer } from 'node:http';
import { after } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

let started;

async function start() {
  const api = await import('../../../../../api/dist/vercel.js');
  const server = createServer((req, res) => {
    api.default(req, res).catch(() => {
      res.statusCode = 500;
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  return { origin: `http://127.0.0.1:${server.address().port}`, settleBackground: api.settleBackground };
}

async function forward(request) {
  started ??= start().catch((error) => {
    started = undefined;
    throw error;
  });
  const { origin, settleBackground } = await started;
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  for (const name of ['host', 'connection', 'content-length', 'expect', 'accept-encoding']) headers.delete(name);
  // The same app may be reached on several Vercel domains. A request whose Origin is the host
  // serving it is same-origin, so present it to the API as the configured web origin.
  const caller = headers.get('origin');
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (process.env.WEB_URL && caller && URL.canParse(caller) && new URL(caller).host === host) {
    headers.set('origin', new URL(process.env.WEB_URL).origin);
  }
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  const response = await fetch(`${origin}${url.pathname}${url.search}`, {
    method: request.method,
    headers,
    body: hasBody ? await request.arrayBuffer() : undefined,
    redirect: 'manual',
  });
  // Keeps the function alive while a cron run processes jobs after the response.
  if (url.pathname.endsWith('/cron/run')) after(settleBackground);
  const outgoing = new Headers(response.headers);
  for (const name of ['connection', 'keep-alive', 'transfer-encoding']) outgoing.delete(name);
  return new Response(response.body, { status: response.status, headers: outgoing });
}

export { forward as GET, forward as HEAD, forward as POST, forward as PUT, forward as PATCH, forward as DELETE, forward as OPTIONS };
