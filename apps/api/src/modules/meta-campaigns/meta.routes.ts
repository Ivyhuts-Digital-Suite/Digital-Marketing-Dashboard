import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import {
  metaAttachSchema,
  metaCreatedSchema,
  metaAudiencesSaveSchema,
  metaBudgetAcknowledgeSchema,
  metaBudgetSaveSchema,
  metaConfigurationSaveSchema,
  metaCreativesSaveSchema,
  metaExportQuerySchema,
  metaLinkCampaignsSchema,
  metaMeasurementNoteSchema,
  metaMeasurementQuerySchema,
  metaOpportunityListSchema,
  metaOpportunityStatusSchema,
  metaPreparationSchema,
  metaRestoreSchema,
  metaReviewRequestSchema,
  metaStrategyGenerateSchema,
  metaStatusQuerySchema,
  metaStrategySaveSchema,
  metaTargetSchema,
  objectIdSchema,
} from '@mp/validators';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import type { AiModule } from '../ai/ai.routes';
import { MetaCampaignService, type MetaActor } from './meta.service';

const idParam = z.object({ id: objectIdSchema }).strict();
const evidenceBody = z.object({ sessionIds: z.array(objectIdSchema).max(20) }).strict();

/**
 * /api/v1/meta-campaigns: the Meta campaign planning objective (Phase 8). Campaign permissions are enforced in the service.
 * AI and research work share a per-member limiter; approval requests and decisions' companions have their own. There is no
 * route that creates, changes or launches anything in Meta.
 */
export function createMetaCampaignRouter(ctx: AppContext, ai: AiModule, options: { aiPerMinute?: number; approvalPerMinute?: number } = {}) {
  const service = new MetaCampaignService(ctx, ai);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const actorOf = (req: Request): MetaActor => ({ tenant: requireTenant(req), userId: new Types.ObjectId(String(requireAuth(req).userId)) });
  const memberKey = (req: Request) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}`;
  const heavy: RequestHandler = createRateLimiter('meta-ai', { windowMs: 60_000, limit: options.aiPerMinute ?? 12, keyGenerator: memberKey }, ctx.redis);
  const approvals: RequestHandler = createRateLimiter('meta-approval', { windowMs: 60_000, limit: options.approvalPerMinute ?? 20, keyGenerator: memberKey }, ctx.redis);
  const id = (req: Request) => input.params(req, idParam).id;

  router.post('/opportunities/generate', heavy, async (req, res) => sendSuccess(res, await service.generateOpportunities(req, actorOf(req), input.body(req, metaTargetSchema)), { status: 201 }));
  router.get('/opportunities', async (req, res) => {
    const { items, meta, batchId, batches } = await service.listOpportunities(actorOf(req), input.query(req, metaOpportunityListSchema));
    sendSuccess(res, { items, batchId, batches }, { meta });
  });
  router.patch('/opportunities/:id', async (req, res) => sendSuccess(res, { opportunity: await service.setOpportunityStatus(actorOf(req), id(req), input.body(req, metaOpportunityStatusSchema).status) }));
  router.post('/opportunities/:id/objective', async (req, res) => sendSuccess(res, { objective: await service.createObjectiveFromOpportunity(req, actorOf(req), id(req)) }, { status: 201 }));
  router.post('/opportunities/:id/attach', async (req, res) => sendSuccess(res, { objective: await service.attachOpportunity(req, actorOf(req), id(req), input.body(req, metaAttachSchema).objectiveId) }));

  router.get('/status', async (req, res) => sendSuccess(res, await service.statuses(actorOf(req), input.query(req, metaStatusQuerySchema).ids)));

  router.get('/:id/plan', async (req, res) => sendSuccess(res, await service.workspace(actorOf(req), id(req))));
  router.post('/:id/research', heavy, async (req, res) => sendSuccess(res, await service.startResearch(req, actorOf(req), id(req)), { status: 202 }));
  router.post('/:id/strategy/generate', heavy, async (req, res) => sendSuccess(res, await service.generateStrategy(req, actorOf(req), id(req), input.body(req, metaStrategyGenerateSchema).section), { status: 202 }));
  router.get('/:id/strategy/status', async (req, res) => sendSuccess(res, await service.strategyStatus(actorOf(req), id(req))));
  router.put('/:id/strategy', async (req, res) => {
    const b = input.body(req, metaStrategySaveSchema);
    sendSuccess(res, await service.saveStrategy(req, actorOf(req), id(req), b.strategy, b.version));
  });
  router.put('/:id/strategy/evidence', async (req, res) => sendSuccess(res, await service.attachEvidence(req, actorOf(req), id(req), input.body(req, evidenceBody).sessionIds)));
  router.put('/:id/audiences', async (req, res) => {
    const b = input.body(req, metaAudiencesSaveSchema);
    sendSuccess(res, await service.saveAudiences(req, actorOf(req), id(req), b.audiences, b.version));
  });
  router.put('/:id/budget', async (req, res) => {
    const b = input.body(req, metaBudgetSaveSchema);
    sendSuccess(res, await service.saveBudget(req, actorOf(req), id(req), b.budget, b.version));
  });
  router.get('/:id/recommendations', async (req, res) => sendSuccess(res, await service.recommendations(actorOf(req), id(req))));
  router.get('/:id/assets', async (req, res) => sendSuccess(res, await service.assets(actorOf(req), id(req))));
  router.put('/:id/creatives', async (req, res) => {
    const b = input.body(req, metaCreativesSaveSchema);
    sendSuccess(res, await service.saveCreatives(req, actorOf(req), id(req), b.creatives, b.version));
  });
  router.put('/:id/configuration', async (req, res) => {
    const b = input.body(req, metaConfigurationSaveSchema);
    sendSuccess(res, await service.saveConfiguration(req, actorOf(req), id(req), b.configuration, b.version));
  });
  router.post('/:id/restore', async (req, res) => {
    const b = input.body(req, metaRestoreSchema);
    sendSuccess(res, await service.restore(req, actorOf(req), id(req), b.part, b.versionNumber));
  });
  router.post('/:id/review/request', approvals, async (req, res) => sendSuccess(res, { objective: await service.requestReview(req, actorOf(req), id(req), input.body(req, metaReviewRequestSchema).note) }));
  router.post('/:id/budget-approval/request', approvals, async (req, res) => sendSuccess(res, { objective: await service.requestBudgetApproval(req, actorOf(req), id(req), input.body(req, metaReviewRequestSchema).note) }));
  router.post('/:id/budget-approval/acknowledge', approvals, async (req, res) => sendSuccess(res, await service.acknowledgeRisks(req, actorOf(req), id(req), input.body(req, metaBudgetAcknowledgeSchema).budgetVersion)));
  router.get('/:id/launch', async (req, res) => sendSuccess(res, await service.launch(actorOf(req), id(req))));
  router.post('/:id/launch/preparation', async (req, res) => {
    const b = input.body(req, metaPreparationSchema);
    sendSuccess(res, await service.recordPreparation(req, actorOf(req), id(req), b.confirmations, b.note), { status: 201 });
  });
  router.post('/:id/launch/created', async (req, res) => sendSuccess(res, await service.markCreated(req, actorOf(req), id(req), input.body(req, metaCreatedSchema).campaignName), { status: 201 }));
  router.delete('/:id/launch/created', async (req, res) => sendSuccess(res, await service.unmarkCreated(req, actorOf(req), id(req))));
  router.get('/:id/export', async (req, res) => {
    const f = await service.export(req, actorOf(req), id(req), input.query(req, metaExportQuerySchema).kind);
    res.setHeader('Content-Type', `${f.contentType}; charset=utf-8`);
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename.replace(/[^\w.-]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(f.content);
  });
  router.get('/:id/measurement', async (req, res) => sendSuccess(res, await service.measurement(actorOf(req), id(req), input.query(req, metaMeasurementQuerySchema))));
  router.put('/:id/measurement/campaigns', async (req, res) => sendSuccess(res, await service.linkCampaigns(req, actorOf(req), id(req), input.body(req, metaLinkCampaignsSchema).campaignIds)));
  router.post('/:id/measurement/notes', async (req, res) => sendSuccess(res, await service.addMeasurementNote(req, actorOf(req), id(req), input.body(req, metaMeasurementNoteSchema)), { status: 201 }));

  return { router, service };
}
