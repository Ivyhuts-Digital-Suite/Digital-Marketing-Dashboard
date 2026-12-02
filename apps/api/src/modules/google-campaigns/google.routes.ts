import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import {
  googleAdProposeSchema,
  googleAdsSaveSchema,
  googleAttachSchema,
  googleCreatedSchema,
  googleAudienceSaveSchema,
  googleBudgetAcknowledgeSchema,
  googleBudgetSaveSchema,
  googleConfigurationSaveSchema,
  googleEvidenceSchema,
  googleExportQuerySchema,
  googleGroupingSaveSchema,
  googleIdeasSchema,
  googleImportSchema,
  googleKeywordsSaveSchema,
  googleLandingSaveSchema,
  googleLinkCampaignsSchema,
  googleMeasurementNoteSchema,
  googleMeasurementQuerySchema,
  googleOpportunityListSchema,
  googleOpportunityStatusSchema,
  googlePageCheckSchema,
  googlePreparationSchema,
  googleProposalDecisionSchema,
  googleRestoreSchema,
  googleReviewRequestSchema,
  googleStatusQuerySchema,
  googleStrategyGenerateSchema,
  googleStrategySaveSchema,
  googleTargetSchema,
  objectIdSchema,
} from '@mp/validators';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import type { AiModule } from '../ai/ai.routes';
import { GoogleCampaignService, type GoogleActor } from './google.service';

const idParam = z.object({ id: objectIdSchema }).strict();
const proposalParam = z.object({ id: objectIdSchema, proposalId: z.string().regex(/^p-[a-f0-9]{12}$/) }).strict();

/**
 * /api/v1/google-campaigns: the Google Ads / SEM planning objective (Phase 9). Campaign permissions are enforced in the
 * service. AI, research and page checks share a per-member limiter; approval requests have their own. There is no route
 * that creates, changes or launches anything in Google Ads.
 */
export function createGoogleCampaignRouter(ctx: AppContext, ai: AiModule, options: { aiPerMinute?: number; approvalPerMinute?: number } = {}) {
  const service = new GoogleCampaignService(ctx, ai);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const actorOf = (req: Request): GoogleActor => ({ tenant: requireTenant(req), userId: new Types.ObjectId(String(requireAuth(req).userId)) });
  const memberKey = (req: Request) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}`;
  const heavy: RequestHandler = createRateLimiter('google-ai', { windowMs: 60_000, limit: options.aiPerMinute ?? 12, keyGenerator: memberKey }, ctx.redis);
  const approvals: RequestHandler = createRateLimiter('google-approval', { windowMs: 60_000, limit: options.approvalPerMinute ?? 20, keyGenerator: memberKey }, ctx.redis);
  const id = (req: Request) => input.params(req, idParam).id;

  router.post('/opportunities/generate', heavy, async (req, res) => sendSuccess(res, await service.generateOpportunities(req, actorOf(req), input.body(req, googleTargetSchema)), { status: 201 }));
  router.get('/opportunities', async (req, res) => {
    const { items, meta, batchId, batches } = await service.listOpportunities(actorOf(req), input.query(req, googleOpportunityListSchema));
    sendSuccess(res, { items, batchId, batches }, { meta });
  });
  router.patch('/opportunities/:id', async (req, res) => sendSuccess(res, { opportunity: await service.setOpportunityStatus(actorOf(req), id(req), input.body(req, googleOpportunityStatusSchema).status) }));
  router.post('/opportunities/:id/objective', async (req, res) => sendSuccess(res, { objective: await service.createObjectiveFromOpportunity(req, actorOf(req), id(req)) }, { status: 201 }));
  router.post('/opportunities/:id/attach', async (req, res) => sendSuccess(res, { objective: await service.attachOpportunity(req, actorOf(req), id(req), input.body(req, googleAttachSchema).objectiveId) }));
  router.get('/status', async (req, res) => sendSuccess(res, await service.statuses(actorOf(req), input.query(req, googleStatusQuerySchema).ids)));

  router.get('/:id/plan', async (req, res) => sendSuccess(res, await service.workspace(actorOf(req), id(req))));
  router.post('/:id/research', heavy, async (req, res) => sendSuccess(res, await service.startResearch(req, actorOf(req), id(req)), { status: 202 }));
  router.post('/:id/strategy/generate', heavy, async (req, res) => sendSuccess(res, await service.generateStrategy(req, actorOf(req), id(req), input.body(req, googleStrategyGenerateSchema).section), { status: 202 }));
  router.get('/:id/strategy/status', async (req, res) => sendSuccess(res, await service.strategyStatus(actorOf(req), id(req))));
  router.put('/:id/strategy', async (req, res) => {
    const b = input.body(req, googleStrategySaveSchema);
    sendSuccess(res, await service.saveStrategy(req, actorOf(req), id(req), b.strategy, b.version));
  });
  router.put('/:id/strategy/evidence', async (req, res) => sendSuccess(res, await service.attachEvidence(req, actorOf(req), id(req), input.body(req, googleEvidenceSchema).sessionIds)));

  router.put('/:id/keywords', async (req, res) => {
    const b = input.body(req, googleKeywordsSaveSchema);
    sendSuccess(res, await service.saveKeywords(req, actorOf(req), id(req), b.keywords, b.version));
  });
  router.post('/:id/keywords/import', async (req, res) => {
    const b = input.body(req, googleImportSchema);
    sendSuccess(res, await service.importKeywords(req, actorOf(req), id(req), b.csv, b.version), { status: 201 });
  });
  router.post('/:id/keywords/ideas', heavy, async (req, res) => sendSuccess(res, await service.keywordIdeas(req, actorOf(req), id(req), input.body(req, googleIdeasSchema).source), { status: 202 }));
  router.get('/:id/account-terms', async (req, res) => sendSuccess(res, await service.accountTerms(actorOf(req), id(req))));
  router.put('/:id/grouping', async (req, res) => {
    const b = input.body(req, googleGroupingSaveSchema);
    sendSuccess(res, await service.saveGrouping(req, actorOf(req), id(req), b.grouping, b.version));
  });
  router.post('/:id/negatives/ideas', heavy, async (req, res) => sendSuccess(res, await service.negativeIdeas(req, actorOf(req), id(req)), { status: 202 }));
  router.get('/:id/proposals', async (req, res) => sendSuccess(res, await service.proposals(actorOf(req), id(req))));
  router.post('/:id/proposals/:proposalId', async (req, res) => {
    const p = input.params(req, proposalParam);
    sendSuccess(res, await service.decideProposal(req, actorOf(req), p.id, p.proposalId, input.body(req, googleProposalDecisionSchema)));
  });

  router.put('/:id/audience', async (req, res) => {
    const b = input.body(req, googleAudienceSaveSchema);
    sendSuccess(res, await service.saveAudience(req, actorOf(req), id(req), b.audience, b.version));
  });
  router.put('/:id/budget', async (req, res) => {
    const b = input.body(req, googleBudgetSaveSchema);
    sendSuccess(res, await service.saveBudget(req, actorOf(req), id(req), b.budget, b.version));
  });
  router.get('/:id/recommendations', async (req, res) => sendSuccess(res, await service.recommendations(actorOf(req), id(req))));
  router.get('/:id/content', async (req, res) => sendSuccess(res, await service.content(actorOf(req), id(req))));
  router.put('/:id/landing', async (req, res) => {
    const b = input.body(req, googleLandingSaveSchema);
    sendSuccess(res, await service.saveLanding(req, actorOf(req), id(req), b.pages, b.version));
  });
  router.post('/:id/landing/check', heavy, async (req, res) => sendSuccess(res, await service.checkPage(req, actorOf(req), id(req), input.body(req, googlePageCheckSchema).url)));
  router.put('/:id/ads', async (req, res) => {
    const b = input.body(req, googleAdsSaveSchema);
    sendSuccess(res, await service.saveAds(req, actorOf(req), id(req), b.ads, b.version));
  });
  router.post('/:id/ads/ideas', heavy, async (req, res) => sendSuccess(res, await service.adIdeas(req, actorOf(req), id(req), input.body(req, googleAdProposeSchema).adKey), { status: 202 }));
  router.put('/:id/configuration', async (req, res) => {
    const b = input.body(req, googleConfigurationSaveSchema);
    sendSuccess(res, await service.saveConfiguration(req, actorOf(req), id(req), b.configuration, b.version));
  });
  router.post('/:id/restore', async (req, res) => {
    const b = input.body(req, googleRestoreSchema);
    sendSuccess(res, await service.restore(req, actorOf(req), id(req), b.part, b.versionNumber));
  });

  router.post('/:id/review/request', approvals, async (req, res) => sendSuccess(res, { objective: await service.requestApproval(req, actorOf(req), id(req), 'CAMPAIGN', input.body(req, googleReviewRequestSchema).note) }));
  router.post('/:id/budget-approval/request', approvals, async (req, res) => sendSuccess(res, { objective: await service.requestApproval(req, actorOf(req), id(req), 'BUDGET', input.body(req, googleReviewRequestSchema).note) }));
  router.post('/:id/budget-approval/acknowledge', approvals, async (req, res) => sendSuccess(res, await service.acknowledgeRisks(req, actorOf(req), id(req), input.body(req, googleBudgetAcknowledgeSchema).budgetVersion)));

  router.get('/:id/launch', async (req, res) => sendSuccess(res, await service.launch(actorOf(req), id(req))));
  router.post('/:id/launch/preparation', async (req, res) => {
    const b = input.body(req, googlePreparationSchema);
    sendSuccess(res, await service.recordPreparation(req, actorOf(req), id(req), b.confirmations, b.note), { status: 201 });
  });
  router.post('/:id/launch/created', async (req, res) => sendSuccess(res, await service.markCreated(req, actorOf(req), id(req), input.body(req, googleCreatedSchema).campaignName), { status: 201 }));
  router.delete('/:id/launch/created', async (req, res) => sendSuccess(res, await service.unmarkCreated(req, actorOf(req), id(req))));
  router.get('/:id/export', async (req, res) => {
    const f = await service.export(req, actorOf(req), id(req), input.query(req, googleExportQuerySchema).kind);
    res.setHeader('Content-Type', `${f.contentType}; charset=utf-8`);
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename.replace(/[^\w.-]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(f.content);
  });
  router.get('/:id/measurement', async (req, res) => sendSuccess(res, await service.measurement(actorOf(req), id(req), input.query(req, googleMeasurementQuerySchema))));
  router.put('/:id/measurement/campaigns', async (req, res) => sendSuccess(res, await service.linkCampaigns(req, actorOf(req), id(req), input.body(req, googleLinkCampaignsSchema).campaignIds)));
  router.post('/:id/measurement/notes', async (req, res) => sendSuccess(res, await service.addMeasurementNote(req, actorOf(req), id(req), input.body(req, googleMeasurementNoteSchema)), { status: 201 }));

  return { router, service };
}
