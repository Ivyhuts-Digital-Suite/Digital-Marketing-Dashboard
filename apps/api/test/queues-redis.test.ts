import { randomUUID } from 'node:crypto';
import type { Job, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { AppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { SecretValue } from '../src/lib/vault/secret';
import { AdAccountModel } from '../src/modules/integrations/models/ad-account.model';
import { AdModel, CampaignModel } from '../src/modules/integrations/models/ad-entities.model';
import { IntegrationModel } from '../src/modules/integrations/models/integration.model';
import { enqueueScheduledSyncs } from '../src/modules/integrations/sync/scheduler';
import { SyncEngine } from '../src/modules/integrations/sync/sync-engine';
import { startIntegrationWorkers } from '../src/modules/integrations/sync/sync-processors';
import { INTEGRATION_QUEUES, IntegrationQueues, type SyncJobData } from '../src/queues/integration-queues';
import { FakeFetch, json } from './fakes/fake-fetch';
import { googleAdsError, installGoogleFake } from './fakes/google-fake';
import { installMetaFake } from './fakes/meta-fake';
import { buildIntegrationContext, useTestDatabase } from './helpers';
import { installGooglePerformanceFake } from './fakes/performance-fakes';
import { AlertService } from '../src/modules/performance/alerts/alert.service';
import { PerformanceMetricModel } from '../src/modules/performance/models/performance-metric.model';
import { PerformanceSyncService } from '../src/modules/performance/sync/performance-sync.service';
import { enqueuePerformanceSyncs } from '../src/modules/performance/sync/performance-scheduler';

/**
 * BullMQ against a REAL Redis (TEST_REDIS_URL). Skipped — and reported as skipped, not
 * passed — when no Redis is available. Each run uses a unique key prefix.
 */
const redisUrl = inject('redisUrl');
const logger = createLogger({ level: 'silent' });

describe.skipIf(!redisUrl)('integration queues on real Redis', () => {
  useTestDatabase();

  let connection: Redis;
  let queues: IntegrationQueues;
  let workers: Worker[];
  let fake: FakeFetch;
  let ctx: AppContext;

  beforeAll(async () => {
    connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
    fake = new FakeFetch();
    installGoogleFake(fake);
    installMetaFake(fake);
    installGooglePerformanceFake(fake);
    // Fast retries for tests; production uses 30s exponential backoff.
    queues = new IntegrationQueues(connection, { prefix: `test-${randomUUID()}`, jobOptions: { attempts: 3, backoff: { type: 'fixed', delay: 50 } } });
    ctx = buildIntegrationContext(fake.fetch);
    const engine = new SyncEngine({ providers: ctx.integrations.providers, tokens: ctx.integrations.tokens, logger, queues });
    const alerts = new AlertService(logger, ctx.audit);
    const performance = new PerformanceSyncService({
      providers: ctx.integrations.providers,
      tokens: ctx.integrations.tokens,
      logger,
      cache: ctx.analyticsCache,
      alerts,
      config: { backfillDays: 5, refetchDays: 2, syncIntervalMinutes: 360, cacheTtlSeconds: 0 },
    });
    workers = startIntegrationWorkers({ connection, engine, performance, alerts, queues, logger });
    await Promise.all(workers.map((w) => w.waitUntilReady()));
  });

  afterAll(async () => {
    await Promise.all(workers.map((w) => w.close()));
    for (const queue of Object.values(queues.queues)) await queue.obliterate({ force: true });
    await queues.close();
    await connection.quit();
  });

  async function seed(provider: 'GOOGLE_ADS' | 'META_ADS') {
    const organizationId = new Types.ObjectId();
    const integration = await IntegrationModel.create({ organizationId, provider, status: 'ACTIVE', displayName: provider });
    await ctx.integrations.credentials.save({ organizationId }, integration._id, provider, {
      accessToken: new SecretValue(provider === 'GOOGLE_ADS' ? 'ya29.stored' : 'EAAG-long-lived-secret'),
      refreshToken: provider === 'GOOGLE_ADS' ? new SecretValue('1//google-refresh-secret') : null,
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      refreshTokenExpiresAt: null,
      scopes: [],
    });
    const account = await AdAccountModel.create({
      organizationId,
      integrationId: integration._id,
      provider,
      externalId: provider === 'GOOGLE_ADS' ? '3333333333' : '100200300',
      name: 'Account',
      currency: 'USD',
      timezone: 'UTC',
      status: 'ACTIVE',
      loginCustomerId: provider === 'GOOGLE_ADS' ? '1111111111' : null,
      selected: true,
    });
    const data = (resource: SyncJobData['resource'], chain = false): SyncJobData => ({
      organizationId: String(organizationId),
      integrationId: String(integration._id),
      adAccountId: String(account._id),
      resource,
      trigger: 'manual',
      chain,
    });
    return { organizationId, integration, account, data };
  }

  async function waitFor<T>(check: () => Promise<T | null | undefined | false>, timeoutMs = 15_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await check();
      if (value) return value;
      if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  it('connects to a real Redis server', async () => {
    expect(await connection.ping()).toBe('PONG');
    const info = await connection.info('server');
    expect(info).toMatch(/redis_version:\d+/);
  });

  it('runs a Google campaign sync end to end through a worker', async () => {
    const { organizationId, account, data } = await seed('GOOGLE_ADS');
    const { queued } = await queues.enqueue('GOOGLE_ADS', data('campaigns'));
    expect(queued).toBe(true);
    await waitFor(async () => (await AdAccountModel.findOne({ _id: account._id, organizationId }).lean())?.sync.campaigns?.status === 'SUCCEEDED');
    expect(await CampaignModel.countDocuments({ organizationId })).toBe(2);
  });

  it('chains Meta campaigns → ad sets → ads across their dedicated queues', async () => {
    const { organizationId, account, data } = await seed('META_ADS');
    await queues.enqueue('META_ADS', data('campaigns', true));
    await waitFor(async () => (await AdAccountModel.findOne({ _id: account._id, organizationId }).lean())?.sync.ads?.status === 'SUCCEEDED');
    expect(await AdModel.countDocuments({ organizationId })).toBe(2);
    const completed = await queues.queues[INTEGRATION_QUEUES.META_AD_SETS].getCompleted();
    expect(completed.some((j: Job) => (j.data as SyncJobData).organizationId === String(organizationId))).toBe(true);
  });

  it('deduplicates identical pending jobs', async () => {
    const { data } = await seed('GOOGLE_ADS');
    const paused = queues.queues[INTEGRATION_QUEUES.GOOGLE_CAMPAIGNS];
    await paused.pause();
    try {
      const first = await queues.enqueue('GOOGLE_ADS', data('campaigns'));
      const second = await queues.enqueue('GOOGLE_ADS', data('campaigns'));
      expect(first.queued).toBe(true);
      expect(second.queued).toBe(false);
      expect(second.jobId).toBe(first.jobId);
    } finally {
      await paused.resume();
    }
  });

  it('retries transient failures with backoff and then succeeds', async () => {
    // Jobs left from earlier tests hit the same fake customer; let them finish first so the
    // two injected 503s are consumed by this test's job only.
    await waitFor(async () => {
      const counts = await Promise.all(Object.entries(queues.queues).filter(([name]) => name !== INTEGRATION_QUEUES.SCHEDULER).map(([, q]) => q.getJobCounts('active', 'waiting', 'delayed', 'prioritized')));
      return counts.every((c) => Object.values(c).every((n) => n === 0));
    });
    const { organizationId, account, data } = await seed('GOOGLE_ADS');
    let failures = 0;
    fake.on(
      (r) => r.url.pathname.includes('/customers/3333333333/googleAds:search') && failures < 2,
      () => {
        failures += 1;
        return json({ error: { code: 503, message: 'Backend unavailable' } }, 503);
      },
    );
    const { jobId } = await queues.enqueue('GOOGLE_ADS', data('campaigns'));
    await waitFor(async () => (await AdAccountModel.findOne({ _id: account._id, organizationId }).lean())?.sync.campaigns?.status === 'SUCCEEDED');
    const job = await queues.queues[INTEGRATION_QUEUES.GOOGLE_CAMPAIGNS].getJob(jobId!);
    expect(job?.attemptsMade).toBeGreaterThanOrEqual(1);
    expect(failures).toBe(2);
  });

  it('moves rate-limited jobs to delayed without consuming attempts', async () => {
    const { organizationId, account, data } = await seed('GOOGLE_ADS');
    let limited = true;
    fake.on(
      (r) => limited && r.url.pathname.includes('/customers/3333333333/googleAds:search'),
      () => googleAdsError(429, { quotaError: 'RESOURCE_EXHAUSTED' }, { retryDelay: '1s' }),
    );
    const { jobId } = await queues.enqueue('GOOGLE_ADS', data('campaigns'));
    const queue = queues.queues[INTEGRATION_QUEUES.GOOGLE_CAMPAIGNS];
    await waitFor(async () => (await queue.getJob(jobId!))?.isDelayed());
    const delayed = await queue.getJob(jobId!);
    expect(delayed?.attemptsMade).toBe(0);
    expect((await AdAccountModel.findOne({ _id: account._id, organizationId }).lean())?.sync.campaigns?.status).toBe('RATE_LIMITED');

    limited = false;
    await waitFor(async () => (await AdAccountModel.findOne({ _id: account._id, organizationId }).lean())?.sync.campaigns?.status === 'SUCCEEDED');
  });

  it('fails permanent errors immediately and exposes them only to the owning organization', async () => {
    const { organizationId, account, data } = await seed('GOOGLE_ADS');
    fake.on(
      (r) => r.url.pathname.includes('/customers/3333333333/googleAds:search') && r.headers.get('authorization') === 'Bearer ya29.stored',
      () => googleAdsError(403, { authorizationError: 'USER_PERMISSION_DENIED' }),
      2,
    );
    const { jobId } = await queues.enqueue('GOOGLE_ADS', data('campaigns'));
    const queue = queues.queues[INTEGRATION_QUEUES.GOOGLE_CAMPAIGNS];
    await waitFor(async () => (await queue.getJob(jobId!))?.isFailed());
    const job = await queue.getJob(jobId!);
    expect(job?.attemptsMade).toBe(1);

    const visible = await queues.failedJobs(String(organizationId));
    expect(visible.map((j) => j.id)).toContain(jobId);
    expect(visible[0]?.failedReason).toContain('cannot access this account');
    expect(await queues.failedJobs(String(new Types.ObjectId()))).toEqual([]);
    expect((await AdAccountModel.findOne({ _id: account._id, organizationId }).lean())?.sync.campaigns?.status).toBe('FAILED');
  });

  it('the scheduler enqueues selected accounts and expires stale tokens', async () => {
    const active = await seed('META_ADS');
    const expired = await seed('META_ADS');
    await IntegrationModel.updateOne(
      { _id: expired.integration._id, organizationId: expired.organizationId },
      { $set: { tokenExpiresAt: new Date(Date.now() - 1000) } },
    );
    const summary = await enqueueScheduledSyncs(queues, logger);
    expect(summary.expiredTokens).toBeGreaterThanOrEqual(1);
    expect((await IntegrationModel.findOne({ _id: expired.integration._id, organizationId: expired.organizationId }).lean())?.status).toBe('REAUTH_REQUIRED');
    await waitFor(async () => (await AdAccountModel.findOne({ _id: active.account._id, organizationId: active.organizationId }).lean())?.sync.ads?.status === 'SUCCEEDED');
  });

  it('runs a performance backfill through the performance queue and worker', async () => {
    const { organizationId, account, data } = await seed('GOOGLE_ADS');
    const base = data('campaigns');
    const job = { organizationId: base.organizationId, integrationId: base.integrationId, adAccountId: base.adAccountId!, mode: 'backfill' as const, trigger: 'initial' as const };
    const first = await queues.enqueuePerformance('GOOGLE_ADS', job);
    expect(first.queued).toBe(true);
    await waitFor(async () => (await AdAccountModel.findOne({ _id: account._id, organizationId }).lean())?.performanceSync?.status === 'SUCCEEDED');
    expect(await PerformanceMetricModel.countDocuments({ organizationId, level: 'CAMPAIGN', breakdownType: null })).toBe(10);
    const state = (await AdAccountModel.findOne({ _id: account._id, organizationId }).lean())!.performanceSync;
    expect(state.backfillCompletedAt).toBeInstanceOf(Date);

    // The scheduler now enqueues an incremental run for this account (not another backfill).
    const summary = await enqueuePerformanceSyncs(queues, logger);
    expect(summary.incrementals).toBeGreaterThanOrEqual(1);
  });

  it('registers the repeating schedule idempotently', async () => {
    await queues.ensureSchedule(360, 360);
    await queues.ensureSchedule(360, 360);
    const schedulers = await queues.queues[INTEGRATION_QUEUES.SCHEDULER].getJobSchedulers();
    expect(schedulers).toHaveLength(2);
    expect(Number(schedulers[0]?.every)).toBe(360 * 60_000);
  });
});
