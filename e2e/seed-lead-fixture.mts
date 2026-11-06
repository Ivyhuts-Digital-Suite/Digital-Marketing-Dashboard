/**
 * UI-review fixture for the Leads section. Leads are created through the REAL API pipeline
 * (public website form endpoint, Google lead form webhook, manual entry) of a server running
 * against a THROWAWAY database; only the synced campaign hierarchy and platform-reported
 * lead metrics are inserted directly. Every record is synthetic and labeled "Fixture".
 * Meta Lead Ads cannot be exercised here without Meta credentials.
 *
 *   npx tsx e2e/seed-lead-fixture.mts <apiUrl> <webOrigin> <mongoUri> <ownerEmail> <viewerEmail> <password>
 */
import mongoose, { Types } from 'mongoose';
import { addDays, todayIn } from '@mp/shared';
import { seedAccount, seedCampaign, seedMetric } from '../apps/api/test/fakes/seed-performance';

const [api, webOrigin, mongoUri, ownerEmail, viewerEmail, password] = process.argv.slice(2);
if (!api || !webOrigin || !ownerEmail || !viewerEmail || !password || !mongoUri?.includes('ui_review')) {
  console.error('Usage: <apiUrl> <webOrigin> <mongoUri containing "ui_review"> <ownerEmail> <viewerEmail> <password>');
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
const org = (await call<{ organization: { id: string } }>(owner, null, 'POST', '/organizations', { name: 'Fixture Leads Agency', currency: 'USD' })).organization.id;

// Viewer member (read-only) for permission review.
const invite = await call<{ acceptUrl?: string }>(owner, org, 'POST', '/organization-members/invitations', { email: viewerEmail, role: 'VIEWER' });
const token = new URL(invite.acceptUrl!).searchParams.get('token');
const viewer = await session(viewerEmail, 'Fixture Viewer');
await call(viewer, null, 'POST', '/organization-members/invitations/accept', { token });

// Synced campaign hierarchy + platform-reported lead metrics (synthetic).
await mongoose.connect(mongoUri);
const { account: google } = await seedAccount(org, 'GOOGLE_ADS', 'USD', 'Fixture Google Ads');
const { account: meta } = await seedAccount(org, 'META_ADS', 'USD', 'Fixture Meta Ads');
await seedCampaign(google, '910000001', { name: 'Fixture · Search – Demo requests', channelType: 'SEARCH' });
await seedCampaign(google, '910000002', { name: 'Fixture · Webinar Spring', channelType: 'SEARCH' });
await seedCampaign(meta, '920000001', { name: 'Fixture · Lead Gen – Q4', objective: 'OUTCOME_LEADS' });
const today = todayIn('UTC');
for (let d = 1; d <= 20; d += 1) {
  await seedMetric(google, { date: addDays(today, -d), campaign: '910000001', metrics: { spendMicros: 80_000_000, impressions: 3000, clicks: 120, conversions: 4, leads: 3 } });
  await seedMetric(meta, { date: addDays(today, -d), campaign: '920000001', metrics: { spendMicros: 60_000_000, impressions: 9000, clicks: 140, conversions: 5, leads: 5 } });
}
await mongoose.disconnect();

// Website form leads through the public endpoint.
const form = await call<{ source: { publicKey: string } }>(owner, org, 'POST', '/lead-sources', {
  type: 'WEBSITE_FORM',
  name: 'Fixture website contact form',
  allowedOrigins: ['https://fixture-client.example'],
  requireConsent: false,
  consentText: 'I agree to receive product updates.',
  customFields: [{ key: 'team_size', label: 'Team size', type: 'number' }],
});
const submit = async (body: Record<string, unknown>) => {
  const res = await fetch(`${api}/api/v1/public/forms/${form.source.publicKey}/submissions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://fixture-client.example' }, body: JSON.stringify({ _elapsedMs: 6000, ...body }) });
  if (res.status !== 202) throw new Error(`submit ${res.status} ${await res.text()}`);
};
const people = ['Avery Fixture', 'Blake Fixture', 'Casey Fixture', 'Devon Fixture', 'Emerson Fixture', 'Finley Fixture', 'Harper Fixture', 'Jordan Fixture', 'Kai Fixture', 'Logan Fixture', 'Morgan Fixture', 'Quinn Fixture'];
const landings = [
  'https://fixture-client.example/demo?utm_source=google&utm_medium=cpc&utm_campaign=910000001&gclid=Cj0-fixture',
  'https://fixture-client.example/webinar?utm_source=google&utm_medium=cpc&utm_campaign=Fixture%20%C2%B7%20Webinar%20Spring',
  'https://fixture-client.example/?fbclid=IwAR-fixture',
  'https://fixture-client.example/pricing?utm_source=facebook&utm_medium=paid_social&utm_campaign=unknown-campaign',
  'https://fixture-client.example/',
];
const referrers = [null, 'https://www.google.com/', null, null, 'https://partner-blog.example/review'];
for (const [i, name] of people.entries()) {
  await submit({
    name,
    email: `${name.split(' ')[0]!.toLowerCase()}.fixture@example.test`,
    phone: `+1 555 010 ${String(1000 + i)}`,
    company: `Fixture Co ${String.fromCharCode(65 + i)}`,
    message: `Fixture enquiry ${i + 1}: interested in a demo.`,
    landingPageUrl: landings[i % landings.length],
    referrer: referrers[i % referrers.length] ?? undefined,
    consent: i % 3 === 0,
    customFields: { team_size: 5 + i },
  });
}
// A repeat enquiry (merged into the same lead) and a phone match with a different email (possible duplicate).
await submit({ name: 'Avery Fixture', email: 'avery.fixture@example.test', message: 'Fixture follow-up: any update?', landingPageUrl: landings[1] });
await submit({ name: 'Avery F. Fixture', email: 'avery.work.fixture@example.test', phone: '+1 555 010 1000', message: 'Fixture: same phone, different email.' });
// Spam (honeypot) — acknowledged but never stored as a lead.
await submit({ email: 'bot.fixture@example.test', _hp: 'http://spam.example' });

// Google Ads lead form webhook deliveries.
const google_ = await call<{ source: { publicKey: string }; webhookKey: string }>(owner, org, 'POST', '/lead-sources', { type: 'GOOGLE_ADS_LEAD_FORM', name: 'Fixture Google lead forms' });
const hook = (body: Record<string, unknown>) =>
  fetch(`${api}/api/v1/webhooks/google-ads/leads/${google_.source.publicKey}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ google_key: google_.webhookKey, api_version: '1.0', ...body }) });
for (let i = 0; i < 4; i += 1) {
  await hook({
    lead_id: `fixture-gl-${i}`,
    form_id: 4401,
    campaign_id: '910000001',
    adgroup_id: '55',
    gcl_id: `Cj0-fixture-${i}`,
    user_column_data: [
      { column_id: 'FULL_NAME', string_value: `Google Fixture ${i + 1}` },
      { column_id: 'EMAIL', string_value: `google.fixture${i + 1}@example.test` },
      { column_id: 'PHONE_NUMBER', string_value: `+1 555 020 ${String(2000 + i)}` },
      { column_id: 'COMPANY_NAME', string_value: `Fixture Search Co ${i + 1}` },
    ],
  });
}
await hook({ lead_id: 'fixture-test', is_test: true, user_column_data: [{ column_id: 'EMAIL', string_value: 'test@example.test' }] });
// A delivery with no usable identity → a failed event for the monitoring view.
await hook({ lead_id: 'fixture-broken', campaign_id: '910000001', user_column_data: [{ column_id: 'CITY', string_value: 'Nowhere' }] });

// Manual leads.
const members = await call<{ members: Array<{ user: { id: string; name: string } }> }>(owner, org, 'GET', '/organization-members');
const ownerId = members.members.find((m) => m.user.name === 'Fixture Owner')!.user.id;
await call(owner, org, 'POST', '/leads', { fullName: 'Phone Fixture', email: 'phone.fixture@example.test', company: 'Fixture Walk-in Ltd', origin: 'Phone call', status: 'CONTACTED', ownerId, notes: 'Fixture: called the office.' });
await call(owner, org, 'POST', '/leads', { fullName: 'Event Fixture', phone: '020 7946 0999', origin: 'Trade show', status: 'QUALIFIED', ownerId, attribution: { campaignId: (await call<{ campaigns: Array<{ id: string; name: string }> }>(owner, org, 'GET', '/campaigns?preset=last_90_days&limit=100')).campaigns.find((c) => c.name.includes('Lead Gen'))!.id, note: 'Fixture: mentioned the Facebook ad' } });

console.log(JSON.stringify({ organizationId: org, ok: true }));
void Types;
