import { createHash, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { AI_AGENT_IDS, AUDIT_ACTIONS, estimateTokens, type AiAgentId, type AiErrorCategory, type AiTaskKind } from '@mp/shared';
import type { AppContext } from '../../../app-context';
import { AppError, Errors } from '../../../lib/errors';
import { analyticsAgentFor } from '../agents/analytics.agent';
import type { AgentDefinition, AgentServices } from '../agents/agent';
import { brainAgent } from '../agents/brain.agent';
import { researchAgentFor } from '../agents/research.agent';
import { strategyAgentFor } from '../agents/strategy.agent';
import { optimizationAgentFor } from '../../optimization/optimization.agent';
import { chatAgent } from '../../chat/chat.agent';
import { contentAgentFor } from '../../content-studio/content.agent';
import { AiContextService } from '../context/context.service';
import { BrainProfileModel } from '../models/brain.models';
import { AiExecutionModel, AiTaskModel, type AiTask } from '../models/runtime.models';
import { AiProviderError, safeErrorMessage } from '../providers/types';
import { AiToolRegistry } from '../tools/registry';
import { searchFor } from '../../settings/runtime';
import { AgentRun } from './agent-run';
import { AiBudgetService, type Reservation } from './budget.service';
import { actorForUser, has, systemActor, type AiActor } from './tenant';
import { objectiveSopInstructions } from '../../objectives/sop';

const LEASE_MS = 10 * 60_000;
const MAX_ATTEMPTS = 3;
const KIND_AGENT: Record<AiTaskKind, AiAgentId> = { RESEARCH: 'research', STRATEGY: 'strategy', STRATEGY_REVISION: 'strategy', ANALYSIS: 'analytics', BRAIN_REFRESH: 'brain', BRAIN_SUGGEST: 'brain', OPTIMIZATION: 'optimization', OPTIMIZATION_EXPLAIN: 'optimization', CHAT: 'chat', CONTENT_GENERATE: 'content', CONTENT_REGENERATE: 'content', CONTENT_VARIATIONS: 'content', COMPETITOR_SCAN: 'research', TREND_SCAN: 'research', VIDEO_PLAN: 'content', COMPETITOR_DISCOVERY: 'research', COMPETITOR_ANALYSIS: 'research', RESEARCH_SYNTHESIS: 'research', BLOG_STRATEGY: 'content', BLOG_EDIT: 'content', VIDEO_STRATEGY: 'content', VIDEO_SCRIPT: 'content', VIDEO_SCRIPT_EDIT: 'content', VIDEO_SCENE: 'content', UGC_STRATEGY: 'content', UGC_BRIEF: 'content', LINKEDIN_STRATEGY: 'content', LINKEDIN_EDIT: 'content', META_STRATEGY: 'content', GOOGLE_STRATEGY: 'content', GOOGLE_PROPOSAL: 'content' };
const BLOCKING: AiErrorCategory[] = ['BUDGET_EXCEEDED', 'LIMIT_EXCEEDED', 'PERMISSION', 'NOT_CONFIGURED'];

const stableJson = (v: unknown): string => (Array.isArray(v) ? `[${v.map(stableJson).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v));

/**
 * Central AI orchestrator. Requests are authorized against the server-side tenant context,
 * routed to a registered agent, stored as tasks and executed in the background. The model
 * never decides which organization, records, tools or provider it uses.
 */
export class AiOrchestrator {
  readonly agents: Record<AiAgentId, AgentDefinition>;
  readonly budget: AiBudgetService;
  readonly context: AiContextService;
  private readonly tools: AiToolRegistry;
  private readonly running = new Map<string, AbortController>();
  private readonly workerId = `ai-${process.pid}-${randomUUID().slice(0, 8)}`;

  constructor(private readonly ctx: AppContext) {
    this.agents = { research: researchAgentFor(ctx), strategy: strategyAgentFor(ctx), analytics: analyticsAgentFor(ctx), brain: brainAgent, optimization: optimizationAgentFor(ctx), chat: chatAgent, content: contentAgentFor(ctx) };
    this.budget = new AiBudgetService(ctx.config.ai);
    this.context = new AiContextService(ctx);
    this.tools = new AiToolRegistry(ctx);
    // Registries replaced after context creation (tests, scripts) still resolve per-organization settings.
    ctx.ai.providers.attach({ aiFor: (org) => ctx.services.aiFor(org) });
  }

  private async services(organizationId: Types.ObjectId): Promise<AgentServices> {
    return { context: this.context, search: await searchFor(this.ctx, organizationId), config: this.ctx.config.ai };
  }

  agentFor(kind: AiTaskKind) {
    return this.agents[KIND_AGENT[kind]];
  }

  /** Whether an agent can run for an organization now (enabled + provider), with a reason. */
  async availability(organizationId: Types.ObjectId, agentId: AiAgentId, kind?: AiTaskKind) {
    const settings = await this.budget.settings(organizationId);
    const agentSettings = settings.agents?.[agentId];
    if (agentSettings && agentSettings.enabled === false) return { ok: false as const, reason: 'This agent is disabled in AI settings.', target: null };
    // A deterministic operation (e.g. Marketing Brain refresh) needs no provider.
    const usesModel = kind ? Boolean(this.agents[agentId].operations[kind]?.usesModel) : Object.values(this.agents[agentId].operations).some((o) => o?.usesModel);
    // One active provider per organization, chosen in AI settings; agents never pick their own.
    const target = await this.ctx.ai.providers.target(String(organizationId), agentId, agentSettings ? { provider: agentSettings.provider, model: agentSettings.model } : undefined);
    if (usesModel && !target) {
      const st = await this.ctx.ai.providers.state(String(organizationId));
      return { ok: false as const, reason: st.reason ?? 'No AI provider is configured. Add an API key and model in AI settings.', target: null };
    }
    return { ok: true as const, reason: null, target };
  }

  /**
   * Validates, authorizes and enqueues an AI task. The same request by the same member within
   * a minute returns the existing task (no duplicate work or spend).
   */
  async submit(req: Request | null, actor: AiActor, kind: AiTaskKind, input: Record<string, unknown>): Promise<AiTask> {
    const agent = this.agentFor(kind);
    const op = agent.operations[kind];
    if (!op) throw Errors.badRequest('Unsupported AI operation');
    if (!op.permissions.every((p) => has(actor.tenant, p))) throw Errors.forbidden('You do not have permission for this AI operation');
    const parsed = op.inputSchema.safeParse(input);
    if (!parsed.success) throw Errors.validation(parsed.error.issues.map((i) => ({ path: `body.${i.path.join('.')}`, message: i.message })));
    const available = await this.availability(actor.tenant.organizationId, agent.id, kind);
    if (!available.ok) throw new AppError(409, 'CONFLICT', available.reason);
    if (op.usesModel) {
      const { limits, ledger } = await this.budget.usage(actor.tenant.organizationId);
      if (limits.monthlyTokens !== null && ledger.usedTokens + ledger.reservedTokens >= limits.monthlyTokens) throw new AppError(409, 'CONFLICT', 'The monthly AI token budget has been used up.');
    }
    const bucket = Math.floor(Date.now() / 60_000);
    const idempotencyKey = createHash('sha256').update(`${kind}|${actor.userId ?? 'system'}|${stableJson(parsed.data)}|${bucket}`).digest('hex');
    const existing = await AiTaskModel.findOne({ organizationId: actor.tenant.organizationId, idempotencyKey }).lean<AiTask>();
    if (existing) return existing;
    let task: AiTask;
    try {
      const [created] = await AiTaskModel.create([{ organizationId: actor.tenant.organizationId, kind, agentId: agent.id, input: parsed.data as Record<string, unknown>, requestedBy: actor.userId, idempotencyKey }]);
      task = created!.toObject();
    } catch (error) {
      if ((error as { code?: number }).code === 11000) return (await AiTaskModel.findOne({ organizationId: actor.tenant.organizationId, idempotencyKey }).lean<AiTask>())!;
      throw error;
    }
    if (kind === 'BRAIN_REFRESH') await BrainProfileModel.updateOne({ organizationId: actor.tenant.organizationId }, { $setOnInsert: { organizationId: actor.tenant.organizationId }, $set: { 'refresh.status': 'QUEUED', 'refresh.taskId': task._id } }, { upsert: true });
    const audit = { action: AUDIT_ACTIONS.AI_TASK_CREATE, resourceType: 'AiTask' as const, resourceId: task._id, metadata: { kind, agentId: agent.id } };
    if (req) await this.ctx.audit.recordFromRequest(req, audit);
    else await this.ctx.audit.record({ organizationId: actor.tenant.organizationId, actorType: 'system', ...audit });
    await this.dispatch(task, 0);
    return task;
  }

  private async dispatch(task: Pick<AiTask, '_id' | 'organizationId' | 'attempts'>, delayMs: number) {
    if (this.ctx.queues) {
      await this.ctx.queues.integrations.enqueueAiTask({ organizationId: String(task.organizationId), taskId: String(task._id), dispatch: task.attempts * 100 + Math.floor(Date.now() / 1000) % 100 }, delayMs);
      return;
    }
    // Without Redis (local development, tests): run in this process, still outside the request.
    setTimeout(() => {
      this.process(String(task.organizationId), String(task._id)).catch((error) => this.ctx.logger.error({ err: { message: (error as Error).message }, taskId: String(task._id) }, 'AI task failed unexpectedly'));
    }, delayMs);
  }

  /** Claims and runs one task (worker job handler). Safe to call repeatedly for the same task. */
  async process(organizationId: string, taskId: string): Promise<void> {
    const orgId = new Types.ObjectId(organizationId);
    const now = new Date();
    const claimed = await AiTaskModel.findOneAndUpdate(
      { _id: new Types.ObjectId(taskId), organizationId: orgId, $or: [{ status: 'QUEUED' }, { status: 'RUNNING', 'lease.expiresAt': { $lt: now } }], attempts: { $lt: MAX_ATTEMPTS } },
      { $set: { status: 'RUNNING', lease: { owner: this.workerId, expiresAt: new Date(now.getTime() + LEASE_MS) }, startedAt: now, 'progress.stage': 'starting', 'progress.percent': 2 }, $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    ).lean<AiTask>();
    if (!claimed) return;
    // A task taken over from a lost worker still names that run; its concurrency slot must be freed before a new one starts.
    await this.settleOrphan(claimed);
    if (claimed.cancelRequested) return this.finishCancelled(claimed);

    const agent = this.agentFor(claimed.kind);
    const op = agent.operations[claimed.kind]!;
    let actor: AiActor;
    let reservation: Reservation | null = null;
    const executionId = new Types.ObjectId();
    const controller = new AbortController();
    this.running.set(taskId, controller);
    const heartbeat = setInterval(() => {
      AiTaskModel.updateOne({ _id: claimed._id, organizationId: orgId, 'lease.owner': this.workerId }, { $set: { 'lease.expiresAt': new Date(Date.now() + LEASE_MS) } }).catch(() => undefined);
    }, 60_000);
    let run: AgentRun | null = null;
    try {
      actor = claimed.requestedBy ? await actorForUser(orgId, claimed.requestedBy) : await systemActor(orgId);
      if (!op.permissions.every((p) => has(actor.tenant, p))) throw new AiProviderError('PERMISSION', 'The requesting member no longer has permission for this AI operation');
      const available = await this.availability(orgId, agent.id, claimed.kind);
      if (!available.ok) throw new AiProviderError('NOT_CONFIGURED', available.reason);
      const target = op.usesModel ? available.target : null;
      await AiExecutionModel.create([
        { _id: executionId, organizationId: orgId, taskId: claimed._id, agentId: agent.id, agentVersion: agent.version, operation: claimed.kind, actor: { type: claimed.requestedBy ? 'user' : 'system', userId: claimed.requestedBy }, provider: target?.provider ?? null, model: target?.model ?? null, startedAt: new Date(), reservation: { tokens: 0, costMicros: 0, settled: !target } },
      ]);
      await AiTaskModel.updateOne({ _id: claimed._id, organizationId: orgId }, { $set: { executionId } });
      if (target) {
        const tokens = (agent.limits.estimatedInputTokens + Math.min(agent.limits.maxOutputTokens, this.ctx.config.ai.maxOutputTokens)) * agent.limits.estimatedCalls;
        reservation = await this.budget.reserve(orgId, agent.id, { tokens, provider: target.provider, model: target.model });
        await AiExecutionModel.updateOne({ _id: executionId, organizationId: orgId }, { $set: { reservation: { tokens: reservation.tokens, costMicros: reservation.costMicros, settled: false } } });
      }
      run = new AgentRun(actor, orgId, claimed._id, executionId, target, { maxOutputTokens: agent.limits.maxOutputTokens, maxToolRounds: agent.limits.maxToolRounds }, { registry: this.ctx.ai.providers, tools: this.tools, config: this.ctx.config.ai, logger: this.ctx.logger }, controller.signal);
      if (target) run.procedure = await objectiveSopInstructions(orgId, claimed.input ?? {}, run.boundary);
      const output = await agent.run(run, claimed.kind, claimed.input, await this.services(orgId), { taskId: claimed._id, requestedBy: claimed.requestedBy });
      await run.saveTrace();
      const settled = target ? await this.budget.settle(executionId, orgId, { usage: run.usage, provider: run.provider, model: run.model, agentId: agent.id, failed: false }) : { costMicros: null, priceAsOf: null };
      const finished = new Date();
      await AiExecutionModel.updateOne(
        { _id: executionId, organizationId: orgId },
        { $set: { status: 'SUCCEEDED', finishedAt: finished, durationMs: finished.getTime() - claimed.startedAt!.getTime(), usage: run.usage, attempts: run.attempts, provider: target ? run.provider : null, model: target ? run.model : null, fallbackFrom: run.fallbackFrom, toolCalls: run.toolCalls, costMicros: settled.costMicros, priceAsOf: (settled as { priceAsOf?: string | null }).priceAsOf ?? null, outputRef: output.ref } },
      );
      await AiTaskModel.updateOne({ _id: claimed._id, organizationId: orgId }, { $set: { status: 'SUCCEEDED', resultRef: output.ref, finishedAt: finished, progress: { stage: 'done', percent: 100, message: null }, error: null, 'lease.owner': null, 'lease.expiresAt': null } });
      await this.ctx.audit.record({ organizationId: orgId, actorType: 'system', action: AUDIT_ACTIONS.AI_TASK_COMPLETE, resourceType: 'AiTask', resourceId: claimed._id, metadata: { kind: claimed.kind, status: 'SUCCEEDED', provider: target ? run.provider : null, model: target ? run.model : null, tokens: run.usage.inputTokens + run.usage.outputTokens } });
    } catch (raw) {
      const error = raw instanceof AiProviderError ? raw : new AiProviderError('UNKNOWN', safeErrorMessage('UNKNOWN'));
      if (!(raw instanceof AiProviderError)) this.ctx.logger.error({ err: { message: (raw as Error)?.message }, taskId }, 'AI task error');
      if (error.category === 'LIMIT_EXCEEDED' && /running/.test(error.message) && claimed.attempts < MAX_ATTEMPTS) {
        // Concurrency limit: put the task back and try again shortly (does not count as failure).
        await AiExecutionModel.deleteOne({ _id: executionId, organizationId: orgId, 'reservation.tokens': 0 });
        await AiTaskModel.updateOne({ _id: claimed._id, organizationId: orgId }, { $set: { status: 'QUEUED', 'lease.owner': null, 'lease.expiresAt': null, progress: { stage: 'waiting', percent: 0, message: 'Waiting for other AI tasks to finish' } }, $inc: { attempts: -1 } });
        await this.dispatch({ ...claimed, attempts: claimed.attempts + 1 }, 15_000);
        return;
      }
      await this.fail(claimed, executionId, run, reservation, error);
    } finally {
      clearInterval(heartbeat);
      this.running.delete(taskId);
    }
  }

  private async fail(task: AiTask, executionId: Types.ObjectId, run: AgentRun | null, reservation: Reservation | null, error: AiProviderError) {
    const orgId = task.organizationId;
    const usage = run?.usage ?? { inputTokens: 0, outputTokens: 0 };
    if (run) await run.saveTrace().catch(() => undefined);
    let cost: number | null = null;
    if (reservation && run) cost = (await this.budget.settle(executionId, orgId, { usage, provider: run.provider, model: run.model, agentId: task.agentId, failed: true })).costMicros;
    else if (reservation) await this.budget.release(orgId, reservation);
    const finished = new Date();
    const status = error.category === 'CANCELLED' ? 'CANCELLED' : BLOCKING.includes(error.category) ? 'BLOCKED' : 'FAILED';
    await AiExecutionModel.updateOne(
      { _id: executionId, organizationId: orgId },
      { $set: { status, finishedAt: finished, durationMs: task.startedAt ? finished.getTime() - task.startedAt.getTime() : null, usage, attempts: run?.attempts ?? 0, toolCalls: run?.toolCalls ?? [], costMicros: cost, error: { category: error.category, message: error.message }, 'reservation.settled': true } },
    );
    await AiTaskModel.updateOne(
      { _id: task._id, organizationId: orgId },
      { $set: { status: error.category === 'CANCELLED' ? 'CANCELLED' : 'FAILED', finishedAt: finished, error: { category: error.category, message: error.message }, 'lease.owner': null, 'lease.expiresAt': null } },
    );
    if (task.kind === 'BRAIN_REFRESH') await BrainProfileModel.updateOne({ organizationId: orgId }, { $set: { 'refresh.status': 'FAILED', 'refresh.lastError': error.message, 'refresh.lastAttemptAt': finished } });
    await this.ctx.audit.record({ organizationId: orgId, actorType: 'system', action: AUDIT_ACTIONS.AI_TASK_COMPLETE, resourceType: 'AiTask', resourceId: task._id, metadata: { kind: task.kind, status, errorCategory: error.category } });
  }

  private async finishCancelled(task: AiTask) {
    await AiTaskModel.updateOne({ _id: task._id, organizationId: task.organizationId }, { $set: { status: 'CANCELLED', finishedAt: new Date(), 'lease.owner': null, 'lease.expiresAt': null, error: { category: 'CANCELLED', message: safeErrorMessage('CANCELLED') } } });
  }

  /** Cancels a queued task immediately, or asks a running one to stop at its next step. */
  async cancel(req: Request, actor: AiActor, taskId: string, isAdmin: boolean) {
    const filter = { _id: new Types.ObjectId(taskId), organizationId: actor.tenant.organizationId, ...(isAdmin ? {} : { requestedBy: actor.userId }) };
    const task = await AiTaskModel.findOne(filter).lean<AiTask>();
    if (!task) throw Errors.notFound('AI task');
    if (task.status !== 'QUEUED' && task.status !== 'RUNNING') throw new AppError(409, 'CONFLICT', 'Only queued or running tasks can be cancelled');
    await AiTaskModel.updateOne({ _id: task._id, organizationId: task.organizationId }, { $set: { cancelRequested: true } });
    if (task.status === 'QUEUED') await AiTaskModel.updateOne({ _id: task._id, organizationId: task.organizationId, status: 'QUEUED' }, { $set: { status: 'CANCELLED', finishedAt: new Date(), error: { category: 'CANCELLED', message: safeErrorMessage('CANCELLED') } } });
    this.running.get(taskId)?.abort();
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_TASK_CANCEL, resourceType: 'AiTask', resourceId: task._id, metadata: { kind: task.kind, status: task.status } });
  }

  /**
   * Recovery (worker restarts, lost jobs): expired leases are re-queued or failed after the
   * attempt limit; executions left RUNNING by a crashed worker are failed and their budget
   * reservation settled with the usage recorded so far.
   */
  async recover(now = new Date()) {
    const expired = await AiTaskModel.find({ status: 'RUNNING', 'lease.expiresAt': { $lt: now } }).setOptions({ skipTenantGuard: true }).limit(200).lean<AiTask[]>();
    let requeued = 0;
    let failed = 0;
    for (const task of expired) {
      if (task.attempts >= MAX_ATTEMPTS) {
        await this.settleOrphan(task);
        await this.fail(task, task.executionId ?? new Types.ObjectId(), null, null, new AiProviderError('UNAVAILABLE', 'The AI task did not finish after several attempts.'));
        failed += 1;
      } else {
        await this.settleOrphan(task);
        const r = await AiTaskModel.updateOne({ _id: task._id, organizationId: task.organizationId, status: 'RUNNING', 'lease.expiresAt': { $lt: now } }, { $set: { status: 'QUEUED', 'lease.owner': null, 'lease.expiresAt': null } });
        if (r.modifiedCount) {
          await this.dispatch(task, 0);
          requeued += 1;
        }
      }
    }
    const stuck = await AiTaskModel.find({ status: 'QUEUED', updatedAt: { $lt: new Date(now.getTime() - 10 * 60_000) } }).setOptions({ skipTenantGuard: true }).limit(200).lean<AiTask[]>();
    for (const task of stuck) {
      await AiTaskModel.updateOne({ _id: task._id, organizationId: task.organizationId }, { $set: { updatedAt: now } });
      await this.dispatch(task, 0);
      requeued += 1;
    }
    await this.settleAbandoned(now);
    return { requeued, failed };
  }

  /**
   * Fails runs that are older than a lease and that no running task still points to. Left unsettled they hold a
   * concurrency slot for good, and once every slot is held no AI task of the organization can start.
   */
  private async settleAbandoned(now: Date) {
    const old = await AiExecutionModel.find({ status: 'RUNNING', startedAt: { $lt: new Date(now.getTime() - LEASE_MS) } }).setOptions({ skipTenantGuard: true }).limit(200).lean();
    for (const exec of old) {
      if (await AiTaskModel.exists({ _id: exec.taskId, organizationId: exec.organizationId, status: 'RUNNING', executionId: exec._id })) continue;
      await this.settleOrphan({ organizationId: exec.organizationId, executionId: exec._id });
    }
  }

  /** Settles a crashed execution's reservation with the usage it recorded. */
  private async settleOrphan(task: Pick<AiTask, 'organizationId' | 'executionId'>) {
    if (!task.executionId) return;
    const exec = await AiExecutionModel.findOne({ _id: task.executionId, organizationId: task.organizationId }).lean();
    if (!exec || exec.status !== 'RUNNING') return;
    await this.budget.settle(exec._id, task.organizationId, { usage: exec.usage, provider: exec.provider, model: exec.model, agentId: exec.agentId, failed: true });
    await AiExecutionModel.updateOne({ _id: exec._id, organizationId: task.organizationId }, { $set: { status: 'FAILED', finishedAt: new Date(), error: { category: 'UNAVAILABLE', message: 'The worker stopped during this run; the task was retried.' } } });
  }

  /** Scheduled Marketing Brain refresh for organizations with auto-refresh on and stale context. */
  async scheduledRefresh(now = new Date()) {
    const staleBefore = new Date(now.getTime() - this.ctx.config.ai.brainRefreshHours * 3_600_000);
    const profiles = await BrainProfileModel.find({ $or: [{ 'refresh.lastRefreshedAt': null }, { 'refresh.lastRefreshedAt': { $lt: staleBefore } }], 'refresh.status': { $nin: ['QUEUED', 'RUNNING'] } }, { organizationId: 1 })
      .setOptions({ skipTenantGuard: true })
      .limit(500)
      .lean();
    let queued = 0;
    for (const p of profiles) {
      const settings = await this.budget.settings(p.organizationId);
      if (!settings.brainAutoRefresh) continue;
      try {
        await this.submit(null, await systemActor(p.organizationId), 'BRAIN_REFRESH', {});
        queued += 1;
      } catch {
        // Inactive organization or disabled agent: skip.
      }
    }
    return { queued };
  }

  /** Usage aggregation for organizations with AI activity this month. */
  async aggregateUsage(now = new Date()) {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const orgs = await AiExecutionModel.distinct('organizationId', { startedAt: { $gte: start } }).setOptions({ skipTenantGuard: true });
    for (const org of orgs as Types.ObjectId[]) await this.budget.reconcile(org, now);
    return { organizations: orgs.length };
  }
}

export const AGENT_IDS = AI_AGENT_IDS;
export { estimateTokens };
