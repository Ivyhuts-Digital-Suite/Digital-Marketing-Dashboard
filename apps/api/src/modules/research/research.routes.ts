import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { PERMISSIONS } from '@mp/shared';
import {
  competitorPatternsParamSchema,
  findingVerifySchema,
  insightInventoryQuerySchema,
  insightLocationsQuerySchema,
  intakeListQuerySchema,
  intakeUpdateSchema,
  intakeWriteSchema,
  objectIdSchema,
  researchLinkSchema,
  researchListQuerySchema,
  researchRefreshSchema,
  researchRenameSchema,
  researchSessionCreateSchema,
  researchSettingsUpdateSchema,
} from '@mp/validators';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import { requirePermission } from '../../middleware/require-permission';
import type { AiModule } from '../ai/ai.routes';
import { IntakeService } from './intake.service';
import { ResearchService, type ResearchActor } from './research.service';
import type { ResearchProvider } from './providers';

const idParam = z.object({ id: objectIdSchema }).strict();
const findingParam = z.object({ id: objectIdSchema, findingId: z.string().regex(/^[A-Za-z0-9]{1,12}$/) }).strict();
const probeQuery = z.object({ probe: z.enum(['1', 'true']).optional() }).strict();

/**
 * /api/v1/research: the shared intelligence service (research sessions, providers' availability,
 * Ivyhuts Insight data, competitor patterns, country and intake intelligence, research settings).
 * Everything is organization-scoped. Reading needs `intelligence:read`; creating, refreshing,
 * verifying and changing settings need `intelligence:manage` (AI synthesis also needs `ai:use`).
 */
export function createResearchRouter(ctx: AppContext, ai: AiModule, extraProviders: ResearchProvider[] = [], options: { runsPerMinute?: number } = {}) {
  const service = new ResearchService(ctx, ai, extraProviders);
  const intake = new IntakeService(ctx);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx), requirePermission(PERMISSIONS.INTELLIGENCE_READ));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const actorOf = (req: Request): ResearchActor => ({ tenant: requireTenant(req), userId: new Types.ObjectId(String(requireAuth(req).userId)) });
  const org = (req: Request) => requireTenant(req).organizationId;
  const memberKey = (req: Request) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}`;
  const runLimiter: RequestHandler = createRateLimiter('research-run', { windowMs: 60_000, limit: options.runsPerMinute ?? 6, keyGenerator: memberKey }, ctx.redis);
  const id = (req: Request) => input.params(req, idParam).id;

  router.get('/availability', async (req, res) => sendSuccess(res, await service.availability(actorOf(req))));
  router.get('/settings', async (req, res) => sendSuccess(res, { settings: await service.settings(org(req)) }));
  router.patch('/settings', async (req, res) => sendSuccess(res, { settings: await service.updateSettings(req, actorOf(req), input.body(req, researchSettingsUpdateSchema)) }));

  // Sessions
  router.get('/sessions', async (req, res) => {
    const { items, meta } = await service.list(actorOf(req), input.query(req, researchListQuerySchema));
    sendSuccess(res, { items }, { meta });
  });
  router.post('/sessions', runLimiter, async (req, res) => sendSuccess(res, { session: await service.create(req, actorOf(req), input.body(req, researchSessionCreateSchema)) }, { status: 202 }));
  router.get('/sessions/:id', async (req, res) => sendSuccess(res, { session: await service.get(actorOf(req), id(req)) }));
  router.patch('/sessions/:id', async (req, res) => {
    const b = input.body(req, researchRenameSchema);
    sendSuccess(res, { session: await service.rename(actorOf(req), id(req), b.title, b.version) });
  });
  router.post('/sessions/:id/refresh', runLimiter, async (req, res) => sendSuccess(res, { session: await service.refresh(req, actorOf(req), id(req), input.body(req, researchRefreshSchema).synthesize) }, { status: 202 }));
  router.post('/sessions/:id/synthesize', runLimiter, async (req, res) => sendSuccess(res, { session: await service.requestSynthesis(req, actorOf(req), id(req)) }, { status: 202 }));
  router.post('/sessions/:id/link', async (req, res) => sendSuccess(res, { session: await service.link(req, actorOf(req), id(req), input.body(req, researchLinkSchema)) }));
  router.post('/sessions/:id/findings/:findingId/verify', async (req, res) => {
    const p = input.params(req, findingParam);
    input.body(req, findingVerifySchema);
    sendSuccess(res, { session: await service.verifyFinding(req, actorOf(req), p.id, p.findingId) });
  });

  // Country and intake intelligence
  router.get('/intake', async (req, res) => {
    const q = input.query(req, intakeListQuerySchema);
    sendSuccess(res, await intake.overview(actorOf(req), q.country, q.university));
  });
  router.post('/intake', async (req, res) => sendSuccess(res, { record: await intake.create(req, actorOf(req), input.body(req, intakeWriteSchema)) }, { status: 201 }));
  router.put('/intake/:id', async (req, res) => {
    const b = input.body(req, intakeUpdateSchema);
    sendSuccess(res, { record: await intake.update(req, actorOf(req), id(req), b.record, b.version) });
  });
  router.delete('/intake/:id', async (req, res) => {
    await intake.remove(req, actorOf(req), id(req));
    sendSuccess(res, { deleted: true });
  });

  // Ivyhuts Insight data (read-only, fetched from the website on demand)
  router.get('/insight/status', async (req, res) => sendSuccess(res, await service.registry.insight.status(org(req), Boolean(input.query(req, probeQuery).probe))));
  // `fresh=1` skips the five-minute memory cache and reads the website again.
  router.get('/insight/locations', async (req, res) => {
    const { fresh, ...q } = input.query(req, insightLocationsQuerySchema);
    if (fresh) service.registry.insight.invalidate(org(req));
    sendSuccess(res, await service.registry.insight.locations(org(req), q));
  });
  router.get('/insight/inventory', async (req, res) => {
    const { fresh, ...q } = input.query(req, insightInventoryQuerySchema);
    if (fresh) service.registry.insight.invalidate(org(req));
    sendSuccess(res, await service.registry.insight.inventory(org(req), q));
  });

  // Competitor Intelligence (existing data, reusable shape)
  router.get('/competitors', async (req, res) => sendSuccess(res, await service.registry.competitors.overview(org(req))));
  router.get('/competitors/:id/patterns', async (req, res) => sendSuccess(res, await service.registry.competitors.patterns(org(req), input.params(req, competitorPatternsParamSchema).id)));

  return { router, service, intake };
}
