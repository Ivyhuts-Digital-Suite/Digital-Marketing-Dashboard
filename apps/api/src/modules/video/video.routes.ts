import express, { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { PERMISSIONS } from '@mp/shared';
import { videoPlanUpdateSchema, videoProjectCreateSchema, videoReviewSchema, videoSopCreateSchema, videoSopUpdateSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import { requirePermission } from '../../middleware/require-permission';
import type { AiModule } from '../ai/ai.routes';
import type { AiActor } from '../ai/runtime/tenant';
import { crmViewer } from '../crm/access';
import { SOP_DOCUMENT_MAX_BYTES } from './sop-document';
import { VideoService } from './video.service';

const P = PERMISSIONS;
const idParam = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ID') }).strict();
const renderParam = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ID'), index: z.coerce.number().int().min(0).max(1000) }).strict();

/** /api/v1/video — SOPs, video projects, plans, renders and review (M13). */
export function createVideoRouter(ctx: AppContext, ai: AiModule) {
  const service = new VideoService(ctx, ai);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx), requirePermission(P.CONTENT_READ));
  const can = (...p: Array<(typeof P)[keyof typeof P]>) => requirePermission(...p);
  const actorOf = (req: Request): AiActor => {
    const tenant = requireTenant(req);
    const userId = new Types.ObjectId(String(requireAuth(req).userId));
    return { tenant, viewer: crmViewer(tenant, userId), userId };
  };
  const memberKey = (req: Request) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}`;
  const heavy: RequestHandler = createRateLimiter('video-heavy', { windowMs: 60_000, limit: 5, keyGenerator: memberKey }, ctx.redis);
  const id = (req: Request) => input.params(req, idParam).id;

  router.get('/sops', async (req, res) => sendSuccess(res, { items: await service.sops(actorOf(req)) }));
  router.post('/sops', can(P.CONTENT_SETTINGS_MANAGE), async (req, res) => {
    const b = input.body(req, videoSopCreateSchema);
    sendSuccess(res, { sop: await service.createSop(req, actorOf(req), b.template, b.brandName) }, { status: 201 });
  });
  router.patch('/sops/:id', can(P.CONTENT_SETTINGS_MANAGE), async (req, res) => sendSuccess(res, { sop: await service.updateSop(req, actorOf(req), id(req), input.body(req, videoSopUpdateSchema)) }));

  router.post('/sops/:id/document', can(P.CONTENT_SETTINGS_MANAGE), express.raw({ type: () => true, limit: SOP_DOCUMENT_MAX_BYTES }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw Errors.badRequest('Send the PDF as the request body.');
    let name = 'sop.pdf';
    try {
      name = req.get('x-file-name') ? decodeURIComponent(req.get('x-file-name')!) : name;
    } catch {
      throw Errors.badRequest('Invalid file name');
    }
    sendSuccess(res, { sop: await service.attachSopDocument(req, actorOf(req), id(req), name, req.body) }, { status: 201 });
  });
  router.get('/sops/:id/document', async (req, res) => {
    const { file, name } = await service.sopDocument(actorOf(req), id(req));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\w. -]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.data);
  });

  router.get('/projects', async (req, res) => sendSuccess(res, { items: await service.list(actorOf(req)) }));
  router.post('/projects', can(P.CONTENT_CREATE), async (req, res) => sendSuccess(res, { project: await service.create(req, actorOf(req), input.body(req, videoProjectCreateSchema)) }, { status: 201 }));
  router.get('/projects/:id', async (req, res) => sendSuccess(res, { project: await service.get(actorOf(req), id(req)) }));
  router.post('/projects/:id/plan', can(P.CONTENT_GENERATE, P.AI_USE, P.MEDIA_GENERATE), heavy, async (req, res) => sendSuccess(res, await service.plan(req, actorOf(req), id(req)), { status: 202 }));
  router.patch('/projects/:id/plan', can(P.CONTENT_UPDATE), async (req, res) => sendSuccess(res, { project: await service.updatePlan(req, actorOf(req), id(req), input.body(req, videoPlanUpdateSchema)) }));
  router.post('/projects/:id/render', can(P.MEDIA_GENERATE), heavy, async (req, res) => sendSuccess(res, { project: await service.render(req, actorOf(req), id(req)) }, { status: 202 }));
  router.post('/projects/:id/review', async (req, res) => sendSuccess(res, { project: await service.review(req, actorOf(req), id(req), input.body(req, videoReviewSchema)) }));
  router.get('/projects/:id/package', async (req, res) => sendSuccess(res, await service.productionPackage(actorOf(req), id(req))));
  router.get('/projects/:id/renders/:index/file', async (req, res) => {
    const p = input.params(req, renderParam);
    const file = await service.renderFile(actorOf(req), p.id, p.index);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `inline; filename="video-${p.id}-${p.index}.mp4"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.end(file.data);
  });
  return { router, service };
}
