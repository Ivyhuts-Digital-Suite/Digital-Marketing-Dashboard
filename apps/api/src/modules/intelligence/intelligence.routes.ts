import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { PERMISSIONS } from '@mp/shared';
import { campaignIntelligenceQuerySchema, competitorCreateSchema, competitorImportSchema, competitorUpdateSchema, trendListQuerySchema, trendScanCreateSchema, trendUpdateSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import { requirePermission } from '../../middleware/require-permission';
import type { AiModule } from '../ai/ai.routes';
import type { AiActor } from '../ai/runtime/tenant';
import { crmViewer } from '../crm/access';
import { CampaignIntelligenceService } from './campaign-intelligence.service';
import { CommandCenterService } from './command-center.service';
import { IntelligenceService } from './intelligence.service';

const P = PERMISSIONS;
const idParam = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ID') }).strict();
const kindParam = z.object({ kind: z.enum(['strategy', 'brief']), id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ID') }).strict();

/**
 * /api/v1/intelligence — competitor and market intelligence, campaign intelligence, change events
 * and outdated flags (M13). Tenant from the server, Zod validation and permissions on every route.
 */
export function createIntelligenceRouter(ctx: AppContext, ai: AiModule, fetchImpl?: typeof fetch) {
  const service = new IntelligenceService(ctx, ai, fetchImpl);
  const campaigns = new CampaignIntelligenceService(ctx);
  const commandCenter = new CommandCenterService(ctx, ai);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx));
  const read = requirePermission(P.INTELLIGENCE_READ);
  const manage = requirePermission(P.INTELLIGENCE_READ, P.INTELLIGENCE_MANAGE);
  const actorOf = (req: Request): AiActor => {
    const tenant = requireTenant(req);
    const userId = new Types.ObjectId(String(requireAuth(req).userId));
    return { tenant, viewer: crmViewer(tenant, userId), userId };
  };
  const memberKey = (req: Request) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}`;
  const scanLimiter: RequestHandler = createRateLimiter('intelligence-scan', { windowMs: 60_000, limit: 6, keyGenerator: memberKey }, ctx.redis);
  const id = (req: Request) => input.params(req, idParam).id;

  // Command Center: each section checks its own permissions (no blanket requirement).
  router.get('/command-center', async (req, res) => sendSuccess(res, await commandCenter.build(actorOf(req))));
  router.get('/status', read, async (req, res) => sendSuccess(res, await service.status(actorOf(req))));
  router.get('/events', read, async (req, res) => sendSuccess(res, { items: await service.events(actorOf(req)) }));
  router.get('/campaigns', read, async (req, res) => sendSuccess(res, await campaigns.analyze(actorOf(req), input.query(req, campaignIntelligenceQuerySchema).days)));

  router.get('/competitors', read, async (req, res) => sendSuccess(res, await service.competitors(actorOf(req), req.query.archived === 'true')));
  router.post('/competitors', manage, async (req, res) => sendSuccess(res, { competitor: await service.createCompetitor(req, actorOf(req), input.body(req, competitorCreateSchema)) }, { status: 201 }));
  router.post('/competitors/import', manage, async (req, res) => sendSuccess(res, await service.importFromBrain(req, actorOf(req), input.body(req, competitorImportSchema).brainItemIds), { status: 201 }));
  router.get('/competitors/:id', read, async (req, res) => sendSuccess(res, await service.competitor(actorOf(req), id(req))));
  router.patch('/competitors/:id', manage, async (req, res) => sendSuccess(res, { competitor: await service.updateCompetitor(req, actorOf(req), id(req), input.body(req, competitorUpdateSchema)) }));
  router.post('/competitors/:id/scan', manage, requirePermission(P.AI_USE), scanLimiter, async (req, res) => sendSuccess(res, await service.scanCompetitor(req, actorOf(req), id(req)), { status: 202 }));
  router.post('/competitors/:id/ads', manage, scanLimiter, async (req, res) => sendSuccess(res, { snapshot: await service.syncAds(req, actorOf(req), id(req)) }, { status: 201 }));

  router.get('/trends', read, async (req, res) => sendSuccess(res, await service.trends(actorOf(req), input.query(req, trendListQuerySchema))));
  router.post('/trends/scan', manage, requirePermission(P.AI_USE), scanLimiter, async (req, res) => sendSuccess(res, await service.scanTrends(req, actorOf(req), input.body(req, trendScanCreateSchema)), { status: 202 }));
  router.patch('/trends/:id', manage, async (req, res) => sendSuccess(res, { trend: await service.updateTrend(req, actorOf(req), id(req), input.body(req, trendUpdateSchema)) }));

  router.post('/outdated/:kind/:id/clear', async (req, res) => {
    const p = input.params(req, kindParam);
    await service.clearOutdated(req, actorOf(req), p.kind, p.id);
    sendSuccess(res, { ok: true });
  });
  return router;
}
