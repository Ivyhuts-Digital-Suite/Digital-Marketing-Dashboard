import { randomUUID } from 'node:crypto';
import type { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createAppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { createMailer } from '../src/lib/mailer';
import type { SyncEngine } from '../src/modules/integrations/sync/sync-engine';
import { startIntegrationWorkers } from '../src/modules/integrations/sync/sync-processors';
import { InsightConnectionModel, InsightRecordModel, InsightSyncRunModel } from '../src/modules/ivyhuts-insight/models';
import { InsightSyncService } from '../src/modules/ivyhuts-insight/sync.service';
import type { QueueRegistry } from '../src/queues';
import { INTEGRATION_QUEUES, IntegrationQueues } from '../src/queues/integration-queues';
import { INTEGRATION_TEST_ENV, testConfig, useTestDatabase } from './helpers';
import { FakeFetch, json } from './fakes/fake-fetch';
import { FakeInsight, INSIGHT_ORIGIN } from './fakes/fake-insight';

/**
 * Ivyhuts Insight synchronization through BullMQ on a REAL Redis (TEST_REDIS_URL): background processing, retry with
 * backoff, duplicate-job safety and the scheduler. The provider is synthetic; this is not live verification.
 */
const redisUrl = inject('redisUrl');
const logger = createLogger({ level: 'silent' });

describe.skipIf(!redisUrl)('Ivyhuts Insight synchronization on real Redis', () => {
  useTestDatabase();

  const fake = new FakeFetch();
  const insight = new FakeInsight().register(fake);
  const org = new Types.ObjectId();
  let connection: Redis;
  let queues: IntegrationQueues;
  let workers: Worker[];
  let sync: InsightSyncService;

  const waitFor = async (fn: () => Promise<boolean>) => {
    const until = Date.now() + 20_000;
    while (!(await fn())) {
      if (Date.now() > until) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  beforeAll(async () => {
    connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
    queues = new IntegrationQueues(connection, { prefix: `insight-test-${randomUUID().slice(0, 8)}`, jobOptions: { backoff: { type: 'fixed', delay: 200 } } });
    const config = testConfig(INTEGRATION_TEST_ENV);
    const ctx = createAppContext({ config, logger, redis: connection, queues: { integrations: queues } as unknown as QueueRegistry, mailer: createMailer(config, logger, undefined, null), serviceFetch: fake.fetch as typeof fetch });
    sync = new InsightSyncService(ctx);
    await ctx.services.update({ headers: {}, get: () => undefined, ip: '127.0.0.1' } as never, org, new Types.ObjectId(), 'insightApi', { values: { baseUrl: INSIGHT_ORIGIN }, secrets: { apiSecret: insight.secret } }).catch(() => undefined);
    await InsightConnectionModel.create({ organizationId: org, enabled: true });
    workers = startIntegrationWorkers({ connection, engine: {} as SyncEngine, queues, logger, insight: { process: (d, a) => sync.process(d.organizationId, d.runId, a), tick: () => sync.tick() } });
    await Promise.all(workers.map((w) => w.waitUntilReady()));
  });

  afterAll(async () => {
    await Promise.all(workers.map((w) => w.close()));
    await Promise.all(Object.values(queues.queues).map((q) => q.obliterate({ force: true })));
    await queues.close();
    connection.disconnect();
  });

  it('processes a run in a worker, retrying a temporary failure with backoff', async () => {
    let failures = 1;
    insight.intercept = (name) => (name === 'countries' && failures-- > 0 ? json({ success: false, error: { code: 'SERVICE_UNAVAILABLE' } }, 503) : undefined);
    const { run } = await sync.request(org, 'manual', { datasets: ['countries'] });
    await waitFor(async () => !(await InsightSyncRunModel.exists({ organizationId: org, active: true })));
    expect(await InsightSyncRunModel.findOne({ _id: run.id, organizationId: org }).lean()).toMatchObject({ status: 'COMPLETED', attempts: 2 });
    expect(await InsightRecordModel.countDocuments({ organizationId: org })).toBe(2);
    const jobs = await queues.queues[INTEGRATION_QUEUES.INSIGHT].getJobs();
    expect(jobs.every((j) => !JSON.stringify(j.data).includes(insight.secret))).toBe(true);
  });

  it('does not add a second job for the same run, and registers the schedule', async () => {
    const data = { organizationId: String(org), runId: String(new Types.ObjectId()), dispatch: 0 };
    await Promise.all(workers.map((w) => w.pause()));
    await queues.enqueueInsightSync(data, 60_000);
    await queues.enqueueInsightSync(data, 60_000);
    expect(await queues.queues[INTEGRATION_QUEUES.INSIGHT].getDelayedCount()).toBe(1);
    await queues.ensureInsightSchedule();
    expect((await queues.queues[INTEGRATION_QUEUES.SCHEDULER].getJobSchedulers()).map((s) => s.key)).toContain('insight-scheduler');
  });
});
