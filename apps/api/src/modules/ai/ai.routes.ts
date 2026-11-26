import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { AI_PROVIDERS, AUDIT_ACTIONS, BRAIN_ITEM_KINDS, PERMISSIONS, type Permission } from '@mp/shared';
import {
  aiDocumentsQuerySchema,
  aiExecutionsQuerySchema,
  aiIdParamSchema,
  aiSettingsSchema,
  aiTasksQuerySchema,
  analysisCreateSchema,
  brainFieldVerifySchema,
  brainItemCreateSchema,
  brainItemUpdateSchema,
  brainItemVerifySchema,
  brainProfileUpdateSchema,
  brainSuggestSchema,
  documentDecisionSchema,
  recommendationDecisionSchema,
  recommendationsQuerySchema,
  researchCreateSchema,
  strategyCreateSchema,
  strategyReviseSchema,
} from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import { requirePermission } from '../../middleware/require-permission';
import { crmViewer } from '../crm/access';
import { AiOrchestrator } from './runtime/orchestrator';
import { AutopilotService } from './runtime/autopilot.service';
import { has, type AiActor } from './runtime/tenant';
import { AiAdminService } from './services/admin.service';
import { BrainService } from './services/brain.service';
import { AiDocumentsService } from './services/documents.service';

const P = PERMISSIONS;
const idOf = (req: Request) => input.params(req, aiIdParamSchema).id;

export function createAiModule(ctx: AppContext) {
  const orchestrator = new AiOrchestrator(ctx);
  return { orchestrator, autopilot: new AutopilotService(ctx, orchestrator), brain: new BrainService(ctx), documents: new AiDocumentsService(ctx), admin: new AiAdminService(ctx, orchestrator) };
}
export type AiModule = ReturnType<typeof createAiModule>;

/**
 * /api/v1/ai — Marketing Brain, research, strategies, analytics intelligence,
 * recommendations, tasks, executions, usage and settings. Every route resolves the
 * organization and member server-side; long AI work is queued (202) and polled via /ai/tasks.
 */
export function createAiRouter(ctx: AppContext, module: AiModule) {
  const { orchestrator, autopilot, brain, documents, admin } = module;
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx));
  const can = (...p: Permission[]) => requirePermission(...p);
  const actorOf = (req: Request): AiActor => {
    const tenant = requireTenant(req);
    const userId = new Types.ObjectId(String(requireAuth(req).userId));
    return { tenant, viewer: crmViewer(tenant, userId), userId };
  };
  // Task creation is rate limited per member (in addition to the organization's hourly limit and budget).
  const submitLimiter: RequestHandler = createRateLimiter('ai-submit', { windowMs: 60_000, limit: 20, keyGenerator: (req) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}` }, ctx.redis);
  const queued = async (res: Parameters<RequestHandler>[1], task: Awaited<ReturnType<typeof orchestrator.submit>>, req: Request) => {
    sendSuccess(res, { task: await admin.task(actorOf(req), String(task._id)) }, { status: 202 });
  };

  router.get('/status', can(P.AI_READ), async (req, res) => sendSuccess(res, await admin.status(actorOf(req))));

  // ── Marketing Brain ────────────────────────────────────────────────────────
  router.get('/brain', can(P.AI_READ), async (req, res) => sendSuccess(res, await brain.get(actorOf(req))));
  router.patch('/brain/profile', can(P.AI_MANAGE), async (req, res) => sendSuccess(res, await brain.updateProfile(req, actorOf(req), input.body(req, brainProfileUpdateSchema))));
  router.post('/brain/profile/verify', can(P.AI_MANAGE), async (req, res) => {
    const b = input.body(req, brainFieldVerifySchema);
    sendSuccess(res, await brain.verifyField(req, actorOf(req), b.field, b.state, b.version));
  });
  router.post('/brain/items', can(P.AI_MANAGE), async (req, res) => sendSuccess(res, await brain.createItem(req, actorOf(req), input.body(req, brainItemCreateSchema)), { status: 201 }));
  router.patch('/brain/items/:id', can(P.AI_MANAGE), async (req, res) => {
    await brain.updateItem(req, actorOf(req), idOf(req), input.body(req, brainItemUpdateSchema));
    sendSuccess(res, { updated: true });
  });
  router.post('/brain/items/:id/verify', can(P.AI_MANAGE), async (req, res) => {
    const b = input.body(req, brainItemVerifySchema);
    await brain.verifyItem(req, actorOf(req), idOf(req), b.state, b.version);
    sendSuccess(res, { updated: true });
  });
  router.delete('/brain/items/:id', can(P.AI_MANAGE), async (req, res) => {
    await brain.deleteItem(req, actorOf(req), idOf(req));
    sendSuccess(res, { deleted: true });
  });
  router.post('/brain/refresh', can(P.AI_USE), submitLimiter, async (req, res) => {
    const body = input.body(req, z.object({ force: z.boolean().optional() }).strict());
    await queued(res, await orchestrator.submit(req, actorOf(req), 'BRAIN_REFRESH', body), req);
  });
  router.post('/brain/suggest', can(P.AI_USE, P.AI_MANAGE), submitLimiter, async (req, res) => {
    await queued(res, await orchestrator.submit(req, actorOf(req), 'BRAIN_SUGGEST', input.body(req, brainSuggestSchema)), req);
  });

  // ── Research ───────────────────────────────────────────────────────────────
  router.get('/research', can(P.AI_READ), async (req, res) => sendSuccess(res, await documents.listResearch(actorOf(req), input.query(req, aiDocumentsQuerySchema))));
  router.post('/research', can(P.AI_USE, P.AI_RESEARCH_MANAGE), submitLimiter, async (req, res) => {
    await queued(res, await orchestrator.submit(req, actorOf(req), 'RESEARCH', input.body(req, researchCreateSchema)), req);
  });
  router.get('/research/:id', can(P.AI_READ), async (req, res) => sendSuccess(res, { report: await documents.research(actorOf(req), idOf(req)) }));
  router.post('/research/:id/decision', can(P.AI_RESEARCH_MANAGE), async (req, res) => {
    await documents.decide(req, actorOf(req), 'research', idOf(req), input.body(req, documentDecisionSchema));
    sendSuccess(res, { report: await documents.research(actorOf(req), idOf(req)) });
  });
  router.post('/research/:id/brain-items', can(P.AI_MANAGE), async (req, res) => {
    const b = input.body(req, z.object({ findingIndex: z.number().int().min(0).max(50), kind: z.enum(BRAIN_ITEM_KINDS) }).strict());
    sendSuccess(res, await brain.fromResearch(req, actorOf(req), idOf(req), b.findingIndex, b.kind), { status: 201 });
  });

  // ── Strategies ─────────────────────────────────────────────────────────────
  router.get('/strategies', can(P.AI_READ), async (req, res) => sendSuccess(res, await documents.listStrategies(actorOf(req), input.query(req, aiDocumentsQuerySchema))));
  router.post('/strategies', can(P.AI_USE, P.AI_STRATEGY_MANAGE), submitLimiter, async (req, res) => {
    // origin, assessmentId and limitations are set by the system for automatic generation; a member cannot claim them.
    const { origin: _origin, assessmentId: _assessment, limitations: _limits, ...body } = input.body(req, strategyCreateSchema);
    await queued(res, await orchestrator.submit(req, actorOf(req), 'STRATEGY', { ...body, origin: 'MANUAL' }), req);
  });
  router.get('/strategies/:id', can(P.AI_READ), async (req, res) => sendSuccess(res, await documents.strategy(actorOf(req), idOf(req))));
  router.post('/strategies/:id/revise', can(P.AI_USE, P.AI_STRATEGY_MANAGE), submitLimiter, async (req, res) => {
    const actor = actorOf(req);
    const { strategy } = await documents.strategy(actor, idOf(req));
    const b = input.body(req, strategyReviseSchema);
    if (b.version !== strategy.version) throw Errors.conflict('The strategy was changed by someone else. Reload and try again.');
    await queued(res, await orchestrator.submit(req, actor, 'STRATEGY_REVISION', { strategyId: strategy.id, instructions: b.instructions }), req);
  });
  router.post('/strategies/:id/decision', can(P.AI_READ), async (req, res) => {
    const actor = actorOf(req);
    const b = input.body(req, documentDecisionSchema);
    if (['submit', 'archive', 'reopen'].includes(b.action) && !has(actor.tenant, P.AI_STRATEGY_MANAGE)) throw Errors.forbidden('Managing strategies requires the strategy permission');
    await documents.decide(req, actor, 'strategy', idOf(req), b);
    sendSuccess(res, await documents.strategy(actor, idOf(req)));
  });
  router.get('/strategies/:id/export', can(P.AI_READ), async (req, res) => {
    const { filename, markdown } = await documents.exportStrategy(req, actorOf(req), idOf(req));
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(markdown);
  });

  // ── Analytics intelligence ─────────────────────────────────────────────────
  router.get('/analyses', can(P.AI_READ), async (req, res) => sendSuccess(res, await documents.listAnalyses(actorOf(req), input.query(req, aiDocumentsQuerySchema))));
  router.post('/analyses', can(P.AI_USE), submitLimiter, async (req, res) => {
    await queued(res, await orchestrator.submit(req, actorOf(req), 'ANALYSIS', input.body(req, analysisCreateSchema)), req);
  });
  router.get('/analyses/:id', can(P.AI_READ), async (req, res) => sendSuccess(res, { analysis: await documents.analysis(actorOf(req), idOf(req)) }));
  router.post('/analyses/:id/decision', can(P.AI_USE), async (req, res) => {
    await documents.decide(req, actorOf(req), 'analysis', idOf(req), input.body(req, documentDecisionSchema));
    sendSuccess(res, { analysis: await documents.analysis(actorOf(req), idOf(req)) });
  });

  // ── Autopilot ──────────────────────────────────────────────────────────────
  router.get('/autopilot', can(P.AI_READ), async (req, res) => sendSuccess(res, { autopilot: await autopilot.status(actorOf(req).tenant.organizationId) }));
  router.post('/autopilot/run', can(P.AI_USE, P.AI_RESEARCH_MANAGE), submitLimiter, async (req, res) => {
    const actor = actorOf(req);
    const result = await autopilot.run(actor.tenant.organizationId, { trigger: 'MANUAL', force: true, requestedBy: actor.userId });
    if (result.status === 'disabled') throw new AppError(409, 'CONFLICT', 'Autopilot is switched off in AI settings.');
    if (result.status === 'locked') throw new AppError(409, 'CONFLICT', 'An Autopilot cycle is already running for this organization.');
    await ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_AUTOPILOT_RUN, resourceType: 'AiSettings', metadata: { runId: result.runId, started: result.steps.filter((s) => s.outcome === 'started').map((s) => s.step) } });
    sendSuccess(res, { autopilot: await autopilot.status(actor.tenant.organizationId) }, { status: 202 });
  });

  // ── Recommendations ────────────────────────────────────────────────────────
  router.get('/recommendations', can(P.AI_READ), async (req, res) => sendSuccess(res, await documents.recommendations(actorOf(req), input.query(req, recommendationsQuerySchema))));
  router.post('/recommendations/:id/decision', can(P.AI_READ), async (req, res) => {
    const actor = actorOf(req);
    const b = input.body(req, recommendationDecisionSchema);
    if (['submit', 'archive', 'reopen', 'start', 'complete'].includes(b.action) && !has(actor.tenant, P.AI_USE)) throw Errors.forbidden('Managing recommendations requires AI access');
    sendSuccess(res, { recommendation: await documents.decideRecommendation(req, actor, idOf(req), b) });
  });

  // ── Tasks, executions, usage, settings ─────────────────────────────────────
  router.get('/tasks', can(P.AI_READ), async (req, res) => sendSuccess(res, { tasks: await admin.tasks(actorOf(req), input.query(req, aiTasksQuerySchema)) }));
  router.get('/tasks/:id', can(P.AI_READ), async (req, res) => sendSuccess(res, { task: await admin.task(actorOf(req), idOf(req)) }));
  router.post('/tasks/:id/cancel', can(P.AI_USE), async (req, res) => {
    const actor = actorOf(req);
    await orchestrator.cancel(req, actor, idOf(req), has(actor.tenant, P.AI_SETTINGS_MANAGE));
    sendSuccess(res, { task: await admin.task(actor, idOf(req)) });
  });
  router.get('/executions', can(P.AI_USAGE_READ), async (req, res) => sendSuccess(res, await admin.executions(actorOf(req), input.query(req, aiExecutionsQuerySchema))));
  router.get('/executions/:id/trace', can(P.AI_SETTINGS_MANAGE), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    sendSuccess(res, { trace: await admin.trace(req, actorOf(req), idOf(req)) });
  });
  router.get('/usage', can(P.AI_USAGE_READ), async (req, res) => sendSuccess(res, await admin.usage(actorOf(req))));
  router.get('/settings', can(P.AI_SETTINGS_MANAGE), async (req, res) => sendSuccess(res, { settings: await admin.settings(actorOf(req)) }));
  router.put('/settings', can(P.AI_SETTINGS_MANAGE), async (req, res) => sendSuccess(res, { settings: await admin.updateSettings(req, actorOf(req), input.body(req, aiSettingsSchema)) }));
  router.post('/providers/:provider/check', can(P.AI_SETTINGS_MANAGE), async (req, res) => {
    const { provider } = input.params(req, z.object({ provider: z.enum(AI_PROVIDERS) }).strict());
    sendSuccess(res, { check: await admin.checkProvider(req, actorOf(req), provider) });
  });

  return router;
}
