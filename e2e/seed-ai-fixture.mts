/**
 * UI-review fixture for AI Intelligence (M6). Everything goes through the REAL API of a server
 * running against a THROWAWAY database whose URI must contain "ui_review"; only the synced
 * campaign hierarchy and platform metrics are inserted directly. All data is synthetic and
 * labeled "Fixture". AI output in the review comes from the test provider (not real AI).
 *
 *   npx tsx e2e/seed-ai-fixture.mts <apiUrl> <webOrigin> <mongoUri> <password> <owner> <marketer> <rep> <viewer>
 */
import mongoose from 'mongoose';
import { addDays, todayIn } from '@mp/shared';
import { seedAccount, seedCampaign, seedMetric } from '../apps/api/test/fakes/seed-performance';

const [api, webOrigin, mongoUri, password, ownerEmail, marketerEmail, repEmail, viewerEmail] = process.argv.slice(2);
if (!api || !webOrigin || !password || !ownerEmail || !marketerEmail || !repEmail || !viewerEmail || !mongoUri?.includes('ui_review')) {
  console.error('Usage: <apiUrl> <webOrigin> <mongoUri containing "ui_review"> <password> <owner> <marketer> <rep> <viewer>');
  process.exit(1);
}

const json = { 'Content-Type': 'application/json', Origin: webOrigin };
async function session(email: string, name: string) {
  const res = await fetch(`${api}/api/v1/auth/register`, { method: 'POST', headers: json, body: JSON.stringify({ name, email, password }) });
  if (!res.ok) throw new Error(`register ${res.status}`);
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
async function call<T>(cookie: string, org: string | null, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${api}/api/v1${path}`, { method, headers: { ...json, Cookie: cookie, ...(org && { 'X-Organization-Id': org }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const parsed = (await res.json()) as { data: T; error?: { message: string } };
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${parsed.error?.message}`);
  return parsed.data;
}

const owner = await session(ownerEmail, 'Fixture Owner');

// Safety: the API must be writing to the same ui_review database (MONGODB_DB_NAME in .env can override the URI's name).
{
  const probe = await mongoose.createConnection(mongoUri).asPromise();
  const found = await probe.db!.collection('users').countDocuments({ email: ownerEmail.toLowerCase() });
  await probe.close();
  if (!found) {
    console.error('Refusing to continue: the API is not using the ui_review database given here. Start the review API with MONGODB_URI and MONGODB_DB_NAME both pointing at it.');
    process.exit(1);
  }
}
const org = (await call<{ organization: { id: string } }>(owner, null, 'POST', '/organizations', { name: 'Fixture AI Agency', currency: 'USD' })).organization.id;
async function join(email: string, name: string, role: string) {
  const invite = await call<{ acceptUrl?: string }>(owner, org, 'POST', '/organization-members/invitations', { email, role });
  const cookie = await session(email, name);
  await call(cookie, null, 'POST', '/organization-members/invitations/accept', { token: new URL(invite.acceptUrl!).searchParams.get('token') });
  return cookie;
}
await join(marketerEmail, 'Fixture Marketer', 'MARKETING_MANAGER');
const rep = await join(repEmail, 'Fixture Rep', 'SALES_REPRESENTATIVE');
await join(viewerEmail, 'Fixture Viewer', 'VIEWER');
await call(owner, null, 'POST', '/organizations', { name: 'Fixture Other Client', currency: 'EUR' });

await mongoose.connect(mongoUri);
const today = todayIn('UTC');
const { account } = await seedAccount(org, 'GOOGLE_ADS', 'USD', 'Fixture Google Ads');
await seedCampaign(account, '940000001', { name: 'Fixture · Search – Brand', channelType: 'SEARCH' });
await seedCampaign(account, '940000002', { name: 'Fixture · Search – Generic', channelType: 'SEARCH' });
for (let d = 0; d < 60; d += 1) {
  const recent = d < 30;
  await seedMetric(account, { date: addDays(today, -d), campaign: '940000001', metrics: { spendMicros: 30_000_000, impressions: 1200, clicks: 60, conversions: 3, leads: 3 } });
  await seedMetric(account, { date: addDays(today, -d), campaign: '940000002', metrics: { spendMicros: recent ? 70_000_000 : 45_000_000, impressions: 2500, clicks: recent ? 70 : 90, conversions: recent ? 1 : 4, leads: recent ? 1 : 4 } });
}
await mongoose.disconnect();

// CRM: an owner-owned and a rep-owned won deal, plus leads.
const pipelines = await call<{ pipelines: Array<{ isDefault: boolean; stages: Array<{ id: string; category: string }> }> }>(owner, org, 'GET', '/pipelines');
const won = pipelines.pipelines.find((p) => p.isDefault)!.stages.find((s) => s.category === 'WON')!.id;
for (const [cookie, title, amount] of [[owner, 'Fixture · Enterprise deal', '18000.00'], [rep, 'Fixture · Rep deal', '2500.00']] as const) {
  const { deal } = await call<{ deal: { id: string; version: number } }>(cookie, org, 'POST', '/deals', { title, amount, currency: 'USD' });
  await call(cookie, org, 'POST', `/deals/${deal.id}/transition`, { stageId: won, actualCloseDate: today, version: deal.version });
}
for (const n of [1, 2, 3]) await call(owner, org, 'POST', '/leads', { fullName: `Fixture Lead ${n}`, email: `fixture.lead${n}@example.test` });

// Marketing Brain facts entered by a member.
const brain = await call<{ version: number }>(owner, org, 'GET', '/ai/brain');
await call(owner, org, 'PATCH', '/ai/brain/profile', { fields: { industry: 'Fixture B2B software', description: 'Fixture: CRM and analytics platform for marketing agencies.', valueProposition: 'Fixture: one place for ads, leads and revenue.' }, version: brain.version });
await call(owner, org, 'POST', '/ai/brain/items', { kind: 'PRODUCT', title: 'Fixture Agency CRM', description: 'Fixture product' });

console.log(JSON.stringify({ organizationId: org, ok: true }));
