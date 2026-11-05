import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ORGANIZATION_HEADER, addDays, todayIn } from '@mp/shared';
import { createAppContext } from '../src/app-context';
import { AnalyticsCache, stableStringify } from '../src/lib/cache/analytics-cache';
import { createLogger } from '../src/lib/logger';
import { createMailer } from '../src/lib/mailer';
import { PerformanceMetricModel } from '../src/modules/performance/models/performance-metric.model';
import { seedAccount, seedCampaign, seedMetric } from './fakes/seed-performance';
import { buildApp, createOrganization, registerUser, testConfig, useTestDatabase } from './helpers';

const redisUrl = inject('redisUrl');
const logger = createLogger({ level: 'silent' });

describe('stableStringify', () => {
  it('produces the same key for equal filters regardless of key order', () => {
    expect(stableStringify({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(stableStringify({ a: [2, { c: 2, d: 1 }], b: 1 }));
    expect(stableStringify({ a: undefined, b: 1 })).toBe(stableStringify({ b: 1 }));
  });
});

describe('cache fallback', () => {
  it('computes directly when Redis is unavailable', async () => {
    const broken = new Redis('redis://127.0.0.1:1', { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null, enableOfflineQueue: false });
    const cache = new AnalyticsCache(broken, 600, logger);
    let calls = 0;
    expect(await cache.remember('org', 'x', {}, async () => ++calls)).toBe(1);
    expect(await cache.remember('org', 'x', {}, async () => ++calls)).toBe(2);
    broken.disconnect();
  });
});

describe.skipIf(!redisUrl)('analytics caching on real Redis', () => {
  useTestDatabase();
  let redis: Redis;
  let app: ReturnType<typeof buildApp>;
  let ctx: ReturnType<typeof createAppContext>;
  const today = todayIn('UTC');

  beforeAll(async () => {
    redis = new Redis(redisUrl);
    const config = testConfig();
    ctx = createAppContext({ config, logger, redis, mailer: createMailer(config, logger, undefined, null) });
    app = buildApp(ctx);
  });
  afterAll(async () => {
    const keys = await redis.keys('analytics:*');
    if (keys.length) await redis.del(...keys.filter((k) => k.includes(':')));
    await redis.quit();
  });

  it('serves repeated requests from Redis, isolated per organization, until invalidated', async () => {
    const a = await registerUser(app);
    const orgA = (await createOrganization(a, 'Cache A')).id;
    const b = await registerUser(app);
    const orgB = (await createOrganization(b, 'Cache B')).id;
    const { account } = await seedAccount(orgA, 'GOOGLE_ADS', 'USD');
    await seedCampaign(account, '1');
    await seedMetric(account, { date: addDays(today, -1), campaign: '1', metrics: { spendMicros: 10_000_000, impressions: 100, clicks: 10 } });

    const fetchSpend = async (user = a, org = orgA) => {
      const res = await user.agent.get('/api/v1/analytics/overview?preset=last_7_days').set(ORGANIZATION_HEADER, org);
      return res.body.data.currencies[0]?.current.totals.spendMicros ?? null;
    };

    expect(await fetchSpend()).toBe(10_000_000);
    const keysA = await redis.keys(`analytics:v1:${orgA}:*`);
    expect(keysA.length).toBeGreaterThan(0);

    // A change in the database is not visible while the cached entry is valid…
    await PerformanceMetricModel.updateOne({ organizationId: account.organizationId, entityExternalId: '1' }, { $set: { 'metrics.spendMicros': 99_000_000 } });
    expect(await fetchSpend()).toBe(10_000_000);

    // …and is after invalidation (which a completed sync performs).
    await ctx.analyticsCache.invalidate(orgA);
    expect(await redis.get(`analytics:ver:${orgA}`)).toBe('1');
    expect(await fetchSpend()).toBe(99_000_000);

    // Organization B uses its own keys and never receives A's cached analytics.
    expect(await fetchSpend(b, orgB)).toBeNull();
    const keysB = await redis.keys(`analytics:v1:${orgB}:*`);
    expect(keysB.length).toBeGreaterThan(0);
    expect(keysB.some((k) => keysA.includes(k))).toBe(false);
    expect(keysB.every((k) => k.startsWith(`analytics:v1:${orgB}:`))).toBe(true);
  });

  it('caches by filters: different date ranges produce different entries', async () => {
    const user = await registerUser(app);
    const org = (await createOrganization(user, 'Cache Filters')).id;
    await user.agent.get('/api/v1/analytics/overview?preset=last_7_days').set(ORGANIZATION_HEADER, org);
    await user.agent.get('/api/v1/analytics/overview?preset=last_30_days').set(ORGANIZATION_HEADER, org);
    await user.agent.get('/api/v1/analytics/overview?preset=last_7_days').set(ORGANIZATION_HEADER, org);
    expect((await redis.keys(`analytics:v1:${org}:*:overview:*`)).length).toBe(2);
  });
});
