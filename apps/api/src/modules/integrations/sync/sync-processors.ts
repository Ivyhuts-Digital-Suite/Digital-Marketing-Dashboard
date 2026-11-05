import { DelayedError, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../../lib/logger';
import { INTEGRATION_QUEUES, type IntegrationQueues, type SyncJobData } from '../../../queues/integration-queues';
import { type SyncEngine, SyncPermanentError, SyncRateLimitedError } from './sync-engine';
import { enqueueScheduledSyncs } from './scheduler';

/**
 * BullMQ processor for one sync job. Maps engine errors onto queue semantics:
 * - rate limited → move the job to delayed (Retry-After / usage-header based) without
 *   consuming an attempt, so throttling never exhausts retries;
 * - permanent    → UnrecoverableError: fail now, no further attempts;
 * - anything else → rethrow: BullMQ retries with exponential backoff.
 */
export function createSyncProcessor(engine: SyncEngine) {
  return async (job: Job<SyncJobData>, token?: string) => {
    const attempts = job.opts.attempts ?? 1;
    try {
      return await engine.run(job.data, { isFinal: job.attemptsMade + 1 >= attempts });
    } catch (error) {
      if (error instanceof SyncRateLimitedError) {
        await job.moveToDelayed(Date.now() + error.retryAfterMs, token);
        throw new DelayedError(error.message);
      }
      if (error instanceof SyncPermanentError) throw new UnrecoverableError(error.message);
      throw error;
    }
  };
}

/** Per-queue concurrency: Meta throttles per ad account and per app, so it runs narrower. */
const CONCURRENCY: Record<string, number> = {
  [INTEGRATION_QUEUES.GOOGLE_ACCOUNTS]: 2,
  [INTEGRATION_QUEUES.GOOGLE_CAMPAIGNS]: 4,
  [INTEGRATION_QUEUES.META_ACCOUNTS]: 2,
  [INTEGRATION_QUEUES.META_CAMPAIGNS]: 3,
  [INTEGRATION_QUEUES.META_AD_SETS]: 3,
  [INTEGRATION_QUEUES.META_ADS]: 3,
};

/** Starts one worker per integration queue plus the scheduler worker. */
export function startIntegrationWorkers(options: {
  connection: Redis;
  engine: SyncEngine;
  queues: IntegrationQueues;
  logger: Logger;
}): Worker[] {
  const { connection, engine, queues, logger } = options;
  const processor = createSyncProcessor(engine);
  const prefix = queues.prefix ? { prefix: queues.prefix } : {};

  const workers = Object.entries(CONCURRENCY).map(([name, concurrency]) => {
    const worker = new Worker<SyncJobData>(name, processor, {
      connection: connection.duplicate({ maxRetriesPerRequest: null }),
      concurrency,
      lockDuration: 5 * 60_000,
      ...prefix,
    });
    worker.on('completed', (job, result) =>
      logger.info({ queue: name, jobId: job.id, organizationId: job.data.organizationId, result }, 'Sync job completed'),
    );
    worker.on('failed', (job, error) =>
      logger.warn(
        { queue: name, jobId: job?.id, organizationId: job?.data.organizationId, attemptsMade: job?.attemptsMade, err: { message: error.message } },
        'Sync job failed',
      ),
    );
    return worker;
  });

  workers.push(
    new Worker(
      INTEGRATION_QUEUES.SCHEDULER,
      async () => enqueueScheduledSyncs(queues, logger),
      { connection: connection.duplicate({ maxRetriesPerRequest: null }), concurrency: 1, ...prefix },
    ),
  );
  return workers;
}
