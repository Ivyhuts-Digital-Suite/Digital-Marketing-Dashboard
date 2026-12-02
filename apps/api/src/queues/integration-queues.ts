import { Queue, type JobsOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import { DRIVE_LIMITS, type IntegrationProvider, type SyncResource } from '@mp/shared';
import type { SyncTrigger } from '../modules/integrations/models/sync-state.schema';
import type { PerformanceJobData } from '../modules/performance/sync/performance-sync.service';

/** One queue per provider × resource, so each has its own worker, concurrency and backlog. */
export const INTEGRATION_QUEUES = {
  GOOGLE_ACCOUNTS: 'google-ads-account-sync',
  GOOGLE_CAMPAIGNS: 'google-ads-campaign-sync',
  META_ACCOUNTS: 'meta-account-sync',
  META_CAMPAIGNS: 'meta-campaign-sync',
  META_AD_SETS: 'meta-adset-sync',
  META_ADS: 'meta-ad-sync',
  GOOGLE_PERFORMANCE: 'google-ads-performance-sync',
  META_PERFORMANCE: 'meta-insights-sync',
  /** Lead ingestion: processing of received events and provider polling. */
  LEADS: 'lead-ingestion',
  AI: 'ai-tasks',
  /** Approved optimization actions (M7): one job per approved action. */
  OPTIMIZATION: 'optimization-actions',
  /** Scheduled report generation and delivery (M9). */
  REPORTS: 'report-runs',
  /** Meta Ad Library collection for confirmed competitors (one job per collection run). */
  COMPETITOR_ADS: 'competitor-ad-collection',
  /** Copies of finished files to an organization's Google Drive (one job per file revision). */
  DRIVE: 'drive-uploads',
  /** Copies of Ivyhuts Insight datasets (one job per synchronization run). */
  INSIGHT: 'ivyhuts-insight-sync',
  SCHEDULER: 'integration-sync-scheduler',
} as const;

export type IntegrationQueueName = (typeof INTEGRATION_QUEUES)[keyof typeof INTEGRATION_QUEUES];
export type SyncQueueName = Exclude<
  IntegrationQueueName,
  typeof INTEGRATION_QUEUES.SCHEDULER | typeof INTEGRATION_QUEUES.GOOGLE_PERFORMANCE | typeof INTEGRATION_QUEUES.META_PERFORMANCE | typeof INTEGRATION_QUEUES.LEADS | typeof INTEGRATION_QUEUES.AI | typeof INTEGRATION_QUEUES.OPTIMIZATION | typeof INTEGRATION_QUEUES.REPORTS | typeof INTEGRATION_QUEUES.COMPETITOR_ADS | typeof INTEGRATION_QUEUES.DRIVE | typeof INTEGRATION_QUEUES.INSIGHT
>;

/** Lead jobs carry identifiers only; payloads stay (encrypted) in MongoDB. */
export interface LeadEventJobData {
  organizationId: string;
  eventId: string;
}

/** AI task run; `dispatch` distinguishes re-dispatches of the same task (e.g. after a concurrency wait). */
export interface AiTaskJobData {
  organizationId: string;
  taskId: string;
  dispatch: number;
}

/** Execution of one approved optimization action; the action's atomic claim prevents double execution. */
export interface OptimizationActionJobData {
  organizationId: string;
  actionId: string;
  dispatch: number;
}

export interface ReportRunJobData {
  organizationId: string;
  runId: string;
  dispatch: number;
}

/** Ad collection job: identifiers only; progress and cursor live on the AdCollectionRun document. */
export interface AdCollectionJobData {
  organizationId: string;
  runId: string;
  dispatch: number;
}

/** One file upload: identifiers only. The record holds progress; `dispatch` distinguishes later re-runs. */
export interface DriveUploadJobData {
  organizationId: string;
  uploadId: string;
  dispatch: number;
}

/** Insight synchronization: identifiers only; the run record holds progress, and credentials stay encrypted in MongoDB. */
export interface InsightSyncJobData {
  organizationId: string;
  runId: string;
  dispatch: number;
}

export const driveJobId = (data: DriveUploadJobData) => `drive-upload__${data.uploadId}__${data.dispatch}`;

export interface LeadPollJobData {
  organizationId: string;
  sourceId: string;
}

export function performanceQueueFor(provider: IntegrationProvider) {
  return provider === 'GOOGLE_ADS' ? INTEGRATION_QUEUES.GOOGLE_PERFORMANCE : INTEGRATION_QUEUES.META_PERFORMANCE;
}

export function queueFor(provider: IntegrationProvider, resource: SyncResource): SyncQueueName {
  if (provider === 'GOOGLE_ADS') {
    if (resource === 'accounts') return INTEGRATION_QUEUES.GOOGLE_ACCOUNTS;
    if (resource === 'campaigns') return INTEGRATION_QUEUES.GOOGLE_CAMPAIGNS;
  } else {
    if (resource === 'accounts') return INTEGRATION_QUEUES.META_ACCOUNTS;
    if (resource === 'campaigns') return INTEGRATION_QUEUES.META_CAMPAIGNS;
    if (resource === 'adSets') return INTEGRATION_QUEUES.META_AD_SETS;
    if (resource === 'ads') return INTEGRATION_QUEUES.META_ADS;
  }
  throw new Error(`No queue for ${provider} ${resource}`);
}

/**
 * Job payloads carry only identifiers. The worker re-loads every record within the
 * job's organization scope (and its credentials by organization + integration), so a job
 * can never reach another tenant's data, and no secret ever sits in Redis.
 */
export interface SyncJobData {
  organizationId: string;
  integrationId: string;
  /** Absent for account discovery. */
  adAccountId?: string;
  resource: SyncResource;
  trigger: SyncTrigger;
  /** Continue with the provider's next resource after success (campaigns → ad sets → ads). */
  chain: boolean;
}

export const SYNC_JOB_OPTIONS: JobsOptions = {
  attempts: 6,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { age: 24 * 3600, count: 5_000 },
  // Failed jobs stay visible for a week (see /integrations/sync-jobs/failed).
  removeOnFail: { age: 7 * 24 * 3600, count: 10_000 },
};

export interface FailedSyncJob {
  id: string;
  queue: IntegrationQueueName;
  /** Metadata resource (`campaigns`, `adSets`…) or `performance:<mode>` for metrics jobs. */
  resource: string;
  integrationId: string;
  adAccountId: string | null;
  trigger: SyncTrigger;
  attemptsMade: number;
  failedReason: string;
  failedAt: string | null;
}

export interface IntegrationQueueOptions {
  /** Redis key prefix (BullMQ default "bull"); tests use a unique prefix per run. */
  prefix?: string;
  jobOptions?: Partial<JobsOptions>;
}

export class IntegrationQueues {
  readonly queues: Record<IntegrationQueueName, Queue>;
  readonly prefix: string | undefined;
  private readonly insightBackoff: JobsOptions['backoff'];

  constructor(connection: Redis, options: IntegrationQueueOptions = {}) {
    this.prefix = options.prefix;
    this.insightBackoff = options.jobOptions?.backoff ?? { type: 'exponential', delay: 30_000 };
    const defaultJobOptions = { ...SYNC_JOB_OPTIONS, ...options.jobOptions };
    this.queues = Object.fromEntries(
      Object.values(INTEGRATION_QUEUES).map((name) => [
        name,
        new Queue(name, { connection, defaultJobOptions, ...(options.prefix && { prefix: options.prefix }) }),
      ]),
    ) as Record<IntegrationQueueName, Queue>;
  }

  /**
   * Enqueues a sync job. While a job for the same account and resource is still waiting or
   * running, the deduplication key makes further requests no-ops (no duplicate work).
   * Returns whether a new job was created.
   */
  async enqueue(provider: IntegrationProvider, data: SyncJobData): Promise<{ queued: boolean; jobId: string | undefined }> {
    const name = queueFor(provider, data.resource);
    const target = data.adAccountId ?? data.integrationId;
    const dedupeId = `${name}__${data.organizationId}__${target}`;
    const queue = this.queues[name];
    const existing = await queue.getDeduplicationJobId(dedupeId);
    const job = await queue.add(data.resource, data, { deduplication: { id: dedupeId } });
    return { queued: !existing, jobId: job.id };
  }

  /**
   * Enqueues a performance sync for one account. One pending job per account: while a
   * backfill is queued, scheduled incremental requests fold into it.
   */
  async enqueuePerformance(provider: IntegrationProvider, data: PerformanceJobData): Promise<{ queued: boolean; jobId: string | undefined }> {
    const name = performanceQueueFor(provider);
    const dedupeId = `${name}__${data.organizationId}__${data.adAccountId}`;
    const queue = this.queues[name];
    const existing = await queue.getDeduplicationJobId(dedupeId);
    const job = await queue.add(data.mode, data, { deduplication: { id: dedupeId } });
    return { queued: !existing, jobId: job.id };
  }

  /**
   * Queues processing of one ingestion event. The job ID is derived from the event, so a
   * repeated dispatch (webhook retry, recovery scan) never creates a second job while one exists.
   */
  async enqueueAiTask(data: AiTaskJobData, delayMs = 0): Promise<void> {
    await this.queues[INTEGRATION_QUEUES.AI].add('run-task', data, {
      jobId: `ai-task__${data.taskId}__${data.dispatch}`,
      delay: delayMs,
      attempts: 3,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: { age: 24 * 3600, count: 5_000 },
      removeOnFail: { age: 7 * 24 * 3600, count: 5_000 },
    });
  }

  /** AI jobs: recovery + usage aggregation every 5 minutes, scheduled Marketing Brain refresh hourly. */
  async ensureAiSchedule(): Promise<void> {
    const scheduler = this.queues[INTEGRATION_QUEUES.SCHEDULER];
    const opts = { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } };
    await scheduler.upsertJobScheduler('ai-maintenance', { every: 5 * 60_000 }, { name: 'ai-maintenance', data: {}, opts });
    await scheduler.upsertJobScheduler('ai-scheduled-refresh', { every: 60 * 60_000 }, { name: 'ai-scheduled-refresh', data: {}, opts });
    await scheduler.upsertJobScheduler('ai-autopilot', { every: 60 * 60_000 }, { name: 'ai-autopilot', data: {}, opts });
  }

  /**
   * Queues execution of an approved optimization action. No automatic job retries: a failed
   * execution must never be retried blindly — recovery decides from the action's state.
   */
  async enqueueOptimizationAction(data: OptimizationActionJobData, delayMs = 0): Promise<void> {
    await this.queues[INTEGRATION_QUEUES.OPTIMIZATION].add('execute-action', data, {
      jobId: `opt-action__${data.actionId}__${data.dispatch}`,
      delay: delayMs,
      attempts: 1,
      removeOnComplete: { age: 7 * 24 * 3600, count: 5_000 },
      removeOnFail: { age: 30 * 24 * 3600, count: 5_000 },
    });
  }

  /** Optimization maintenance (expiry, lost jobs, crash recovery, reconciliation) every 2 minutes. */
  async ensureOptimizationSchedule(): Promise<void> {
    const scheduler = this.queues[INTEGRATION_QUEUES.SCHEDULER];
    await scheduler.upsertJobScheduler('optimization-maintenance', { every: 2 * 60_000 }, { name: 'optimization-maintenance', data: {}, opts: { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } } });
  }

  /** One job per report run (and retry); the run's lease and delivery history make it idempotent. */
  async enqueueReportRun(data: ReportRunJobData, delayMs = 0): Promise<void> {
    await this.queues[INTEGRATION_QUEUES.REPORTS].add('run-report', data, {
      jobId: `report-run__${data.runId}__${data.dispatch}`,
      delay: delayMs,
      attempts: 1,
      removeOnComplete: { age: 7 * 24 * 3600, count: 5_000 },
      removeOnFail: { age: 30 * 24 * 3600, count: 5_000 },
    });
  }

  /** Report scheduler (due schedules, recovery, file retention) every 5 minutes. */
  async ensureReportSchedule(): Promise<void> {
    const scheduler = this.queues[INTEGRATION_QUEUES.SCHEDULER];
    await scheduler.upsertJobScheduler('report-scheduler', { every: 5 * 60_000 }, { name: 'report-scheduler', data: {}, opts: { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } } });
  }

  /** One job per collection run (and re-dispatch); the run's atomic claim makes it idempotent. */
  async enqueueAdCollection(data: AdCollectionJobData, delayMs = 0): Promise<void> {
    await this.queues[INTEGRATION_QUEUES.COMPETITOR_ADS].add('collect-ads', data, {
      jobId: `ad-collection__${data.runId}__${data.dispatch}`,
      delay: delayMs,
      attempts: 1,
      removeOnComplete: { age: 7 * 24 * 3600, count: 2_000 },
      removeOnFail: { age: 30 * 24 * 3600, count: 2_000 },
    });
  }

  /** Scheduled competitor ad refresh and run recovery, every 30 minutes (each competitor is refreshed at most weekly). */
  async ensureAdCollectionSchedule(): Promise<void> {
    const scheduler = this.queues[INTEGRATION_QUEUES.SCHEDULER];
    await scheduler.upsertJobScheduler('competitor-ads-scheduler', { every: 30 * 60_000 }, { name: 'competitor-ads-scheduler', data: {}, opts: { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } } });
  }

  /** The job ID is derived from the upload record, so repeated dispatches never create a second job while one exists. */
  async enqueueDriveUpload(data: DriveUploadJobData, delayMs = 0): Promise<void> {
    await this.queues[INTEGRATION_QUEUES.DRIVE].add('upload-file', data, {
      jobId: driveJobId(data),
      delay: delayMs,
      attempts: DRIVE_LIMITS.maxAttempts,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: { age: 24 * 3600, count: 5_000 },
      removeOnFail: { age: 7 * 24 * 3600, count: 5_000 },
    });
  }

  /** Whether a job for this dispatch is still waiting, delayed or running. */
  async driveJobAlive(data: DriveUploadJobData): Promise<boolean> {
    const job = await this.queues[INTEGRATION_QUEUES.DRIVE].getJob(driveJobId(data));
    if (!job) return false;
    return !['completed', 'failed', 'unknown'].includes(await job.getState());
  }

  /** One job per synchronization run and dispatch; temporary failures are retried with exponential backoff. */
  async enqueueInsightSync(data: InsightSyncJobData, delayMs = 0): Promise<void> {
    await this.queues[INTEGRATION_QUEUES.INSIGHT].add('sync-run', data, {
      jobId: `insight-sync__${data.runId}__${data.dispatch}`,
      delay: delayMs,
      attempts: 4,
      backoff: this.insightBackoff,
      removeOnComplete: { age: 24 * 3600, count: 2_000 },
      removeOnFail: { age: 7 * 24 * 3600, count: 2_000 },
    });
  }

  /** Due Insight datasets and interrupted runs, checked every 5 minutes. */
  async ensureInsightSchedule(): Promise<void> {
    const scheduler = this.queues[INTEGRATION_QUEUES.SCHEDULER];
    await scheduler.upsertJobScheduler('insight-scheduler', { every: 5 * 60_000 }, { name: 'insight-scheduler', data: {}, opts: { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } } });
  }

  /** Recovery of interrupted or missed uploads, every 5 minutes. */
  async ensureDriveSchedule(): Promise<void> {
    const scheduler = this.queues[INTEGRATION_QUEUES.SCHEDULER];
    await scheduler.upsertJobScheduler('drive-sweep', { every: 5 * 60_000 }, { name: 'drive-sweep', data: {}, opts: { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } } });
  }

  async enqueueLeadEvent(data: LeadEventJobData): Promise<void> {
    await this.queues[INTEGRATION_QUEUES.LEADS].add('process-event', data, { jobId: `lead-event__${data.eventId}`, attempts: 6, backoff: { type: 'exponential', delay: 15_000 } });
  }

  /** Queues a poll of one provider lead source (deduplicated per source). */
  async enqueueLeadPoll(data: LeadPollJobData): Promise<{ queued: boolean }> {
    const queue = this.queues[INTEGRATION_QUEUES.LEADS];
    const dedupeId = `lead-poll__${data.organizationId}__${data.sourceId}`;
    const existing = await queue.getDeduplicationJobId(dedupeId);
    await queue.add('poll-source', data, { deduplication: { id: dedupeId }, attempts: 3 });
    return { queued: !existing };
  }

  /** Recent failed sync jobs for one organization (jobs are filtered by their tenant ID). */
  async failedJobs(organizationId: string, limit = 50): Promise<FailedSyncJob[]> {
    const results: FailedSyncJob[] = [];
    for (const [key, name] of Object.entries(INTEGRATION_QUEUES)) {
      if (key === 'SCHEDULER' || key === 'LEADS' || key === 'OPTIMIZATION' || key === 'REPORTS' || key === 'COMPETITOR_ADS' || key === 'DRIVE' || key === 'INSIGHT') continue;
      const jobs = await this.queues[name].getFailed(0, 200);
      for (const job of jobs) {
        const data = job.data as SyncJobData & { mode?: string };
        if (data?.organizationId !== organizationId) continue;
        results.push({
          id: String(job.id),
          queue: name as IntegrationQueueName,
          resource: data.resource ?? `performance:${data.mode}`,
          integrationId: data.integrationId,
          adAccountId: data.adAccountId ?? null,
          trigger: data.trigger,
          attemptsMade: job.attemptsMade,
          failedReason: (job.failedReason ?? 'Unknown error').slice(0, 500),
          failedAt: job.finishedOn ? new Date(job.finishedOn).toISOString() : null,
        });
      }
    }
    return results.sort((a, b) => (b.failedAt ?? '').localeCompare(a.failedAt ?? '')).slice(0, limit);
  }

  /** Registers (or updates) the repeating scheduler job. Idempotent across restarts. */
  async ensureSchedule(intervalMinutes: number, performanceIntervalMinutes?: number, leadPollIntervalMinutes?: number): Promise<void> {
    const scheduler = this.queues[INTEGRATION_QUEUES.SCHEDULER];
    await scheduler.upsertJobScheduler(
      'scheduled-integration-sync',
      { every: intervalMinutes * 60_000 },
      { name: 'enqueue-scheduled-syncs', data: {}, opts: { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } } },
    );
    if (performanceIntervalMinutes) {
      await scheduler.upsertJobScheduler(
        'scheduled-performance-sync',
        { every: performanceIntervalMinutes * 60_000 },
        { name: 'enqueue-performance-syncs', data: {}, opts: { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } } },
      );
    }
    if (leadPollIntervalMinutes) {
      await scheduler.upsertJobScheduler(
        'scheduled-lead-polling',
        { every: leadPollIntervalMinutes * 60_000 },
        { name: 'enqueue-lead-polls', data: {}, opts: { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } } },
      );
      // Recovery of unfinished events and raw-payload retention.
      await scheduler.upsertJobScheduler(
        'lead-maintenance',
        { every: 5 * 60_000 },
        { name: 'lead-maintenance', data: {}, opts: { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } } },
      );
    }
  }

  /** CRM jobs: task reminders every minute, retention policy once a day. */
  async ensureCrmSchedule(): Promise<void> {
    const scheduler = this.queues[INTEGRATION_QUEUES.SCHEDULER];
    const opts = { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } };
    await scheduler.upsertJobScheduler('crm-reminders', { every: 60_000 }, { name: 'crm-reminders', data: {}, opts });
    await scheduler.upsertJobScheduler('crm-retention', { every: 24 * 3600_000 }, { name: 'crm-retention', data: {}, opts });
  }

  async close(): Promise<void> {
    await Promise.all(Object.values(this.queues).map((queue) => queue.close()));
  }
}
