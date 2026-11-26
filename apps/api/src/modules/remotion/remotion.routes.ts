import express, { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { VIDEO_OBJECTIVE_LIMITS } from '@mp/shared';
import {
  objectIdSchema,
  sceneRegenerateSchema,
  scenesSaveSchema,
  scriptRestoreSchema,
  scriptSaveSchema,
  videoAiAltHookSchema,
  videoAttachSchema,
  videoChecklistSchema,
  videoExportQuerySchema,
  videoMeasurementEntrySchema,
  videoOpportunityListSchema,
  videoOpportunityStatusSchema,
  videoPublicationSchema,
  videoPublishPrepSchema,
  videoRenderSchema,
  videoReviewRequestSchema,
  videoScriptAiSchema,
  videoSuggestionStatusSchema,
  videoTargetSchema,
  scenePlanBuildSchema,
  sceneFitSchema,
} from '@mp/validators';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import type { AiModule } from '../ai/ai.routes';
import { RemotionService, type RemotionActor } from './remotion.service';

const idParam = z.object({ id: objectIdSchema }).strict();
const suggestionParam = z.object({ id: objectIdSchema, suggestionId: objectIdSchema }).strict();
const sceneParam = z.object({ id: objectIdSchema, sceneId: z.string().regex(/^[a-z0-9-]{1,40}$/) }).strict();
const assetParam = z.object({ id: objectIdSchema, assetId: z.string().regex(/^[a-z0-9-]{1,40}$/) }).strict();
const renderParam = z.object({ id: objectIdSchema, index: z.coerce.number().int().min(0).max(1000) }).strict();
const altParam = z.object({ id: objectIdSchema, suggestionId: objectIdSchema }).strict();

/**
 * /api/v1/remotion: the Remotion video objective (Phase 5). Authentication, organization and content
 * permissions apply to everything (enforced in the service). AI and research starters share a per-member
 * limiter; renders have their own stricter one. Nothing here publishes: publication is recorded by a person.
 */
export function createRemotionRouter(ctx: AppContext, ai: AiModule, options: { aiPerMinute?: number; renderPerMinute?: number } = {}) {
  const service = new RemotionService(ctx, ai);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const actorOf = (req: Request): RemotionActor => ({ tenant: requireTenant(req), userId: new Types.ObjectId(String(requireAuth(req).userId)) });
  const memberKey = (req: Request) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}`;
  const heavy: RequestHandler = createRateLimiter('remotion-ai', { windowMs: 60_000, limit: options.aiPerMinute ?? 12, keyGenerator: memberKey }, ctx.redis);
  const renderLimit: RequestHandler = createRateLimiter('remotion-render', { windowMs: 60_000, limit: options.renderPerMinute ?? 5, keyGenerator: memberKey }, ctx.redis);
  const id = (req: Request) => input.params(req, idParam).id;

  // Opportunities
  router.post('/opportunities/generate', heavy, async (req, res) => sendSuccess(res, await service.generateOpportunities(req, actorOf(req), input.body(req, videoTargetSchema)), { status: 201 }));
  router.get('/opportunities', async (req, res) => {
    const { items, meta, batchId, batches } = await service.listOpportunities(actorOf(req), input.query(req, videoOpportunityListSchema));
    sendSuccess(res, { items, batchId, batches }, { meta });
  });
  router.get('/library-overlap', async (req, res) => {
    const q = input.query(req, z.object({ q: z.string().trim().min(2).max(120), place: z.string().trim().max(120).optional() }).strict());
    sendSuccess(res, await service.libraryOverlap(actorOf(req), q.q, q.place));
  });
  router.patch('/opportunities/:id', async (req, res) => sendSuccess(res, { opportunity: await service.setOpportunityStatus(actorOf(req), id(req), input.body(req, videoOpportunityStatusSchema).status) }));
  router.post('/opportunities/:id/objective', async (req, res) => sendSuccess(res, { objective: await service.createObjectiveFromOpportunity(req, actorOf(req), id(req)) }, { status: 201 }));
  router.post('/opportunities/:id/attach', async (req, res) => sendSuccess(res, { objective: await service.attachOpportunity(req, actorOf(req), id(req), input.body(req, videoAttachSchema).objectiveId) }));

  // One video objective: research and strategy
  router.post('/:id/research', heavy, async (req, res) => sendSuccess(res, await service.startResearch(req, actorOf(req), id(req)), { status: 202 }));
  router.post('/:id/strategy/generate', heavy, async (req, res) => sendSuccess(res, await service.generateStrategy(req, actorOf(req), id(req)), { status: 202 }));
  router.get('/:id/strategy/status', async (req, res) => sendSuccess(res, await service.strategyStatus(actorOf(req), id(req))));

  // The project, script and suggestions
  router.get('/:id/project', async (req, res) => sendSuccess(res, await service.project(actorOf(req), id(req))));
  router.get('/:id/script', async (req, res) => sendSuccess(res, await service.script(actorOf(req), id(req))));
  router.put('/:id/script', async (req, res) => {
    const b = input.body(req, scriptSaveSchema);
    sendSuccess(res, await service.saveScriptSections(req, actorOf(req), id(req), b.sections, b.version));
  });
  router.post('/:id/script/generate', heavy, async (req, res) => sendSuccess(res, { suggestion: await service.generateScript(req, actorOf(req), id(req), input.body(req, z.object({ instruction: z.string().trim().max(600).optional() }).strict()).instruction) }, { status: 202 }));
  router.post('/:id/script/ai-edit', heavy, async (req, res) => sendSuccess(res, { suggestion: await service.requestScriptEdit(req, actorOf(req), id(req), input.body(req, videoScriptAiSchema)) }, { status: 202 }));
  router.post('/:id/script/restore', async (req, res) => sendSuccess(res, await service.restoreScript(req, actorOf(req), id(req), input.body(req, scriptRestoreSchema).versionNumber)));
  router.get('/:id/suggestions', async (req, res) => sendSuccess(res, await service.suggestions(actorOf(req), id(req))));
  router.patch('/:id/suggestions/:suggestionId', async (req, res) => {
    const p = input.params(req, suggestionParam);
    sendSuccess(res, await service.setSuggestionStatus(req, actorOf(req), p.id, p.suggestionId, input.body(req, videoSuggestionStatusSchema).status));
  });
  router.post('/:id/suggestions/:suggestionId/use-hook', async (req, res) => {
    const p = input.params(req, altParam);
    sendSuccess(res, await service.useAlternativeHook(req, actorOf(req), p.id, p.suggestionId, input.body(req, videoAiAltHookSchema).index));
  });

  // Scenes
  router.get('/:id/scenes', async (req, res) => sendSuccess(res, await service.scenes(actorOf(req), id(req))));
  router.post('/:id/scenes/build', async (req, res) => sendSuccess(res, await service.buildScenes(req, actorOf(req), id(req), input.body(req, scenePlanBuildSchema).replace), { status: 201 }));
  router.put('/:id/scenes', async (req, res) => {
    const b = input.body(req, scenesSaveSchema);
    sendSuccess(res, await service.saveScenes(req, actorOf(req), id(req), b.scenes, b.version));
  });
  router.post('/:id/scenes/fit', async (req, res) => sendSuccess(res, await service.fitScenes(req, actorOf(req), id(req), input.body(req, sceneFitSchema).targetSec)));
  router.post('/:id/scenes/ai-plan', heavy, async (req, res) => sendSuccess(res, await service.aiPlan(req, actorOf(req), id(req)), { status: 202 }));
  router.post('/:id/scenes/:sceneId/regenerate', heavy, async (req, res) => {
    const p = input.params(req, sceneParam);
    sendSuccess(res, { suggestion: await service.regenerateScene(req, actorOf(req), p.id, p.sceneId, input.body(req, sceneRegenerateSchema).instruction) }, { status: 202 });
  });

  // Assets (images used by scenes and the thumbnail)
  router.post('/:id/assets', express.raw({ type: () => true, limit: VIDEO_OBJECTIVE_LIMITS.assetBytes + 1024 }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw Errors.badRequest('Send the image as the request body.');
    let name = 'image';
    try {
      name = req.get('x-file-name') ? decodeURIComponent(req.get('x-file-name')!) : name;
    } catch {
      throw Errors.badRequest('Invalid file name');
    }
    const source = String(req.get('x-asset-source') ?? 'FILM').slice(0, 20);
    const license = decodeURIComponentSafe(req.get('x-asset-license') ?? '');
    sendSuccess(res, await service.addAsset(req, actorOf(req), id(req), name, req.body, source, license), { status: 201 });
  });
  router.get('/:id/assets/:assetId/file', async (req, res) => {
    const p = input.params(req, assetParam);
    const f = await service.assetFile(actorOf(req), p.id, p.assetId);
    res.setHeader('Content-Type', f.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `inline; filename="${f.fileName.replace(/[^\w.-]/g, '_')}"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.end(f.data);
  });
  router.delete('/:id/assets/:assetId', async (req, res) => {
    const p = input.params(req, assetParam);
    sendSuccess(res, await service.removeAsset(req, actorOf(req), p.id, p.assetId));
  });

  // Production
  router.get('/:id/production', async (req, res) => sendSuccess(res, await service.production(actorOf(req), id(req))));
  router.post('/:id/production/render', renderLimit, async (req, res) => sendSuccess(res, await service.render(req, actorOf(req), id(req), input.body(req, videoRenderSchema).version), { status: 202 }));
  router.get('/:id/renders/:index/file', async (req, res) => {
    const p = input.params(req, renderParam);
    const file = await service.renderFile(actorOf(req), p.id, p.index);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `inline; filename="video-${p.id}-${p.index}.mp4"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.end(file.data);
  });

  // Review, publishing, measurement
  router.post('/:id/review/request', async (req, res) => sendSuccess(res, { objective: await service.requestReview(req, actorOf(req), id(req), input.body(req, videoReviewRequestSchema).note) }));
  router.post('/:id/review/checklist', async (req, res) => sendSuccess(res, await service.setChecklist(req, actorOf(req), id(req), input.body(req, videoChecklistSchema).items)));
  router.post('/:id/review/reopen', async (req, res) => sendSuccess(res, { objective: await service.reopenApproved(req, actorOf(req), id(req)) }));
  router.get('/:id/publishing', async (req, res) => sendSuccess(res, await service.publishing(actorOf(req), id(req))));
  router.put('/:id/publishing/prep', async (req, res) => sendSuccess(res, await service.savePrep(req, actorOf(req), id(req), input.body(req, videoPublishPrepSchema))));
  router.post('/:id/publishing/publication', async (req, res) => sendSuccess(res, await service.recordPublication(req, actorOf(req), id(req), input.body(req, videoPublicationSchema)), { status: 201 }));
  router.get('/:id/export', async (req, res) => {
    const f = await service.export(req, actorOf(req), id(req), input.query(req, videoExportQuerySchema).kind);
    res.setHeader('Content-Type', `${f.contentType}; charset=utf-8`);
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename.replace(/[^\w.-]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(f.content);
  });
  router.get('/:id/measurement', async (req, res) => sendSuccess(res, await service.measurement(actorOf(req), id(req))));
  router.post('/:id/measurement/entries', async (req, res) => sendSuccess(res, { objective: await service.addMeasurementEntry(req, actorOf(req), id(req), input.body(req, videoMeasurementEntrySchema)) }, { status: 201 }));

  return { router, service };
}

function decodeURIComponentSafe(v: string) {
  try {
    return decodeURIComponent(v).slice(0, 300);
  } catch {
    return '';
  }
}
