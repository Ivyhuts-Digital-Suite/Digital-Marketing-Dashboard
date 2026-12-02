/**
 * SYNTHETIC Ivyhuts Insight Pulse Grow API on localhost, for browser reviews. It serves the same stand-in the API
 * tests use, over real HTTP, so the real pinned transport is exercised. All figures are invented.
 *
 *   npx tsx e2e/fake-insight-server.mts <port> <secret>
 */
import { createServer } from 'node:http';
import { FakeInsight } from '../apps/api/test/fakes/fake-insight';

const [port = '4399', secret] = process.argv.slice(2);
if (!secret || secret.length < 32) {
  console.error('Usage: <port> <secret of 32 characters or more>');
  process.exit(1);
}
const insight = new FakeInsight();
insight.secret = secret;

createServer(async (req, res) => {
  const request = { method: req.method ?? 'GET', url: new URL(req.url ?? '/', `http://localhost:${port}`), headers: new Headers(req.headers as Record<string, string>), body: null };
  const answer = await insight.answer(request);
  res.writeHead(answer.status, Object.fromEntries(answer.headers.entries()));
  res.end(await answer.text());
}).listen(Number(port), '127.0.0.1', () => console.log(`synthetic insight on ${port}`));
