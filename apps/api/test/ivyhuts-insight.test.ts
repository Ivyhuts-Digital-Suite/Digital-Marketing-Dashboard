/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are untyped JSON in these HTTP tests */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ORGANIZATION_HEADER, PERMISSIONS } from '@mp/shared';
import { Types } from 'mongoose';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/lib/logger';
import { createMailer } from '../src/lib/mailer';
import { createAppContext } from '../src/app-context';
import { SecretValue } from '../src/lib/vault/secret';
import { intelligenceEvidence } from '../src/modules/intelligence/strategy-evidence';
import { CampaignModel } from '../src/modules/integrations/models/ad-entities.model';
import { addressAllowed, normalizeInsightBaseUrl } from '../src/modules/ivyhuts-insight/address';
import { InsightApiClient, type InsightApiError } from '../src/modules/ivyhuts-insight/client';
import { InsightConnectionModel, InsightDatasetStateModel, InsightRecordModel, InsightSyncRunModel } from '../src/modules/ivyhuts-insight/models';
import { InsightQueryService } from '../src/modules/ivyhuts-insight/query.service';
import { InsightSyncService } from '../src/modules/ivyhuts-insight/sync.service';
import { fetchTransport, insightTransport, TransportError } from '../src/modules/ivyhuts-insight/transport';
import { ObjectiveReviewModel } from '../src/modules/objectives/models';
import { ResearchSessionModel } from '../src/modules/research/models';
import { ServiceConfigModel } from '../src/modules/settings/models';
import { addMember, buildApp, createOrganization, INTEGRATION_TEST_ENV, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';
import { FakeFetch, json } from './fakes/fake-fetch';
import { FakeInsight, INSIGHT_BASE, INSIGHT_ORIGIN } from './fakes/fake-insight';

useTestDatabase();

const fake = new FakeFetch();
const insight = new FakeInsight().register(fake);
const config = testConfig(INTEGRATION_TEST_ENV);
const logger = createLogger({ level: 'silent' });
const ctx = createAppContext({ config, logger, mailer: createMailer(config, logger, undefined, null), serviceFetch: fake.fetch as typeof fetch });
const app = buildApp(ctx);
const sync = new InsightSyncService(ctx);

let owner: TestUser;
let analyst: TestUser;
let viewer: TestUser;
let outsider: TestUser;
let orgId: string;
let otherOrg: string;
const oid = () => new Types.ObjectId(orgId);

const as = (u: TestUser, org = orgId) => ({
  get: (p: string) => u.agent.get(`/api/v1${p}`).set(ORGANIZATION_HEADER, org),
  post: (p: string, b?: unknown) => u.agent.post(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  put: (p: string, b?: unknown) => u.agent.put(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  delete: (p: string) => u.agent.delete(`/api/v1${p}`).set(ORGANIZATION_HEADER, org),
});
const status = async (u = owner, org = orgId) => (await as(u, org).get('/ivyhuts-insight/status')).body.data.integration;
const dataset = async (name: string) => (await status()).datasets.find((d: any) => d.dataset === name);

async function until(fn: () => Promise<boolean>) {
  for (let i = 0; i < 400; i += 1) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('did not settle');
}

/** A run processed directly, as the worker would, without the in-process dispatch. */
async function newRun(datasets: string[]) {
  const run = await InsightSyncRunModel.create({ organizationId: oid(), trigger: 'manual', active: true, datasets: datasets as never });
  return String(run._id);
}
const runOf = (id: string) => InsightSyncRunModel.findOne({ _id: id, organizationId: oid() }).lean<any>();
const ALL = ['overview', 'countries', 'inventory', 'market-insights', 'postcode-insights', 'sold-out-trend', 'intake-dates'];
async function fullSync() {
  const id = await newRun(ALL);
  await sync.process(orgId, id, { isFinal: true });
  return runOf(id);
}

beforeAll(async () => {
  owner = await registerUser(app, 'Owner');
  orgId = (await createOrganization(owner)).id;
  analyst = await registerUser(app, 'Analyst');
  viewer = await registerUser(app, 'Viewer');
  await addMember(owner, orgId, analyst, 'MARKETING_ANALYST');
  await addMember(owner, orgId, viewer, 'VIEWER');
  outsider = await registerUser(app, 'Outsider');
  otherOrg = (await createOrganization(outsider, 'Other Org')).id;
});

beforeEach(() => insight.reset());

describe('where the secret may be sent', () => {
  it('accepts only a public https address, ending at the documented base path', () => {
    expect(normalizeInsightBaseUrl('https://insight.example.com', true)).toBe('https://insight.example.com/api/integrations/pulse-grow');
    expect(normalizeInsightBaseUrl('https://insight.example.com/api/integrations/pulse-grow/', true)).toBe('https://insight.example.com/api/integrations/pulse-grow');
    for (const bad of ['http://insight.example.com', 'https://localhost', 'https://127.0.0.1', 'https://10.1.2.3', 'https://192.168.0.4', 'https://169.254.169.254', 'https://[::1]', 'https://intranet', 'https://box.internal', 'https://user:pw@insight.example.com', 'https://insight.example.com/other', 'https://insight.example.com?x=1', 'ftp://insight.example.com', 'not a url']) {
      expect(() => normalizeInsightBaseUrl(bad, true), bad).toThrow();
    }
    // Outside production only the machine itself is excepted, for local development.
    expect(normalizeInsightBaseUrl('http://localhost:3001', false)).toContain('http://localhost:3001/');
    for (const bad of ['http://insight.example.com', 'https://10.0.0.1', 'https://169.254.169.254', 'http://192.168.1.1']) expect(() => normalizeInsightBaseUrl(bad, false), bad).toThrow();
    expect([addressAllowed('8.8.8.8', true), addressAllowed('127.0.0.1', true), addressAllowed('127.0.0.1', false), addressAllowed('10.0.0.1', false), addressAllowed('169.254.169.254', false), addressAllowed('fd00:ec2::254', false)]).toEqual([true, false, true, false, false, false]);
  });

  it('refuses a host that resolves inwards, before any connection is made', async () => {
    const options = { headers: { Authorization: 'Bearer x' }, timeoutMs: 1000, maxBytes: 1000 };
    for (const addresses of [['10.0.0.5'], ['93.184.216.34', '127.0.0.1'], ['169.254.169.254']]) {
      const transport = insightTransport(true, async () => addresses.map((address) => ({ address, family: 4 })));
      await expect(transport('https://looks-public.example/api', options)).rejects.toMatchObject({ kind: 'UNSAFE' });
    }
  });

  it('never follows a redirect, and bounds the time and size of a real request', async () => {
    const seen: string[] = [];
    const target: Server = createServer((req, res) => { seen.push(String(req.headers.authorization)); res.end('{}'); });
    const front: Server = createServer((req, res) => {
      if (req.url?.includes('/slow')) return;
      if (req.url?.includes('/big')) return void res.end('x'.repeat(5000));
      res.writeHead(302, { location: `http://127.0.0.1:${(target.address() as AddressInfo).port}/stolen` });
      res.end();
    });
    await Promise.all([target, front].map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))));
    const url = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
    const transport = insightTransport(false);
    const secret = new SecretValue('s'.repeat(40));
    await expect(new InsightApiClient({ baseUrl: url, secret }, { transport }).health()).rejects.toMatchObject({ code: 'REJECTED' });
    expect(seen).toEqual([]);
    await expect(transport(`${url}/slow`, { headers: {}, timeoutMs: 150, maxBytes: 1000 })).rejects.toBeInstanceOf(TransportError);
    await expect(transport(`${url}/big`, { headers: {}, timeoutMs: 2000, maxBytes: 1000 })).rejects.toMatchObject({ kind: 'TOO_LARGE' });
    front.closeAllConnections();
    await Promise.all([target, front].map((s) => new Promise((r) => s.close(r))));
  });
});

describe('configuration', () => {
  it('is reserved to administrators, stores the secret encrypted and never returns it', async () => {
    for (const u of [analyst, viewer]) {
      expect((await as(u).put('/ivyhuts-insight/config', { baseUrl: INSIGHT_ORIGIN, apiSecret: insight.secret })).status).toBe(403);
      expect((await as(u).post('/ivyhuts-insight/test')).status).toBe(403);
      expect((await as(u).post('/ivyhuts-insight/sync', {})).status).toBe(403);
    }
    expect((await as(owner).put('/ivyhuts-insight/config', { enabled: true })).status).toBe(409);
    const short = await as(owner).put('/ivyhuts-insight/config', { apiSecret: 'short' });
    expect(short.status).toBe(400);
    expect(short.body.error.details[0]).toMatchObject({ path: 'body.apiSecret', message: expect.stringContaining('too short') });
    const spaced = await as(owner).put('/ivyhuts-insight/config', { apiSecret: `${'a'.repeat(20)} ${'b'.repeat(20)}` });
    expect(spaced.body.error.details[0].message).toContain('in the middle');
    // Space and line breaks around a pasted secret are removed.
    expect((await as(owner).put('/ivyhuts-insight/config', { baseUrl: INSIGHT_ORIGIN, apiSecret: `  ${insight.secret}\r\n` })).status).toBe(200);
    expect((await ctx.services.usable(orgId, 'insightApi'))?.secrets.apiSecret).toBe(insight.secret);
    expect((await as(owner).put('/ivyhuts-insight/config', { baseUrl: 'https://10.0.0.1' })).status).toBe(400);

    const saved = await as(owner).put('/ivyhuts-insight/config', { baseUrl: INSIGHT_ORIGIN, apiSecret: insight.secret, enabled: true });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data.integration).toMatchObject({ configured: true, enabled: true, baseUrl: INSIGHT_BASE, connection: { status: 'NOT_TESTED' } });
    expect(saved.body.data.integration.secretMask).toContain(insight.secret.slice(-4));
    const everything = [saved, await as(owner).get('/ivyhuts-insight/status'), await as(owner).get('/settings/services')].map((r) => JSON.stringify(r.body)).join('');
    expect(everything).not.toContain(insight.secret);
    const raw = await ServiceConfigModel.collection.findOne({ organizationId: oid(), service: 'insightApi' });
    expect(JSON.stringify(raw)).not.toContain(insight.secret);
    expect(raw?.secrets.apiSecret).toMatchObject({ v: 1 });
    expect((await ctx.services.usable(orgId, 'insightApi'))?.secrets.apiSecret).toBe(insight.secret);
    // Members who may read intelligence see the state, not the address, the mask or errors.
    expect(await status(viewer)).toMatchObject({ canManage: false, baseUrl: null, secretMask: null, errors: [] });
  });

  it('keeps organizations apart and has no shared server secret', async () => {
    const other = await status(outsider, otherOrg);
    expect(other).toMatchObject({ configured: false, enabled: false, baseUrl: null, connection: { status: 'NOT_CONFIGURED' } });
    expect(await sync.connections.credentials(otherOrg)).toBeNull();
    expect((await as(outsider, orgId).get('/ivyhuts-insight/status')).status).toBe(403);
    expect((await as(outsider, otherOrg).post('/ivyhuts-insight/sync', {})).status).toBe(409);
  });

  it('does not carry a saved secret over to another host', async () => {
    const moved = await as(owner).put('/ivyhuts-insight/config', { baseUrl: 'https://elsewhere.example.test' });
    expect(moved.body.data.integration).toMatchObject({ configured: false, secretMask: null });
    expect(await sync.connections.credentials(orgId)).toBeNull();
    await as(owner).put('/ivyhuts-insight/config', { baseUrl: INSIGHT_ORIGIN, apiSecret: insight.secret });
    expect((await status()).configured).toBe(true);
  });
});

describe('connection test', () => {
  const test = () => sync.connections.test(null, oid());

  it('calls health and datasets with the bearer secret and records what exists', async () => {
    fake.calls.length = 0;
    const res = await as(owner).post('/ivyhuts-insight/test');
    expect(res.body.data.result).toMatchObject({ ok: true, status: 'CONNECTED' });
    expect(fake.calls.map((c) => c.url.pathname.split('/').pop())).toEqual(['health', 'datasets']);
    expect(fake.calls.every((c) => c.method === 'GET' && c.url.origin === INSIGHT_ORIGIN && c.headers.get('authorization') === `Bearer ${insight.secret}` && !c.url.href.includes(insight.secret))).toBe(true);
    expect(res.body.data.integration.counts).toMatchObject({ available: 7, unavailable: 1, synchronized: 0 });
    for (const name of ['student-intakes']) expect(await dataset(name)).toMatchObject({ status: 'NOT_AVAILABLE', available: false, error: null });
  });

  it('names each kind of failure without repeating anything the provider said', async () => {
    const expectStatus = async (want: string) => {
      const r = await test();
      expect(r.status, r.message).toBe(want);
      expect(r.message).not.toContain('Synthetic provider message');
      expect(r.message).not.toContain(insight.secret);
    };
    const good = insight.secret;
    insight.secret = 'x'.repeat(64);
    await expectStatus('AUTH_FAILED');
    insight.secret = good;
    insight.enabled = false;
    await expectStatus('DISABLED');
    insight.reset();
    insight.intercept = () => json({ success: false, error: { code: 'SERVICE_UNAVAILABLE' } }, 503);
    await expectStatus('PROVIDER_UNAVAILABLE');
    insight.intercept = () => new Response('<html>nope</html>', { status: 200 });
    await expectStatus('INVALID_RESPONSE');
    insight.intercept = () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); };
    await expectStatus('TIMEOUT');
    insight.reset();
    insight.datasetsDown = true;
    await expectStatus('DISCOVERY_FAILED');
    insight.reset();
    expect((await sync.connections.test(null, new Types.ObjectId(otherOrg))).status).toBe('NOT_CONFIGURED');
    await expectStatus('CONNECTED');
  });

  it('reads the retry time of a rate limit', async () => {
    const limited = new InsightApiClient({ baseUrl: INSIGHT_BASE, secret: new SecretValue(insight.secret) }, { transport: fetchTransport(fake.fetch as typeof fetch) });
    insight.intercept = () => json({ success: false, error: { code: 'RATE_LIMITED' } }, 429, { 'retry-after': '60' });
    const error = (await limited.health().catch((e: unknown) => e)) as InsightApiError;
    expect(error).toMatchObject({ code: 'RATE_LIMITED', retryAfterMs: 60_000, temporary: true });
  });
});

describe('synchronization', () => {
  it('runs in the background from the API and copies every available dataset, page by page', async () => {
    fake.calls.length = 0;
    const started = await as(owner).post('/ivyhuts-insight/sync', {});
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    expect(started.body.data.run.datasets).toEqual(ALL);
    await until(async () => !(await status()).activeRun);
    const s = await status();
    expect(s.counts).toMatchObject({ available: 7, synchronized: 7, failed: 0, stale: 0, unavailable: 1 });
    expect(s.lastSuccessfulSyncAt).toBeTruthy();
    const counts = Object.fromEntries(s.datasets.map((d: any) => [d.dataset, d.recordCount]));
    expect(counts).toMatchObject({ overview: 1, countries: 2, inventory: 450, 'market-insights': 3, 'postcode-insights': 1, 'sold-out-trend': 9, 'intake-dates': 3 });
    expect(fake.calls.filter((c) => c.url.pathname.endsWith('/inventory')).map((c) => c.url.searchParams.get('page'))).toEqual(['1', '2', '3']);
    expect(fake.calls.some((c) => /student-intakes/.test(c.url.pathname))).toBe(false);
    // The calendar has no snapshot and its age alone never marks it stale.
    expect(await dataset('intake-dates')).toMatchObject({ status: 'SYNCED', stale: null, note: expect.stringContaining('not yet verified') });
    // The capture time is the provider's, never the time the answer was built or copied.
    const market = await InsightRecordModel.findOne({ organizationId: oid(), dataset: 'market-insights', cityKey: 'london' }).lean<any>();
    expect(market.sourceCapturedAt.toISOString()).toBe(insight.capturedAt);
    expect(market.syncedAt.getTime()).toBeGreaterThan(market.sourceCapturedAt.getTime());
    expect(market.data).toMatchObject({ soldOutRate: 0.7, currency: '£' });
    // Unknown stays unknown.
    expect((await InsightRecordModel.findOne({ organizationId: oid(), dataset: 'market-insights', cityKey: 'toronto' }).lean<any>()).data.avgAskingPrice).toBeNull();
  });

  it('is idempotent: repeating it duplicates nothing and does not re-read an unchanged snapshot', async () => {
    const before = await InsightRecordModel.countDocuments({ organizationId: oid() });
    fake.calls.length = 0;
    expect((await fullSync()).status).toBe('COMPLETED');
    expect(await InsightRecordModel.countDocuments({ organizationId: oid() })).toBe(before);
    expect(fake.calls.filter((c) => c.url.pathname.endsWith('/inventory'))).toHaveLength(1);
    expect(fake.calls.find((c) => c.url.pathname.endsWith('/sold-out-trend'))!.url.searchParams.get('from')).toBe('2026-11-30');
  });

  it('replaces the copy with a new snapshot and keeps daily history without repeating days', async () => {
    insight.snapshotDate = '2026-12-01';
    insight.capturedAt = new Date().toISOString();
    insight.inventorySize = 30;
    // The provider now only returns a later window; earlier days stay.
    insight.trendDays = ['2026-11-30', '2026-12-01'];
    expect((await fullSync()).status).toBe('COMPLETED');
    expect(await InsightRecordModel.countDocuments({ organizationId: oid(), dataset: 'inventory' })).toBe(30);
    const site = await InsightRecordModel.find({ organizationId: oid(), dataset: 'sold-out-trend', countryKey: '' }).sort({ date: 1 }).lean<any[]>();
    expect(site.map((r) => r.date)).toEqual(['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01']);
  });

  it('starts again when a new snapshot arrives between two pages', async () => {
    insight.snapshotDate = '2026-12-02';
    insight.inventorySize = 450;
    let flipped = false;
    insight.intercept = (name, request) => {
      if (name === 'inventory' && request.url.searchParams.get('page') === '2' && !flipped) {
        flipped = true;
        insight.snapshotDate = '2026-12-03';
      }
      return undefined;
    };
    const id = await newRun(['inventory']);
    await sync.process(orgId, id, { isFinal: true });
    expect((await runOf(id)).status).toBe('COMPLETED');
    const rows = await InsightRecordModel.find({ organizationId: oid(), dataset: 'inventory' }, { snapshotDate: 1 }).lean<any[]>();
    expect(rows).toHaveLength(450);
    expect(new Set(rows.map((r) => r.snapshotDate))).toEqual(new Set(['2026-12-03']));
  });

  it('keeps earlier data when one dataset is malformed, and reports a partial run', async () => {
    insight.snapshotDate = '2026-12-04';
    insight.intercept = (name) => (name === 'market-insights' ? json({ success: true, data: [{ city: 'London', totalInventory: 'many' }], meta: { source: 'ivyhuts-insight', apiVersion: '1.0', dataset: name, generatedAt: new Date().toISOString(), lastUpdatedAt: insight.capturedAt, hasMore: false } }) : undefined);
    const id = await newRun(['countries', 'market-insights']);
    await sync.process(orgId, id, { isFinal: true });
    expect(await runOf(id)).toMatchObject({ status: 'PARTIAL', active: null });
    expect(await InsightRecordModel.countDocuments({ organizationId: oid(), dataset: 'market-insights' })).toBe(3);
    const d = await dataset('market-insights');
    expect(d).toMatchObject({ status: 'FAILED', error: { code: 'INVALID_RESPONSE' } });
    expect((await status()).errors.length).toBeGreaterThan(0);
  });

  it('retries a temporary failure without repeating finished datasets', async () => {
    insight.snapshotDate = '2026-12-05';
    let failures = 1;
    insight.intercept = (name) => (name === 'market-insights' && failures-- > 0 ? json({ success: false, error: { code: 'SERVICE_UNAVAILABLE' } }, 503) : undefined);
    const id = await newRun(['countries', 'market-insights']);
    await expect(sync.process(orgId, id, { isFinal: false })).rejects.toThrow('unavailable');
    expect(await runOf(id)).toMatchObject({ status: 'QUEUED', active: true, leaseUntil: null });
    fake.calls.length = 0;
    await sync.process(orgId, id, { isFinal: false });
    expect(await runOf(id)).toMatchObject({ status: 'COMPLETED', attempts: 2 });
    expect(fake.calls.some((c) => c.url.pathname.endsWith('/countries'))).toBe(false);
  });

  it('stops after the last attempt, and at once when the secret is rejected', async () => {
    insight.intercept = (name) => (name === 'overview' ? json({ success: false, error: { code: 'TIMEOUT' } }, 504) : undefined);
    const id = await newRun(['overview']);
    await sync.process(orgId, id, { isFinal: true });
    expect(await runOf(id)).toMatchObject({ status: 'FAILED', active: null });
    const good = insight.secret;
    insight.reset();
    insight.secret = 'y'.repeat(64);
    const auth = await newRun(ALL);
    await sync.process(orgId, auth, { isFinal: false });
    expect(await runOf(auth)).toMatchObject({ status: 'FAILED', active: null, error: { code: 'AUTH' } });
    expect((await status()).connection.status).toBe('AUTH_FAILED');
    insight.secret = good;
    await sync.connections.test(null, oid());
  });

  it('records a dataset the provider does not have as unavailable, not as a failure', async () => {
    insight.intercept = (name) => (name === 'postcode-insights' ? json({ success: false, error: { code: 'DATASET_NOT_AVAILABLE' } }, 404) : undefined);
    const id = await newRun(['postcode-insights']);
    await sync.process(orgId, id, { isFinal: true });
    expect((await runOf(id)).status).toBe('COMPLETED');
    expect(await dataset('postcode-insights')).toMatchObject({ status: 'NOT_AVAILABLE', error: null });
    insight.reset();
    insight.unavailable.add('postcode-insights');
    fake.calls.length = 0;
    await fullSync();
    expect(fake.calls.some((c) => c.url.pathname.endsWith('/postcode-insights'))).toBe(false);
    insight.reset();
    await fullSync();
    expect((await dataset('postcode-insights')).status).toBe('SYNCED');
  });

  it('never writes with credentials that were replaced while it ran', async () => {
    insight.snapshotDate = '2026-12-06';
    insight.inventorySize = 10;
    const before = await InsightDatasetStateModel.findOne({ organizationId: oid(), dataset: 'inventory' }).lean<any>();
    insight.intercept = async (name) => {
      if (name === 'inventory') await ServiceConfigModel.updateOne({ organizationId: oid(), service: 'insightApi' }, { $inc: { version: 1 } });
      return undefined;
    };
    const id = await newRun(['inventory']);
    await sync.process(orgId, id, { isFinal: true });
    expect(await runOf(id)).toMatchObject({ status: 'FAILED', error: { code: 'SUPERSEDED' } });
    expect((await InsightDatasetStateModel.findOne({ organizationId: oid(), dataset: 'inventory' }).lean<any>()).generation).toBe(before.generation);
  });

  it('adds a repeated request to the active run, and a claimed run is not processed twice', async () => {
    const id = await newRun(['countries']);
    const again = await sync.request(oid(), 'manual', { datasets: ['overview'] });
    expect(again).toMatchObject({ queued: false, run: { id, datasets: ['countries', 'overview'] } });
    expect(await InsightSyncRunModel.countDocuments({ organizationId: oid(), active: true })).toBe(1);
    await InsightSyncRunModel.updateOne({ _id: id, organizationId: oid() }, { $set: { leaseUntil: new Date(Date.now() + 60_000) } });
    expect((await sync.process(orgId, id, { isFinal: true })).status).toBe('SKIPPED');
    await InsightSyncRunModel.updateOne({ _id: id, organizationId: oid() }, { $set: { leaseUntil: null } });
    expect((await sync.process(orgId, id, { isFinal: true })).status).toBe('COMPLETED');
  });

  it('keeps the earlier copy when the provider has no snapshot, and shows old captures as stale', async () => {
    insight.intercept = (name) => (name === 'countries' ? json({ success: true, data: [], meta: { source: 'ivyhuts-insight', apiVersion: '1.0', dataset: name, generatedAt: new Date().toISOString(), lastUpdatedAt: null, dataAvailable: false, total: 0, hasMore: false } }) : undefined);
    const id = await newRun(['countries']);
    await sync.process(orgId, id, { isFinal: true });
    expect(await InsightRecordModel.countDocuments({ organizationId: oid(), dataset: 'countries' })).toBe(2);
    insight.reset();
    insight.snapshotDate = '2026-11-01';
    insight.capturedAt = new Date(Date.now() - 80 * 3_600_000).toISOString();
    await fullSync();
    const s = await status();
    expect(s.counts.stale).toBeGreaterThanOrEqual(5);
    expect(await dataset('countries')).toMatchObject({ status: 'STALE', stale: true });
    expect((await new InsightQueryService().market(oid()))!.forPlace({ scope: 'city', city: 'London', country: null }).every((f) => f.provenance.stale)).toBe(true);
    insight.reset();
    insight.snapshotDate = '2026-12-07';
    await fullSync();
  });

  it('schedules only what is due, for enabled organizations that asked for it', async () => {
    await InsightSyncRunModel.deleteMany({ organizationId: oid() });
    expect((await sync.tick()).started).toBe(0);
    await as(owner).put('/ivyhuts-insight/config', { autoSync: true, intervals: { inventory: 60 } });
    await InsightDatasetStateModel.updateMany({ organizationId: oid() }, { $set: { lastAttemptAt: new Date() } });
    await InsightDatasetStateModel.updateOne({ organizationId: oid(), dataset: 'inventory' }, { $set: { lastAttemptAt: new Date(Date.now() - 61 * 60_000) } });
    expect((await sync.tick()).started).toBe(1);
    await until(async () => !(await status()).activeRun);
    const [run] = await InsightSyncRunModel.find({ organizationId: oid() }).lean<any[]>();
    expect(run).toMatchObject({ trigger: 'scheduled', datasets: ['inventory'] });
    await as(owner).put('/ivyhuts-insight/config', { autoSync: false });
    expect((await as(owner).put('/ivyhuts-insight/config', { intervals: { inventory: 7 } })).status).toBe(400);
    const runs = (await as(owner).get('/ivyhuts-insight/runs')).body.data.runs;
    expect(runs[0].results[0]).toMatchObject({ dataset: 'inventory', ok: true });
  });
});

describe('reading the data', () => {
  it('gives filtered records and summaries with provenance, only to the owning organization', async () => {
    const records = await as(viewer).get('/ivyhuts-insight/datasets/inventory/records?city=leeds&available=true&limit=5');
    expect(records.status, JSON.stringify(records.body)).toBe(200);
    expect(records.body.data.items).toHaveLength(5);
    expect(records.body.data.items[0].provenance).toMatchObject({ provider: 'Ivyhuts Insight', dataset: 'inventory', city: 'Leeds', stale: false });
    const summary = (await as(viewer).get('/ivyhuts-insight/datasets/sold-out-trend/summary')).body.data;
    expect(summary.firstDate).toBeTruthy();
    expect((await as(viewer).get('/ivyhuts-insight/datasets/student-intakes/records')).status).toBe(400);
    const market = (await as(viewer).get('/ivyhuts-insight/market?country=UK')).body.data;
    expect(market.cities.map((c: any) => c.city).sort()).toEqual(['Leeds', 'London']);
    expect(market.opportunities.length).toBeGreaterThan(0);
    expect(market.caveats.join(' ')).toContain('not student intake');
    expect((await as(outsider, otherOrg).get('/ivyhuts-insight/market')).body.data).toMatchObject({ connected: false, cities: [] });
    expect((await as(outsider, otherOrg).get('/ivyhuts-insight/datasets/inventory/records')).status).toBe(404);
    const run = await InsightSyncRunModel.findOne({ organizationId: oid() }).lean<any>();
    expect((await as(outsider, otherOrg).get(`/ivyhuts-insight/runs/${String(run._id)}`)).status).toBe(404);
  });
});

describe('use in workflows', () => {
  const about = { runLocations: ['India'], aboutLocations: ['London'] };

  it('adds Insight evidence with provenance to opportunity discovery, without property names', async () => {
    for (const path of ['blogs', 'linkedin', 'remotion', 'ugc', 'meta-campaigns', 'google-campaigns']) {
      const res = await as(owner).post(`/${path}/opportunities/generate`, about);
      expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(201);
      const evidence = res.body.data.items.flatMap((o: any) => o.evidence).find((e: any) => e.label === 'Ivyhuts Insight');
      expect(evidence, path).toBeTruthy();
      expect(evidence.note).toContain('not student demand');
      expect(evidence.provenance[0]).toMatchObject({ provider: 'Ivyhuts Insight', dataset: 'market-insights', city: 'London', stale: false });
      expect(evidence.provenance[0].sourceCapturedAt).toBe(insight.capturedAt);
      expect(JSON.stringify(res.body)).not.toContain('Secret Residence Name');
    }
  });

  it('brings the figures into research as sources that keep their capture date', async () => {
    const items = (await as(owner).post('/blogs/opportunities/generate', about)).body.data.items;
    const objective = (await as(owner).post(`/blogs/opportunities/${items[0].id}/objective`)).body.data.objective;
    await as(owner).post(`/blogs/${objective.id}/research`);
    await until(async () => (await ResearchSessionModel.countDocuments({ organizationId: oid(), status: { $in: ['DRAFT', 'RUNNING'] } })) === 0);
    const sessions = await ResearchSessionModel.find({ organizationId: oid() }).lean<any[]>();
    const source = sessions.flatMap((s) => s.sources).find((s: any) => s.providerId === 'ivyhuts-insight-api');
    expect(source).toBeTruthy();
    expect(new Date(source.publishedAt).toISOString()).toBe(insight.capturedAt);
    expect(source.provenance[0]).toMatchObject({ city: 'London', stale: false });
    const finding = sessions.flatMap((s) => s.findings).find((f: any) => f.text.includes('London') && f.kind === 'PROVIDER_METRIC');
    expect(finding.basis).toContain('not student intake');
  });

  it('gives Strategise labelled observations for the places a strategy names, and none when switched off', async () => {
    const actor = { tenant: { organizationId: oid(), permissions: [PERMISSIONS.INTELLIGENCE_READ], role: 'OWNER' }, userId: new Types.ObjectId(), viewer: { all: true } } as never;
    const named = (await intelligenceEvidence(ctx, actor, 'Grow enquiries for Leeds')).evidence.filter((e) => e.id.startsWith('I'));
    expect(named.length).toBeGreaterThan(0);
    expect(named.every((e) => e.provenance?.provider === 'Ivyhuts Insight' && e.source.startsWith('Ivyhuts Insight, captured'))).toBe(true);
    expect(named[0]!.value).toContain('Leeds');
    await as(owner).put('/ivyhuts-insight/config', { enabled: false });
    const off = await intelligenceEvidence(ctx, actor, 'Grow enquiries for Leeds');
    expect(off.evidence.some((e) => e.id.startsWith('I'))).toBe(false);
    const idea = (await as(owner).post('/blogs/opportunities/generate', about)).body.data.items.flatMap((o: any) => o.evidence);
    expect(idea.some((e: any) => e.label === 'Ivyhuts Insight')).toBe(false);
    expect((await as(owner).post('/ivyhuts-insight/sync', {})).status).toBe(409);
    await as(owner).put('/ivyhuts-insight/config', { enabled: true });
  });

  it('creates no campaign, approval or publication by itself', async () => {
    expect(await CampaignModel.countDocuments({ organizationId: oid() })).toBe(0);
    expect(await ObjectiveReviewModel.countDocuments({ organizationId: oid() })).toBe(0);
  });

  it('switches off and forgets the credentials when disconnected', async () => {
    const res = await as(owner).delete('/ivyhuts-insight/config');
    expect(res.body.data.integration).toMatchObject({ configured: false, enabled: false });
    expect(await ServiceConfigModel.countDocuments({ organizationId: oid(), service: 'insightApi' })).toBe(0);
    expect((await InsightConnectionModel.findOne({ organizationId: oid() }).lean<any>()).enabled).toBe(false);
    expect(await new InsightQueryService().market(oid())).toBeNull();
  });
});
