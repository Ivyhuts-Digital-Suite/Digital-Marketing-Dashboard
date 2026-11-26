import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import {
  linkedinAiEditSchema,
  linkedinAttachSchema,
  linkedinDesignRestoreSchema,
  linkedinDesignSchema,
  linkedinDraftSchema,
  linkedinExportQuerySchema,
  linkedinMeasurementEntrySchema,
  linkedinOpportunityListSchema,
  linkedinOpportunityStatusSchema,
  linkedinPublicationSchema,
  linkedinReviewRequestSchema,
  linkedinScheduleSchema,
  linkedinStrategyGenerateSchema,
  linkedinStrategyRestoreSchema,
  linkedinStrategySaveSchema,
  linkedinSuggestionStatusSchema,
  linkedinTargetSchema,
  objectIdSchema,
} from '@mp/validators';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import type { AiModule } from '../ai/ai.routes';
import type { StillsRenderer } from './carousel';
import { LinkedInService, type LinkedInActor } from './linkedin.service';

const idParam = z.object({ id: objectIdSchema }).strict();
const suggestionParam = z.object({ id: objectIdSchema, suggestionId: objectIdSchema }).strict();
const overlapQuery = z.object({ q: z.string().trim().min(2).max(120), place: z.string().trim().max(120).optional() }).strict();

/**
 * /api/v1/linkedin: the LinkedIn Content objective (Phase 7). Authentication, organization and per-type permissions
 * (content permissions, enforced in the service) apply to everything. Endpoints that start AI work or research
 * share a per-member limiter; page exports (which render) have their own. Nothing here publishes to LinkedIn:
 * publication is recorded by a person.
 */
export function createLinkedInRouter(ctx: AppContext, ai: AiModule, options: { aiPerMinute?: number; exportPerMinute?: number; stills?: StillsRenderer | null } = {}) {
  const service = new LinkedInService(ctx, ai, options.stills !== undefined ? { stills: options.stills } : {});
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const actorOf = (req: Request): LinkedInActor => ({ tenant: requireTenant(req), userId: new Types.ObjectId(String(requireAuth(req).userId)) });
  const memberKey = (req: Request) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}`;
  const heavy: RequestHandler = createRateLimiter('linkedin-ai', { windowMs: 60_000, limit: options.aiPerMinute ?? 12, keyGenerator: memberKey }, ctx.redis);
  const renderLimit: RequestHandler = createRateLimiter('linkedin-export', { windowMs: 60_000, limit: options.exportPerMinute ?? 4, keyGenerator: memberKey }, ctx.redis);
  /** Only exports that render pages (PDF, images) are limited; text and Markdown are cheap. */
  const exportLimit: RequestHandler = (req, res, next) => (['pdf', 'images'].includes(String(req.query.format)) ? renderLimit(req, res, next) : next());
  const id = (req: Request) => input.params(req, idParam).id;

  // Opportunities
  router.post('/opportunities/generate', heavy, async (req, res) => sendSuccess(res, await service.generateOpportunities(req, actorOf(req), input.body(req, linkedinTargetSchema)), { status: 201 }));
  router.get('/opportunities', async (req, res) => {
    const { items, meta, batchId, batches } = await service.listOpportunities(actorOf(req), input.query(req, linkedinOpportunityListSchema));
    sendSuccess(res, { items, batchId, batches }, { meta });
  });
  router.get('/library-overlap', async (req, res) => {
    const q = input.query(req, overlapQuery);
    sendSuccess(res, await service.libraryOverlap(actorOf(req), q.q, q.place));
  });
  router.patch('/opportunities/:id', async (req, res) => sendSuccess(res, { opportunity: await service.setOpportunityStatus(actorOf(req), id(req), input.body(req, linkedinOpportunityStatusSchema).status) }));
  router.post('/opportunities/:id/objective', async (req, res) => sendSuccess(res, { objective: await service.createObjectiveFromOpportunity(req, actorOf(req), id(req)) }, { status: 201 }));
  router.post('/opportunities/:id/attach', async (req, res) => sendSuccess(res, { objective: await service.attachOpportunity(req, actorOf(req), id(req), input.body(req, linkedinAttachSchema).objectiveId) }));

  // One LinkedIn objective
  router.post('/:id/research', heavy, async (req, res) => sendSuccess(res, await service.startResearch(req, actorOf(req), id(req)), { status: 202 }));
  router.get('/:id/strategy', async (req, res) => sendSuccess(res, await service.strategyView(actorOf(req), id(req))));
  router.put('/:id/strategy', async (req, res) => {
    const b = input.body(req, linkedinStrategySaveSchema);
    sendSuccess(res, { objective: await service.saveStrategy(req, actorOf(req), id(req), b.strategy, b.version) });
  });
  router.post('/:id/strategy/generate', heavy, async (req, res) => sendSuccess(res, await service.generateStrategy(req, actorOf(req), id(req), input.body(req, linkedinStrategyGenerateSchema).section), { status: 202 }));
  router.get('/:id/strategy/status', async (req, res) => sendSuccess(res, await service.strategyStatus(actorOf(req), id(req))));
  router.post('/:id/strategy/restore', async (req, res) => sendSuccess(res, { objective: await service.restoreStrategy(req, actorOf(req), id(req), input.body(req, linkedinStrategyRestoreSchema).versionNumber) }));
  router.post('/:id/draft', heavy, async (req, res) => {
    const b = input.body(req, linkedinDraftSchema);
    sendSuccess(res, await service.createDraft(req, actorOf(req), id(req), b.mode, b.format), { status: 201 });
  });
  router.get('/:id/content', async (req, res) => sendSuccess(res, await service.contentOf(actorOf(req), id(req))));
  router.post('/:id/ai-edit', heavy, async (req, res) => sendSuccess(res, { suggestion: await service.requestEdit(req, actorOf(req), id(req), input.body(req, linkedinAiEditSchema)) }, { status: 202 }));
  router.get('/:id/suggestions', async (req, res) => sendSuccess(res, await service.suggestions(actorOf(req), id(req))));
  router.patch('/:id/suggestions/:suggestionId', async (req, res) => {
    const p = input.params(req, suggestionParam);
    const b = input.body(req, linkedinSuggestionStatusSchema);
    sendSuccess(res, await service.setSuggestionStatus(req, actorOf(req), p.id, p.suggestionId, b.status, b.version, b.alternativeIndex));
  });
  router.get('/:id/design', async (req, res) => sendSuccess(res, await service.design(actorOf(req), id(req))));
  router.put('/:id/design', async (req, res) => sendSuccess(res, await service.saveDesign(req, actorOf(req), id(req), input.body(req, linkedinDesignSchema))));
  router.post('/:id/design/restore', async (req, res) => sendSuccess(res, await service.restoreDesign(req, actorOf(req), id(req), input.body(req, linkedinDesignRestoreSchema).versionNumber)));
  router.post('/:id/review/request', async (req, res) => sendSuccess(res, { objective: await service.requestReview(req, actorOf(req), id(req), input.body(req, linkedinReviewRequestSchema).note) }));
  router.post('/:id/review/reopen', async (req, res) => sendSuccess(res, { objective: await service.reopenApproved(req, actorOf(req), id(req)) }));
  router.get('/:id/publishing', async (req, res) => sendSuccess(res, await service.publishing(actorOf(req), id(req))));
  router.get('/:id/export', exportLimit, async (req, res) => {
    const f = await service.export(req, actorOf(req), id(req), input.query(req, linkedinExportQuerySchema).format);
    res.setHeader('Content-Type', f.contentType.startsWith('text/') ? `${f.contentType}; charset=utf-8` : f.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename.replace(/[^\w.-]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(f.content);
  });
  router.put('/:id/schedule', async (req, res) => sendSuccess(res, await service.schedule(req, actorOf(req), id(req), input.body(req, linkedinScheduleSchema))));
  router.delete('/:id/schedule', async (req, res) => sendSuccess(res, await service.unschedule(req, actorOf(req), id(req))));
  router.post('/:id/publication', async (req, res) => sendSuccess(res, await service.recordPublication(req, actorOf(req), id(req), input.body(req, linkedinPublicationSchema)), { status: 201 }));
  router.get('/:id/measurement', async (req, res) => sendSuccess(res, await service.measurement(actorOf(req), id(req))));
  router.post('/:id/measurement/entries', async (req, res) => sendSuccess(res, { objective: await service.addMeasurementEntry(req, actorOf(req), id(req), input.body(req, linkedinMeasurementEntrySchema)) }, { status: 201 }));

  return { router, service };
}
