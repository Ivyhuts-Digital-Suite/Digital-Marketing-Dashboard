import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { PERMISSIONS } from '@mp/shared';
import {
  blogGenerateSchema,
  calendarEntryCreateSchema,
  calendarEntryMoveSchema,
  calendarPlanQuerySchema,
  calendarQuerySchema,
  contentBriefCreateSchema,
  contentBriefDraftSchema,
  contentBriefGenerateSchema,
  contentBriefListQuerySchema,
  contentBriefUpdateSchema,
  contentCollectionCreateSchema,
  contentCollectionUpdateSchema,
  contentAssetCreateSchema,
  contentAssetGenerateSchema,
  contentCommentSchema,
  contentCreateSchema,
  contentLibraryQuerySchema,
  contentRegenerateSchema,
  contentReviewSchema,
  contentScheduleSchema,
  contentSettingsSchema,
  contentUpdateSchema,
  contentVariationsSchema,
  contentVersionParamSchema,
  socialGenerateSchema,
} from '@mp/validators';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import { requirePermission } from '../../middleware/require-permission';
import type { AiModule } from '../ai/ai.routes';
import type { AiActor } from '../ai/runtime/tenant';
import { crmViewer } from '../crm/access';
import { ContentBriefService } from './briefs.service';
import { enforceSourceApprovalInStudio } from '../objectives/content-eligibility';
import { ContentStudioService } from './content.service';

const P = PERMISSIONS;
const idParam = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ID') }).strict();
const versionBody = z.object({ version: z.number().int().min(0) }).strict();

/**
 * /api/v1/content-studio — Content Studio (M11). Every route resolves the organization and
 * member server-side, validates with Zod and checks permissions; generation is queued through the
 * M6 orchestrator (202 + task id). Nothing here publishes to an external platform.
 */
export function createContentStudioRouter(ctx: AppContext, ai: AiModule) {
  const service = new ContentStudioService(ctx, ai);
  enforceSourceApprovalInStudio();
  const briefs = new ContentBriefService(ctx, service);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx), requirePermission(P.CONTENT_READ));
  const can = (...p: Array<(typeof P)[keyof typeof P]>) => requirePermission(...p);
  const actorOf = (req: Request): AiActor => {
    const tenant = requireTenant(req);
    const userId = new Types.ObjectId(String(requireAuth(req).userId));
    return { tenant, viewer: crmViewer(tenant, userId), userId };
  };
  const memberKey = (req: Request) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}`;
  const generateLimiter: RequestHandler = createRateLimiter('content-generate', { windowMs: 60_000, limit: 10, keyGenerator: memberKey }, ctx.redis);
  const writeLimiter: RequestHandler = createRateLimiter('content-write', { windowMs: 60_000, limit: 120, keyGenerator: memberKey }, ctx.redis);
  const id = (req: Request) => input.params(req, idParam).id;

  // Overview, suggestions, performance
  router.get('/overview', async (req, res) => sendSuccess(res, await service.overview(actorOf(req))));
  router.get('/suggestions', async (req, res) => sendSuccess(res, await service.suggestions(actorOf(req))));
  router.get('/performance', can(P.CONTENT_PERFORMANCE_READ), async (req, res) => sendSuccess(res, await service.performance(actorOf(req))));

  // Generation (queued; 409 when no AI provider is available — nothing is fabricated)
  router.post('/generate/social', can(P.CONTENT_CREATE, P.CONTENT_GENERATE, P.AI_USE), generateLimiter, async (req, res) => {
    const out = await service.generate(req, actorOf(req), 'SOCIAL', input.body(req, socialGenerateSchema));
    sendSuccess(res, out, { status: 'replayed' in out ? 200 : 202 });
  });
  router.post('/generate/blog', can(P.CONTENT_CREATE, P.CONTENT_GENERATE, P.AI_USE), generateLimiter, async (req, res) => {
    const out = await service.generate(req, actorOf(req), 'BLOG', input.body(req, blogGenerateSchema));
    sendSuccess(res, out, { status: 'replayed' in out ? 200 : 202 });
  });

  // Items
  router.get('/items', async (req, res) => sendSuccess(res, await service.library(actorOf(req), input.query(req, contentLibraryQuerySchema))));
  router.post('/items', can(P.CONTENT_CREATE), writeLimiter, async (req, res) => {
    const actor = actorOf(req);
    const item = await service.createManual(req, actor, input.body(req, contentCreateSchema));
    sendSuccess(res, { item: await service.dto(actor, item) }, { status: 201 });
  });
  router.get('/items/:id', async (req, res) => {
    const actor = actorOf(req);
    const item = await service.dto(actor, await service.find(actor, id(req)));
    sendSuccess(res, { item });
  });
  router.patch('/items/:id', can(P.CONTENT_UPDATE), writeLimiter, async (req, res) => {
    const actor = actorOf(req);
    const item = await service.update(req, actor, id(req), input.body(req, contentUpdateSchema));
    sendSuccess(res, { item: await service.dto(actor, item) });
  });
  router.get('/items/:id/versions', async (req, res) => sendSuccess(res, { items: await service.versions(actorOf(req), id(req)) }));
  router.post('/items/:id/versions/:versionId/restore', can(P.CONTENT_UPDATE), writeLimiter, async (req, res) => {
    const actor = actorOf(req);
    const p = input.params(req, contentVersionParamSchema);
    const item = await service.restoreVersion(req, actor, p.id, p.versionId, input.body(req, versionBody).version);
    sendSuccess(res, { item: await service.dto(actor, item) });
  });
  router.get('/items/:id/history', async (req, res) => sendSuccess(res, { items: await service.history(actorOf(req), id(req)) }));
  router.post('/items/:id/review', writeLimiter, async (req, res) => {
    const actor = actorOf(req);
    const item = await service.review(req, actor, id(req), input.body(req, contentReviewSchema));
    sendSuccess(res, { item: await service.dto(actor, item) });
  });
  router.post('/items/:id/comments', writeLimiter, async (req, res) => {
    await service.comment(req, actorOf(req), id(req), input.body(req, contentCommentSchema).text);
    sendSuccess(res, { ok: true }, { status: 201 });
  });
  router.post('/items/:id/generate', can(P.CONTENT_UPDATE, P.CONTENT_GENERATE, P.AI_USE), generateLimiter, async (req, res) => {
    sendSuccess(res, await service.regenerateAll(req, actorOf(req), id(req), input.body(req, versionBody).version), { status: 202 });
  });
  router.post('/items/:id/regenerate', can(P.CONTENT_UPDATE, P.CONTENT_GENERATE, P.AI_USE), generateLimiter, async (req, res) => {
    sendSuccess(res, await service.regenerate(req, actorOf(req), id(req), input.body(req, contentRegenerateSchema)), { status: 202 });
  });
  router.post('/items/:id/variations', can(P.CONTENT_UPDATE, P.CONTENT_GENERATE, P.AI_USE), generateLimiter, async (req, res) => {
    sendSuccess(res, await service.variations(req, actorOf(req), id(req), input.body(req, contentVariationsSchema)), { status: 202 });
  });
  router.post('/items/:id/schedule', can(P.CONTENT_SCHEDULE), writeLimiter, async (req, res) => {
    const actor = actorOf(req);
    const item = await service.schedule(req, actor, id(req), input.body(req, contentScheduleSchema));
    sendSuccess(res, { item: await service.dto(actor, item) });
  });
  router.delete('/items/:id/schedule', can(P.CONTENT_SCHEDULE), writeLimiter, async (req, res) => {
    const actor = actorOf(req);
    sendSuccess(res, { item: await service.dto(actor, await service.unschedule(req, actor, id(req))) });
  });
  router.post('/items/:id/archive', can(P.CONTENT_DELETE), writeLimiter, async (req, res) => {
    const actor = actorOf(req);
    sendSuccess(res, { item: await service.dto(actor, await service.archive(req, actor, id(req))) });
  });
  router.post('/items/:id/restore', can(P.CONTENT_DELETE), writeLimiter, async (req, res) => {
    const actor = actorOf(req);
    sendSuccess(res, { item: await service.dto(actor, await service.restore(req, actor, id(req))) });
  });
  router.post('/items/:id/duplicate', can(P.CONTENT_CREATE), writeLimiter, async (req, res) => {
    const actor = actorOf(req);
    sendSuccess(res, { item: await service.dto(actor, await service.duplicate(req, actor, id(req))) }, { status: 201 });
  });

  // Assets (prompt-only; no media provider is integrated)
  router.get('/items/:id/assets', async (req, res) => sendSuccess(res, await service.assets(actorOf(req), id(req))));
  router.post('/items/:id/assets', can(P.CONTENT_ASSETS_MANAGE), writeLimiter, async (req, res) => {
    sendSuccess(res, { asset: await service.createAsset(req, actorOf(req), id(req), input.body(req, contentAssetCreateSchema)) }, { status: 201 });
  });
  router.post('/assets/:id/generate', can(P.CONTENT_ASSETS_MANAGE, P.MEDIA_GENERATE), generateLimiter, async (req, res) => {
    sendSuccess(res, { asset: await service.generateAsset(req, actorOf(req), id(req), input.body(req, contentAssetGenerateSchema)) }, { status: 202 });
  });
  router.post('/assets/:id/approve', can(P.CONTENT_APPROVE), writeLimiter, async (req, res) => sendSuccess(res, { asset: await service.approveAsset(req, actorOf(req), id(req)) }));
  router.get('/assets/:id/file', async (req, res) => {
    const file = await service.assetFile(actorOf(req), id(req));
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Generated files are data, never active content (SVG placeholders included).
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.end(file.data);
  });
  router.get('/media/status', async (req, res) => sendSuccess(res, await service.mediaStatus(actorOf(req))));
  router.delete('/assets/:id', can(P.CONTENT_ASSETS_MANAGE), writeLimiter, async (req, res) => {
    await service.archiveAsset(req, actorOf(req), id(req));
    sendSuccess(res, { ok: true });
  });

  // Calendar (internal only)
  router.get('/calendar', async (req, res) => sendSuccess(res, await service.calendar(actorOf(req), input.query(req, calendarQuerySchema))));
  router.get('/calendar/plan', can(P.CONTENT_SCHEDULE), async (req, res) => sendSuccess(res, await service.plan(actorOf(req), input.query(req, calendarPlanQuerySchema))));
  router.post('/calendar/entries', can(P.CONTENT_SCHEDULE), writeLimiter, async (req, res) => {
    sendSuccess(res, { entry: await service.createPlan(req, actorOf(req), input.body(req, calendarEntryCreateSchema)) }, { status: 201 });
  });
  router.patch('/calendar/entries/:id', can(P.CONTENT_SCHEDULE), writeLimiter, async (req, res) => {
    sendSuccess(res, { entry: await service.moveEntry(req, actorOf(req), id(req), input.body(req, calendarEntryMoveSchema)) });
  });
  router.delete('/calendar/entries/:id', can(P.CONTENT_SCHEDULE), writeLimiter, async (req, res) => {
    await service.deletePlan(req, actorOf(req), id(req));
    sendSuccess(res, { ok: true });
  });

  // Briefs (evidence is collected deterministically; generation goes through the orchestrator)
  router.get('/briefs', async (req, res) => sendSuccess(res, await briefs.list(actorOf(req), input.query(req, contentBriefListQuerySchema))));
  router.post('/briefs', can(P.CONTENT_CREATE), writeLimiter, async (req, res) => sendSuccess(res, { brief: await briefs.create(req, actorOf(req), input.body(req, contentBriefCreateSchema)) }, { status: 201 }));
  router.get('/briefs/:id', async (req, res) => sendSuccess(res, { brief: await briefs.get(actorOf(req), id(req)) }));
  router.patch('/briefs/:id', can(P.CONTENT_UPDATE), writeLimiter, async (req, res) => sendSuccess(res, { brief: await briefs.update(req, actorOf(req), id(req), input.body(req, contentBriefUpdateSchema)) }));
  router.post('/briefs/:id/evidence', can(P.CONTENT_UPDATE), writeLimiter, async (req, res) => sendSuccess(res, { brief: await briefs.refreshEvidence(req, actorOf(req), id(req), input.body(req, versionBody).version) }));
  router.post('/briefs/:id/archive', can(P.CONTENT_DELETE), writeLimiter, async (req, res) => sendSuccess(res, { brief: await briefs.setArchived(req, actorOf(req), id(req), true) }));
  router.post('/briefs/:id/restore', can(P.CONTENT_DELETE), writeLimiter, async (req, res) => sendSuccess(res, { brief: await briefs.setArchived(req, actorOf(req), id(req), false) }));
  router.post('/briefs/:id/generate', can(P.CONTENT_CREATE, P.CONTENT_GENERATE, P.AI_USE), generateLimiter, async (req, res) => {
    const out = await briefs.generate(req, actorOf(req), id(req), input.body(req, contentBriefGenerateSchema).clientRequestId);
    sendSuccess(res, out, { status: 'replayed' in out ? 200 : 202 });
  });
  router.post('/briefs/:id/draft', can(P.CONTENT_CREATE), writeLimiter, async (req, res) => {
    const actor = actorOf(req);
    const item = await briefs.draft(req, actor, id(req), input.body(req, contentBriefDraftSchema).title);
    sendSuccess(res, { item: await service.dto(actor, item) }, { status: 201 });
  });

  // Content plan from an accepted strategy (deterministic; creates draft briefs)
  router.post('/plans', can(P.CONTENT_CREATE), writeLimiter, async (req, res) => {
    sendSuccess(res, await briefs.planFromStrategy(req, actorOf(req), input.body(req, z.object({ strategyId: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ID') }).strict()).strategyId), { status: 201 });
  });

  // Collections
  router.get('/collections', async (req, res) => sendSuccess(res, { items: await briefs.collections(actorOf(req)) }));
  router.post('/collections', can(P.CONTENT_UPDATE), writeLimiter, async (req, res) => sendSuccess(res, { collection: await briefs.createCollection(req, actorOf(req), input.body(req, contentCollectionCreateSchema)) }, { status: 201 }));
  router.patch('/collections/:id', can(P.CONTENT_UPDATE), writeLimiter, async (req, res) => sendSuccess(res, { collection: await briefs.updateCollection(req, actorOf(req), id(req), input.body(req, contentCollectionUpdateSchema)) }));
  router.delete('/collections/:id', can(P.CONTENT_MANAGE), writeLimiter, async (req, res) => {
    await briefs.deleteCollection(req, actorOf(req), id(req));
    sendSuccess(res, { ok: true });
  });

  // Settings
  router.get('/settings', async (req, res) => sendSuccess(res, { settings: await service.settingsDto(requireTenant(req).organizationId) }));
  router.put('/settings', can(P.CONTENT_SETTINGS_MANAGE), writeLimiter, async (req, res) => {
    sendSuccess(res, { settings: await service.updateSettings(req, actorOf(req), input.body(req, contentSettingsSchema)) });
  });

  return router;
}
