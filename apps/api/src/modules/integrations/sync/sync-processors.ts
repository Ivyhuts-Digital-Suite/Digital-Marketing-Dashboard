import { DelayedError, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../../lib/logger';
import { INTEGRATION_QUEUES, type IntegrationQueues, type SyncJobData, type LeadEventJobData, type LeadPollJobData , type AiTaskJobData, type OptimizationActionJobData, type ReportRunJobData, type AdCollectionJobData, type DriveUploadJobData, type InsightSyncJobData } from '../../../queues/integration-queues';
import type { AlertService } from '../../performance/alerts/alert.service';
import { enqueuePerformanceSyncs } from '../../performance/sync/performance-scheduler';
import type { PerformanceJobData, PerformanceSyncService } from '../../performance/sync/performance-sync.service';
import { type SyncEngine, SyncPermanentError, SyncRateLimitedError } from './sync-engine';
import { enqueueScheduledSyncs } from './scheduler';

/**
 * Wraps a sync runner as a BullMQ processor and maps its errors onto queue semantics:
 * - rate limited → move the job to delayed (Retry-After / usage-header based) without
 *   consuming an attempt, so throttling never exhausts retries;
 * - permanent    → UnrecoverableError: fail now, no further attempts;
 * - anything else → rethrow: BullMQ retries with exponential backoff.
 */
export function createProcessor<D>(run: (data: D, attempt: { isFinal: boolean }) => Promise<unknown>) {
  return async (job: Job<D>, token?: string) => {
    const attempts = job.opts.attempts ?? 1;
    try {
      return await run(job.data, { isFinal: job.attemptsMade + 1 >= attempts });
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

/** Processor for metadata sync jobs (campaigns, ad groups, ads, account discovery). */
export function createSyncProcessor(engine: SyncEngine) {
  return createProcessor<SyncJobData>((data, attempt) => engine.run(data, attempt));
}

/** Per-queue concurrency: Meta throttles per ad account and per app, so it runs narrower. */
const METADATA_CONCURRENCY: Record<string, number> = {
  [INTEGRATION_QUEUES.GOOGLE_ACCOUNTS]: 2,
  [INTEGRATION_QUEUES.GOOGLE_CAMPAIGNS]: 4,
  [INTEGRATION_QUEUES.META_ACCOUNTS]: 2,
  [INTEGRATION_QUEUES.META_CAMPAIGNS]: 3,
  [INTEGRATION_QUEUES.META_AD_SETS]: 3,
  [INTEGRATION_QUEUES.META_ADS]: 3,
};

const PERFORMANCE_CONCURRENCY: Record<string, number> = {
  [INTEGRATION_QUEUES.GOOGLE_PERFORMANCE]: 3,
  [INTEGRATION_QUEUES.META_PERFORMANCE]: 2,
};

/** Lead ingestion handlers (module wiring lives in modules/leads). */
export interface LeadWorkerHandlers {
  processEvent: (data: LeadEventJobData, attempt: { isFinal: boolean }) => Promise<unknown>;
  pollSource: (data: LeadPollJobData) => Promise<unknown>;
  enqueuePolls: () => Promise<unknown>;
  maintenance: () => Promise<unknown>;
}

/** AI jobs (module wiring lives in modules/ai). */
export interface AiWorkerHandlers {
  processTask: (data: AiTaskJobData) => Promise<unknown>;
  maintenance: () => Promise<unknown>;
  scheduledRefresh: () => Promise<unknown>;
  autopilot: () => Promise<unknown>;
}

/** Optimization execution jobs (module wiring lives in modules/optimization). */
export interface OptimizationWorkerHandlers {
  execute: (data: OptimizationActionJobData) => Promise<unknown>;
  maintenance: () => Promise<unknown>;
}

/** Report jobs (module wiring lives in modules/reports). */
export interface ReportWorkerHandlers {
  process: (data: ReportRunJobData) => Promise<unknown>;
  tick: () => Promise<unknown>;
}

/** Competitor ad collection jobs (module wiring lives in modules/intelligence). */
export interface AdCollectionWorkerHandlers {
  process: (data: AdCollectionJobData) => Promise<unknown>;
  tick: () => Promise<unknown>;
}

/** Google Drive uploads (module wiring lives in modules/drive). */
export interface DriveWorkerHandlers {
  process: (data: DriveUploadJobData, attempt: { isFinal: boolean }) => Promise<unknown>;
  sweep: () => Promise<unknown>;
}

/** Ivyhuts Insight synchronization (module wiring lives in modules/ivyhuts-insight). */
export interface InsightWorkerHandlers {
  process: (data: InsightSyncJobData, attempt: { isFinal: boolean }) => Promise<unknown>;
  tick: () => Promise<unknown>;
}

/** CRM scheduled jobs (module wiring lives in modules/crm). */
export interface CrmWorkerHandlers {
  deliverReminders: () => Promise<unknown>;
  applyRetention: () => Promise<unknown>;
}

/** Starts one worker per integration queue plus the scheduler worker. */
export function startIntegrationWorkers(options: {
  connection: Redis;
  engine: SyncEngine;
  performance?: PerformanceSyncService;
  alerts?: AlertService;
  leads?: LeadWorkerHandlers;
  crm?: CrmWorkerHandlers;
  ai?: AiWorkerHandlers;
  optimization?: OptimizationWorkerHandlers;
  reports?: ReportWorkerHandlers;
  adCollection?: AdCollectionWorkerHandlers;
  drive?: DriveWorkerHandlers;
  insight?: InsightWorkerHandlers;
  queues: IntegrationQueues;
  logger: Logger;
}): Worker[] {
  const { connection, engine, performance, alerts, leads, crm, ai, optimization, reports, adCollection, drive, insight, queues, logger } = options;
  const prefix = queues.prefix ? { prefix: queues.prefix } : {};
  const newWorker = <D>(name: string, processor: (job: Job<D>, token?: string) => Promise<unknown>, concurrency: number, lockMinutes: number) => {
    const worker = new Worker<D>(name, processor, {
      connection: connection.duplicate({ maxRetriesPerRequest: null }),
      concurrency,
      lockDuration: lockMinutes * 60_000,
      ...prefix,
    });
    const orgOf = (job: Job<D> | undefined) => (job?.data as { organizationId?: string } | undefined)?.organizationId;
    worker.on('completed', (job, result) => logger.info({ queue: name, jobId: job.id, organizationId: orgOf(job), result }, 'Sync job completed'));
    worker.on('failed', (job, error) =>
      logger.warn({ queue: name, jobId: job?.id, organizationId: orgOf(job), attemptsMade: job?.attemptsMade, err: { message: error.message } }, 'Sync job failed'),
    );
    return worker;
  };

  const metadata = createSyncProcessor(engine);
  const workers: Worker[] = Object.entries(METADATA_CONCURRENCY).map(([name, concurrency]) => newWorker(name, metadata, concurrency, 5));

  if (performance) {
    const processor = createProcessor<PerformanceJobData>((data, attempt) => performance.run(data, attempt));
    // Backfills of large accounts take minutes; the lock must comfortably outlive a chunk.
    for (const [name, concurrency] of Object.entries(PERFORMANCE_CONCURRENCY)) workers.push(newWorker(name, processor, concurrency, 15));
  }

  if (ai) {
    // AI runs are long (provider calls); the task lease, not the job lock, guards against duplicates.
    workers.push(newWorker(INTEGRATION_QUEUES.AI, createProcessor<AiTaskJobData>((data) => ai.processTask(data)), 4, 15));
  }

  if (optimization) {
    // The action's atomic claim guards against duplicates; the job itself is never retried.
    workers.push(newWorker(INTEGRATION_QUEUES.OPTIMIZATION, async (job: Job<OptimizationActionJobData>) => optimization.execute(job.data), 2, 5));
  }

  if (reports) {
    workers.push(newWorker(INTEGRATION_QUEUES.REPORTS, async (job: Job<ReportRunJobData>) => reports.process(job.data), 2, 15));
  }

  if (adCollection) {
    // The run's atomic claim guards against duplicates; pacing and retries are handled inside the run.
    workers.push(newWorker(INTEGRATION_QUEUES.COMPETITOR_ADS, async (job: Job<AdCollectionJobData>) => adCollection.process(job.data), 2, 20));
  }

  if (leads) {
    const processEvent = createProcessor<LeadEventJobData>((data, attempt) => leads.processEvent(data, attempt));
    const pollSource = createProcessor<LeadPollJobData>((data) => leads.pollSource(data));
    workers.push(
      newWorker(
        INTEGRATION_QUEUES.LEADS,
        (job: Job<LeadEventJobData | LeadPollJobData>, token?: string) =>
          job.name === 'poll-source' ? pollSource(job as Job<LeadPollJobData>, token) : processEvent(job as Job<LeadEventJobData>, token),
        5,
        5,
      ),
    );
  }

  if (drive) {
    // The upload record's claim, not the job lock, guards against two workers sending the same file.
    workers.push(newWorker(INTEGRATION_QUEUES.DRIVE, createProcessor<DriveUploadJobData>((data, attempt) => drive.process(data, attempt)), 2, 15));
  }

  if (insight) {
    // The run's lease guards against two workers on one run; two organizations may synchronize at a time.
    workers.push(newWorker(INTEGRATION_QUEUES.INSIGHT, createProcessor<InsightSyncJobData>((data, attempt) => insight.process(data, attempt)), 2, 15));
  }

  workers.push(
    newWorker(
      INTEGRATION_QUEUES.SCHEDULER,
      async (job: Job) => {
        if (job.name === 'enqueue-lead-polls') return leads?.enqueuePolls();
        if (job.name === 'lead-maintenance') return leads?.maintenance();
        if (job.name === 'crm-reminders') return crm?.deliverReminders();
        if (job.name === 'crm-retention') return crm?.applyRetention();
        if (job.name === 'ai-maintenance') return ai?.maintenance();
        if (job.name === 'ai-scheduled-refresh') return ai?.scheduledRefresh();
        if (job.name === 'ai-autopilot') return ai?.autopilot();
        if (job.name === 'optimization-maintenance') return optimization?.maintenance();
        if (job.name === 'report-scheduler') return reports?.tick();
        if (job.name === 'competitor-ads-scheduler') return adCollection?.tick();
        if (job.name === 'drive-sweep') return drive?.sweep();
        if (job.name === 'insight-scheduler') return insight?.tick();
        if (job.name === 'enqueue-performance-syncs') {
          const summary = await enqueuePerformanceSyncs(queues, logger);
          const staleAccounts = alerts ? await alerts.evaluateStaleness() : 0;
          return { ...summary, staleAccounts };
        }
        return enqueueScheduledSyncs(queues, logger);
      },
      1,
      5,
    ),
  );
  return workers;
}
