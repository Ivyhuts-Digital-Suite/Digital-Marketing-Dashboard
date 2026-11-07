import { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { PERMISSIONS } from '@mp/shared';
import {
  audienceCompareQuerySchema,
  audienceExploreQuerySchema,
  audienceMetricsQuerySchema,
  insightsQuerySchema,
  insightsTrendsQuerySchema,
  platformAudienceQuerySchema,
  segmentCreateSchema,
  segmentUpdateSchema,
} from '@mp/validators';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { requirePermission } from '../../middleware/require-permission';
import type { AiActor } from '../ai/runtime/tenant';
import { crmViewer } from '../crm/access';
import { AudiencesService } from './audiences.service';
import { InsightsService } from './insights.service';

const P = PERMISSIONS;
const idParam = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ID') }).strict();

function actorOf(req: Request): AiActor {
  const tenant = requireTenant(req);
  const userId = new Types.ObjectId(String(requireAuth(req).userId));
  return { tenant, viewer: crmViewer(tenant, userId), userId };
}

/** /api/v1/insights — advanced analytics (M8). Read-only aggregates within the member's access. */
export function createInsightsRouter(ctx: AppContext) {
  const service = new InsightsService(ctx);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx), requirePermission(P.INSIGHTS_READ));
  router.get('/funnel', async (req, res) => sendSuccess(res, await service.funnel(actorOf(req), input.query(req, insightsQuerySchema))));
  router.get('/trends', async (req, res) => sendSuccess(res, await service.trends(actorOf(req), input.query(req, insightsTrendsQuerySchema))));
  return router;
}

/** /api/v1/audiences — audience segments over CRM leads and platform audience breakdowns (M8). */
export function createAudiencesRouter(ctx: AppContext) {
  const service = new AudiencesService(ctx);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx), requirePermission(P.AUDIENCES_READ));
  const idOf = (req: Request) => input.params(req, idParam).id;
  router.get('/explore', async (req, res) => sendSuccess(res, await service.explore(actorOf(req), input.query(req, audienceExploreQuerySchema))));
  router.get('/compare', async (req, res) => sendSuccess(res, await service.compare(actorOf(req), input.query(req, audienceCompareQuerySchema))));
  router.get('/platform', async (req, res) => sendSuccess(res, await service.platform(actorOf(req), input.query(req, platformAudienceQuerySchema))));
  router.get('/segments', async (req, res) => sendSuccess(res, { items: await service.listSaved(actorOf(req)) }));
  router.post('/segments', requirePermission(P.AUDIENCES_MANAGE), async (req, res) => sendSuccess(res, { segment: await service.create(req, actorOf(req), input.body(req, segmentCreateSchema)) }, { status: 201 }));
  router.patch('/segments/:id', requirePermission(P.AUDIENCES_MANAGE), async (req, res) => sendSuccess(res, { segment: await service.update(req, actorOf(req), idOf(req), input.body(req, segmentUpdateSchema)) }));
  router.delete('/segments/:id', requirePermission(P.AUDIENCES_MANAGE), async (req, res) => {
    await service.remove(req, actorOf(req), idOf(req));
    sendSuccess(res, { deleted: true });
  });
  router.get('/segments/:id/metrics', async (req, res) => sendSuccess(res, await service.segmentMetrics(actorOf(req), idOf(req), input.query(req, audienceMetricsQuerySchema))));
  return router;
}
