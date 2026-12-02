import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import express from 'express';
import { API_PREFIX } from '@mp/shared';
import { createApp } from './app';
import { bootstrap } from './bootstrap';
import { loadConfigOrExit } from './config';
import { WORKER_HEARTBEAT_KEY } from './lib/redis';
import { createWorkerRuntime } from './worker-runtime';

/**
 * Serverless entry for Vercel. There is no long-running worker there: an external scheduler
 * (cron-job.org) calls /api/v1/cron/run, which processes queued and scheduled jobs for a
 * limited window after responding.
 */
const SCHEDULE_LOCK_KEY = 'cron:schedules-ensured';
const background = new Set<Promise<unknown>>();

/** Resolves when the cron runs started so far have finished; the host keeps the function alive until then. */
export async function settleBackground(): Promise<void> {
  await Promise.allSettled([...background]);
}

function isAuthorized(header: string | undefined): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header ?? '');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function build() {
  const config = loadConfigOrExit();
  const { ctx } = await bootstrap(config, 'api');
  const server = express();
  server.disable('x-powered-by');

  server.all(`${API_PREFIX}/cron/run`, (req, res) => {
    if (!isAuthorized(req.headers.authorization)) {
      res.status(401).json({ success: false });
      return;
    }
    if (!ctx.redis || !ctx.queues) {
      res.status(503).json({ success: false });
      return;
    }
    const redis = ctx.redis;
    const seconds = Math.min(Math.max(Number(process.env.CRON_RUN_SECONDS) || 45, 5), 240);

    const run = async () => {
      const runtime = createWorkerRuntime(ctx);
      const workers = runtime.startWorkers();
      try {
        // Schedules and interrupted-work recovery only need to run occasionally.
        if (await redis.set(SCHEDULE_LOCK_KEY, '1', 'EX', 3600, 'NX')) {
          await runtime.ensureSchedules();
          await runtime.recover();
        }
        await redis.set(WORKER_HEARTBEAT_KEY, new Date().toISOString(), 'EX', 150);
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
      } finally {
        // Waits for jobs already in progress.
        await Promise.all(workers.map((worker) => worker.close()));
      }
    };

    const task = run().catch((error: unknown) => ctx.logger.error({ err: { message: (error as Error).message } }, 'Cron run failed'));
    background.add(task);
    void task.finally(() => background.delete(task));
    res.status(202).json({ success: true, runSeconds: seconds });
  });

  server.use(createApp(ctx));
  return server;
}

let app: ReturnType<typeof build> | undefined;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  app ??= build().catch((error: unknown) => {
    app = undefined;
    throw error;
  });
  (await app)(req, res);
}
