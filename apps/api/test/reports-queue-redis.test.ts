import { randomUUID } from 'node:crypto';
import type { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ORGANIZATION_HEADER } from '@mp/shared';
import { createLogger } from '../src/lib/logger';
import { WORKER_HEARTBEAT_KEY } from '../src/lib/redis';
import { SyncEngine } from '../src/modules/integrations/sync/sync-engine';
import { startIntegrationWorkers } from '../src/modules/integrations/sync/sync-processors';
import { ReportRunModel } from '../src/modules/reports/models';
import { ReportsService } from '../src/modules/reports/reports.service';
import { INTEGRATION_QUEUES, IntegrationQueues } from '../src/queues/integration-queues';
import type { QueueRegistry } from '../src/queues';
import { buildApp, buildContext, createOrganization, registerUser, testConfig, useTestDatabase } from './helpers';

/** Scheduled reports through BullMQ on a REAL Redis (TEST_REDIS_URL). */
const redisUrl = inject('redisUrl');
const logger = createLogger({ level: 'silent' });

describe.skipIf(!redisUrl)('report runs on real Redis', () => {
  useTestDatabase();
  let connection: Redis;
  let queues: IntegrationQueues;
  let workers: Worker[];
  let ctx: ReturnType<typeof buildContext>;

  beforeAll(async () => {
    connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
    queues = new IntegrationQueues(connection, { prefix: `test-${randomUUID()}` });
    ctx = buildContext(testConfig(), { queues: { email: undefined, integrations: queues, close: async () => undefined } as unknown as QueueRegistry, redis: connection });
    const service = new ReportsService(ctx);
    const engine = new SyncEngine({ providers: ctx.integrations.providers, tokens: ctx.integrations.tokens, logger, queues });
    workers = startIntegrationWorkers({ connection, engine, reports: { process: (d) => service.process(d.organizationId, d.runId), tick: () => service.tick() }, queues, logger });
    await Promise.all(workers.map((w) => w.waitUntilReady()));
  });

  afterAll(async () => {
    await Promise.all(workers.map((w) => w.close()));
    for (const queue of Object.values(queues.queues)) await queue.obliterate({ force: true });
    await queues.close();
    await connection.quit();
  });

  it('generates a report run in the worker, registers the scheduler and reports the worker heartbeat', async () => {
    const app = buildApp(ctx);
    const owner = await registerUser(app, 'Queue Report Owner');
    const orgId = (await createOrganization(owner, 'Queue Report Org')).id;
    const api = (m: 'get' | 'post', p: string, b?: unknown) => owner.agent[m](`/api/v1${p}`).set(ORGANIZATION_HEADER, orgId).send(b as object);
    const s = await api('post', '/reports/schedules', { name: 'Daily', config: { title: 'Daily', sections: ['leads'], rangePreset: 'last_7_days', compare: false }, frequency: 'DAILY', hour: 7, timezone: 'UTC', recipientIds: [owner.user.id], formats: ['PDF'] });
    expect(s.status).toBe(201);
    const run = await api('post', `/reports/schedules/${s.body.data.schedule.id}/run`);
    expect(run.status).toBe(202);
    const until = Date.now() + 15_000;
    let doc;
    for (;;) {
      doc = await ReportRunModel.findOne({ _id: run.body.data.runId, organizationId: new Types.ObjectId(orgId) }).lean();
      if (doc && ['SUCCEEDED', 'PARTIAL', 'FAILED'].includes(doc.status)) break;
      if (Date.now() > until) throw new Error('report run did not finish');
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(doc!.status).toBe('SUCCEEDED');
    expect(doc!.deliveries[0]!.status).toBe('SKIPPED_NO_EMAIL'); // no SMTP in tests
    await queues.ensureReportSchedule();
    const schedulers = await queues.queues[INTEGRATION_QUEUES.SCHEDULER].getJobSchedulers();
    expect(schedulers.map((j) => j.key)).toContain('report-scheduler');

    const notReady = (await owner.agent.get('/api/v1/health/ready')).body.data.checks.worker;
    expect(notReady.status).toBe('down');
    await connection.set(WORKER_HEARTBEAT_KEY, new Date().toISOString(), 'EX', 90);
    const ready = (await owner.agent.get('/api/v1/health/ready')).body.data.checks.worker;
    expect(ready.status).toBe('up');
    await connection.del(WORKER_HEARTBEAT_KEY);
  });
});
