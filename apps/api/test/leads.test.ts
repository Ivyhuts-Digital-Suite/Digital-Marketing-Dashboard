import { createHmac } from 'node:crypto';
import { Writable } from 'node:stream';
import type { Express } from 'express';
import { Types } from 'mongoose';
import pino from 'pino';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { ORGANIZATION_HEADER } from '@mp/shared';
import type { AppContext } from '../src/app-context';
import { SecretValue } from '../src/lib/vault/secret';
import { AuditLogModel } from '../src/modules/audit/audit-log.model';
import { IntegrationModel } from '../src/modules/integrations/models/integration.model';
import { LeadIdentityModel } from '../src/modules/leads/models/lead-identity.model';
import { LeadIngestionEventModel } from '../src/modules/leads/models/lead-ingestion-event.model';
import { LeadModel } from '../src/modules/leads/models/lead.model';
import { LeadEventService } from '../src/modules/leads/events/lead-event.service';
import { FakeFetch } from './fakes/fake-fetch';
import { installGoogleLeadsFake, installMetaLeadsFake, type GoogleLeadsFakeState, type MetaLeadsFakeState } from './fakes/lead-fakes';
import { seedAccount, seedCampaign, seedMetric } from './fakes/seed-performance';
import { addMember, buildApp, buildIntegrationContext, createOrganization, registerUser, uniqueEmail, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();

const META_SECRET = 'test-meta-app-secret';
const VERIFY_TOKEN = 'verify-token-fixture-123';
const ORIGIN = 'https://client.example';

let fake: FakeFetch;
let metaLeads: MetaLeadsFakeState;
let googleLeads: GoogleLeadsFakeState;
let ctx: AppContext;
let app: Express;
let logs: string[];
let owner: TestUser;
let orgId: string;
let metaIntegrationId: string;
let googleAccountId: string;
let campaigns: { google: string; meta: string; webinar: string };

const as = (user: TestUser, org = orgId) => ({
  get: (path: string) => user.agent.get(`/api/v1${path}`).set(ORGANIZATION_HEADER, org),
  post: (path: string, body?: unknown) => user.agent.post(`/api/v1${path}`).set(ORGANIZATION_HEADER, org).send(body as object),
  patch: (path: string, body?: unknown) => user.agent.patch(`/api/v1${path}`).set(ORGANIZATION_HEADER, org).send(body as object),
  put: (path: string, body?: unknown) => user.agent.put(`/api/v1${path}`).set(ORGANIZATION_HEADER, org).send(body as object),
  del: (path: string) => user.agent.delete(`/api/v1${path}`).set(ORGANIZATION_HEADER, org),
});

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 5_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > until) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const sign = (body: string) => `sha256=${createHmac('sha256', META_SECRET).update(body).digest('hex')}`;
const orgOid = () => new Types.ObjectId(orgId);
const leadById = (id: string | Types.ObjectId) => LeadModel.findOne({ _id: id, organizationId: orgOid() }).lean();

async function createWebsiteSource(user = owner, extra: Record<string, unknown> = {}) {
  const res = await as(user).post('/lead-sources', {
    type: 'WEBSITE_FORM',
    name: 'Contact form',
    allowedOrigins: [ORIGIN],
    customFields: [
      { key: 'budget', label: 'Budget', type: 'number' },
      { key: 'newsletter', label: 'Newsletter', type: 'boolean' },
    ],
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.source as { id: string; publicKey: string; endpointUrl: string };
}

const submit = (key: string, body: Record<string, unknown>, origin: string | null = ORIGIN) => {
  const req = request(app).post(`/api/v1/public/forms/${key}/submissions`);
  if (origin) req.set('Origin', origin);
  return req.send(body);
};

beforeAll(async () => {
  fake = new FakeFetch();
  metaLeads = installMetaLeadsFake(fake);
  googleLeads = installGoogleLeadsFake(fake);
  ctx = buildIntegrationContext(fake.fetch, { env: { META_WEBHOOK_VERIFY_TOKEN: VERIFY_TOKEN } });
  // Capture every log line to prove no personal data is logged.
  logs = [];
  ctx.logger = pino({ level: 'debug' }, new Writable({ write: (chunk, _enc, cb) => (logs.push(String(chunk)), cb()) }));
  app = buildApp(ctx);
  owner = await registerUser(app, 'Owner');
  orgId = (await createOrganization(owner, 'Lead Agency')).id;

  // A connected Meta integration with stored credentials (the lead source uses it).
  const integration = await IntegrationModel.create({ organizationId: orgOid(), provider: 'META_ADS', status: 'ACTIVE', displayName: 'Meta' });
  await ctx.integrations.credentials.save({ organizationId: orgOid() }, integration._id, 'META_ADS', {
    accessToken: new SecretValue('EAAG-user-token-secret'),
    refreshToken: null,
    accessTokenExpiresAt: new Date(Date.now() + 86_400_000),
    refreshTokenExpiresAt: null,
    scopes: ['ads_read', 'leads_retrieval'],
  });
  metaIntegrationId = String(integration._id);

  // Synced campaign hierarchy used for attribution.
  const { account: metaAccount } = await seedAccount(orgId, 'META_ADS', 'USD', 'Meta account');
  const { account: googleAccount, integration: googleIntegration } = await seedAccount(orgId, 'GOOGLE_ADS', 'USD', 'Google account');
  await ctx.integrations.credentials.save({ organizationId: orgOid() }, googleIntegration._id, 'GOOGLE_ADS', {
    accessToken: new SecretValue('ya29.google-secret'),
    refreshToken: new SecretValue('1//refresh-secret'),
    accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
    refreshTokenExpiresAt: null,
    scopes: [],
  });
  googleAccountId = String(googleAccount._id);
  const g = await seedCampaign(googleAccount, '777000111', { name: 'Search – Leads', channelType: 'SEARCH' });
  const m = await seedCampaign(metaAccount, '120001', { name: 'Prospecting', objective: 'OUTCOME_LEADS' });
  const w = await seedCampaign(googleAccount, '777000222', { name: 'Webinar Spring', channelType: 'SEARCH' });
  campaigns = { google: String(g._id), meta: String(m._id), webinar: String(w._id) };
});

// ─────────────────────────────────────────────────────────────────────────────

describe('website forms', () => {
  it('ingests a submission end to end with normalization and UTM attribution', async () => {
    const source = await createWebsiteSource();
    expect(source.endpointUrl).toContain(`/api/v1/public/forms/${source.publicKey}/submissions`);
    const email = uniqueEmail('web');
    const res = await submit(source.publicKey, {
      name: 'Jane Visitor',
      email: email.toUpperCase(),
      phone: '+44 20 7946 0958',
      company: 'Acme',
      message: 'Line one\nLine two',
      landingPageUrl: 'https://client.example/offer?utm_source=google&utm_medium=cpc&utm_campaign=Webinar%20Spring&gclid=Cj0-web&email=leak@example.com',
      referrer: 'https://www.google.com/search?q=private',
      customFields: { budget: '2500', newsletter: 'on' },
      consent: true,
      _elapsedMs: 8000,
    });
    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ received: true });
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);

    const lead = await LeadModel.findOne({ organizationId: orgOid(), 'contact.emailNormalized': email }).lean();
    expect(lead).toBeTruthy();
    expect(lead!.contact).toMatchObject({ fullName: 'Jane Visitor', firstName: 'Jane', lastName: 'Visitor', phoneE164: '+442079460958', phoneKey: '+442079460958' });
    expect(lead!.message).toBe('Line one\nLine two');
    expect(lead!.landingPageUrl).toBe('https://client.example/offer');
    expect(lead!.referrer).toBe('https://www.google.com/search');
    expect(lead!.utm).toMatchObject({ source: 'google', medium: 'cpc', campaign: 'Webinar Spring' });
    expect(lead!.clickIds.gclid).toBe('Cj0-web');
    expect(lead!.customFields).toEqual({ budget: 2500, newsletter: true });
    expect(lead!.consent.marketing).toBe('GRANTED');
    expect(lead!.attribution).toMatchObject({ status: 'ATTRIBUTED', confidence: 'INFERRED', provider: 'GOOGLE_ADS', channel: 'PAID_SEARCH' });
    expect(String(lead!.attribution.campaignId)).toBe(campaigns.webinar);
  });

  it('enforces origins, preflight and per-form CORS', async () => {
    const source = await createWebsiteSource();
    const pre = await request(app).options(`/api/v1/public/forms/${source.publicKey}/submissions`).set('Origin', ORIGIN).set('Access-Control-Request-Method', 'POST');
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(pre.headers['access-control-allow-credentials']).toBeUndefined();

    const evilPre = await request(app).options(`/api/v1/public/forms/${source.publicKey}/submissions`).set('Origin', 'https://evil.example');
    expect(evilPre.status).toBe(403);
    expect(evilPre.headers['access-control-allow-origin']).toBeUndefined();

    const evil = await submit(source.publicKey, { email: uniqueEmail() }, 'https://evil.example');
    expect(evil.status).toBe(403);
    // Server-to-server submissions (no Origin) are accepted.
    expect((await submit(source.publicKey, { email: uniqueEmail(), _elapsedMs: 5000 }, null)).status).toBe(202);
    expect((await request(app).get(`/api/v1/public/forms/${source.publicKey}`)).body.data.form).toEqual({ name: 'Contact form', customFields: expect.any(Array), requireConsent: false, consentText: null });
    expect((await request(app).get('/api/v1/public/forms/doesnotexist0000000')).status).toBe(404);
  });

  it('ignores any organization ID in the payload or headers', async () => {
    const other = await registerUser(app, 'Other');
    const otherOrg = (await createOrganization(other, 'Other Org')).id;
    const source = await createWebsiteSource();
    const email = uniqueEmail('spoof');
    const res = await request(app)
      .post(`/api/v1/public/forms/${source.publicKey}/submissions`)
      .set('Origin', ORIGIN)
      .set(ORGANIZATION_HEADER, otherOrg)
      .send({ email, organizationId: otherOrg, _elapsedMs: 5000 });
    expect(res.status).toBe(202);
    expect(await LeadModel.countDocuments({ organizationId: new Types.ObjectId(otherOrg) })).toBe(0);
    expect(await LeadModel.countDocuments({ organizationId: orgOid(), 'contact.emailNormalized': email })).toBe(1);
  });

  it('silently drops honeypot and instant submissions, recording them as spam', async () => {
    const source = await createWebsiteSource();
    const email = uniqueEmail('bot');
    expect((await submit(source.publicKey, { email, _hp: 'http://spam', _elapsedMs: 9000 })).status).toBe(202);
    expect((await submit(source.publicKey, { email, _elapsedMs: 50 })).status).toBe(202);
    expect(await LeadModel.countDocuments({ organizationId: orgOid(), 'contact.emailNormalized': email })).toBe(0);
    const spam = await LeadIngestionEventModel.find({ organizationId: orgOid(), sourceId: new Types.ObjectId(source.id), outcome: 'spam' }).lean();
    expect(spam).toHaveLength(2);
    expect(spam.every((e) => e.payload === null && e.status === 'SKIPPED')).toBe(true);
  });

  it('validates consent requirements, custom fields and malformed input safely', async () => {
    const source = await createWebsiteSource(owner, { requireConsent: true, customFields: [{ key: 'budget', label: 'Budget', type: 'number', required: true }] });
    const noConsent = await submit(source.publicKey, { email: uniqueEmail(), customFields: { budget: 10 }, _elapsedMs: 5000 });
    expect(noConsent.status).toBe(400);
    expect(noConsent.body.error.details.map((d: { path: string }) => d.path)).toContain('body.consent');
    const badFields = await submit(source.publicKey, { email: uniqueEmail(), consent: true, customFields: { budget: 'lots', unknown_field: 'x' }, _elapsedMs: 5000 });
    expect(badFields.status).toBe(400);
    expect(badFields.body.error.details.map((d: { path: string }) => d.path)).toEqual(expect.arrayContaining(['body.customFields.budget', 'body.customFields.unknown_field']));
    const badEmail = await submit(source.publicKey, { email: 'not-an-email', consent: true, customFields: { budget: 1 } });
    expect(badEmail.status).toBe(400);
    const operator = await submit(source.publicKey, { email: { $ne: null } });
    expect(operator.status).toBe(400);
    const notJson = await request(app).post(`/api/v1/public/forms/${source.publicKey}/submissions`).set('Origin', ORIGIN).set('Content-Type', 'application/json').send('{"broken"');
    expect(notJson.status).toBe(400);
    expect(JSON.stringify(notJson.body)).not.toMatch(/SyntaxError|stack|at /);
  });

  it('rate-limits submissions per client and form', async () => {
    const limitedCtx = buildIntegrationContext(fake.fetch, { env: { LEAD_FORM_RATE_LIMIT_PER_MINUTE: '2' } });
    const limitedApp = buildApp(limitedCtx);
    const source = await createWebsiteSource();
    const send = () => request(limitedApp).post(`/api/v1/public/forms/${source.publicKey}/submissions`).set('Origin', ORIGIN).send({ email: uniqueEmail(), _elapsedMs: 5000 });
    expect((await send()).status).toBe(202);
    expect((await send()).status).toBe(202);
    expect((await send()).status).toBe(429);
  });
});

describe('deduplication', () => {
  it('merges repeat submissions by email, keeps provenance, and ignores retried deliveries', async () => {
    const source = await createWebsiteSource();
    const email = uniqueEmail('repeat');
    await submit(source.publicKey, { email, name: 'Sam Repeat', message: 'First', submissionId: 'sub-00000001', _elapsedMs: 5000 });
    await submit(source.publicKey, { email, name: 'Sam Repeat', message: 'First', submissionId: 'sub-00000001', _elapsedMs: 5000 });
    await submit(source.publicKey, { email: email.toUpperCase(), company: 'Later Co', message: 'Second', submissionId: 'sub-00000002', _elapsedMs: 5000 });
    const leads = await LeadModel.find({ organizationId: orgOid(), 'contact.emailNormalized': email }).lean();
    expect(leads).toHaveLength(1);
    expect(leads[0]!.submissions.map((s) => [s.joinedBy, s.message])).toEqual([
      ['created', 'First'],
      ['email_match', 'Second'],
    ]);
    expect(leads[0]!.contact.company).toBe('Later Co');
    expect(leads[0]!.message).toBe('First');
    expect(leads[0]!.touchpoints).toHaveLength(2);
    const events = await LeadIngestionEventModel.find({ organizationId: orgOid(), sourceId: new Types.ObjectId(source.id) }).lean();
    expect(events).toHaveLength(2);
  });

  it('merges by phone, but flags a phone match with a different email as a possible duplicate', async () => {
    const source = await createWebsiteSource();
    const phone = `+1 415 555 ${String(Math.floor(1000 + Math.random() * 8999))}`;
    const first = uniqueEmail('p1');
    await submit(source.publicKey, { email: first, phone, _elapsedMs: 5000 });
    await submit(source.publicKey, { phone, name: 'No Email', _elapsedMs: 5000 });
    const merged = await LeadModel.findOne({ organizationId: orgOid(), 'contact.emailNormalized': first }).lean();
    expect(merged!.submissions).toHaveLength(2);
    expect(merged!.contact.fullName).toBe('No Email');

    const second = uniqueEmail('p2');
    await submit(source.publicKey, { email: second, phone, _elapsedMs: 5000 });
    const possible = await LeadModel.findOne({ organizationId: orgOid(), 'contact.emailNormalized': second }).lean();
    expect(possible!.duplicate.status).toBe('POSSIBLE');
    expect(String(possible!.duplicate.candidates[0]!.leadId)).toBe(String(merged!._id));
    // Names alone never match.
    await submit(source.publicKey, { name: 'No Email', email: uniqueEmail('p3'), _elapsedMs: 5000 });
    expect(await LeadModel.countDocuments({ organizationId: orgOid(), 'contact.fullName': 'No Email' })).toBe(2);
  });

  it('is concurrency-safe: simultaneous submissions for one person create one lead', async () => {
    const source = await createWebsiteSource();
    const email = uniqueEmail('race');
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => submit(source.publicKey, { email, message: `Attempt ${i}`, _elapsedMs: 5000 })));
    expect(results.every((r) => r.status === 202)).toBe(true);
    const leads = await LeadModel.find({ organizationId: orgOid(), 'contact.emailNormalized': email }).lean();
    expect(leads).toHaveLength(1);
    expect(leads[0]!.submissions).toHaveLength(6);
    expect(await LeadIdentityModel.countDocuments({ organizationId: orgOid(), leadId: leads[0]!._id })).toBe(1);
  });

  it('never deduplicates across organizations', async () => {
    const other = await registerUser(app, 'Org B owner');
    const orgB = (await createOrganization(other, 'Org B')).id;
    const res = await as(other, orgB).post('/lead-sources', { type: 'WEBSITE_FORM', name: 'B form', allowedOrigins: [ORIGIN] });
    const sourceA = await createWebsiteSource();
    const email = uniqueEmail('shared');
    await submit(sourceA.publicKey, { email, _elapsedMs: 5000 });
    await submit(res.body.data.source.publicKey, { email, _elapsedMs: 5000 });
    expect(await LeadModel.countDocuments({ organizationId: orgOid(), 'contact.emailNormalized': email })).toBe(1);
    expect(await LeadModel.countDocuments({ organizationId: new Types.ObjectId(orgB), 'contact.emailNormalized': email })).toBe(1);
  });
});

describe('Google Ads lead forms', () => {
  let key: string;
  let sourceKey: string;
  let sourceId: string;
  const webhook = (body: Record<string, unknown>, k = key) => request(app).post(`/api/v1/webhooks/google-ads/leads/${sourceKey}`).send({ google_key: k, ...body });

  beforeAll(async () => {
    const res = await as(owner).post('/lead-sources', { type: 'GOOGLE_ADS_LEAD_FORM', name: 'Google lead forms', adAccountIds: [googleAccountId] });
    expect(res.status).toBe(201);
    key = res.body.data.webhookKey;
    sourceKey = res.body.data.source.publicKey;
    sourceId = res.body.data.source.id;
    expect(key).toHaveLength(32);
    expect(res.body.data.source.google.webhookKeyHint).toBe(key.slice(-4));
    // The key is shown once and never stored in plain text.
    const listed = await as(owner).get('/lead-sources');
    expect(JSON.stringify(listed.body)).not.toContain(key);
  });

  const payload = (leadId: string, email: string, extra: Record<string, unknown> = {}) => ({
    lead_id: leadId,
    api_version: '1.0',
    form_id: 44,
    campaign_id: 777000111,
    adgroup_id: 55,
    creative_id: 66,
    gcl_id: 'Cj0-google',
    is_test: false,
    lead_submit_time: '2026-11-04 09:30:00+00:00',
    user_column_data: [
      { column_id: 'FULL_NAME', string_value: 'Grace Hopper' },
      { column_id: 'EMAIL', string_value: email },
      { column_id: 'PHONE_NUMBER', string_value: '+1 202 555 0147' },
      { column_id: 'COMPANY_NAME', string_value: 'Navy' },
      { column_name: 'What is your budget?', string_value: '5k' },
    ],
    future_field_google_may_add: 'ignored',
    ...extra,
  });

  it('rejects wrong keys and unknown sources without storing anything', async () => {
    expect((await webhook(payload('GL-bad', uniqueEmail()), 'wrong-key')).status).toBe(403);
    expect((await request(app).post('/api/v1/webhooks/google-ads/leads/unknownsource00000000').send(payload('GL-x', uniqueEmail()))).status).toBe(404);
    expect((await webhook({ user_column_data: 'nope' })).status).toBe(400);
    expect(await LeadIngestionEventModel.countDocuments({ organizationId: orgOid(), 'summary.providerLeadId': 'GL-bad' })).toBe(0);
  });

  it('ingests a lead with verified campaign attribution, idempotently', async () => {
    const email = uniqueEmail('grace');
    expect((await webhook(payload('GL-1001', email))).status).toBe(200);
    expect((await webhook(payload('GL-1001', email))).status).toBe(200);
    const lead = await waitFor(() => LeadModel.findOne({ organizationId: orgOid(), 'source.providerLeadId': 'GL-1001' }).lean());
    expect(lead.source).toMatchObject({ type: 'GOOGLE_ADS_LEAD_FORM', provider: 'GOOGLE_ADS', formId: '44' });
    expect(lead.contact).toMatchObject({ fullName: 'Grace Hopper', company: 'Navy', emailNormalized: email });
    expect(lead.customFields).toEqual({ what_is_your_budget: '5k' });
    expect(lead.clickIds.gclid).toBe('Cj0-google');
    expect(lead.submittedAt.toISOString()).toBe('2026-11-04T09:30:00.000Z');
    expect(lead.attribution).toMatchObject({ status: 'ATTRIBUTED', confidence: 'VERIFIED', channel: 'PAID_SEARCH', campaignExternalId: '777000111' });
    expect(String(lead.attribution.campaignId)).toBe(campaigns.google);
    expect(lead.consent.marketing).toBe('UNKNOWN');
    await waitFor(async () => (await LeadIngestionEventModel.findOne({ organizationId: orgOid(), dedupeKey: 'GOOGLE_ADS:webhook:GL-1001' }).lean())?.status === 'SUCCEEDED');
    expect(await LeadModel.countDocuments({ organizationId: orgOid(), 'source.providerLeadId': 'GL-1001' })).toBe(1);
    expect(await LeadIngestionEventModel.countDocuments({ organizationId: orgOid(), dedupeKey: 'GOOGLE_ADS:webhook:GL-1001' })).toBe(1);

    // The stored raw payload is encrypted and never contains the shared key.
    const event = await LeadIngestionEventModel.findOne({ organizationId: orgOid(), dedupeKey: 'GOOGLE_ADS:webhook:GL-1001' }).lean();
    expect(event!.payload && 'encrypted' in event!.payload).toBe(true);
    expect(JSON.stringify(event!.payload)).not.toContain(email);
    const decoded = new LeadEventService(ctx).decode(event!);
    expect(JSON.stringify(decoded)).not.toContain(key);
    expect(JSON.stringify(decoded)).toContain('Grace Hopper');
  });

  it('records Google "send test data" deliveries without creating a lead', async () => {
    expect((await webhook(payload('GL-TEST', uniqueEmail('test'), { is_test: true }))).status).toBe(200);
    await waitFor(async () => (await LeadIngestionEventModel.findOne({ organizationId: orgOid(), dedupeKey: 'GOOGLE_ADS:webhook:GL-TEST' }).lean())?.outcome === 'test');
    expect(await LeadModel.countDocuments({ organizationId: orgOid(), 'source.providerLeadId': 'GL-TEST' })).toBe(0);
    const status = await as(owner).get('/lead-sources');
    const source = status.body.data.sources.find((s: { id: string }) => s.id === sourceId);
    expect(source.health.lastTestAt).toBeTruthy();
  });

  it('polls lead_form_submission_data through the API, without duplicating leads', async () => {
    googleLeads.submissions = [
      {
        id: '88001',
        asset: 'customers/3333/assets/44',
        campaign: 'customers/3333/campaigns/777000111',
        adGroupAd: 'customers/3333/adGroupAds/55~66',
        gclid: 'Cj0-poll',
        submissionDateTime: '2026-11-05 08:00:00-05:00',
        leadFormSubmissionFields: [
          { fieldType: 'FULL_NAME', fieldValue: 'Polly Poll' },
          { fieldType: 'EMAIL', fieldValue: 'polly.poll@example.test' },
        ],
        customLeadFormSubmissionFields: [{ questionText: 'Preferred time?', fieldValue: 'Mornings' }],
      },
    ];
    const first = await as(owner).post(`/lead-sources/${sourceId}/poll`);
    expect(first.status).toBe(200);
    expect(first.body.data.summary).toMatchObject({ received: 1, newEvents: 1, errors: [] });
    expect(googleLeads.queries[0]).toContain('FROM lead_form_submission_data');
    const lead = await waitFor(() => LeadModel.findOne({ organizationId: orgOid(), 'source.providerLeadId': '88001' }).lean());
    expect(lead.submittedAt.toISOString()).toBe('2026-11-05T13:00:00.000Z');
    expect(lead.attribution.adGroupExternalId).toBe('55');
    expect(lead.customFields).toEqual({ preferred_time: 'Mornings' });
    const second = await as(owner).post(`/lead-sources/${sourceId}/poll`);
    expect(second.body.data.summary).toMatchObject({ received: 1, newEvents: 0 });
    expect(await LeadModel.countDocuments({ organizationId: orgOid(), 'contact.emailNormalized': 'polly.poll@example.test' })).toBe(1);
  });
});

describe('Meta Lead Ads', () => {
  let sourceId: string;
  const change = (leadgenId: string, pageId = '5550001') => ({
    object: 'page',
    entry: [{ id: pageId, time: 1762336800, changes: [{ field: 'leadgen', value: { leadgen_id: leadgenId, page_id: pageId, form_id: '7770001', ad_id: '340001', adgroup_id: '230001', created_time: 1762336800 } }] }],
  });
  const post = (body: unknown, signature?: string) => {
    const raw = JSON.stringify(body);
    return request(app).post('/api/v1/webhooks/meta/leadgen').set('Content-Type', 'application/json').set('X-Hub-Signature-256', signature ?? sign(raw)).send(raw);
  };

  beforeAll(async () => {
    const pages = await as(owner).get(`/lead-sources/meta/pages?integrationId=${metaIntegrationId}`);
    expect(pages.status).toBe(200);
    expect(pages.body.data.pages).toEqual([{ id: '5550001', name: 'Fixture Page', canRetrieveLeads: true, linkedSourceId: null }]);
    const res = await as(owner).post('/lead-sources', { type: 'META_LEAD_AD', name: 'Meta lead ads', integrationId: metaIntegrationId, pageIds: ['5550001'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    sourceId = res.body.data.source.id;
    expect(res.body.data.source.meta.pages[0]).toMatchObject({ pageId: '5550001', name: 'Fixture Page', subscribed: true });
    expect(metaLeads.subscribed).toContain('5550001');
    // The Page token is used, never stored.
    expect(JSON.stringify(await IntegrationModel.find({ organizationId: orgOid() }).lean())).not.toContain('page-token');
  });

  it('answers the verification challenge only with the right token', async () => {
    const ok = await request(app).get('/api/v1/webhooks/meta/leadgen').query({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': '1158201444' });
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('1158201444');
    expect((await request(app).get('/api/v1/webhooks/meta/leadgen').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '1' })).status).toBe(403);
    expect((await request(app).get('/api/v1/webhooks/meta/leadgen').query({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': '<script>' })).status).toBe(403);
  });

  it('rejects forged or missing signatures and malformed bodies', async () => {
    expect((await post(change('9990999'), 'sha256=' + '0'.repeat(64))).status).toBe(401);
    const raw = JSON.stringify(change('9990999'));
    expect((await request(app).post('/api/v1/webhooks/meta/leadgen').set('Content-Type', 'application/json').send(raw)).status).toBe(401);
    // Signature over a different body.
    expect((await post(change('9990999'), sign(JSON.stringify(change('1234'))))).status).toBe(401);
    expect((await post({ entry: 'nope' })).status).toBe(400);
    expect(await LeadIngestionEventModel.countDocuments({ organizationId: orgOid(), 'summary.providerLeadId': '9990999' })).toBe(0);
  });

  it('retrieves the lead with a Page token and attributes it to the synced ad hierarchy', async () => {
    metaLeads.leads['9990001'] = {
      id: '9990001',
      created_time: '2026-11-05T10:00:00+0000',
      form_id: '7770001',
      ad_id: '340001',
      adset_id: '230001',
      campaign_id: '120001',
      platform: 'ig',
      is_organic: false,
      field_data: [
        { name: 'full_name', values: ['Ada Lovelace'] },
        { name: 'email', values: ['ADA.LOVELACE@Example.test'] },
        { name: 'phone_number', values: ['+44 20 7946 0001'] },
        { name: 'what_is_your_timeline?', values: ['Q1'] },
      ],
      custom_disclaimer_responses: [{ checkbox_key: 'marketing_optin', is_checked: '1' }],
    };
    const res = await post(change('9990001'));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ received: 1 });
    expect((await post(change('9990001'))).status).toBe(200);
    const lead = await waitFor(() => LeadModel.findOne({ organizationId: orgOid(), 'source.providerLeadId': '9990001' }).lean());
    expect(lead.source).toMatchObject({ type: 'META_LEAD_AD', provider: 'META_ADS', platform: 'instagram', pageId: '5550001', isOrganic: false });
    expect(lead.contact.emailNormalized).toBe('ada.lovelace@example.test');
    expect(lead.customFields).toMatchObject({ what_is_your_timeline_: 'Q1', disclaimer_marketing_optin: true });
    expect(lead.consent.marketing).toBe('UNKNOWN');
    expect(lead.attribution).toMatchObject({ status: 'ATTRIBUTED', confidence: 'VERIFIED', channel: 'PAID_SOCIAL', provider: 'META_ADS', adGroupExternalId: '230001', adExternalId: '340001' });
    expect(String(lead.attribution.campaignId)).toBe(campaigns.meta);
    await waitFor(async () => (await LeadIngestionEventModel.findOne({ organizationId: orgOid(), dedupeKey: 'META_ADS:9990001' }).lean())?.status === 'SUCCEEDED');
    expect(await LeadModel.countDocuments({ organizationId: orgOid(), 'source.providerLeadId': '9990001' })).toBe(1);
    // Tokens travel in headers, not URLs.
    expect(fake.calls.filter((c) => c.url.hostname === 'graph.facebook.com').every((c) => !c.url.search.includes('access_token='))).toBe(true);
  });

  it('ignores leads for Pages that no organization has linked', async () => {
    const res = await post(change('9990555', '5559999'));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ received: 0 });
  });

  it('records permission failures safely and recovers through a manual retry', async () => {
    // Scoped to this lead, so retries of other tests' events are not affected.
    metaLeads.retrievalErrorCode = 200;
    metaLeads.retrievalErrorLeadId = '9990002';
    metaLeads.leads['9990002'] = { id: '9990002', created_time: '2026-11-05T11:00:00+0000', form_id: '7770001', campaign_id: '120001', field_data: [{ name: 'email', values: ['retry.person@example.test'] }] };
    await post(change('9990002'));
    const failed = await waitFor(async () => {
      const e = await LeadIngestionEventModel.findOne({ organizationId: orgOid(), dedupeKey: 'META_ADS:9990002' }).lean();
      return e?.status === 'FAILED' ? e : null;
    });
    expect(failed.lastError!.code).toBeTruthy();
    expect(failed.lastError!.message).not.toContain('retry.person');
    const health = (await as(owner).get('/lead-sources')).body.data.sources.find((s: { id: string }) => s.id === sourceId).health;
    expect(health.state).toBe('failing');
    expect(health.failedEventsOpen).toBe(1);

    metaLeads.retrievalErrorCode = null;
    metaLeads.retrievalErrorLeadId = null;
    const retry = await as(owner).post(`/lead-ingestion/events/${failed._id}/retry`);
    expect(retry.status).toBe(202);
    await waitFor(() => LeadModel.findOne({ organizationId: orgOid(), 'source.providerLeadId': '9990002' }).lean());
    expect((await as(owner).post(`/lead-ingestion/events/${failed._id}/retry`)).status).toBe(409);
  });

  it('polls Page forms as a safety net with the same dedupe key as webhooks', async () => {
    metaLeads.leads['9990003'] = { id: '9990003', created_time: new Date().toISOString(), form_id: '7770001', campaign_id: '120001', is_organic: true, field_data: [{ name: 'email', values: ['polled.meta@example.test'] }] };
    const res = await as(owner).post(`/lead-sources/${sourceId}/poll`);
    expect(res.status).toBe(200);
    expect(res.body.data.summary.newEvents).toBe(1);
    const lead = await waitFor(() => LeadModel.findOne({ organizationId: orgOid(), 'source.providerLeadId': '9990003' }).lean());
    expect(lead.attribution.channel).toBe('ORGANIC_SOCIAL');
    // A later webhook for the same lead is a no-op.
    expect((await post(change('9990003'))).status).toBe(200);
    expect(await LeadIngestionEventModel.countDocuments({ organizationId: orgOid(), dedupeKey: 'META_ADS:9990003' })).toBe(1);
  });

  it('refuses to link a Page that already feeds another active source', async () => {
    const res = await as(owner).post('/lead-sources', { type: 'META_LEAD_AD', name: 'Duplicate page', integrationId: metaIntegrationId, pageIds: ['5550001'] });
    expect(res.status).toBe(409);
  });
});

describe('manual entry, updates and permissions', () => {
  let rep: TestUser;
  let viewer: TestUser;
  let analyst: TestUser;

  beforeAll(async () => {
    rep = await registerUser(app, 'Sales Rep');
    viewer = await registerUser(app, 'Viewer');
    analyst = await registerUser(app, 'Analyst');
    await addMember(owner, orgId, rep, 'SALES_REPRESENTATIVE');
    await addMember(owner, orgId, viewer, 'VIEWER');
    await addMember(owner, orgId, analyst, 'MARKETING_ANALYST');
  });

  it('creates manual leads with explicit manual attribution, flagging (not merging) duplicates', async () => {
    const email = uniqueEmail('manual');
    const res = await as(rep).post('/leads', { fullName: 'Walk In', email, phone: '020 7946 0000', origin: 'Trade show', ownerId: rep.user.id, notes: 'Met at booth' });
    expect(res.status).toBe(201);
    const lead = await leadById(res.body.data.leadId);
    expect(lead).toMatchObject({ createdVia: 'manual', status: 'NEW' });
    expect(lead!.source).toMatchObject({ type: 'MANUAL', origin: 'Trade show' });
    expect(String(lead!.createdBy)).toBe(rep.user.id);
    expect(lead!.attribution).toMatchObject({ status: 'UNATTRIBUTED', confidence: 'NONE' });

    const withCampaign = await as(owner).post('/leads', { fullName: 'Called In', email, attribution: { campaignId: campaigns.google, note: 'Said they saw a search ad' } });
    expect(withCampaign.status).toBe(201);
    expect(withCampaign.body.data.possibleDuplicate).toBe(true);
    const second = await leadById(withCampaign.body.data.leadId);
    expect(second!.attribution).toMatchObject({ status: 'MANUAL', confidence: 'MANUAL' });
    expect(second!.attribution.evidence[0]).toContain('manually');
    expect(second!.duplicate.status).toBe('POSSIBLE');

    expect((await as(viewer).post('/leads', { email: uniqueEmail() })).status).toBe(403);
    expect((await as(rep).post('/leads', {})).status).toBe(400);
    // Record-level access (M5): reps own what they create and cannot assign leads to others.
    expect((await as(rep).post('/leads', { email: uniqueEmail(), ownerId: new Types.ObjectId().toHexString() })).status).toBe(403);
    expect((await as(owner).post('/leads', { email: uniqueEmail(), ownerId: new Types.ObjectId().toHexString() })).status).toBe(400);
    expect((await as(owner).post('/leads', { email: uniqueEmail(), attribution: { campaignId: new Types.ObjectId().toHexString() } })).status).toBe(400);
  });

  it('updates with optimistic concurrency and audits field names only', async () => {
    const email = uniqueEmail('upd');
    const created = await as(owner).post('/leads', { fullName: 'Edit Me', email, ownerId: rep.user.id });
    const id = created.body.data.leadId;
    const ok = await as(rep).patch(`/leads/${id}`, { status: 'CONTACTED', ownerId: rep.user.id, phone: '+1 212 555 0199', version: 0 });
    expect(ok.status).toBe(200);
    expect(ok.body.data.lead).toMatchObject({ status: 'CONTACTED', version: 1, owner: { id: rep.user.id } });
    // Editing one contact field never clears the others.
    expect(ok.body.data.lead.contact).toMatchObject({ fullName: 'Edit Me', email, phone: '+1 212 555 0199', phoneE164: '+12125550199' });
    expect((await leadById(id))!.contact.emailNormalized).toBe(email);
    const prefs = await as(rep).patch(`/leads/${id}`, { communicationPreferences: { email: true } });
    expect(prefs.body.data.lead.communicationPreferences).toEqual({ email: true, phone: null, sms: null });
    const prefs2 = await as(rep).patch(`/leads/${id}`, { communicationPreferences: { sms: false } });
    expect(prefs2.body.data.lead.communicationPreferences).toEqual({ email: true, phone: null, sms: false });
    expect((await as(rep).patch(`/leads/${id}`, { status: 'QUALIFIED', version: 0 })).status).toBe(409);
    expect((await as(viewer).patch(`/leads/${id}`, { status: 'QUALIFIED' })).status).toBe(403);
    const audit = await AuditLogModel.find({ organizationId: orgOid(), resourceType: 'Lead', resourceId: id }).lean();
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['lead.create', 'lead.update']));
    expect(JSON.stringify(audit)).not.toContain(email);
    expect(JSON.stringify(audit)).not.toContain('555 0199');
    const detail = await as(viewer).get(`/leads/${id}`);
    expect(detail.body.data.lead.activity.length).toBeGreaterThanOrEqual(3);
    expect(detail.body.data.lead.canViewRawPayload).toBe(false);
  });

  it('restricts raw payloads, exports and erasure by permission, and audits them', async () => {
    const lead = await LeadModel.findOne({ organizationId: orgOid(), 'source.providerLeadId': '9990001' }).lean();
    const id = String(lead!._id);
    expect((await as(viewer).get(`/leads/${id}/raw-payloads`)).status).toBe(403);
    expect((await as(rep).get(`/leads/${id}/raw-payloads`)).status).toBe(403);
    const raw = await as(owner).get(`/leads/${id}/raw-payloads`);
    expect(raw.status).toBe(200);
    expect(raw.body.data.payloads[0].payload.kind).toBe('meta_lead');
    expect(await AuditLogModel.countDocuments({ organizationId: orgOid(), action: 'lead.raw_payload_view', resourceId: id })).toBe(1);

    expect((await as(rep).get('/leads/export')).status).toBe(403);
    expect((await as(viewer).get('/leads/export')).status).toBe(403);
    await as(owner).post('/leads', { fullName: '=HYPERLINK("http://evil")', email: uniqueEmail('csv') });
    const csv = await as(analyst).get('/leads/export?sourceTypes=MANUAL');
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(await AuditLogModel.countDocuments({ organizationId: orgOid(), action: 'lead.export' })).toBe(1);

    expect((await as(rep).del(`/leads/${id}`)).status).toBe(403);
  });

  it('lists with search, filters, sorting and pagination', async () => {
    const res = await as(viewer).get('/leads?search=grace&limit=5');
    expect(res.status).toBe(200);
    expect(res.body.data.leads.map((l: { name: string }) => l.name)).toContain('Grace Hopper');
    const google = await as(viewer).get('/leads?sourceTypes=GOOGLE_ADS_LEAD_FORM');
    expect(google.body.data.leads.every((l: { sourceType: string }) => l.sourceType === 'GOOGLE_ADS_LEAD_FORM')).toBe(true);
    const byCampaign = await as(viewer).get(`/leads?campaignIds=${campaigns.meta}`);
    expect(byCampaign.body.data.leads.length).toBeGreaterThan(0);
    expect(byCampaign.body.data.leads.every((l: { campaignId: string }) => l.campaignId === campaigns.meta)).toBe(true);
    const unattributed = await as(viewer).get('/leads?attributionStatuses=UNATTRIBUTED');
    expect(unattributed.body.data.leads.every((l: { attributionStatus: string }) => l.attributionStatus === 'UNATTRIBUTED')).toBe(true);
    const assigned = await as(viewer).get(`/leads?owners=${rep.user.id}`);
    expect(assigned.body.data.leads.every((l: { owner: { id: string } }) => l.owner?.id === rep.user.id)).toBe(true);
    const paged = await as(viewer).get('/leads?limit=2&page=2&sort=name&order=asc');
    expect(paged.body.data.leads).toHaveLength(2);
    expect(paged.body.meta.pagination).toMatchObject({ page: 2, limit: 2 });
    const phone = await as(viewer).get('/leads?search=2079460958');
    expect(phone.body.data.leads.length).toBeGreaterThan(0);
    expect((await as(viewer).get('/leads?from=2026-11-10&to=2026-11-01')).status).toBe(400);
    expect((await as(viewer).get('/leads?search[$ne]=x')).status).toBe(400);
  });
});

describe('attribution model, duplicates review and erasure', () => {
  it('recalculates from stored touchpoints when the model changes (last → first touch)', async () => {
    const email = uniqueEmail('journey');
    const google = await as(owner).post('/lead-sources', { type: 'GOOGLE_ADS_LEAD_FORM', name: 'Journey Google' });
    await request(app)
      .post(`/api/v1/webhooks/google-ads/leads/${google.body.data.source.publicKey}`)
      .send({ google_key: google.body.data.webhookKey, lead_id: 'GL-J1', campaign_id: '777000111', lead_submit_time: new Date(Date.now() - 3 * 86_400_000).toISOString().replace('T', ' ').slice(0, 19) + '+00:00', user_column_data: [{ column_id: 'EMAIL', string_value: email }] });
    await waitFor(() => LeadModel.findOne({ organizationId: orgOid(), 'source.providerLeadId': 'GL-J1' }).lean());
    const web = await createWebsiteSource();
    await submit(web.publicKey, { email, landingPageUrl: 'https://client.example/?utm_source=google&utm_medium=cpc&utm_campaign=webinar%20spring', _elapsedMs: 5000 });

    const last = await LeadModel.findOne({ organizationId: orgOid(), 'contact.emailNormalized': email }).lean();
    expect(last!.touchpoints).toHaveLength(2);
    expect(String(last!.attribution.campaignId)).toBe(campaigns.webinar);
    expect(last!.attribution.model).toBe('LAST_TOUCH');

    const res = await as(owner).put('/leads/attribution-settings', { model: 'FIRST_TOUCH', lookbackDays: 30 });
    expect(res.status).toBe(200);
    expect(res.body.data.recalculated).toBeGreaterThan(0);
    const first = await leadById(last!._id);
    expect(first!.attribution).toMatchObject({ model: 'FIRST_TOUCH', status: 'ATTRIBUTED', confidence: 'VERIFIED' });
    expect(String(first!.attribution.campaignId)).toBe(campaigns.google);
    await as(owner).put('/leads/attribution-settings', { model: 'LAST_TOUCH', lookbackDays: 30 });
  });

  it('merges a possible duplicate into its target, preserving provenance', async () => {
    const web = await createWebsiteSource();
    const phone = '+1 303 555 0123';
    const a = uniqueEmail('dupa');
    const b = uniqueEmail('dupb');
    await submit(web.publicKey, { email: a, phone, _elapsedMs: 5000 });
    await submit(web.publicKey, { email: b, phone, submissionId: 'dup-merge-0001', _elapsedMs: 5000 });
    const target = await LeadModel.findOne({ organizationId: orgOid(), 'contact.emailNormalized': a }).lean();
    const possible = await LeadModel.findOne({ organizationId: orgOid(), 'contact.emailNormalized': b }).lean();
    expect(possible!.duplicate.status).toBe('POSSIBLE');
    const list = await as(owner).get('/leads?duplicate=possible');
    expect(list.body.data.leads.map((l: { id: string }) => l.id)).toContain(String(possible!._id));

    const res = await as(owner).post(`/leads/${possible!._id}/duplicate-resolution`, { action: 'merge', targetLeadId: String(target!._id) });
    expect(res.status).toBe(200);
    expect(res.body.data.lead.submissions).toHaveLength(2);
    const merged = await leadById(possible!._id);
    expect(merged!.duplicate).toMatchObject({ status: 'MERGED' });
    expect(String(merged!.duplicate.mergedIntoId)).toBe(String(target!._id));
    const updated = await leadById(target!._id);
    expect(updated!.providerLeadKeys).toContain(`WEBSITE_FORM:dup-merge-0001`);
    // A retried delivery of the merged submission still resolves to the target.
    await submit(web.publicKey, { email: b, phone, submissionId: 'dup-merge-0001', _elapsedMs: 5000 });
    expect((await leadById(target!._id))!.submissions).toHaveLength(2);
    expect((await as(owner).post(`/leads/${possible!._id}/duplicate-resolution`, { action: 'not_duplicate' })).status).toBe(409);
  });

  it('erases personal data on request while keeping counts', async () => {
    const web = await createWebsiteSource();
    const email = uniqueEmail('erase');
    await submit(web.publicKey, { email, name: 'Forget Me', message: 'Private message', _elapsedMs: 5000 });
    const lead = await LeadModel.findOne({ organizationId: orgOid(), 'contact.emailNormalized': email }).lean();
    const res = await as(owner).del(`/leads/${lead!._id}`);
    expect(res.status).toBe(200);
    const erased = await leadById(lead!._id);
    expect(erased!.erasedAt).toBeTruthy();
    expect(JSON.stringify(erased)).not.toContain('Forget Me');
    expect(JSON.stringify(erased)).not.toContain(email);
    expect(await LeadIdentityModel.countDocuments({ organizationId: orgOid(), leadId: lead!._id })).toBe(0);
    expect(await LeadIngestionEventModel.countDocuments({ organizationId: orgOid(), leadId: lead!._id, payload: { $ne: null } })).toBe(0);
    // The same person enquiring again becomes a new lead (nothing links back to erased data).
    await submit(web.publicKey, { email, _elapsedMs: 5000 });
    expect(await LeadModel.countDocuments({ organizationId: orgOid(), 'contact.emailNormalized': email })).toBe(1);
    expect(await AuditLogModel.countDocuments({ organizationId: orgOid(), action: 'lead.erase' })).toBe(1);
  });
});

describe('tenant isolation, monitoring and reconciliation', () => {
  it('keeps every lead endpoint scoped to the requesting organization', async () => {
    const intruder = await registerUser(app, 'Intruder');
    const intruderOrg = (await createOrganization(intruder, 'Intruder Org')).id;
    const lead = await LeadModel.findOne({ organizationId: orgOid() }).lean();
    const id = String(lead!._id);
    expect((await as(intruder, intruderOrg).get(`/leads/${id}`)).status).toBe(404);
    expect((await as(intruder, intruderOrg).patch(`/leads/${id}`, { status: 'ARCHIVED' })).status).toBe(404);
    expect((await as(intruder, intruderOrg).get(`/leads/${id}/raw-payloads`)).status).toBe(404);
    expect((await as(intruder, intruderOrg).del(`/leads/${id}`)).status).toBe(404);
    expect((await as(intruder, intruderOrg).get('/leads')).body.data.leads).toHaveLength(0);
    expect((await as(intruder, intruderOrg).get('/lead-ingestion/events')).body.data.events).toHaveLength(0);
    // Using the victim's organization header without membership is refused.
    expect((await as(intruder, orgId).get('/leads')).status).toBe(403);
    const event = await LeadIngestionEventModel.findOne({ organizationId: orgOid() }).lean();
    expect((await as(intruder, intruderOrg).post(`/lead-ingestion/events/${event!._id}/retry`)).status).toBe(409);
  });

  it('reports ingestion health, events and webhook configuration', async () => {
    const status = await as(owner).get('/lead-sources');
    expect(status.status).toBe(200);
    expect(status.body.data.webhooks.meta).toMatchObject({ configured: true, callbackUrl: expect.stringContaining('/api/v1/webhooks/meta/leadgen') });
    expect(status.body.data.counts.SUCCEEDED).toBeGreaterThan(0);
    expect(status.body.data.backgroundProcessingAvailable).toBe(false);
    const events = await as(owner).get('/lead-ingestion/events?statuses=SUCCEEDED&limit=5');
    expect(events.body.data.events.length).toBeGreaterThan(0);
    expect(JSON.stringify(events.body)).not.toMatch(/encrypted|"ct"|"iv"/);
  });

  it('keeps platform-reported leads and CRM leads separate in reconciliation', async () => {
    const google = await LeadModel.findOne({ organizationId: orgOid(), 'source.providerLeadId': 'GL-1001' }).lean();
    const googleCampaign = await (await import('../src/modules/integrations/models/ad-entities.model')).CampaignModel.findOne({ _id: campaigns.google, organizationId: orgOid() }).lean();
    const account = { organizationId: orgOid(), integrationId: googleCampaign!.integrationId, _id: googleCampaign!.adAccountId, provider: 'GOOGLE_ADS' as const, currency: 'USD' };
    await seedMetric(account, { date: '2026-11-04', campaign: '777000111', metrics: { spendMicros: 10_000_000, impressions: 100, clicks: 10, conversions: 4, leads: 3 } });
    const res = await as(owner).get('/leads/reconciliation?from=2026-11-01&to=2026-11-06');
    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.platforms.find((p: { provider: string }) => p.provider === 'GOOGLE_ADS')).toMatchObject({ platformReportedLeads: 3 });
    const row = data.campaigns.find((c: { campaignId: string }) => c.campaignId === campaigns.google);
    expect(row.platformReportedLeads).toBe(3);
    expect(row.crmLeads).toBeGreaterThanOrEqual(1);
    expect(row.difference).toBe(row.crmLeads - 3);
    expect(data.totals.crmLeads).toBeGreaterThan(0);
    expect(data.notes.join(' ')).toContain('never added together');
    expect(google).toBeTruthy();
  });

  it('recovers events left unfinished by a crash', async () => {
    const web = await createWebsiteSource();
    const events = new LeadEventService(ctx);
    const email = uniqueEmail('crash');
    // Simulate a delivery stored just before the process died (never processed).
    const { event } = await events.record(
      { organizationId: orgOid() },
      { sourceId: new Types.ObjectId(web.id), sourceType: 'WEBSITE_FORM', provider: null, dedupeKey: `WEBSITE_FORM:crash:${email}`, channel: 'form', payload: { kind: 'website', submission: { email }, customFields: {}, consent: { marketing: 'UNKNOWN', text: null, version: null, method: 'none' } }, summary: {}, receivedAt: new Date(Date.now() - 10 * 60_000) },
    );
    // And one whose worker died mid-processing (expired lease).
    const email2 = uniqueEmail('crash2');
    const { event: stuck } = await events.record(
      { organizationId: orgOid() },
      { sourceId: new Types.ObjectId(web.id), sourceType: 'WEBSITE_FORM', provider: null, dedupeKey: `WEBSITE_FORM:crash:${email2}`, channel: 'form', payload: { kind: 'website', submission: { email: email2 }, customFields: {}, consent: { marketing: 'UNKNOWN', text: null, version: null, method: 'none' } }, summary: {} },
    );
    await LeadIngestionEventModel.updateOne({ _id: stuck._id, organizationId: orgOid() }, { $set: { status: 'PROCESSING', lockedUntil: new Date(Date.now() - 1000) } });
    expect(await events.recover()).toBeGreaterThanOrEqual(2);
    await waitFor(() => LeadModel.findOne({ organizationId: orgOid(), 'contact.emailNormalized': email }).lean());
    await waitFor(() => LeadModel.findOne({ organizationId: orgOid(), 'contact.emailNormalized': email2 }).lean());
    // The lead is written before the event is marked done; wait for the final state instead of racing it.
    await waitFor(async () => (await LeadIngestionEventModel.findOne({ _id: event._id, organizationId: orgOid(), status: 'SUCCEEDED' }).lean()) ?? undefined);
    expect((await LeadIngestionEventModel.findOne({ _id: event._id, organizationId: orgOid() }).lean())!.status).toBe('SUCCEEDED');
  });

  it('purges raw payloads after the retention period', async () => {
    // Inline-dispatched deliveries may still be finishing; purge only once nothing is in flight.
    await waitFor(async () => (await LeadIngestionEventModel.countDocuments({ organizationId: orgOid(), status: { $in: ['RECEIVED', 'PROCESSING'] } })) === 0, 15_000);
    const events = new LeadEventService(ctx);
    const purged = await events.purgeRawPayloads(1, new Date(Date.now() + 2 * 86_400_000));
    expect(purged).toBeGreaterThan(0);
    expect(await LeadIngestionEventModel.countDocuments({ organizationId: orgOid(), status: 'SUCCEEDED', payload: { $ne: null } })).toBe(0);
  });

  it('never writes personal data to logs', () => {
    const all = logs.join('\n');
    expect(all.length).toBeGreaterThan(0);
    for (const value of ['grace.', 'Grace Hopper', 'ada.lovelace', 'Ada Lovelace', 'retry.person', '7946 0958', 'Private message', 'Line one']) {
      expect(all, `log contains ${value}`).not.toContain(value);
    }
  });
});
