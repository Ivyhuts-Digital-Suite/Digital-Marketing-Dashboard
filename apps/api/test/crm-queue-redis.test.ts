import { randomUUID } from 'node:crypto';
import type { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createLogger } from '../src/lib/logger';
import { CrmNotificationModel, CrmSettingsModel } from '../src/modules/crm/models/activity.model';
import { ContactModel } from '../src/modules/crm/models/contact.model';
import { TaskModel } from '../src/modules/crm/models/work.models';
import { CrmRetentionService } from '../src/modules/crm/retention.service';
import { WorkService } from '../src/modules/crm/work.service';
import { SyncEngine } from '../src/modules/integrations/sync/sync-engine';
import { startIntegrationWorkers } from '../src/modules/integrations/sync/sync-processors';
import { INTEGRATION_QUEUES, IntegrationQueues } from '../src/queues/integration-queues';
import { buildContext, useTestDatabase } from './helpers';

/**
 * CRM scheduled jobs through BullMQ on a REAL Redis (TEST_REDIS_URL): the repeatable
 * `crm-reminders` / `crm-retention` schedulers, worker processing, and exactly-once reminder
 * delivery when jobs overlap.
 */
const redisUrl = inject('redisUrl');
const logger = createLogger({ level: 'silent' });

describe.skipIf(!redisUrl)('CRM jobs on real Redis', () => {
  useTestDatabase();

  let connection: Redis;
  let queues: IntegrationQueues;
  let workers: Worker[];
  const organizationId = new Types.ObjectId();
  const userId = new Types.ObjectId();

  const waitFor = async <T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 10_000): Promise<T> => {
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
    const ctx = buildContext();
    const engine = new SyncEngine({ providers: ctx.integrations.providers, tokens: ctx.integrations.tokens, logger, queues });
    workers = startIntegrationWorkers({
      connection,
      engine,
      crm: {
        deliverReminders: () => WorkService.deliverDueReminders(new Date(), 500, logger),
        applyRetention: () => new CrmRetentionService(ctx).runAll(),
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

  it('registers the repeatable CRM schedulers and delivers due reminders through the worker', async () => {
    const task = await TaskModel.create({ organizationId, title: 'Queued reminder', assignedTo: userId, createdBy: userId, reminderAt: new Date(Date.now() - 1_000) });
    await queues.ensureCrmSchedule();
    const schedulers = await queues.queues[INTEGRATION_QUEUES.SCHEDULER].getJobSchedulers();
    expect(schedulers.map((s) => s.key)).toEqual(expect.arrayContaining(['crm-reminders', 'crm-retention']));
    const notification = await waitFor(() => CrmNotificationModel.findOne({ organizationId, taskId: task._id }).lean());
    expect(notification).toMatchObject({ userId, type: 'TASK_REMINDER', title: 'Queued reminder', readAt: null });
    expect((await TaskModel.findOne({ _id: task._id, organizationId }).lean())!.reminderSentAt).toBeTruthy();
  });

  it('delivers each reminder exactly once when reminder jobs overlap', async () => {
    const tasks = await TaskModel.create(Array.from({ length: 5 }, (_, i) => ({ organizationId, title: `Overlap ${i}`, assignedTo: userId, createdBy: userId, reminderAt: new Date(Date.now() - 1_000) })));
    const scheduler = queues.queues[INTEGRATION_QUEUES.SCHEDULER];
    await Promise.all(Array.from({ length: 4 }, (_, i) => scheduler.add('crm-reminders', {}, { jobId: `overlap-${i}` })));
    await waitFor(async () => (await CrmNotificationModel.countDocuments({ organizationId, taskId: { $in: tasks.map((t) => t._id) } })) === 5);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await CrmNotificationModel.countDocuments({ organizationId, taskId: { $in: tasks.map((t) => t._id) } })).toBe(5);
    // Rescheduling a reminder makes it deliverable again (new dedupe key), still once.
    await TaskModel.updateOne({ _id: tasks[0]!._id, organizationId }, { $set: { reminderAt: new Date(Date.now() - 500), reminderSentAt: null } });
    await scheduler.add('crm-reminders', {}, { jobId: 'after-reschedule' });
    await waitFor(async () => (await CrmNotificationModel.countDocuments({ organizationId, taskId: tasks[0]!._id })) === 2);
  });

  it('runs the retention job for organizations with a policy', async () => {
    const contact = await ContactModel.create({ organizationId, displayName: 'Idle', searchName: 'idle', lastActivityAt: new Date(Date.now() - 400 * 86_400_000) });
    await CrmSettingsModel.create({ organizationId, retention: { inactiveMonths: 6, anonymizeAfterMonths: null } });
    await queues.queues[INTEGRATION_QUEUES.SCHEDULER].add('crm-retention', {}, { jobId: 'retention-now' });
    await waitFor(async () => (await ContactModel.findOne({ _id: contact._id, organizationId }).lean())?.status === 'ARCHIVED');
  });
});
