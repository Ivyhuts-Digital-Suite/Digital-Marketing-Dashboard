import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { PERMISSIONS } from '@mp/shared';
import { adListQuerySchema, analyseQuerySchema, analyseRefreshSchema, analyseSendSchema, campaignIntelligenceQuerySchema, competitorAnalyzeSchema, competitorCompareQuerySchema, competitorDiscoverSchema, pageSearchQuerySchema, commandCenterQuerySchema, competitorCreateSchema, competitorImportSchema, competitorUpdateSchema, trendListQuerySchema, trendScanCreateSchema, trendUpdateSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import { requirePermission } from '../../middleware/require-permission';
import type { AiModule } from '../ai/ai.routes';
import type { AiActor } from '../ai/runtime/tenant';
import { crmViewer } from '../crm/access';
import { AdCollectionService } from './ad-collection.service';
import { AnalyseService } from './analyse/analyse.service';
import { CompetitorIntelService } from './competitor-intel.service';
import { StrategiseService } from './strategise/strategise.service';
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
  const collection = new AdCollectionService(ctx, fetchImpl ? { fetchImpl } : {});
  const service = new IntelligenceService(ctx, ai, fetchImpl, collection);
  const intel = new CompetitorIntelService(ctx, ai, service, collection);
  const campaigns = new CampaignIntelligenceService(ctx);
  const analyse = new AnalyseService(ctx, ai, intel);
  const strategise = new StrategiseService(ctx, ai);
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
  // Opening the Analyse stage calls ensure once; this budget is separate from competitor scans.
  const analyseLimiter: RequestHandler = createRateLimiter('intelligence-analyse', { windowMs: 60_000, limit: 20, keyGenerator: memberKey }, ctx.redis);
  const id = (req: Request) => input.params(req, idParam).id;

  // Command Center: each section checks its own permissions (no blanket requirement).
  router.get('/command-center', async (req, res) => sendSuccess(res, await commandCenter.build(actorOf(req), input.query(req, commandCenterQuerySchema))));
  router.get('/status', read, async (req, res) => sendSuccess(res, await service.status(actorOf(req))));
  router.get('/events', read, async (req, res) => sendSuccess(res, { items: await service.events(actorOf(req)) }));
  // Analyse stage: one read model for health, performance, AI findings, competitors and coverage.
  // Each section checks its own permissions, so there is no blanket requirement here.
  router.get('/analyse', async (req, res) => sendSuccess(res, await analyse.overview(actorOf(req), input.query(req, analyseQuerySchema).days)));
  router.post('/analyse/ensure', analyseLimiter, async (req, res) => {
    const b = input.body(req, analyseRefreshSchema);
    sendSuccess(res, await analyse.ensure(req, actorOf(req), { days: b.days, data: b.data, analysis: b.analysis, manual: false }), { status: 202 });
  });
  router.post('/analyse/refresh', analyseLimiter, async (req, res) => {
    const b = input.body(req, analyseRefreshSchema);
    sendSuccess(res, await analyse.ensure(req, actorOf(req), { days: b.days, data: b.data, analysis: b.analysis, manual: true }), { status: 202 });
  });
  router.post('/analyse/send-to-strategy', analyseLimiter, async (req, res) => sendSuccess(res, await analyse.sendToStrategy(req, actorOf(req), input.body(req, analyseSendSchema))));
  // Strategise stage: persisted strategies, evidence readiness and generation state. Open to anyone who can read AI documents.
  router.get('/strategise', requirePermission(P.AI_READ), async (req, res) => sendSuccess(res, await strategise.overview(actorOf(req))));
  router.post('/strategise/ensure', requirePermission(P.AI_READ), analyseLimiter, async (req, res) => sendSuccess(res, await strategise.ensure(req, actorOf(req), 'VISIT'), { status: 202 }));
  router.post('/strategise/reassess', requirePermission(P.AI_READ), analyseLimiter, async (req, res) => sendSuccess(res, await strategise.ensure(req, actorOf(req), 'MANUAL', true), { status: 202 }));
  router.get('/strategise/direction', async (req, res) => sendSuccess(res, await strategise.direction(actorOf(req))));
  router.get('/strategise/strategies/:id/context', requirePermission(P.AI_READ), async (req, res) => sendSuccess(res, await strategise.context(actorOf(req), id(req))));
  router.get('/campaigns', read, async (req, res) => sendSuccess(res, await campaigns.analyze(actorOf(req), input.query(req, campaignIntelligenceQuerySchema).days)));

  router.get('/competitors', read, async (req, res) => sendSuccess(res, await service.competitors(actorOf(req), req.query.archived === 'true')));
  router.post('/competitors', manage, async (req, res) => sendSuccess(res, { competitor: await service.createCompetitor(req, actorOf(req), input.body(req, competitorCreateSchema)) }, { status: 201 }));
  router.post('/competitors/import', manage, async (req, res) => sendSuccess(res, await service.importFromBrain(req, actorOf(req), input.body(req, competitorImportSchema).brainItemIds), { status: 201 }));
  router.get('/competitors/:id', read, async (req, res) => sendSuccess(res, await service.competitor(actorOf(req), id(req))));
  router.patch('/competitors/:id', manage, async (req, res) => sendSuccess(res, { competitor: await service.updateCompetitor(req, actorOf(req), id(req), input.body(req, competitorUpdateSchema)) }));
  router.post('/competitors/:id/scan', manage, requirePermission(P.AI_USE), scanLimiter, async (req, res) => sendSuccess(res, await service.scanCompetitor(req, actorOf(req), id(req)), { status: 202 }));
  router.post('/competitors/:id/ads', manage, scanLimiter, async (req, res) => {
    const { run, created } = await service.syncAds(req, actorOf(req), id(req));
    sendSuccess(res, { runId: String(run._id), status: run.status, alreadyRunning: !created }, { status: created ? 202 : 200 });
  });
  router.post('/competitors/:id/ads/resume', manage, scanLimiter, async (req, res) => {
    const { run, created } = await service.syncAds(req, actorOf(req), id(req), true);
    sendSuccess(res, { runId: String(run._id), status: run.status, alreadyRunning: !created }, { status: created ? 202 : 200 });
  });

  // Competitor intelligence workspace (Discover phase).
  router.get('/competitor-intel/overview', read, async (req, res) => sendSuccess(res, await intel.overview(actorOf(req))));
  router.get('/competitor-intel/ads', read, async (req, res) => sendSuccess(res, await intel.listAds(actorOf(req), input.query(req, adListQuerySchema))));
  router.get('/competitor-intel/ads/:id', read, async (req, res) => sendSuccess(res, { ad: await intel.ad(actorOf(req), id(req)) }));
  router.get('/competitor-intel/runs', read, async (req, res) => sendSuccess(res, await intel.runs(actorOf(req), typeof req.query.competitorId === 'string' ? req.query.competitorId : undefined)));
  router.get('/competitor-intel/compare', read, async (req, res) => sendSuccess(res, await intel.compare(actorOf(req), input.query(req, competitorCompareQuerySchema).ids)));
  router.get('/competitor-intel/analysis', read, async (req, res) => sendSuccess(res, { analysis: await intel.latestAnalysis(actorOf(req), typeof req.query.competitorId === 'string' ? req.query.competitorId : null) }));
  router.get('/competitor-intel/pages', manage, scanLimiter, async (req, res) => {
    const q = input.query(req, pageSearchQuerySchema);
    sendSuccess(res, { items: await collection.searchPages(actorOf(req), q.term, q.countries) });
  });
  router.post('/competitor-intel/discover', manage, requirePermission(P.AI_USE), scanLimiter, async (req, res) => sendSuccess(res, await intel.discover(req, actorOf(req), input.body(req, competitorDiscoverSchema).focus), { status: 202 }));
  router.post('/competitor-intel/analyze', manage, requirePermission(P.AI_USE), scanLimiter, async (req, res) => sendSuccess(res, await intel.analyze(req, actorOf(req), input.body(req, competitorAnalyzeSchema).competitorId), { status: 202 }));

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
