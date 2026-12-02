import { redactUrlCredentials } from './lib/redact';
import { Worker } from 'bullmq';
import { bootstrap, handleProcessSignals } from './bootstrap';
import { loadConfigOrExit } from './config';
import { SyncEngine } from './modules/integrations/sync/sync-engine';
import { startIntegrationWorkers } from './modules/integrations/sync/sync-processors';
import { AlertService } from './modules/performance/alerts/alert.service';
import { PerformanceSyncService } from './modules/performance/sync/performance-sync.service';
import { LeadPollingService } from './modules/leads/events/lead-polling.service';
import { createLeadModule } from './modules/leads/lead.routes';
import { createDriveServices } from './modules/drive/drive.routes';
import { InsightSyncService } from './modules/ivyhuts-insight/sync.service';
import { CrmRetentionService } from './modules/crm/retention.service';
import { WorkService } from './modules/crm/work.service';
import { AiOrchestrator } from './modules/ai/runtime/orchestrator';
import { AutopilotService } from './modules/ai/runtime/autopilot.service';
import { OptimizationActionService } from './modules/optimization/actions.service';
import { AdCollectionService } from './modules/intelligence/ad-collection.service';
import { ReportsService } from './modules/reports/reports.service';
import { WORKER_HEARTBEAT_KEY } from './lib/redis';
import { QUEUE_NAMES, type EmailJobData } from './queues';

/**
 * Background worker process. Runs separately from the API so long-running jobs never
 * block request handling and the two scale independently.
 */
async function main() {
  const config = loadConfigOrExit();
  const { ctx, shutdown } = await bootstrap(config, 'worker');
  if (!ctx.redis || !ctx.queues) {
    ctx.logger.error('REDIS_URL is required to run the worker');
    await shutdown('no-redis');
    process.exit(1);
  }

  const emailWorker = new Worker<EmailJobData>(
    QUEUE_NAMES.EMAIL,
    async (job) => {
      await ctx.mailer.deliver(job.data);
    },
    { connection: ctx.redis.duplicate({ maxRetriesPerRequest: null }), concurrency: 5 },
  );
  emailWorker.on('failed', (job, error) =>
    ctx.logger.error({ jobId: job?.id, queue: job?.queueName, err: { message: error.message } }, 'Email job failed'),
  );

  const engine = new SyncEngine({
    providers: ctx.integrations.providers,
    tokens: ctx.integrations.tokens,
    logger: ctx.logger,
    queues: ctx.queues.integrations,
  });
  const alerts = new AlertService(ctx.logger, ctx.audit);
  const performance = new PerformanceSyncService({
    providers: ctx.integrations.providers,
    tokens: ctx.integrations.tokens,
    logger: ctx.logger,
    cache: ctx.analyticsCache,
    alerts,
    config: config.performance,
  });
  const leadModule = createLeadModule(ctx);
  const aiOrchestrator = new AiOrchestrator(ctx);
  const autopilot = new AutopilotService(ctx, aiOrchestrator);
  const optimizationActions = new OptimizationActionService(ctx);
  const reportsService = new ReportsService(ctx);
  const adCollection = new AdCollectionService(ctx);
  const leadQueues = ctx.queues.integrations;
  const drive = createDriveServices(ctx);
  const insightSync = new InsightSyncService(ctx);
  const integrationWorkers = startIntegrationWorkers({
    connection: ctx.redis,
    engine,
    performance,
    alerts,
    leads: {
      processEvent: (data, attempt) => leadModule.events.process(data.organizationId, data.eventId, attempt),
      pollSource: (data) => leadModule.polling.poll(data.organizationId, data.sourceId),
      enqueuePolls: () => LeadPollingService.enqueueAll(leadQueues, ctx.logger),
      maintenance: async () => ({
        recovered: await leadModule.events.recover(),
        payloadsPurged: await leadModule.events.purgeRawPayloads(config.leads.rawPayloadRetentionDays),
      }),
    },
    ai: {
      processTask: (data) => aiOrchestrator.process(data.organizationId, data.taskId),
      maintenance: async () => ({ ...(await aiOrchestrator.recover()), ...(await aiOrchestrator.aggregateUsage()) }),
      scheduledRefresh: () => aiOrchestrator.scheduledRefresh(),
      autopilot: () => autopilot.tick(),
    },
    reports: {
      process: (data) => reportsService.process(data.organizationId, data.runId),
      tick: () => reportsService.tick(),
    },
    adCollection: { process: (data) => adCollection.process(data.organizationId, data.runId), tick: () => adCollection.tick() },
    drive: { process: (data, attempt) => drive.uploads.process(data.organizationId, data.uploadId, attempt, data.dispatch), sweep: () => drive.uploads.sweep() },
    insight: { process: (data, attempt) => insightSync.process(data.organizationId, data.runId, attempt), tick: () => insightSync.tick() },
    optimization: {
      execute: (data) => optimizationActions.execute(data.organizationId, data.actionId),
      maintenance: () => optimizationActions.recover(),
    },
    crm: {
      deliverReminders: () => WorkService.deliverDueReminders(new Date(), 500, ctx.logger),
      applyRetention: () => new CrmRetentionService(ctx).runAll(),
    },
    queues: ctx.queues.integrations,
    logger: ctx.logger,
  });
  await ctx.queues.integrations.ensureSchedule(config.integrations.syncIntervalMinutes, config.performance.syncIntervalMinutes, config.leads.pollIntervalMinutes);
  await ctx.queues.integrations.ensureCrmSchedule();
  await ctx.queues.integrations.ensureAiSchedule();
  await ctx.queues.integrations.ensureOptimizationSchedule();
  await ctx.queues.integrations.ensureReportSchedule();
  await ctx.queues.integrations.ensureAdCollectionSchedule();
  await ctx.queues.integrations.ensureDriveSchedule();
  await ctx.queues.integrations.ensureInsightSchedule();
  await insightSync.recover().catch((error: unknown) => ctx.logger.warn({ err: { message: (error as Error).message } }, 'Insight recovery failed'));
  await adCollection.recover();
  await reportsService.recover();
  // Uploads interrupted by a previous worker process (their claims expire first).
  await drive.uploads.sweep().catch((error: unknown) => ctx.logger.warn({ err: { message: (error as Error).message } }, 'Google Drive recovery failed'));
  // Startup recovery for optimization actions interrupted by a previous worker process.
  await optimizationActions.recover();
  // Startup recovery for AI tasks left running by a previous worker process.
  await aiOrchestrator.recover();
  // Startup recovery: anything received but unfinished before a restart is processed again.
  const recovered = await leadModule.events.recover();
  if (recovered) ctx.logger.info({ recovered }, 'Re-queued unfinished lead ingestion events');

  ctx.logger.info(
    {
      queues: [QUEUE_NAMES.EMAIL, ...integrationWorkers.map((w) => w.name)],
      syncIntervalMinutes: config.integrations.syncIntervalMinutes,
      performanceSyncIntervalMinutes: config.performance.syncIntervalMinutes,
      providers: {
        googleAds: ctx.integrations.providers.unavailableReason('GOOGLE_ADS') ?? 'available',
        metaAds: ctx.integrations.providers.unavailableReason('META_ADS') ?? 'available',
      },
    },
    'Worker started',
  );

  // Liveness signal for the API readiness endpoint (expires if the worker stops).
  const beat = () => ctx.redis?.set(WORKER_HEARTBEAT_KEY, new Date().toISOString(), 'EX', 90).catch(() => undefined);
  await beat();
  const heartbeat = setInterval(beat, 30_000);

  handleProcessSignals(ctx.logger, async (signal) => {
    clearInterval(heartbeat);
    await Promise.all([emailWorker.close(), ...integrationWorkers.map((w) => w.close())]);
    await shutdown(signal);
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[worker] Failed to start: ${redactUrlCredentials(message)}`);
  process.exit(1);
});
