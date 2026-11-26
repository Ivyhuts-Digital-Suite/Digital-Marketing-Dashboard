import express, { Router, type Request, type RequestHandler, type Response } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { UGC_LIMITS, VIDEO_OBJECTIVE_LIMITS } from '@mp/shared';
import {
  objectIdSchema,
  scenePlanBuildSchema,
  ugcBriefGenerateSchema,
  ugcBriefRestoreSchema,
  ugcBriefSaveSchema,
  ugcClipsSaveSchema,
  ugcCompositionRestoreSchema,
  ugcCompositionSaveSchema,
  ugcFootageParamSchema,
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
  videoSuggestionStatusSchema,
  videoTargetSchema,
} from '@mp/validators';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import type { AiModule } from '../ai/ai.routes';
import type { RemotionActor } from './remotion.service';
import { UgcService } from './ugc.service';

const idParam = z.object({ id: objectIdSchema }).strict();
const suggestionParam = z.object({ id: objectIdSchema, suggestionId: objectIdSchema }).strict();
const assetParam = z.object({ id: objectIdSchema, assetId: z.string().regex(/^[a-z0-9-]{1,40}$/) }).strict();
const renderParam = z.object({ id: objectIdSchema, index: z.coerce.number().int().min(0).max(1000) }).strict();

/** Sends a file, honouring a single `Range` header so the browser can seek inside footage and renders. */
function sendRanged(req: Request, res: Response, data: Buffer, contentType: string, name: string) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `inline; filename="${name.replace(/[^\w.-]/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('Accept-Ranges', 'bytes');
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') ?? '');
  if (!m || (m[1] === '' && m[2] === '')) return void res.end(data);
  const size = data.length;
  let start = m[1] === '' ? size - Number(m[2]) : Number(m[1]);
  let end = m[1] === '' || m[2] === '' ? size - 1 : Number(m[2]);
  if (m[1] === '') end = size - 1;
  start = Math.max(0, start);
  end = Math.min(size - 1, end);
  if (!(start <= end) || start >= size) {
    res.status(416).setHeader('Content-Range', `bytes */${size}`);
    return void res.end();
  }
  res.status(206).setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  res.setHeader('Content-Length', String(end - start + 1));
  res.end(data.subarray(start, end + 1));
}

/**
 * /api/v1/ugc: the UGC video objective (Phase 6). Authentication, organization and content permissions apply to everything
 * (enforced in the service). AI and research starters share a per-member limiter, renders and footage uploads have their own.
 * Footage belongs to the organization; files are only streamed to its members and storage keys are never returned.
 */
export function createUgcRouter(ctx: AppContext, ai: AiModule, options: { aiPerMinute?: number; renderPerMinute?: number; uploadPerMinute?: number } = {}) {
  const service = new UgcService(ctx, ai);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const actorOf = (req: Request): RemotionActor => ({ tenant: requireTenant(req), userId: new Types.ObjectId(String(requireAuth(req).userId)) });
  const memberKey = (req: Request) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}`;
  const heavy: RequestHandler = createRateLimiter('ugc-ai', { windowMs: 60_000, limit: options.aiPerMinute ?? 12, keyGenerator: memberKey }, ctx.redis);
  const renderLimit: RequestHandler = createRateLimiter('ugc-render', { windowMs: 60_000, limit: options.renderPerMinute ?? 5, keyGenerator: memberKey }, ctx.redis);
  const uploadLimit: RequestHandler = createRateLimiter('ugc-upload', { windowMs: 60_000, limit: options.uploadPerMinute ?? 10, keyGenerator: memberKey }, ctx.redis);
  const id = (req: Request) => input.params(req, idParam).id;

  // Footage (organization level)
  router.get('/footage', async (req, res) => sendSuccess(res, await service.listFootage(actorOf(req))));
  router.post('/footage', uploadLimit, express.raw({ type: () => true, limit: UGC_LIMITS.footageBytes + 1024 }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw Errors.badRequest('Send the video as the request body.');
    let name = 'footage';
    try {
      name = req.get('x-file-name') ? decodeURIComponent(req.get('x-file-name')!) : name;
    } catch {
      throw Errors.badRequest('Invalid file name');
    }
    sendSuccess(res, await service.uploadFootage(req, actorOf(req), name, req.body), { status: 201 });
  });
  router.get('/footage/:footageId/file', async (req, res) => {
    const p = input.params(req, ugcFootageParamSchema.extend({ footageId: z.string().regex(/^[a-f0-9]{24}$/) }));
    const f = await service.footageFile(actorOf(req), p.footageId);
    sendRanged(req, res, f.data, f.contentType, f.fileName);
  });
  router.delete('/footage/:footageId', async (req, res) => {
    const p = input.params(req, z.object({ footageId: z.string().regex(/^[a-f0-9]{24}$/) }).strict());
    sendSuccess(res, await service.removeFootage(req, actorOf(req), p.footageId));
  });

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

  // One UGC objective: research, strategy
  router.post('/:id/research', heavy, async (req, res) => sendSuccess(res, await service.startResearch(req, actorOf(req), id(req)), { status: 202 }));
  router.post('/:id/strategy/generate', heavy, async (req, res) => sendSuccess(res, await service.generateStrategy(req, actorOf(req), id(req)), { status: 202 }));
  router.get('/:id/strategy/status', async (req, res) => sendSuccess(res, await service.strategyStatus(actorOf(req), id(req))));
  router.get('/:id/project', async (req, res) => sendSuccess(res, await service.project(actorOf(req), id(req))));

  // Creator brief
  router.get('/:id/brief', async (req, res) => sendSuccess(res, await service.brief(actorOf(req), id(req))));
  router.put('/:id/brief', async (req, res) => {
    const b = input.body(req, ugcBriefSaveSchema);
    sendSuccess(res, await service.saveBriefContent(req, actorOf(req), id(req), b.brief, b.version));
  });
  router.post('/:id/brief/seed', async (req, res) => sendSuccess(res, await service.seedBrief(req, actorOf(req), id(req)), { status: 201 }));
  router.post('/:id/brief/generate', heavy, async (req, res) => {
    const b = input.body(req, ugcBriefGenerateSchema);
    sendSuccess(res, { suggestion: await service.generateBrief(req, actorOf(req), id(req), b.section, b.instruction) }, { status: 202 });
  });
  router.post('/:id/brief/restore', async (req, res) => sendSuccess(res, await service.restoreBrief(req, actorOf(req), id(req), input.body(req, ugcBriefRestoreSchema).versionNumber)));
  router.get('/:id/suggestions', async (req, res) => sendSuccess(res, await service.suggestions(actorOf(req), id(req))));
  router.patch('/:id/suggestions/:suggestionId', async (req, res) => {
    const p = input.params(req, suggestionParam);
    sendSuccess(res, await service.setSuggestionStatus(req, actorOf(req), p.id, p.suggestionId, input.body(req, videoSuggestionStatusSchema).status));
  });

  // Footage selection and composition
  router.get('/:id/footage', async (req, res) => sendSuccess(res, await service.footageStep(actorOf(req), id(req))));
  router.put('/:id/clips', async (req, res) => {
    const b = input.body(req, ugcClipsSaveSchema);
    sendSuccess(res, await service.saveClips(req, actorOf(req), id(req), b.clips, b.version));
  });
  router.post('/:id/composition/build', async (req, res) => sendSuccess(res, await service.buildComposition(req, actorOf(req), id(req), input.body(req, scenePlanBuildSchema).replace), { status: 201 }));
  router.put('/:id/composition', async (req, res) => {
    const b = input.body(req, ugcCompositionSaveSchema);
    sendSuccess(res, await service.saveUgcScenes(req, actorOf(req), id(req), b.scenes, b.version));
  });
  router.post('/:id/composition/restore', async (req, res) => sendSuccess(res, await service.restoreComposition(req, actorOf(req), id(req), input.body(req, ugcCompositionRestoreSchema).versionNumber)));

  // Images for scenes (supporting and property imagery) and the thumbnail
  router.post('/:id/assets', express.raw({ type: () => true, limit: VIDEO_OBJECTIVE_LIMITS.assetBytes + 1024 }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw Errors.badRequest('Send the image as the request body.');
    let name = 'image';
    try {
      name = req.get('x-file-name') ? decodeURIComponent(req.get('x-file-name')!) : name;
    } catch {
      throw Errors.badRequest('Invalid file name');
    }
    let license = '';
    try {
      license = decodeURIComponent(req.get('x-asset-license') ?? '').slice(0, 300);
    } catch {
      license = '';
    }
    sendSuccess(res, await service.addAsset(req, actorOf(req), id(req), name, req.body, String(req.get('x-asset-source') ?? 'FILM').slice(0, 20), license), { status: 201 });
  });
  router.get('/:id/assets/:assetId/file', async (req, res) => {
    const p = input.params(req, assetParam);
    const f = await service.assetFile(actorOf(req), p.id, p.assetId);
    sendRanged(req, res, f.data, f.contentType, f.fileName);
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
    sendRanged(req, res, Buffer.from(file.data), 'video/mp4', `video-${p.id}-${p.index}.mp4`);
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
