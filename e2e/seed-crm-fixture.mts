/**
 * UI-review fixture for the CRM (M5). Everything goes through the REAL API of a server running
 * against a THROWAWAY database whose URI must contain "ui_review"; only the synced campaign
 * hierarchy is inserted directly. Every record is synthetic and labeled "Fixture".
 *
 *   npx tsx e2e/seed-crm-fixture.mts <apiUrl> <webOrigin> <mongoUri> <password> <owner> <manager> <rep> <viewer>
 */
import mongoose from 'mongoose';
import { seedAccount, seedCampaign } from '../apps/api/test/fakes/seed-performance';

const [api, webOrigin, mongoUri, password, ownerEmail, managerEmail, repEmail, viewerEmail] = process.argv.slice(2);
if (!api || !webOrigin || !password || !ownerEmail || !managerEmail || !repEmail || !viewerEmail || !mongoUri?.includes('ui_review')) {
  console.error('Usage: <apiUrl> <webOrigin> <mongoUri containing "ui_review"> <password> <owner> <manager> <rep> <viewer>');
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
const org = (await call<{ organization: { id: string } }>(owner, null, 'POST', '/organizations', { name: 'Fixture Sales Agency', currency: 'USD' })).organization.id;
async function join(email: string, name: string, role: string) {
  const invite = await call<{ acceptUrl?: string }>(owner, org, 'POST', '/organization-members/invitations', { email, role });
  const cookie = await session(email, name);
  await call(cookie, null, 'POST', '/organization-members/invitations/accept', { token: new URL(invite.acceptUrl!).searchParams.get('token') });
  return cookie;
}
const manager = await join(managerEmail, 'Fixture Manager', 'SALES_MANAGER');
const rep = await join(repEmail, 'Fixture Rep', 'SALES_REPRESENTATIVE');
await join(viewerEmail, 'Fixture Viewer', 'VIEWER');
// A second organization for organization-switching review (empty CRM).
await call(owner, null, 'POST', '/organizations', { name: 'Fixture Second Client', currency: 'EUR' });

await mongoose.connect(mongoUri);
const { account } = await seedAccount(org, 'GOOGLE_ADS', 'USD', 'Fixture Google Ads');
await seedCampaign(account, '930000001', { name: 'Fixture · Search – Demo requests', channelType: 'SEARCH' });
await mongoose.disconnect();
const campaigns = await call<{ campaigns: Array<{ id: string; name: string }> }>(owner, org, 'GET', '/campaigns?preset=last_90_days&limit=100');
const campaignId = campaigns.campaigns[0]!.id;

// Website form lead with campaign evidence in UTM parameters (the full-journey lead).
const form = await call<{ source: { publicKey: string } }>(owner, org, 'POST', '/lead-sources', { type: 'WEBSITE_FORM', name: 'Fixture website form', allowedOrigins: ['https://fixture-client.example'], requireConsent: false, consentText: 'I agree to receive product updates.' });
const res = await fetch(`${api}/api/v1/public/forms/${form.source.publicKey}/submissions`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: 'https://fixture-client.example' },
  body: JSON.stringify({ _elapsedMs: 6000, name: 'Journey Fixture', email: 'journey.fixture@globex-fixture.example', phone: '+1 555 030 1000', company: 'Globex Fixture', message: 'Fixture: we need a demo.', consent: true, landingPageUrl: 'https://fixture-client.example/demo?utm_source=google&utm_medium=cpc&utm_campaign=930000001' }),
});
if (res.status !== 202) throw new Error(`form ${res.status}`);

const members = await call<{ members: Array<{ user: { id: string; name: string } }> }>(owner, org, 'GET', '/organization-members');
const id = (name: string) => members.members.find((m) => m.user.name === name)!.user.id;

// A manual lead with a manual campaign assignment, owned by the rep.
await call(owner, org, 'POST', '/leads', { fullName: 'Rep Lead Fixture', email: 'rep.lead.fixture@initech-fixture.example', company: 'Initech Fixture', ownerId: id('Fixture Rep'), attribution: { campaignId, note: 'Fixture: said they saw the search ad' } });

// Companies, contacts and deals for lists and the board.
const acme = await call<{ company: { id: string } }>(manager, org, 'POST', '/companies', { name: 'Acme Fixture GmbH', domain: 'acme-fixture.example', industry: 'Manufacturing', size: '51-200', address: { city: 'Berlin', country: 'Germany' } });
const anna = await call<{ contact: { id: string } }>(manager, org, 'POST', '/contacts', { firstName: 'Anna', lastName: 'Fixture', emails: [{ value: 'anna.fixture@acme-fixture.example' }], jobTitle: 'Head of Ops', companyId: acme.company.id });
await call(manager, org, 'POST', '/contacts', { firstName: 'Anna', lastName: 'Fixture', phones: [{ value: '+49 30 5550 1000' }], companyId: acme.company.id });
await call(manager, org, 'POST', '/deals', { title: 'Fixture · Acme rollout (manager)', amount: '48000.00', currency: 'EUR', companyId: acme.company.id, primaryContactId: anna.contact.id, contactIds: [anna.contact.id], expectedCloseDate: new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10) });
await call(manager, org, 'POST', '/deals', { title: 'Fixture · Acme support plan', amount: '9500.00', currency: 'EUR', companyId: acme.company.id });
const repContact = await call<{ contact: { id: string } }>(rep, org, 'POST', '/contacts', { firstName: 'Ravi', lastName: 'Fixture', emails: [{ value: 'ravi.fixture@umbrella-fixture.example' }] });
await call(rep, org, 'POST', '/deals', { title: 'Fixture · Umbrella pilot (rep)', amount: '12000.00', currency: 'USD', primaryContactId: repContact.contact.id, contactIds: [repContact.contact.id], expectedCloseDate: new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10) });
await call(rep, org, 'POST', '/tasks', { title: 'Fixture · Call Ravi back', type: 'CALL', contactId: repContact.contact.id, dueAt: new Date(Date.now() - 3_600_000).toISOString(), priority: 'HIGH' });

console.log(JSON.stringify({ organizationId: org, ok: true }));
