import { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import type { IntegrationProvider } from '@mp/shared';
import type { AppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { SecretValue } from '../src/lib/vault/secret';
import type { TenantContext } from '../src/middleware/organization-context';
import { IntegrationService } from '../src/modules/integrations/integration.service';
import { AdAccountModel } from '../src/modules/integrations/models/ad-account.model';
import { IntegrationModel } from '../src/modules/integrations/models/integration.model';
import { SyncEngine } from '../src/modules/integrations/sync/sync-engine';
import { AlertService } from '../src/modules/performance/alerts/alert.service';
import { PerformanceMetricModel } from '../src/modules/performance/models/performance-metric.model';
import { PerformanceSyncRunModel } from '../src/modules/performance/models/performance-sync-run.model';
import { PerformanceSyncService, type PerformanceJobData } from '../src/modules/performance/sync/performance-sync.service';
import type { SyncJobData } from '../src/queues/integration-queues';
import { FakeFetch, json, type RecordedRequest } from './fakes/fake-fetch';
import { googleAdsError, installGoogleFake } from './fakes/google-fake';
import { graphError, installMetaFake } from './fakes/meta-fake';
import { installGooglePerformanceFake, installMetaInsightsFake } from './fakes/performance-fakes';
import { buildIntegrationContext, useTestDatabase } from './helpers';

/**
 * Integration readiness with mocked providers: what a connection reports for each kind of failure and for old data, and
 * that discovery and synchronization only ever read from the providers. Nothing here talks to Google or Meta.
 */
useTestDatabase();

const logger = createLogger({ level: 'silent' });
const PROVIDERS = ['GOOGLE_ADS', 'META_ADS'] as const;

let fake: FakeFetch;
let ctx: AppContext;
let performance: PerformanceSyncService;
let engine: SyncEngine;

beforeEach(() => {
  fake = new FakeFetch();
  installGoogleFake(fake);
  installMetaFake(fake);
  installGooglePerformanceFake(fake);
  installMetaInsightsFake(fake);
  ctx = buildIntegrationContext(fake.fetch);
  performance = new PerformanceSyncService({ providers: ctx.integrations.providers, tokens: ctx.integrations.tokens, logger, cache: ctx.analyticsCache, alerts: new AlertService(logger, ctx.audit), config: { backfillDays: 5, refetchDays: 2, syncIntervalMinutes: 360, cacheTtlSeconds: 0 } });
  engine = new SyncEngine({ providers: ctx.integrations.providers, tokens: ctx.integrations.tokens, logger });
});

const SECRETS = ['ya29.stored-secret', '1//google-refresh-secret', 'EAAG-long-lived-secret'];

async function seed(provider: IntegrationProvider) {
  const organizationId = new Types.ObjectId();
  const integration = await IntegrationModel.create({ organizationId, provider, status: 'ACTIVE', displayName: provider });
  await ctx.integrations.credentials.save({ organizationId }, integration._id, provider, {
    accessToken: new SecretValue(provider === 'GOOGLE_ADS' ? SECRETS[0]! : SECRETS[2]!),
    refreshToken: provider === 'GOOGLE_ADS' ? new SecretValue(SECRETS[1]!) : null,
    accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
    refreshTokenExpiresAt: null,
    scopes: [],
  });
  const account = await AdAccountModel.create({ organizationId, integrationId: integration._id, provider, externalId: provider === 'GOOGLE_ADS' ? '3333333333' : '100200300', name: 'SYNTHETIC account', currency: 'USD', timezone: 'UTC', status: 'ACTIVE', loginCustomerId: provider === 'GOOGLE_ADS' ? '1111111111' : null, selected: true, selectedAt: new Date() });
  const ids = { organizationId: String(organizationId), integrationId: String(integration._id), adAccountId: String(account._id) };
  const service = new IntegrationService(ctx);
  return {
    organizationId,
    integration,
    account,
    run: (extra: Partial<PerformanceJobData> = {}) => performance.run({ ...ids, mode: 'backfill', trigger: 'manual', ...extra }).catch((e: unknown) => e),
    sync: (resource: SyncJobData['resource']) => engine.run({ ...ids, resource, trigger: 'manual', chain: false }),
    view: () => service.get({ organizationId } as TenantContext, ids.integrationId),
    viewAs: (org: Types.ObjectId) => service.get({ organizationId: org } as TenantContext, ids.integrationId),
  };
}

const isReport = (r: RecordedRequest) => r.url.pathname.endsWith('/googleAds:search') || r.url.pathname.endsWith('/insights');
const failReports = (response: () => Response) => fake.on(isReport, response);
const failures: Record<string, Record<IntegrationProvider, () => Response>> = {
  PERMISSION: { GOOGLE_ADS: () => googleAdsError(403, { authorizationError: 'USER_PERMISSION_DENIED' }), META_ADS: () => graphError(200, 403) },
  RATE_LIMITED: { GOOGLE_ADS: () => googleAdsError(429, { quotaError: 'RESOURCE_EXHAUSTED' }), META_ADS: () => graphError(80004, 400) },
  PROVIDER_UNAVAILABLE: { GOOGLE_ADS: () => json({ error: { code: 503, message: 'backend' } }, 503), META_ADS: () => json({ error: { code: 2, message: 'temporary' } }, 503) },
  REAUTH_REQUIRED: { GOOGLE_ADS: () => googleAdsError(401, { authenticationError: 'OAUTH_TOKEN_REVOKED' }), META_ADS: () => graphError(190, 401) },
};

describe.each(PROVIDERS)('%s connection health', (provider) => {
  it('is quiet after a successful synchronization and says how current the data is', async () => {
    const c = await seed(provider);
    expect(await c.run()).toMatchObject({ status: 'succeeded' });
    const view = await c.view();
    expect(view.connectionState).toBe('CONNECTED');
    expect(view.health).toMatchObject({ issue: null, message: null, stale: false, dataAsOf: expect.any(String) });
    expect(JSON.stringify(view)).not.toMatch(new RegExp(SECRETS.map((s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')));
  });

  it.each(Object.keys(failures))('reports %s as itself, without pretending the data was refreshed', async (issue) => {
    const c = await seed(provider);
    await c.run();
    const before = (await c.view()).health.dataAsOf;
    const metrics = await PerformanceMetricModel.countDocuments({ organizationId: c.organizationId });
    failReports(failures[issue]![provider]);
    expect(await c.run()).toBeInstanceOf(Error);
    const view = await c.view();
    expect(view.health.issue).toBe(issue);
    expect(view.health.dataAsOf).toBe(before);
    expect(view.connectionState).toBe(issue === 'REAUTH_REQUIRED' ? 'REAUTH_REQUIRED' : 'SYNC_FAILED');
    expect(await PerformanceMetricModel.countDocuments({ organizationId: c.organizationId })).toBe(metrics);
    expect((await PerformanceSyncRunModel.find({ organizationId: c.organizationId }).sort({ createdAt: -1 }).lean())[0]!.status).toBe(issue === 'RATE_LIMITED' ? 'RATE_LIMITED' : 'FAILED');
  });

  it('treats a network timeout as the provider being unavailable', async () => {
    const c = await seed(provider);
    failReports(() => {
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    });
    expect(await c.run()).toBeInstanceOf(Error);
    expect((await c.view()).health).toMatchObject({ issue: 'PROVIDER_UNAVAILABLE', message: 'Request to the provider timed out', dataAsOf: null });
  });

  it('flags data older than the staleness limit, and recovers after a new synchronization', async () => {
    const c = await seed(provider);
    await c.run();
    await AdAccountModel.updateOne({ _id: c.account._id, organizationId: c.organizationId }, { $set: { 'performanceSync.lastSuccessfulAt': new Date(Date.now() - 37 * 3_600_000) } });
    expect((await c.view()).health).toMatchObject({ issue: null, stale: true });
    await AdAccountModel.updateOne({ _id: c.account._id, organizationId: c.organizationId }, { $set: { 'performanceSync.lastSuccessfulAt': new Date() } });
    expect((await c.view()).health.stale).toBe(false);
  });

  it('does not call a newly selected account stale, but does once it has waited too long without data', async () => {
    const c = await seed(provider);
    expect((await c.view()).health).toMatchObject({ stale: false, dataAsOf: null });
    await AdAccountModel.updateOne({ _id: c.account._id, organizationId: c.organizationId }, { $set: { selectedAt: new Date(Date.now() - 40 * 3_600_000) } });
    expect((await c.view()).health.stale).toBe(true);
  });

  it('is visible only inside its own organization', async () => {
    const c = await seed(provider);
    await expect(c.viewAs(new Types.ObjectId())).rejects.toThrow(/not found/i);
  });

  it('only reads from the provider while discovering accounts and synchronizing', async () => {
    const c = await seed(provider);
    await c.sync('accounts');
    // Discovery may archive the synthetic account if the stand-in does not list it: select it again for the syncs.
    await AdAccountModel.updateOne({ _id: c.account._id, organizationId: c.organizationId }, { $set: { selected: true, archivedAt: null } });
    await c.sync('campaigns');
    await c.run();
    expect(fake.calls.length).toBeGreaterThan(3);
    for (const r of fake.calls) {
      const where = `${r.method} ${r.url.hostname}${r.url.pathname}`;
      if (r.method === 'GET') continue;
      // Google's read API is a POST carrying a query; the only other POST allowed is the token exchange.
      if (r.url.hostname === 'oauth2.googleapis.com' && r.url.pathname === '/token') continue;
      expect(r.url.pathname, where).toMatch(/\/googleAds:search$/);
      expect((JSON.parse(r.body!) as { query: string }).query.trim(), where).toMatch(/^SELECT\b/);
    }
    for (const r of fake.calls) expect(r.url.href).not.toMatch(/ya29\.|EAAG|1\/\/google/);
  });
});

describe('partial synchronization', () => {
  it('keeps what arrived, records which parts were refused and reports the refusal', async () => {
    const c = await seed('GOOGLE_ADS');
    fake.on((r) => r.url.pathname.endsWith('/googleAds:search') && /FROM keyword_view/.test(r.body ?? ''), () => googleAdsError(403, { authorizationError: 'USER_PERMISSION_DENIED' }));
    expect(await c.run()).toMatchObject({ status: 'partial' });
    expect(await PerformanceMetricModel.countDocuments({ organizationId: c.organizationId, level: 'CAMPAIGN' })).toBeGreaterThan(0);
    expect(await PerformanceMetricModel.countDocuments({ organizationId: c.organizationId, level: 'KEYWORD' })).toBe(0);
    const view = await c.view();
    expect(view.health).toMatchObject({ issue: 'PERMISSION', stale: false, dataAsOf: expect.any(String) });
  });
});

describe('Meta pagination', () => {
  it('never sends the token to an address outside the Graph API', async () => {
    const c = await seed('META_ADS');
    fake.on((r) => r.url.hostname === 'graph.facebook.com' && r.url.pathname.endsWith('/campaigns'), () => json({ data: [], paging: { next: 'https://graph.facebook.com.evil.example/next' } }));
    await expect(c.sync('campaigns')).rejects.toThrow(/unexpected address/);
    expect(fake.calls.some((r) => r.url.hostname !== 'graph.facebook.com')).toBe(false);
  });
});

describe('Meta account discovery with business_management declined', () => {
  it('reads the accounts it is allowed to, keeps the stored business and reports success', async () => {
    const c = await seed('META_ADS');
    await AdAccountModel.updateOne({ _id: c.account._id, organizationId: c.organizationId }, { $set: { business: { id: 'b1', name: 'SYNTHETIC business' } } });
    fake.on(
      (r) => r.url.pathname.endsWith('/me/adaccounts'),
      (r) => ((r.url.searchParams.get('fields') ?? '').includes('business')
        ? json({ error: { message: '(#100) Requires business_management permission to access the field.', type: 'OAuthException', code: 100 } }, 400)
        : json({ data: [{ id: 'act_100200300', account_id: '100200300', name: 'SYNTHETIC account', currency: 'USD', timezone_name: 'UTC', account_status: 1 }] })),
    );
    expect(await c.sync('accounts')).toMatchObject({ status: 'succeeded', items: 1 });
    expect(await AdAccountModel.findOne({ _id: c.account._id, organizationId: c.organizationId }).lean()).toMatchObject({ selected: true, archivedAt: null, business: { id: 'b1' } });
    expect((await c.view()).health.issue).toBeNull();
  });

  it('still fails on any other refusal', async () => {
    const c = await seed('META_ADS');
    fake.on((r) => r.url.pathname.endsWith('/me/adaccounts'), () => graphError(200, 403));
    await expect(c.sync('accounts')).rejects.toThrow();
    expect((await c.view()).health.issue).toBe('PERMISSION');
  });
});
