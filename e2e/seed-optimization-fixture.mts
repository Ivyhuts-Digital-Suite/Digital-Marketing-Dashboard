/**
 * UI-review fixture for Optimization (M7) and Advanced Analytics / Audiences (M8). Users and
 * organizations are created through the REAL API of a server running against a THROWAWAY
 * database whose URI must contain "ui_review"; the synced campaign hierarchy, platform metrics
 * and CRM outcome records are inserted directly. All data is synthetic and labeled "Fixture".
 * No ad-platform credentials are stored: execution in the review cannot reach Google or Meta.
 *
 *   npx tsx e2e/seed-optimization-fixture.mts <apiUrl> <webOrigin> <mongoUri> <password> <owner> <manager> <analyst> <rep> <viewer>
 */
import mongoose, { Types } from 'mongoose';
import { addDays, todayIn } from '@mp/shared';
import { seedAccount, seedCampaign, seedMetric } from '../apps/api/test/fakes/seed-performance';
import { seedLead, seedWonDeal } from '../apps/api/test/fakes/seed-crm-outcomes';

const [api, webOrigin, mongoUri, password, ownerEmail, managerEmail, analystEmail, repEmail, viewerEmail] = process.argv.slice(2);
if (!api || !webOrigin || !password || !ownerEmail || !managerEmail || !analystEmail || !repEmail || !viewerEmail || !mongoUri?.includes('ui_review')) {
  console.error('Usage: <apiUrl> <webOrigin> <mongoUri containing "ui_review"> <password> <owner> <manager> <analyst> <rep> <viewer>');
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
{
  // Safety: the API must be writing to the same ui_review database (MONGODB_DB_NAME in .env can override the URI's name).
  const probe = await mongoose.createConnection(mongoUri).asPromise();
  const found = await probe.db!.collection('users').countDocuments({ email: ownerEmail.toLowerCase() });
  await probe.close();
  if (!found) {
    console.error('Refusing to continue: the API is not using the ui_review database given here. Start the review API with MONGODB_URI and MONGODB_DB_NAME both pointing at it.');
    process.exit(1);
  }
}
const org = (await call<{ organization: { id: string } }>(owner, null, 'POST', '/organizations', { name: 'Fixture Optimization Agency', currency: 'USD' })).organization.id;
async function join(email: string, name: string, role: string) {
  const invite = await call<{ acceptUrl?: string }>(owner, org, 'POST', '/organization-members/invitations', { email, role });
  const cookie = await session(email, name);
  await call(cookie, null, 'POST', '/organization-members/invitations/accept', { token: new URL(invite.acceptUrl!).searchParams.get('token') });
  return cookie;
}
await join(managerEmail, 'Fixture Manager', 'MARKETING_MANAGER');
await join(analystEmail, 'Fixture Analyst', 'MARKETING_ANALYST');
await join(repEmail, 'Fixture Rep', 'SALES_REPRESENTATIVE');
await join(viewerEmail, 'Fixture Viewer', 'VIEWER');
await call(owner, null, 'POST', '/organizations', { name: 'Fixture Other Client', currency: 'EUR' });

await mongoose.connect(mongoUri);
const repId = (await mongoose.connection.db!.collection('users').findOne({ email: repEmail.toLowerCase() }))!._id as Types.ObjectId;
const today = todayIn('UTC');
const daily = (micros: number, id: string | null) => ({ type: 'DAILY', amountMicros: micros, remainingMicros: null, currency: 'USD', deliveryMethod: 'STANDARD', shared: false, providerBudgetId: id });
const g = await seedAccount(org, 'GOOGLE_ADS', 'USD', 'Fixture Google Ads');
const brand = await seedCampaign(g.account, '940100001', { name: 'Fixture · Search – Brand', channelType: 'SEARCH', budget: daily(50_000_000, '9401') });
await seedCampaign(g.account, '940100002', { name: 'Fixture · Display – Prospecting', channelType: 'DISPLAY', budget: daily(30_000_000, '9402') });
await seedCampaign(g.account, '940100003', { name: 'Fixture · Search – Generic', channelType: 'SEARCH', budget: daily(40_000_000, '9403') });
const m = await seedAccount(org, 'META_ADS', 'INR', 'Fixture Meta Ads');
const meta = await seedCampaign(m.account, '120900001', { name: 'Fixture · Meta – Lead form', objective: 'OUTCOME_LEADS', budget: { ...daily(1_000_000_000, null), currency: 'INR' } });
// A second, costlier INR campaign so the Meta lead-form campaign is compared within INR.
await seedCampaign(m.account, '120900002', { name: 'Fixture · Meta – Video views', objective: 'OUTCOME_LEADS' });
for (let d = 1; d <= 60; d += 1) {
  const date = addDays(today, -d);
  const spike = d === 4;
  await seedMetric(g.account, { date, campaign: '940100001', metrics: { spendMicros: 49_000_000, impressions: 2000, clicks: 100, conversions: 4, leads: 4, searchImpressionShare: 0.5, searchBudgetLostImpressionShare: 0.3 } });
  await seedMetric(g.account, { date, campaign: '940100002', metrics: { spendMicros: spike ? 120_000_000 : 30_000_000, impressions: 9000, clicks: 20, conversions: 0, leads: 0 } });
  await seedMetric(g.account, { date, campaign: '940100003', metrics: { spendMicros: 40_000_000, impressions: 2000, clicks: 60, conversions: 1, leads: 1 } });
  await seedMetric(m.account, { date, campaign: '120900001', metrics: { spendMicros: 900_000_000, impressions: 5000, clicks: 200, conversions: 10, leads: 10 } });
  await seedMetric(m.account, { date, campaign: '120900002', metrics: { spendMicros: 600_000_000, impressions: 8000, clicks: 90, conversions: 1, leads: 1 } });
  for (const [value, share] of [['MOBILE', 0.7], ['DESKTOP', 0.25], ['TABLET', 0.05]] as const) {
    await seedMetric(g.account, { date, campaign: '940100001', breakdownType: 'device', breakdownValue: value, metrics: { spendMicros: Math.round(49_000_000 * share), impressions: Math.round(2000 * share), clicks: Math.round(100 * share), conversions: value === 'MOBILE' ? 3 : value === 'DESKTOP' ? 1 : 0, leads: value === 'MOBILE' ? 3 : value === 'DESKTOP' ? 1 : 0 } });
  }
}
// CRM outcomes (synthetic, labeled by source values): newsletter leads qualify well, banner leads poorly.
const at = (d: number) => new Date(`${addDays(today, -d)}T12:00:00Z`);
for (let i = 0; i < 30; i += 1) {
  const converted = i < 4 ? { dealId: new Types.ObjectId(), at: at(2) } : null;
  const lead = await seedLead(org, { receivedAt: at(5 + (i % 20)), campaignId: brand._id, utmSource: 'fixture-newsletter', status: i < 22 ? 'QUALIFIED' : 'NEW', converted, consent: i < 20 ? 'GRANTED' : 'UNKNOWN', country: 'DE', ownerId: i < 5 ? repId : null, channel: 'PAID_SEARCH' });
  if (converted) await seedWonDeal(org, { _id: converted.dealId, leadId: lead._id, amountMinor: 250_000, currency: 'USD', closeDate: addDays(today, -2), ownerId: i < 2 ? repId : null });
}
for (let i = 0; i < 40; i += 1) await seedLead(org, { receivedAt: at(5 + (i % 25)), campaignId: meta._id, provider: 'META_ADS', utmSource: 'fixture-banner', status: i < 4 ? 'QUALIFIED' : 'NEW', country: 'FR', channel: 'PAID_SOCIAL' });
for (let i = 0; i < 12; i += 1) await seedLead(org, { receivedAt: at(3 + i), utmSource: null, channel: 'DIRECT', status: i < 3 ? 'QUALIFIED' : 'NEW', country: 'DE' });
for (let i = 0; i < 3; i += 1) await seedLead(org, { receivedAt: at(6), utmSource: 'fixture-rare-partner', channel: 'REFERRAL' });
await mongoose.disconnect();
console.log(`Seeded organization ${org}`);
