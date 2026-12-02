import { randomUUID } from 'node:crypto';
import type { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { DriveConnectionModel, DriveUploadModel, type DriveUpload } from '../src/modules/drive/models';
import { createDriveServices } from '../src/modules/drive/drive.routes';
import { SyncEngine } from '../src/modules/integrations/sync/sync-engine';
import { startIntegrationWorkers } from '../src/modules/integrations/sync/sync-processors';
import { createLogger } from '../src/lib/logger';
import { INTEGRATION_QUEUES, IntegrationQueues } from '../src/queues/integration-queues';
import type { QueueRegistry } from '../src/queues';
import { SecretValue } from '../src/lib/vault/secret';
import { VideoProjectModel } from '../src/modules/video/models';
import { useTestDatabase } from './helpers';
import { driveContext } from './fakes/drive-setup';
import { DRIVE_SCOPE, FakeDrive } from './fakes/fake-drive';

/**
 * Google Drive uploads through BullMQ on a REAL Redis (TEST_REDIS_URL): dispatch, worker processing, duplicate-job
 * safety and the sweep scheduler. Google Drive is a synthetic fake — this is not live provider verification.
 */
const redisUrl = inject('redisUrl');
const logger = createLogger({ level: 'silent' });

describe.skipIf(!redisUrl)('Google Drive uploads on real Redis', () => {
  useTestDatabase();

  const drive = new FakeDrive();
  const organizationId = new Types.ObjectId();
  let connection: Redis;
  let queues: IntegrationQueues;
  let workers: Worker[];
  let services: ReturnType<typeof createDriveServices>;
  let ctx: ReturnType<typeof driveContext>;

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
    ctx = driveContext(drive, {}, { queues: { integrations: queues } as unknown as QueueRegistry });
    services = createDriveServices(ctx);
    const engine = new SyncEngine({ providers: ctx.integrations.providers, tokens: ctx.integrations.tokens, logger, queues });
    workers = startIntegrationWorkers({
      connection,
      engine,
      drive: { process: (data, attempt) => services.uploads.process(data.organizationId, data.uploadId, attempt, data.dispatch), sweep: () => services.uploads.sweep() },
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

  it('uploads a queued file once, and the sweep re-queues one whose job was lost', async () => {
    const root = drive.addFolder('queue', 'Pulse Grow');
    const created = await DriveConnectionModel.create({ organizationId, status: 'ACTIVE', account: { id: 'queue' }, scopes: [DRIVE_SCOPE], rootFolder: { id: root, name: 'Pulse Grow' }, connectedBy: new Types.ObjectId(), connectedAt: new Date() });
    await ctx.integrations.credentials.save({ organizationId }, created._id, 'GOOGLE_DRIVE', { accessToken: new SecretValue('expired'), refreshToken: new SecretValue('synthetic-refresh-queue'), accessTokenExpiresAt: new Date(0), refreshTokenExpiresAt: null, scopes: [DRIVE_SCOPE] });
    const _id = new Types.ObjectId();
    const storageKey = `${organizationId}/videos/${_id}.mp4`;
    await ctx.media.storage.put(storageKey, Buffer.from('synthetic video'), 'video/mp4');
    await VideoProjectModel.collection.insertOne({ _id, organizationId, title: 'SYNTHETIC queued video', status: 'APPROVED', objectiveLink: null, ugc: null, script: null, plan: null, assets: [], publicationPrep: null, publications: [], renders: [{ status: 'SUCCEEDED', startedAt: new Date(), finishedAt: new Date(), storageKey }], createdAt: new Date(), updatedAt: new Date() });

    await services.uploads.planAndQueue(created.toObject(), { videoProjectId: String(_id) }, { trigger: 'manual', requestedBy: null });
    const uploaded = await waitFor(() => DriveUploadModel.findOne({ organizationId, status: 'UPLOADED' }).lean<DriveUpload>());
    // The same dispatch again is the same job.
    await queues.enqueueDriveUpload({ organizationId: String(organizationId), uploadId: String(uploaded._id), dispatch: uploaded.dispatch });
    expect(drive.documents()).toHaveLength(1);

    await queues.ensureDriveSchedule();
    expect((await queues.queues[INTEGRATION_QUEUES.SCHEDULER].getJobSchedulers()).map((s) => s.key)).toContain('drive-sweep');
    await DriveUploadModel.collection.updateOne({ _id: uploaded._id }, { $set: { status: 'PENDING', dispatch: 7, updatedAt: new Date(Date.now() - 600_000) } });
    await queues.queues[INTEGRATION_QUEUES.SCHEDULER].add('drive-sweep', {}, { jobId: 'sweep-now' });
    await waitFor(() => DriveUploadModel.findOne({ organizationId, status: 'UPLOADED', dispatch: 8 }).lean());
    expect(drive.documents()).toHaveLength(1);
  });
});
