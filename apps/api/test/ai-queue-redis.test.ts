import { randomUUID } from 'node:crypto';
import type { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { AppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { AiExecutionModel, AiTaskModel } from '../src/modules/ai/models/runtime.models';
import { ResearchReportModel } from '../src/modules/ai/models/documents.models';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import { AiOrchestrator } from '../src/modules/ai/runtime/orchestrator';
import { systemActor } from '../src/modules/ai/runtime/tenant';
import { OrganizationModel } from '../src/modules/organizations/organization.model';
import { SyncEngine } from '../src/modules/integrations/sync/sync-engine';
import { startIntegrationWorkers } from '../src/modules/integrations/sync/sync-processors';
import { INTEGRATION_QUEUES, IntegrationQueues } from '../src/queues/integration-queues';
import type { QueueRegistry } from '../src/queues';
import { buildContext, testConfig, useTestDatabase } from './helpers';

/**
 * AI tasks through BullMQ on a REAL Redis (TEST_REDIS_URL): API-side dispatch, worker
 * processing, duplicate-job safety and the maintenance / refresh schedulers. The AI provider
 * is the deterministic test adapter — this is not live provider verification.
 */
const redisUrl = inject('redisUrl');
const logger = createLogger({ level: 'silent' });

describe.skipIf(!redisUrl)('AI tasks on real Redis', () => {
  useTestDatabase();

  let connection: Redis;
  let queues: IntegrationQueues;
  let workers: Worker[];
  let ctx: AppContext;
  let orchestrator: AiOrchestrator;
  let organizationId: Types.ObjectId;

  const waitFor = async <T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 15_000): Promise<T> => {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const value = await fn();
      if (value) return value;
      if (Date.now() > until) throw new Error('waitFor timed out');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  beforeAll(async () => {
    connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
    queues = new IntegrationQueues(connection, { prefix: `test-${randomUUID()}` });
    const config = testConfig({ AI_TEST_PROVIDER_ENABLED: 'true' });
    ctx = buildContext(config, { queues: { email: undefined, integrations: queues, close: async () => undefined } as unknown as QueueRegistry });
    ctx.ai = { providers: new AiProviderRegistry(config.ai, { test: new TestAiProvider() }), search: null };
    orchestrator = new AiOrchestrator(ctx);
    const engine = new SyncEngine({ providers: ctx.integrations.providers, tokens: ctx.integrations.tokens, logger, queues });
    workers = startIntegrationWorkers({
      connection,
      engine,
      ai: { processTask: (data) => orchestrator.process(data.organizationId, data.taskId), maintenance: async () => ({ ...(await orchestrator.recover()), ...(await orchestrator.aggregateUsage()) }), scheduledRefresh: () => orchestrator.scheduledRefresh(), autopilot: async () => ({}) },
      queues,
      logger,
    });
    await Promise.all(workers.map((w) => w.waitUntilReady()));
    const org = await OrganizationModel.create({ name: 'Queue AI Org', slug: `queue-ai-${randomUUID().slice(0, 8)}`, createdBy: new Types.ObjectId() });
    organizationId = org._id;
  });

  afterAll(async () => {
    await Promise.all(workers.map((w) => w.close()));
    for (const queue of Object.values(queues.queues)) await queue.obliterate({ force: true });
    await queues.close();
    await connection.quit();
  });

  it('dispatches tasks to the worker, which runs each exactly once', async () => {
    const actor = await systemActor(organizationId);
    const task = await orchestrator.submit(null, actor, 'BRAIN_REFRESH', {});
    const done = await waitFor(async () => {
      const t = await AiTaskModel.findOne({ _id: task._id, organizationId }).lean();
      return t && ['SUCCEEDED', 'FAILED'].includes(t.status) ? t : null;
    });
    expect(done.status).toBe('SUCCEEDED');

    // A duplicate job for the same task (e.g. re-dispatch race) does not run it again.
    const [research] = await AiTaskModel.create([{ organizationId, kind: 'RESEARCH', agentId: 'research', input: { type: 'INDUSTRY', topic: 'queued research' }, requestedBy: null, idempotencyKey: `q-${Date.now()}` }]);
    await Promise.all([1, 2, 3].map((dispatch) => queues.enqueueAiTask({ organizationId: String(organizationId), taskId: String(research!._id), dispatch })));
    await waitFor(async () => (await AiTaskModel.findOne({ _id: research!._id, organizationId }).lean())?.status === 'SUCCEEDED');
    await new Promise((r) => setTimeout(r, 500));
    expect(await AiExecutionModel.countDocuments({ organizationId, taskId: research!._id })).toBe(1);
    expect(await ResearchReportModel.countDocuments({ organizationId, topic: 'queued research' })).toBe(1);
  });

  it('registers the AI schedulers and recovers stalled tasks through the maintenance job', async () => {
    await queues.ensureAiSchedule();
    const keys = (await queues.queues[INTEGRATION_QUEUES.SCHEDULER].getJobSchedulers()).map((s) => s.key);
    expect(keys).toEqual(expect.arrayContaining(['ai-maintenance', 'ai-scheduled-refresh']));
    const [stalled] = await AiTaskModel.create([{ organizationId, kind: 'RESEARCH', agentId: 'research', input: { type: 'INDUSTRY', topic: 'stalled research' }, requestedBy: null, idempotencyKey: `s-${Date.now()}`, status: 'RUNNING', attempts: 1, lease: { owner: 'gone', expiresAt: new Date(Date.now() - 60_000) } }]);
    await queues.queues[INTEGRATION_QUEUES.SCHEDULER].add('ai-maintenance', {}, { jobId: `ai-maint-${Date.now()}` });
    await waitFor(async () => (await AiTaskModel.findOne({ _id: stalled!._id, organizationId }).lean())?.status === 'SUCCEEDED');
  });
});
