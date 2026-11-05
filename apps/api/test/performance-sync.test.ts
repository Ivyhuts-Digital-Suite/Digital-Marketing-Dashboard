import { Types } from 'mongoose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONVERSION_SETTINGS } from '@mp/shared';
import type { AppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { SecretValue } from '../src/lib/vault/secret';
import { AdAccountModel } from '../src/modules/integrations/models/ad-account.model';
import { IntegrationModel } from '../src/modules/integrations/models/integration.model';
import { SyncRateLimitedError } from '../src/modules/integrations/sync/sync-engine';
import { AlertService } from '../src/modules/performance/alerts/alert.service';
import { PerformanceMetricModel } from '../src/modules/performance/models/performance-metric.model';
import { PerformanceSyncRunModel } from '../src/modules/performance/models/performance-sync-run.model';
import { recomputeConversions } from '../src/modules/performance/settings.service';
import { PerformanceSyncService, type PerformanceJobData } from '../src/modules/performance/sync/performance-sync.service';
import { FakeFetch } from './fakes/fake-fetch';
import { installGoogleFake } from './fakes/google-fake';
import { installMetaFake, graphError } from './fakes/meta-fake';
import { installGooglePerformanceFake, installMetaInsightsFake, type GooglePerfState, type MetaPerfState } from './fakes/performance-fakes';
import { buildIntegrationContext, useTestDatabase } from './helpers';

useTestDatabase();

const NOW = new Date('2026-11-05T12:00:00Z');
const logger = createLogger({ level: 'silent' });

let fake: FakeFetch;
let google: GooglePerfState;
let meta: MetaPerfState;
let ctx: AppContext;
let service: PerformanceSyncService;
let invalidate: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fake = new FakeFetch();
  installGoogleFake(fake);
  installMetaFake(fake);
  google = installGooglePerformanceFake(fake);
  meta = installMetaInsightsFake(fake);
  ctx = buildIntegrationContext(fake.fetch);
  invalidate = vi.spyOn(ctx.analyticsCache, 'invalidate');
  service = new PerformanceSyncService({
    providers: ctx.integrations.providers,
    tokens: ctx.integrations.tokens,
    logger,
    cache: ctx.analyticsCache,
    alerts: new AlertService(logger, ctx.audit),
    config: { backfillDays: 10, refetchDays: 3, syncIntervalMinutes: 360, cacheTtlSeconds: 0 },
    now: () => NOW,
  });
});

async function seed(provider: 'GOOGLE_ADS' | 'META_ADS') {
  const organizationId = new Types.ObjectId();
  const integration = await IntegrationModel.create({ organizationId, provider, status: 'ACTIVE', displayName: provider });
  await ctx.integrations.credentials.save({ organizationId }, integration._id, provider, {
    accessToken: new SecretValue(provider === 'GOOGLE_ADS' ? 'ya29.stored' : 'EAAG-long-lived-secret'),
    refreshToken: provider === 'GOOGLE_ADS' ? new SecretValue('1//google-refresh-secret') : null,
    accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
    refreshTokenExpiresAt: null,
    scopes: [],
  });
  const account = await AdAccountModel.create({
    organizationId,
    integrationId: integration._id,
    provider,
    externalId: provider === 'GOOGLE_ADS' ? '3333333333' : '100200300',
    name: provider === 'GOOGLE_ADS' ? 'Google account' : 'Meta account',
    currency: 'USD',
    timezone: 'UTC',
    status: 'ACTIVE',
    loginCustomerId: provider === 'GOOGLE_ADS' ? '1111111111' : null,
    selected: true,
  });
  const job = (extra: Partial<PerformanceJobData> = {}): PerformanceJobData => ({
    organizationId: String(organizationId),
    integrationId: String(integration._id),
    adAccountId: String(account._id),
    mode: 'backfill',
    trigger: 'initial',
    ...extra,
  });
  const scoped = { organizationId };
  return { organizationId, integration, account, job, scoped };
}

const rows = (organizationId: Types.ObjectId, filter: Record<string, unknown> = {}) => PerformanceMetricModel.find({ organizationId, ...filter }).lean();
const accountState = async (organizationId: Types.ObjectId, id: Types.ObjectId) => (await AdAccountModel.findOne({ _id: id, organizationId }).lean())!.performanceSync;

describe('Google Ads performance backfill', () => {
  it('stores daily normalized metrics for every level and breakdown', async () => {
    const { organizationId, account, job } = await seed('GOOGLE_ADS');
    const outcome = await service.run(job());
    expect(outcome).toMatchObject({ status: 'succeeded', range: { from: '2026-10-27', to: '2026-11-05' } });

    const campaignRows = await rows(organizationId, { level: 'CAMPAIGN', breakdownType: null });
    expect(campaignRows).toHaveLength(20); // 2 campaigns × 10 days
    const day = campaignRows.find((r) => r.entityExternalId === '901' && r.date === '2026-11-01')!;
    expect(day).toMatchObject({ provider: 'GOOGLE_ADS', currency: 'USD', campaignExternalId: '901', revision: 1 });
    expect(day.metrics).toMatchObject({
      impressions: 1000,
      clicks: 50,
      interactions: 50,
      spendMicros: 25_000_000,
      conversions: 5,
      allConversions: 6,
      conversionValueMicros: 120_500_000,
      leads: 3, // SUBMIT_LEAD_FORM only — PURCHASE conversions are not leads
      searchImpressionShare: 0.6,
      searchBudgetLostImpressionShare: 0.25,
      reach: null,
    });
    expect(day.conversionCategories).toEqual({ SUBMIT_LEAD_FORM: { conversions: 3, valueMicros: 0 }, PURCHASE: { conversions: 2, valueMicros: 120_500_000 } });
    expect(day.source).toMatchObject({ apiVersion: 'v26', syncRunId: expect.any(Object) });

    // Campaign with no categorized conversions: leads tracked and zero (not "unknown"); no value → null.
    const quiet = campaignRows.find((r) => r.entityExternalId === '902')!;
    expect(quiet.metrics).toMatchObject({ leads: 0, conversionValueMicros: null, searchImpressionShare: null });

    expect(await PerformanceMetricModel.countDocuments({ organizationId, level: 'ACCOUNT' })).toBe(10);
    expect(await PerformanceMetricModel.countDocuments({ organizationId, level: 'AD_GROUP' })).toBe(20);
    expect(await PerformanceMetricModel.countDocuments({ organizationId, level: 'AD' })).toBe(20);
    const keyword = (await rows(organizationId, { level: 'KEYWORD' }))[0]!;
    expect(keyword).toMatchObject({ entityName: 'running shoes [phrase]', adGroupExternalId: '9011' });
    expect((await rows(organizationId, { level: 'SEARCH_TERM' }))[0]?.entityName).toBe('best running shoes');

    const devices = await rows(organizationId, { breakdownType: 'device', entityExternalId: '901', date: '2026-11-01' });
    expect(devices.map((r) => [r.breakdownValue, r.metrics.spendMicros]).sort()).toEqual([['DESKTOP', 15_000_000], ['MOBILE', 10_000_000]]);
    const countries = await rows(organizationId, { breakdownType: 'country', entityExternalId: '901', date: '2026-11-01' });
    expect(countries.map((r) => r.breakdownValue).sort()).toEqual(['IN', 'US']);

    const run = await PerformanceSyncRunModel.findOne({ organizationId }).lean();
    expect(run).toMatchObject({ status: 'SUCCEEDED', mode: 'backfill', requestedFrom: '2026-10-27', requestedTo: '2026-11-05', completedTo: '2026-11-05', recordsFailed: 0 });
    expect(run!.recordsImported).toBeGreaterThan(100);

    const state = await accountState(organizationId, account._id);
    expect(state).toMatchObject({ status: 'SUCCEEDED', coveredFrom: '2026-10-27', coveredTo: '2026-11-05', lockToken: null });
    expect(state.backfillCompletedAt).toBeInstanceOf(Date);
    expect(invalidate).toHaveBeenCalledWith(String(organizationId));
  });

  it('incremental runs re-fetch only the attribution window and keep history metadata', async () => {
    const { organizationId, job } = await seed('GOOGLE_ADS');
    await service.run(job());
    const before = await PerformanceMetricModel.findOne({ organizationId, level: 'CAMPAIGN', entityExternalId: '901', date: '2026-11-04', breakdownType: null }).lean();

    google.overrides['901|2026-11-04'] = { conversions: 8, categories: { SUBMIT_LEAD_FORM: 6, PURCHASE: 2 } }; // late conversions
    const outcome = await service.run(job({ mode: 'incremental', trigger: 'scheduled' }));
    expect(outcome).toMatchObject({ status: 'succeeded', range: { from: '2026-11-03', to: '2026-11-05' } });

    const after = await PerformanceMetricModel.findOne({ organizationId, level: 'CAMPAIGN', entityExternalId: '901', date: '2026-11-04', breakdownType: null }).lean();
    expect(after!.metrics).toMatchObject({ conversions: 8, leads: 6 });
    expect(after!.revision).toBe(2);
    expect(after!.firstSyncedAt).toEqual(before!.firstSyncedAt);
    expect(String(after!.source.syncRunId)).not.toBe(String(before!.source.syncRunId));

    const untouched = await PerformanceMetricModel.findOne({ organizationId, level: 'CAMPAIGN', entityExternalId: '901', date: '2026-10-28', breakdownType: null }).lean();
    expect(untouched!.revision).toBe(1);
    expect(await PerformanceSyncRunModel.countDocuments({ organizationId })).toBe(2);
  });

  it('replaces partitions: rows the provider no longer returns for a re-fetched day are removed', async () => {
    const { organizationId, job } = await seed('GOOGLE_ADS');
    await service.run(job());
    google.overrides['902|2026-11-05'] = null;
    await service.run(job({ mode: 'incremental' }));
    expect(await PerformanceMetricModel.countDocuments({ organizationId, entityExternalId: '902', date: '2026-11-05', level: 'CAMPAIGN' })).toBe(0);
    expect(await PerformanceMetricModel.countDocuments({ organizationId, entityExternalId: '902', date: '2026-11-04', level: 'CAMPAIGN', breakdownType: null })).toBe(1);
  });

  it('records incompatible report parts as partial failures without losing existing data', async () => {
    const { organizationId, account, job } = await seed('GOOGLE_ADS');
    await service.run(job());
    const keywordsBefore = await PerformanceMetricModel.countDocuments({ organizationId, level: 'KEYWORD' });
    google.failingResources.add('keyword_view');

    const outcome = await service.run(job({ mode: 'incremental' }));
    expect(outcome.status).toBe('partial');
    const run = await PerformanceSyncRunModel.findOne({ organizationId, mode: 'incremental' }).lean();
    expect(run).toMatchObject({ status: 'PARTIAL', recordsFailed: 1 });
    expect(run!.errors[0]).toMatchObject({ part: 'google:keyword', code: 'INVALID:PROHIBITED_SEGMENT_WITH_METRIC_IN_SELECT_OR_WHERE_CLAUSE' });
    expect(run!.chunks[0]!.failedParts).toEqual(['google:keyword']);
    expect(await PerformanceMetricModel.countDocuments({ organizationId, level: 'KEYWORD' })).toBe(keywordsBefore);
    expect((await accountState(organizationId, account._id)).status).toBe('PARTIAL');
  });

  it('skips accounts that are deselected and jobs naming another organization', async () => {
    const a = await seed('GOOGLE_ADS');
    const b = await seed('GOOGLE_ADS');
    const forged = { ...a.job(), organizationId: String(b.organizationId) };
    expect(await service.run(forged)).toEqual({ status: 'skipped', reason: 'not_found' });
    expect(await PerformanceMetricModel.countDocuments({ organizationId: b.organizationId })).toBe(0);

    await AdAccountModel.updateOne({ _id: a.account._id, organizationId: a.organizationId }, { $set: { selected: false } });
    expect(await service.run(a.job())).toEqual({ status: 'skipped', reason: 'not_selected' });
  });
});

describe('Meta Insights synchronization', () => {
  it('normalizes spend to exact micros and counts each event once', async () => {
    const { organizationId, job } = await seed('META_ADS');
    await service.run(job());
    const day = await PerformanceMetricModel.findOne({ organizationId, level: 'CAMPAIGN', entityExternalId: '120001', date: '2026-11-01', breakdownType: null }).lean();
    expect(day!.metrics).toMatchObject({
      spendMicros: 12_340_000,
      impressions: 2000,
      reach: 1500,
      clicks: 80,
      linkClicks: 60,
      leads: 3, // 'lead' — not also 'onsite_conversion.lead_grouped'
      purchases: 1, // not 3 (omni/purchase/pixel)
      conversions: 4, // purchase + lead with default definitions
      conversionValueMicros: 49_990_000,
      landingPageViews: 30,
      outboundClicks: 20,
    });
    expect(day!.source.attributionSetting).toBe('7d_click_1d_view');
    expect(day!.actions).toMatchObject({ lead: 3, 'onsite_conversion.lead_grouped': 3, omni_purchase: 1 });

    const platforms = await rows(organizationId, { breakdownType: 'publisher_platform', entityExternalId: '120001', date: '2026-11-01' });
    expect(platforms.map((r) => [r.breakdownValue, r.metrics.spendMicros]).sort()).toEqual([['facebook', 9_255_000], ['instagram', 3_085_000]]);
    expect(await PerformanceMetricModel.countDocuments({ organizationId, level: 'AD' })).toBe(20);
    for (const type of ['age_gender', 'meta_country', 'region', 'placement', 'device_platform'] as const) {
      expect(await PerformanceMetricModel.countDocuments({ organizationId, breakdownType: type })).toBeGreaterThan(0);
    }
  });

  it('splits date ranges when Meta asks for less data', async () => {
    meta.maxDaysPerRequest = 2;
    const { organizationId, job } = await seed('META_ADS');
    const outcome = await service.run(job());
    expect(outcome.status).toBe('succeeded');
    expect(await PerformanceMetricModel.countDocuments({ organizationId, level: 'CAMPAIGN', breakdownType: null })).toBe(20);
    const splitCalls = fake.callsTo((r) => r.url.pathname.endsWith('/insights') && r.url.searchParams.get('level') === 'campaign' && !r.url.searchParams.get('breakdowns'));
    expect(splitCalls.length).toBeGreaterThan(2);
  });

  it('resumes an interrupted backfill after a rate limit instead of starting over', async () => {
    const { organizationId, account, job } = await seed('META_ADS');
    // Chunks are 7 days: 10-27..11-02, then 11-03..11-05. Throttle the second chunk once.
    fake.on(
      (r) => r.url.pathname.endsWith('/insights') && (r.url.searchParams.get('time_range') ?? '').includes('2026-11-03'),
      () => graphError(80004, 400, {}, { 'x-business-use-case-usage': JSON.stringify({ x: [{ estimated_time_to_regain_access: 3 }] }) }),
      1,
    );
    const error = await service.run(job()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SyncRateLimitedError);
    expect((error as SyncRateLimitedError).retryAfterMs).toBe(180_000);

    let state = await accountState(organizationId, account._id);
    expect(state).toMatchObject({ status: 'RATE_LIMITED', coveredFrom: '2026-10-27', coveredTo: '2026-11-02', lockToken: null });
    expect(state.backfillCompletedAt).toBeNull();
    expect(await PerformanceSyncRunModel.findOne({ organizationId }).lean()).toMatchObject({ status: 'RATE_LIMITED', completedTo: '2026-11-02' });

    const resumed = await service.run(job());
    expect(resumed).toMatchObject({ status: 'succeeded', range: { from: '2026-11-03', to: '2026-11-05' } });
    state = await accountState(organizationId, account._id);
    expect(state).toMatchObject({ status: 'SUCCEEDED', coveredFrom: '2026-10-27', coveredTo: '2026-11-05' });
    expect(state.backfillCompletedAt).toBeInstanceOf(Date);
  });
});

describe('conversion definitions', () => {
  it('re-derives leads and conversions from stored actions and categories without provider calls', async () => {
    const g = await seed('GOOGLE_ADS');
    await service.run(g.job());
    const m = await seed('META_ADS');
    await service.run(m.job());
    const callsBefore = fake.calls.length;

    await recomputeConversions(g.scoped, { ...DEFAULT_CONVERSION_SETTINGS, google: { leadCategories: ['PURCHASE'] } });
    const google901 = await PerformanceMetricModel.findOne({ organizationId: g.organizationId, level: 'CAMPAIGN', entityExternalId: '901', breakdownType: null }).lean();
    expect(google901!.metrics.leads).toBe(2);

    await recomputeConversions(m.scoped, { ...DEFAULT_CONVERSION_SETTINGS, meta: { conversionEvents: ['purchase'], leadEvents: [], valueEvents: ['purchase'] } });
    const meta120001 = await PerformanceMetricModel.findOne({ organizationId: m.organizationId, level: 'CAMPAIGN', entityExternalId: '120001', breakdownType: null }).lean();
    expect(meta120001!.metrics).toMatchObject({ leads: null, conversions: 1 });
    expect(fake.calls.length).toBe(callsBefore);
  });
});

describe('sync ranges', () => {
  const resolver = () =>
    new PerformanceSyncService({
      providers: ctx.integrations.providers,
      tokens: ctx.integrations.tokens,
      logger,
      cache: ctx.analyticsCache,
      alerts: new AlertService(logger, ctx.audit),
      config: { backfillDays: 90, refetchDays: 7, syncIntervalMinutes: 360, cacheTtlSeconds: 0 },
    });
  const base = { organizationId: '', integrationId: '', adAccountId: '', trigger: 'scheduled' as const };

  it('backfills 90 days, refetches 7 days incrementally, and fills gaps', () => {
    const r = resolver();
    expect(r.resolveRange({ ...base, mode: 'backfill' }, {}, '2026-11-05')).toEqual({ from: '2026-08-08', to: '2026-11-05' });
    const synced = { coveredFrom: '2026-08-08', coveredTo: '2026-11-05', backfillCompletedAt: new Date() };
    expect(r.resolveRange({ ...base, mode: 'incremental' }, synced, '2026-11-06')).toEqual({ from: '2026-10-31', to: '2026-11-06' });
    expect(r.resolveRange({ ...base, mode: 'incremental' }, { ...synced, coveredTo: '2026-10-01' }, '2026-11-06')).toEqual({ from: '2026-10-02', to: '2026-11-06' });
    expect(r.resolveRange({ ...base, mode: 'manual', from: '2026-01-01', to: '2027-01-01' }, synced, '2026-11-06')).toEqual({ from: '2026-01-01', to: '2026-11-06' });
  });
});
