import { redactUrlCredentials } from './lib/redact';
import { bootstrap, handleProcessSignals } from './bootstrap';
import { loadConfigOrExit } from './config';
import { WORKER_HEARTBEAT_KEY } from './lib/redis';
import { createWorkerRuntime } from './worker-runtime';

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

  const runtime = createWorkerRuntime(ctx);
  const workers = runtime.startWorkers();
  await runtime.ensureSchedules();
  await runtime.recover();

  ctx.logger.info(
    {
      queues: workers.map((w) => w.name),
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
    await Promise.all(workers.map((w) => w.close()));
    await shutdown(signal);
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[worker] Failed to start: ${redactUrlCredentials(message)}`);
  process.exit(1);
});
