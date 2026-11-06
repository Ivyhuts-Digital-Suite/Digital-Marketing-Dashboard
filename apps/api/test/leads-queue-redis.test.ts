import { createHmac, randomUUID } from 'node:crypto';
import type { Worker } from 'bullmq';
import type { Express } from 'express';
import { Redis } from 'ioredis';
import { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { AppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { SecretValue } from '../src/lib/vault/secret';
import { IntegrationModel } from '../src/modules/integrations/models/integration.model';
import { SyncEngine, SyncRateLimitedError } from '../src/modules/integrations/sync/sync-engine';
import { startIntegrationWorkers } from '../src/modules/integrations/sync/sync-processors';
import { LeadPollingService } from '../src/modules/leads/events/lead-polling.service';
import { createLeadModule } from '../src/modules/leads/lead.routes';
import { LeadIngestionEventModel } from '../src/modules/leads/models/lead-ingestion-event.model';
import { LeadSourceModel } from '../src/modules/leads/models/lead-source.model';
import { LeadModel } from '../src/modules/leads/models/lead.model';
import { INTEGRATION_QUEUES, IntegrationQueues } from '../src/queues/integration-queues';
import type { QueueRegistry } from '../src/queues';
import { FakeFetch, json } from './fakes/fake-fetch';
import { installMetaLeadsFake, type MetaLeadsFakeState } from './fakes/lead-fakes';
import { buildApp, buildIntegrationContext, useTestDatabase } from './helpers';

/**
 * Lead ingestion through BullMQ on a REAL Redis (TEST_REDIS_URL): webhook → queue → worker,
 * job de-duplication, rate-limit handling, scheduled polling and crash recovery. Provider
 * APIs are fakes; this is not live provider verification.
 */
const redisUrl = inject('redisUrl');
const logger = createLogger({ level: 'silent' });
const META_SECRET = 'test-meta-app-secret';

describe.skipIf(!redisUrl)('lead ingestion queues on real Redis', () => {
  useTestDatabase();

  let connection: Redis;
  let queues: IntegrationQueues;
  let workers: Worker[];
  let fake: FakeFetch;
  let metaLeads: MetaLeadsFakeState;
  let ctx: AppContext;
  let app: Express;
  let organizationId: Types.ObjectId;
  let sourceId: Types.ObjectId;
  let module: ReturnType<typeof createLeadModule>;

  const waitFor = async <T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 10_000): Promise<T> => {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const value = await fn();
      if (value) return value;
      if (Date.now() > until) throw new Error('waitFor timed out');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  const webhook = (leadgenId: string) => {
    const raw = JSON.stringify({ object: 'page', entry: [{ id: '5550001', changes: [{ field: 'leadgen', value: { leadgen_id: leadgenId, page_id: '5550001', form_id: '7770001' } }] }] });
    return request(app)
      .post('/api/v1/webhooks/meta/leadgen')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', `sha256=${createHmac('sha256', META_SECRET).update(raw).digest('hex')}`)
      .send(raw);
  };

  beforeAll(async () => {
    connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
    fake = new FakeFetch();
    metaLeads = installMetaLeadsFake(fake);
    queues = new IntegrationQueues(connection, { prefix: `test-${randomUUID()}`, jobOptions: { attempts: 3, backoff: { type: 'fixed', delay: 50 } } });
    const registry = { email: undefined, integrations: queues, close: async () => undefined } as unknown as QueueRegistry;
    ctx = buildIntegrationContext(fake.fetch, { queues: registry });
    app = buildApp(ctx);
    module = createLeadModule(ctx);

    organizationId = new Types.ObjectId();
    const integration = await IntegrationModel.create({ organizationId, provider: 'META_ADS', status: 'ACTIVE', displayName: 'Meta' });
    await ctx.integrations.credentials.save({ organizationId }, integration._id, 'META_ADS', {
      accessToken: new SecretValue('EAAG-user-token'),
      refreshToken: null,
      accessTokenExpiresAt: new Date(Date.now() + 86_400_000),
      refreshTokenExpiresAt: null,
      scopes: [],
    });
    const source = await LeadSourceModel.create({
      organizationId,
      type: 'META_LEAD_AD',
      name: 'Meta',
      publicKey: randomUUID().replace(/-/g, ''),
      meta: { integrationId: integration._id, pages: [{ pageId: '5550001', name: 'Page', subscribed: true, subscribedAt: new Date() }] },
    });
    sourceId = source._id;

    const engine = new SyncEngine({ providers: ctx.integrations.providers, tokens: ctx.integrations.tokens, logger, queues });
    workers = startIntegrationWorkers({
      connection,
      engine,
      leads: {
        processEvent: (data, attempt) => module.events.process(data.organizationId, data.eventId, attempt),
        pollSource: (data) => module.polling.poll(data.organizationId, data.sourceId),
        enqueuePolls: () => LeadPollingService.enqueueAll(queues, logger),
        maintenance: async () => ({ recovered: await module.events.recover(), purged: await module.events.purgeRawPayloads(90) }),
      },
      queues,
      logger,
    });
    await Promise.all(workers.map((w) => w.waitUntilReady()));
  });

  afterAll(async () => {
    await Promise.all(workers.map((w) => w.close()));
    for (const queue of Object.values(queues.queues)) await queue.obliterate({ force: true });
    await queues.close();
    await connection.quit();
  });

  it('webhook deliveries are acknowledged at once and processed by the worker, once', async () => {
    metaLeads.leads['8880001'] = { id: '8880001', created_time: '2026-11-05T10:00:00+0000', form_id: '7770001', field_data: [{ name: 'email', values: ['queued@example.test'] }] };
    expect((await webhook('8880001')).status).toBe(200);
    expect((await webhook('8880001')).status).toBe(200);
    const lead = await waitFor(() => LeadModel.findOne({ organizationId, 'source.providerLeadId': '8880001' }).lean());
    expect(lead.contact.emailNormalized).toBe('queued@example.test');
    await waitFor(async () => (await LeadIngestionEventModel.findOne({ organizationId, dedupeKey: 'META_ADS:8880001' }).lean())?.status === 'SUCCEEDED');
    expect(await LeadIngestionEventModel.countDocuments({ organizationId, dedupeKey: 'META_ADS:8880001' })).toBe(1);
    const event = await LeadIngestionEventModel.findOne({ organizationId, dedupeKey: 'META_ADS:8880001' }).lean();
    // Job IDs derive from the event; re-dispatching while it exists adds nothing.
    const job = await queues.queues[INTEGRATION_QUEUES.LEADS].getJob(`lead-event__${event!._id}`);
    expect(job?.data).toEqual({ organizationId: String(organizationId), eventId: String(event!._id) });
    expect(JSON.stringify(job?.data)).not.toContain('queued@example.test');
  });

  it('a provider rate limit hands the event back for a later attempt instead of failing it', async () => {
    fake.on(
      (r) => r.url.hostname === 'graph.facebook.com' && (r.url.searchParams.get('fields') ?? '').includes('field_data'),
      () => json({ error: { message: 'User request limit reached', code: 17, type: 'OAuthException' } }, 400),
      1,
    );
    metaLeads.leads['8880002'] = { id: '8880002', created_time: '2026-11-05T10:00:00+0000', form_id: '7770001', field_data: [{ name: 'email', values: ['limited@example.test'] }] };
    const { event } = await module.events.record({ organizationId }, { sourceId, sourceType: 'META_LEAD_AD', provider: 'META_ADS', dedupeKey: 'META_ADS:8880002', channel: 'webhook', payload: { kind: 'meta_webhook', change: { leadgenId: '8880002', pageId: '5550001', formId: '7770001', adId: null, adSetId: null, createdTime: null } }, summary: {} });
    await expect(module.events.process(String(organizationId), String(event._id), { isFinal: false })).rejects.toBeInstanceOf(SyncRateLimitedError);
    expect((await LeadIngestionEventModel.findOne({ organizationId, _id: event._id }).lean())!.status).toBe('RECEIVED');
    const result = await module.events.process(String(organizationId), String(event._id));
    expect(result.outcome).toBe('created');
  });

  it('the scheduler queues polls and maintenance recovers stuck events through the worker', async () => {
    await queues.ensureSchedule(360, 360, 60);
    const schedulers = await queues.queues[INTEGRATION_QUEUES.SCHEDULER].getJobSchedulers();
    expect(schedulers.map((s) => s.key).sort()).toEqual(['lead-maintenance', 'scheduled-integration-sync', 'scheduled-lead-polling', 'scheduled-performance-sync']);

    metaLeads.leads['8880003'] = { id: '8880003', created_time: new Date().toISOString(), form_id: '7770001', field_data: [{ name: 'email', values: ['polled.queue@example.test'] }] };
    const { queued } = await LeadPollingService.enqueueAll(queues, logger);
    expect(queued).toBeGreaterThanOrEqual(1);
    await waitFor(() => LeadModel.findOne({ organizationId, 'source.providerLeadId': '8880003' }).lean());

    // A worker crashed mid-processing: the lease expired, no job remains.
    metaLeads.leads['8880004'] = { id: '8880004', created_time: '2026-11-05T10:00:00+0000', form_id: '7770001', field_data: [{ name: 'email', values: ['crashed@example.test'] }] };
    const { event } = await module.events.record({ organizationId }, { sourceId, sourceType: 'META_LEAD_AD', provider: 'META_ADS', dedupeKey: 'META_ADS:8880004', channel: 'webhook', payload: { kind: 'meta_webhook', change: { leadgenId: '8880004', pageId: '5550001', formId: null, adId: null, adSetId: null, createdTime: null } }, summary: {} });
    await LeadIngestionEventModel.updateOne({ organizationId, _id: event._id }, { $set: { status: 'PROCESSING', lockedUntil: new Date(Date.now() - 1_000), attempts: 1 } });
    const maintenance = (await module.events.recover()) as number;
    expect(maintenance).toBeGreaterThanOrEqual(1);
    await waitFor(() => LeadModel.findOne({ organizationId, 'source.providerLeadId': '8880004' }).lean());
  });
});
