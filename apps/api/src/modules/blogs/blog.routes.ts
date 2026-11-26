import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import {
  blogAiEditSchema,
  blogAttachSchema,
  blogDraftSchema,
  blogExportQuerySchema,
  blogMeasurementEntrySchema,
  blogOpportunityListSchema,
  blogOpportunityStatusSchema,
  blogOverlapQuerySchema,
  blogPublicationSchema,
  blogReviewRequestSchema,
  blogSuggestionStatusSchema,
  blogTargetSchema,
  objectIdSchema,
} from '@mp/validators';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import type { AiModule } from '../ai/ai.routes';
import { BlogService, type BlogActor } from './blog.service';

const idParam = z.object({ id: objectIdSchema }).strict();
const suggestionParam = z.object({ id: objectIdSchema, suggestionId: objectIdSchema }).strict();

/**
 * /api/v1/blogs: the Blog objective (Phase 4). Authentication, organization and per-type permissions
 * (content permissions, enforced in the service) apply to everything. Endpoints that start AI work or
 * research share a per-member limiter. Nothing here publishes: publication is recorded by a person.
 */
export function createBlogRouter(ctx: AppContext, ai: AiModule, options: { aiPerMinute?: number } = {}) {
  const service = new BlogService(ctx, ai);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const actorOf = (req: Request): BlogActor => ({ tenant: requireTenant(req), userId: new Types.ObjectId(String(requireAuth(req).userId)) });
  const memberKey = (req: Request) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}`;
  const heavy: RequestHandler = createRateLimiter('blog-ai', { windowMs: 60_000, limit: options.aiPerMinute ?? 12, keyGenerator: memberKey }, ctx.redis);
  const id = (req: Request) => input.params(req, idParam).id;

  // Opportunities
  router.post('/opportunities/generate', heavy, async (req, res) => sendSuccess(res, await service.generateOpportunities(req, actorOf(req), input.body(req, blogTargetSchema)), { status: 201 }));
  router.get('/opportunities', async (req, res) => {
    const { items, meta, batchId, batches } = await service.listOpportunities(actorOf(req), input.query(req, blogOpportunityListSchema));
    sendSuccess(res, { items, batchId, batches }, { meta });
  });
  router.get('/library-overlap', async (req, res) => {
    const q = input.query(req, blogOverlapQuerySchema);
    sendSuccess(res, await service.libraryOverlap(actorOf(req), q.q, q.place));
  });
  router.patch('/opportunities/:id', async (req, res) => sendSuccess(res, { opportunity: await service.setOpportunityStatus(actorOf(req), id(req), input.body(req, blogOpportunityStatusSchema).status) }));
  router.post('/opportunities/:id/objective', async (req, res) => sendSuccess(res, { objective: await service.createObjectiveFromOpportunity(req, actorOf(req), id(req)) }, { status: 201 }));
  router.post('/opportunities/:id/attach', async (req, res) => sendSuccess(res, { objective: await service.attachOpportunity(req, actorOf(req), id(req), input.body(req, blogAttachSchema).objectiveId) }));

  // One blog objective
  router.post('/:id/research', heavy, async (req, res) => sendSuccess(res, await service.startResearch(req, actorOf(req), id(req)), { status: 202 }));
  router.post('/:id/strategy/generate', heavy, async (req, res) => sendSuccess(res, await service.generateStrategy(req, actorOf(req), id(req)), { status: 202 }));
  router.get('/:id/strategy/status', async (req, res) => sendSuccess(res, await service.strategyStatus(actorOf(req), id(req))));
  router.post('/:id/draft', heavy, async (req, res) => sendSuccess(res, await service.createDraft(req, actorOf(req), id(req), input.body(req, blogDraftSchema).mode), { status: 201 }));
  router.get('/:id/content', async (req, res) => sendSuccess(res, await service.contentOf(actorOf(req), id(req))));
  router.post('/:id/ai-edit', heavy, async (req, res) => sendSuccess(res, { suggestion: await service.requestEdit(req, actorOf(req), id(req), input.body(req, blogAiEditSchema)) }, { status: 202 }));
  router.get('/:id/suggestions', async (req, res) => sendSuccess(res, await service.suggestions(actorOf(req), id(req))));
  router.patch('/:id/suggestions/:suggestionId', async (req, res) => {
    const p = input.params(req, suggestionParam);
    sendSuccess(res, await service.setSuggestionStatus(actorOf(req), p.id, p.suggestionId, input.body(req, blogSuggestionStatusSchema).status));
  });
  router.get('/:id/seo', async (req, res) => sendSuccess(res, await service.seo(actorOf(req), id(req))));
  router.post('/:id/review/request', async (req, res) => sendSuccess(res, { objective: await service.requestReview(req, actorOf(req), id(req), input.body(req, blogReviewRequestSchema).note) }));
  router.post('/:id/review/reopen', async (req, res) => sendSuccess(res, { objective: await service.reopenApproved(req, actorOf(req), id(req)) }));
  router.get('/:id/publishing', async (req, res) => sendSuccess(res, await service.publishing(actorOf(req), id(req))));
  router.get('/:id/export', async (req, res) => {
    const f = await service.export(req, actorOf(req), id(req), input.query(req, blogExportQuerySchema).format);
    res.setHeader('Content-Type', `${f.contentType}; charset=utf-8`);
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename.replace(/[^\w.-]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(f.content);
  });
  router.post('/:id/publication', async (req, res) => sendSuccess(res, await service.recordPublication(req, actorOf(req), id(req), input.body(req, blogPublicationSchema)), { status: 201 }));
  router.get('/:id/measurement', async (req, res) => sendSuccess(res, await service.measurement(actorOf(req), id(req))));
  router.post('/:id/measurement/entries', async (req, res) => sendSuccess(res, { objective: await service.addMeasurementEntry(req, actorOf(req), id(req), input.body(req, blogMeasurementEntrySchema)) }, { status: 201 }));

  return { router, service };
}
