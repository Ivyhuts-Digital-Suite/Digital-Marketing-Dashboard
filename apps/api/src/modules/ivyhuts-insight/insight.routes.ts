import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { PERMISSIONS } from '@mp/shared';
import { insightConfigSchema, insightDatasetParamSchema, insightDestinationParamSchema, insightMarketQuerySchema, insightRecordsQuerySchema, insightRunListSchema, insightRunParamSchema, insightSyncSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import { requirePermission } from '../../middleware/require-permission';
import { InsightQueryService } from './query.service';
import { InsightSyncService } from './sync.service';
import { RecommendationService } from './recommend.service';
import { sourceMarkets } from './source-markets';

const P = PERMISSIONS;

/**
 * /api/v1/ivyhuts-insight. The browser only ever talks to these endpoints; the server alone calls Ivyhuts Insight.
 * Settings, tests and synchronization need the permission that manages service credentials. Copied data is readable
 * by members who may read intelligence. No response ever contains the API secret.
 */
export function createInsightRouter(ctx: AppContext) {
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const sync = new InsightSyncService(ctx);
  const connections = sync.connections;
  const query = new InsightQueryService();
  const org = (req: Request) => requireTenant(req).organizationId;
  const user = (req: Request) => new Types.ObjectId(String(requireAuth(req).userId));
  const manage = requirePermission(P.SETTINGS_SERVICES_MANAGE);
  const read = requirePermission(P.INTELLIGENCE_READ);
  const memberKey = (req: Request) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}`;
  const limiter = (name: string, limit: number): RequestHandler => createRateLimiter(name, { windowMs: 60_000, limit, keyGenerator: memberKey }, ctx.redis);
  const testLimiter = limiter('insight-test', 6);
  const syncLimiter = limiter('insight-sync', 10);
  const canManage = (req: Request) => requireTenant(req).permissions.includes(P.SETTINGS_SERVICES_MANAGE);
  const status = async (req: Request) => ({ integration: await connections.status(org(req), canManage(req)) });

  router.get('/status', read, async (req, res) => sendSuccess(res, await status(req)));

  router.put('/config', manage, async (req, res) => {
    await connections.update(req, org(req), user(req), input.body(req, insightConfigSchema));
    sendSuccess(res, await status(req));
  });
  router.delete('/config', manage, async (req, res) => {
    await connections.remove(req, org(req));
    sendSuccess(res, await status(req));
  });
  router.post('/test', manage, testLimiter, async (req, res) => {
    const result = await connections.test(req, org(req));
    sendSuccess(res, { result, ...(await status(req)) });
  });
  router.post('/datasets/discover', manage, testLimiter, async (req, res) => {
    await connections.discover(org(req));
    sendSuccess(res, await status(req));
  });

  router.post('/sync', manage, syncLimiter, async (req, res) => {
    const { datasets } = input.body(req, insightSyncSchema);
    sendSuccess(res, await sync.request(org(req), 'manual', { datasets, userId: user(req), req }), { status: 202 });
  });
  router.post('/datasets/:dataset/sync', manage, syncLimiter, async (req, res) => {
    const { dataset } = input.params(req, insightDatasetParamSchema);
    sendSuccess(res, await sync.request(org(req), 'manual', { datasets: [dataset], userId: user(req), req }), { status: 202 });
  });
  router.get('/runs', manage, async (req, res) => {
    const q = input.query(req, insightRunListSchema);
    sendSuccess(res, { runs: await sync.runs(org(req), q.limit, q.failedOnly === 'true') });
  });
  router.get('/runs/:runId', manage, async (req, res) => sendSuccess(res, { run: await sync.run(org(req), input.params(req, insightRunParamSchema).runId) }));

  router.get('/datasets', read, async (req, res) => sendSuccess(res, { datasets: (await connections.status(org(req), canManage(req))).datasets }));
  router.get('/datasets/:dataset/summary', read, async (req, res) => sendSuccess(res, await query.summary(org(req), input.params(req, insightDatasetParamSchema).dataset)));
  router.get('/datasets/:dataset/records', read, async (req, res) => sendSuccess(res, await query.records(org(req), input.params(req, insightDatasetParamSchema).dataset, input.query(req, insightRecordsQuerySchema))));
  const recommendations = new RecommendationService(sourceMarkets(ctx));
  router.get('/recommendations', read, async (req, res) => sendSuccess(res, await recommendations.list(org(req))));
  router.get('/recommendations/:destination', read, async (req, res) => sendSuccess(res, await recommendations.report(org(req), input.params(req, insightDestinationParamSchema).destination)));
  router.get('/market', read, async (req, res) => sendSuccess(res, await query.marketDto(org(req), input.query(req, insightMarketQuerySchema))));

  return router;
}
