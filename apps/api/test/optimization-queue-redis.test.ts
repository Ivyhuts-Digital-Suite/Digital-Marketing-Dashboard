import { randomUUID } from 'node:crypto';
import type { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ORGANIZATION_HEADER } from '@mp/shared';
import { createLogger } from '../src/lib/logger';
import { SecretValue } from '../src/lib/vault/secret';
import { IntegrationModel } from '../src/modules/integrations/models/integration.model';
import { SyncEngine } from '../src/modules/integrations/sync/sync-engine';
import { startIntegrationWorkers } from '../src/modules/integrations/sync/sync-processors';
import { OptimizationActionService } from '../src/modules/optimization/actions.service';
import { OptimizationActionModel } from '../src/modules/optimization/models';
import { INTEGRATION_QUEUES, IntegrationQueues } from '../src/queues/integration-queues';
import type { QueueRegistry } from '../src/queues';
import { installAdsWriteFake } from './fakes/ads-write-fake';
import { FakeFetch } from './fakes/fake-fetch';
import { seedAccount, seedCampaign } from './fakes/seed-performance';
import { buildApp, buildIntegrationContext, createOrganization, registerUser, useTestDatabase } from './helpers';

/**
 * Approved optimization actions through BullMQ on a REAL Redis (TEST_REDIS_URL): the API
 * enqueues on approval, the worker executes against a simulated Google Ads backend. Mocked
 * provider — not live verification.
 */
const redisUrl = inject('redisUrl');
const logger = createLogger({ level: 'silent' });

describe.skipIf(!redisUrl)('optimization actions on real Redis', () => {
  useTestDatabase();
  let connection: Redis;
  let queues: IntegrationQueues;
  let workers: Worker[];
  const fake = new FakeFetch();
  const ads = installAdsWriteFake(fake);

  const waitFor = async <T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 15_000): Promise<T> => {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const value = await fn();
      if (value) return value;
      if (Date.now() > until) throw new Error('waitFor timed out');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  let ctx: ReturnType<typeof buildIntegrationContext>;
  beforeAll(async () => {
    connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
    queues = new IntegrationQueues(connection, { prefix: `test-${randomUUID()}` });
    ctx = buildIntegrationContext(fake.fetch, { queues: { email: undefined, integrations: queues, close: async () => undefined } as unknown as QueueRegistry });
    const service = new OptimizationActionService(ctx);
    const engine = new SyncEngine({ providers: ctx.integrations.providers, tokens: ctx.integrations.tokens, logger, queues });
    workers = startIntegrationWorkers({ connection, engine, optimization: { execute: (d) => service.execute(d.organizationId, d.actionId), maintenance: () => service.recover() }, queues, logger });
    await Promise.all(workers.map((w) => w.waitUntilReady()));
  });

  afterAll(async () => {
    await Promise.all(workers.map((w) => w.close()));
    for (const queue of Object.values(queues.queues)) await queue.obliterate({ force: true });
    await queues.close();
    await connection.quit();
  });

  it('executes an approved action exactly once in the worker', async () => {
    const app = buildApp(ctx);
    const owner = await registerUser(app, 'Queue Owner');
    const orgId = (await createOrganization(owner, 'Queue Opt Org')).id;
    const g = await seedAccount(orgId, 'GOOGLE_ADS', 'USD');
    await IntegrationModel.updateOne({ _id: g.integration._id, organizationId: new Types.ObjectId(orgId) }, { $set: { scopes: ['https://www.googleapis.com/auth/adwords'] } });
    await ctx.integrations.credentials.save({ organizationId: new Types.ObjectId(orgId) }, g.integration._id, 'GOOGLE_ADS', { accessToken: new SecretValue('tok'), refreshToken: null, accessTokenExpiresAt: new Date(Date.now() + 86_400_000), refreshTokenExpiresAt: null, scopes: [] });
    const campaign = await seedCampaign(g.account, '777', { name: 'Queued', status: 'ACTIVE' });
    ads.google.set('777', { status: 'ENABLED', budget: null });
    const api = (method: 'get' | 'post' | 'put', path: string, body?: unknown) => owner.agent[method](`/api/v1${path}`).set(ORGANIZATION_HEADER, orgId).send(body as object);
    const s = (await api('get', '/optimization/settings')).body.data.settings;
    const { actionsToday: _a, providers: _p, updatedAt: _u, ...rest } = s;
    expect((await api('put', '/optimization/settings', { ...rest, executionEnabled: true })).status).toBe(200);
    const p = await api('post', '/optimization/actions', { campaignId: String(campaign._id), type: 'PAUSE_CAMPAIGN' });
    expect(p.status).toBe(201);
    const ap = await api('post', `/optimization/actions/${p.body.data.action.id}/approve`, { version: p.body.data.action.version, acknowledge: true });
    expect(ap.status).toBe(200);
    // A duplicate dispatch with the same job id is a no-op.
    await queues.enqueueOptimizationAction({ organizationId: orgId, actionId: p.body.data.action.id, dispatch: 0 });
    const done = await waitFor(async () => {
      const a = await OptimizationActionModel.findOne({ _id: p.body.data.action.id, organizationId: new Types.ObjectId(orgId) }).lean();
      return a?.status === 'SUCCEEDED' ? a : null;
    });
    expect(done.execution.attempts).toBe(1);
    expect(ads.writes).toHaveLength(1);
    expect(ads.google.get('777')!.status).toBe('PAUSED');
  });

  it('registers the optimization maintenance scheduler', async () => {
    await queues.ensureOptimizationSchedule();
    const schedulers = await queues.queues[INTEGRATION_QUEUES.SCHEDULER].getJobSchedulers();
    expect(schedulers.map((j) => j.key)).toContain('optimization-maintenance');
  });
});
