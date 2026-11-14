import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { INTEGRATION_PROVIDERS, PERMISSIONS, stateMatches, type OpportunityKind, type Permission } from '@mp/shared';
import type { OptimizationRunDto } from '@mp/types';
import {
  optimizationActionCreateSchema,
  optimizationActionsQuerySchema,
  optimizationApproveSchema,
  optimizationDecisionSchema,
  optimizationRunCreateSchema,
  optimizationRunsQuerySchema,
  optimizationSettingsSchema,
} from '@mp/validators';
import { z } from 'zod';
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
import { CampaignModel, type Campaign } from '../integrations/models/ad-entities.model';
import { IntegrationModel } from '../integrations/models/integration.model';
import { UserModel } from '../users/user.model';
import { OptimizationActionService } from './actions.service';
import { OptimizationRunModel, type OptimizationRun } from './models';

const P = PERMISSIONS;
const idParam = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ID') }).strict();
const versionBody = z.object({ version: z.number().int().min(0) }).strict();

export function createOptimizationModule(ctx: AppContext) {
  return { actions: new OptimizationActionService(ctx) };
}
export type OptimizationModule = ReturnType<typeof createOptimizationModule>;

/** Serializes a run; each proposed change says whether it can still be executed and why not. */
async function runDto(ctx: AppContext, actor: AiActor, run: OptimizationRun): Promise<OptimizationRunDto> {
  const campaignIds = [...new Set(run.opportunities.map((o) => String(o.campaign.id)))].map((id) => new Types.ObjectId(id));
  const [campaigns, creator] = await Promise.all([
    CampaignModel.find({ organizationId: actor.tenant.organizationId, _id: { $in: campaignIds } }).lean<Campaign[]>(),
    run.createdBy ? UserModel.findById(run.createdBy, { name: 1 }).lean() : null,
  ]);
  const integrations = await IntegrationModel.find({ organizationId: actor.tenant.organizationId, _id: { $in: [...new Set(campaigns.map((c) => String(c.integrationId)))] } }, { scopes: 1, status: 1 }).lean();
  const writers = new Map(await Promise.all(INTEGRATION_PROVIDERS.map(async (p) => [p, await ctx.integrations.providers.forOrg(p, actor.tenant.organizationId)] as const)));
  const reasons = new Map(await Promise.all(INTEGRATION_PROVIDERS.map(async (p) => [p, await ctx.integrations.providers.unavailableReasonFor(p, actor.tenant.organizationId)] as const)));
  const byKind: Partial<Record<OpportunityKind, number>> = {};
  for (const o of run.opportunities) byKind[o.kind] = (byKind[o.kind] ?? 0) + 1;
  return {
    id: String(run._id),
    range: run.range,
    comparison: run.comparison,
    createdAt: run.createdAt.toISOString(),
    createdBy: run.createdBy ? { id: String(run.createdBy), name: creator?.name ?? 'Former member' } : null,
    crmOutcomesIncluded: run.crmOutcomesIncluded,
    notes: run.notes,
    dataQuality: run.dataQuality,
    counts: { opportunities: run.opportunities.length, withAction: run.opportunities.filter((o) => o.actionId).length, byKind },
    explanation: run.explanation ? { summary: run.explanation.summary, provider: run.explanation.provider as OptimizationRunDto['explanation'] extends infer E ? (E extends { provider: infer X } ? X : never) : never, model: run.explanation.model, executionId: run.explanation.executionId ? String(run.explanation.executionId) : null, contextVersion: null, generatedAt: run.explanation.generatedAt.toISOString(), fallbackFrom: run.explanation.fallbackFrom } : null,
    dataFreshness: run.dataFreshness ? run.dataFreshness.toISOString() : null,
    opportunities: run.opportunities.map((o) => {
      const campaign = campaigns.find((c) => c._id.equals(o.campaign.id));
      let executable = false;
      let reason: string | null = null;
      if (o.proposedChange) {
        const integration = campaign ? integrations.find((i) => i._id.equals(campaign.integrationId)) : undefined;
        const writer = campaign ? writers.get(campaign.provider)?.writer : undefined;
        if (!campaign) reason = 'The campaign no longer exists.';
        else if (!writer) reason = reasons.get(campaign.provider) ?? 'This provider does not support campaign changes.';
        else if (!integration || integration.status !== 'ACTIVE') reason = 'The ad platform connection is not active.';
        else {
          const support = writer.support(o.proposedChange.type, { scopes: integration.scopes ?? [], campaign });
          const current = { status: campaign.status === 'ACTIVE' || campaign.status === 'PAUSED' ? campaign.status : ('UNKNOWN' as const), dailyBudgetMicros: campaign.budget?.type === 'DAILY' ? campaign.budget.amountMicros : null };
          if (!support.supported) reason = support.reason;
          else if (!stateMatches(o.proposedChange.type, current, o.proposedChange.before)) reason = 'The campaign changed since this analysis. Run a new analysis.';
          else executable = true;
        }
      }
      return {
        id: o.id,
        kind: o.kind,
        priority: o.priority,
        title: o.title,
        campaign: { id: String(o.campaign.id), externalId: o.campaign.externalId, name: o.campaign.name, provider: o.campaign.provider, adAccountId: String(o.campaign.adAccountId), accountName: o.campaign.accountName, accountExternalId: o.campaign.accountExternalId, currency: o.campaign.currency, status: campaign?.status ?? o.campaign.status },
        observation: o.observation,
        metrics: o.metrics,
        evidence: o.evidence,
        estimate: o.estimate,
        assumptions: o.assumptions,
        risks: o.risks,
        confidence: o.confidence,
        proposedChange: o.proposedChange ? { ...o.proposedChange, executable, notExecutableReason: reason } : null,
        actionId: o.actionId ? String(o.actionId) : null,
        ai: o.ai,
      };
    }),
  };
}

/**
 * /api/v1/optimization — optimization analyses, proposed actions, approval, execution history
 * and safety settings. Execution happens only in the worker after an explicit approval.
 */
export function createOptimizationRouter(ctx: AppContext, module: OptimizationModule, ai: AiModule) {
  const { actions } = module;
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx));
  const can = (...p: Permission[]) => requirePermission(...p);
  const actorOf = (req: Request): AiActor => {
    const tenant = requireTenant(req);
    const userId = new Types.ObjectId(String(requireAuth(req).userId));
    return { tenant, viewer: crmViewer(tenant, userId), userId };
  };
  const idOf = (req: Request) => input.params(req, idParam).id;
  // Decisions and proposals are rate limited per member.
  const decisionLimiter: RequestHandler = createRateLimiter('optimization-decision', { windowMs: 60_000, limit: 60, keyGenerator: (req) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}` }, ctx.redis);

  const findRun = async (actor: AiActor, id: string) => {
    const run = await OptimizationRunModel.findOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId }).lean<OptimizationRun>();
    // Runs that used organization-wide CRM outcomes are hidden from members without org-wide CRM access.
    if (!run || (run.crmOutcomesIncluded && !actor.viewer.all)) throw Errors.notFound('Optimization run');
    return run;
  };

  router.get('/overview', can(P.OPTIMIZATION_READ), async (req, res) => {
    const actor = actorOf(req);
    const latest = await OptimizationRunModel.findOne({ organizationId: actor.tenant.organizationId, ...(!actor.viewer.all && { crmOutcomesIncluded: false }) }, { range: 1, createdAt: 1, opportunities: 1 }).sort({ createdAt: -1 }).lean<OptimizationRun>();
    sendSuccess(res, {
      settings: await actions.settings.dto(actor.tenant.organizationId),
      latestRun: latest ? { id: String(latest._id), createdAt: latest.createdAt.toISOString(), range: latest.range, opportunities: latest.opportunities.length } : null,
      counts: await actions.counts(actor.tenant.organizationId),
    });
  });

  // ── Runs ───────────────────────────────────────────────────────────────
  router.get('/runs', can(P.OPTIMIZATION_READ), async (req, res) => {
    const actor = actorOf(req);
    const q = input.query(req, optimizationRunsQuerySchema);
    const filter = { organizationId: actor.tenant.organizationId, ...(!actor.viewer.all && { crmOutcomesIncluded: false }) };
    const [items, total] = await Promise.all([
      OptimizationRunModel.find(filter, { range: 1, comparison: 1, createdAt: 1, createdBy: 1, opportunities: 1, crmOutcomesIncluded: 1 }).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<OptimizationRun[]>(),
      OptimizationRunModel.countDocuments(filter),
    ]);
    sendSuccess(res, { items: items.map((r) => ({ id: String(r._id), range: r.range, comparison: r.comparison, createdAt: r.createdAt.toISOString(), opportunities: r.opportunities.length, withProposal: r.opportunities.filter((o) => o.proposedChange).length, crmOutcomesIncluded: r.crmOutcomesIncluded })), total, page: q.page, limit: q.limit });
  });
  router.post('/runs', can(P.OPTIMIZATION_PROPOSE, P.CAMPAIGNS_READ), decisionLimiter, async (req, res) => {
    const actor = actorOf(req);
    const task = await ai.orchestrator.submit(req, actor, 'OPTIMIZATION', input.body(req, optimizationRunCreateSchema));
    sendSuccess(res, { task: await ai.admin.task(actor, String(task._id)) }, { status: 202 });
  });
  router.get('/runs/:id', can(P.OPTIMIZATION_READ), async (req, res) => {
    const actor = actorOf(req);
    sendSuccess(res, { run: await runDto(ctx, actor, await findRun(actor, idOf(req))) });
  });
  router.post('/runs/:id/explain', can(P.OPTIMIZATION_PROPOSE, P.AI_USE), decisionLimiter, async (req, res) => {
    const actor = actorOf(req);
    const run = await findRun(actor, idOf(req));
    const task = await ai.orchestrator.submit(req, actor, 'OPTIMIZATION_EXPLAIN', { runId: String(run._id) });
    sendSuccess(res, { task: await ai.admin.task(actor, String(task._id)) }, { status: 202 });
  });

  // ── Actions ────────────────────────────────────────────────────────────
  router.get('/actions', can(P.OPTIMIZATION_READ), async (req, res) => {
    const result = await actions.list(actorOf(req), input.query(req, optimizationActionsQuerySchema));
    sendSuccess(res, result);
  });
  router.get('/actions/:id', can(P.OPTIMIZATION_READ), async (req, res) => sendSuccess(res, { action: await actions.get(actorOf(req), idOf(req)) }));
  router.post('/actions', can(P.OPTIMIZATION_PROPOSE, P.CAMPAIGNS_READ), decisionLimiter, async (req, res) => {
    const actor = actorOf(req);
    const created = await actions.propose(req, actor, input.body(req, optimizationActionCreateSchema));
    sendSuccess(res, { action: await actions.get(actor, String(created._id)) }, { status: 201 });
  });
  router.post('/actions/:id/approve', can(P.OPTIMIZATION_APPROVE), decisionLimiter, async (req, res) => {
    const actor = actorOf(req);
    const body = input.body(req, optimizationApproveSchema);
    await actions.approve(req, actor, idOf(req), body);
    sendSuccess(res, { action: await actions.get(actor, idOf(req)) });
  });
  router.post('/actions/:id/reject', can(P.OPTIMIZATION_APPROVE), decisionLimiter, async (req, res) => {
    const actor = actorOf(req);
    await actions.reject(req, actor, idOf(req), input.body(req, optimizationDecisionSchema));
    sendSuccess(res, { action: await actions.get(actor, idOf(req)) });
  });
  router.post('/actions/:id/cancel', can(P.OPTIMIZATION_READ), decisionLimiter, async (req, res) => {
    const actor = actorOf(req);
    await actions.cancel(req, actor, idOf(req), input.body(req, optimizationDecisionSchema));
    sendSuccess(res, { action: await actions.get(actor, idOf(req)) });
  });
  router.post('/actions/:id/recheck', can(P.OPTIMIZATION_APPROVE), decisionLimiter, async (req, res) => {
    const actor = actorOf(req);
    await actions.recheck(req, actor, idOf(req));
    sendSuccess(res, { action: await actions.get(actor, idOf(req)) });
  });
  router.post('/actions/:id/release', can(P.OPTIMIZATION_APPROVE), decisionLimiter, async (req, res) => {
    const actor = actorOf(req);
    await actions.releaseUncertain(req, actor, idOf(req), input.body(req, optimizationDecisionSchema));
    sendSuccess(res, { action: await actions.get(actor, idOf(req)) });
  });
  router.post('/actions/:id/rollback', can(P.OPTIMIZATION_PROPOSE, P.CAMPAIGNS_READ), decisionLimiter, async (req, res) => {
    const actor = actorOf(req);
    const created = await actions.proposeRollback(req, actor, idOf(req), input.body(req, versionBody).version);
    sendSuccess(res, { action: await actions.get(actor, String(created._id)) }, { status: 201 });
  });

  // ── Settings ───────────────────────────────────────────────────────────
  router.get('/settings', can(P.OPTIMIZATION_READ), async (req, res) => sendSuccess(res, { settings: await actions.settings.dto(requireTenant(req).organizationId) }));
  router.put('/settings', can(P.OPTIMIZATION_SETTINGS_MANAGE), async (req, res) => {
    const actor = actorOf(req);
    sendSuccess(res, { settings: await actions.settings.update(req, actor.tenant.organizationId, actor.userId!, input.body(req, optimizationSettingsSchema)) });
  });
  return router;
}
