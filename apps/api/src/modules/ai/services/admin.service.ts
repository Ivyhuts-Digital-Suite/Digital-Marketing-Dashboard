import type { Request } from 'express';
import { Types } from 'mongoose';
import { searchFor } from '../../settings/runtime';
import { AI_AGENT_IDS, AI_LIMITS, AUDIT_ACTIONS, AUTOPILOT_CADENCE_DEFAULTS, PERMISSIONS, aiServiceKey, type AiAgentId, type AiProviderId, type AiTaskKind, type AiTaskStatus } from '@mp/shared';
import type { AiExecutionDto, AiExecutionTraceDto, AiSettingsDto, AiStatusDto, AiTaskDto, AiUsageDto } from '@mp/types';
import type { AiExecutionsQuery, AiSettingsInput } from '@mp/validators';
import type { AppContext } from '../../../app-context';
import { AppError, Errors } from '../../../lib/errors';
import { RefResolver } from '../../crm/references';
import { AiSettingsModel, type AiSettings } from '../models/brain.models';
import { AiExecutionModel, AiExecutionTraceModel, AiTaskModel, type AiExecution, type AiTask } from '../models/runtime.models';
import type { AiOrchestrator } from '../runtime/orchestrator';
import { has, type AiActor } from '../runtime/tenant';

const usd = (micros: number | null) => (micros === null ? null : (micros / 1_000_000).toFixed(micros < 10_000 ? 4 : 2));
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

/** Status, tasks, executions, usage and settings. Never returns API keys or provider messages. */
export class AiAdminService {
  constructor(
    private readonly ctx: AppContext,
    private readonly orchestrator: AiOrchestrator,
  ) {}

  async status(actor: AiActor): Promise<AiStatusDto> {
    const registry = this.ctx.ai.providers;
    const orgId = String(actor.tenant.organizationId);
    const st = await registry.state(orgId);
    const search = await searchFor(this.ctx, actor.tenant.organizationId);
    const agents = await Promise.all(
      AI_AGENT_IDS.map(async (id) => {
        const def = this.orchestrator.agents[id];
        const a = await this.orchestrator.availability(actor.tenant.organizationId, id);
        const settings = await this.orchestrator.budget.settings(actor.tenant.organizationId);
        return { id, name: def.name, description: def.description, version: def.version, enabled: settings.agents?.[id]?.enabled !== false, provider: a.target?.provider ?? null, model: a.target?.model ?? null, available: a.ok, reason: a.reason };
      }),
    );
    return {
      providers: await registry.status(orgId),
      available: await registry.available(orgId),
      testMode: Boolean(registry.test),
      search: { configured: Boolean(search), provider: search?.id ?? null },
      // There is no cross-provider fallback; the field is kept for older clients.
      fallbackProviders: [],
      activeProvider: st.provider,
      activeSource: st.source,
      unavailableReason: st.reason,
      agents,
    };
  }

  private taskDto(t: AiTask, refs: RefResolver): AiTaskDto {
    return {
      id: String(t._id),
      kind: t.kind,
      status: t.status,
      progress: t.progress ?? { stage: 'queued', percent: 0, message: null },
      resultRef: t.resultRef ? { type: t.resultRef.type, id: String(t.resultRef.id) } : null,
      error: t.error,
      requestedBy: refs.user(t.requestedBy),
      createdAt: t.createdAt.toISOString(),
      startedAt: iso(t.startedAt),
      finishedAt: iso(t.finishedAt),
      cancelRequested: t.cancelRequested,
    };
  }

  /** Members see their own tasks; usage readers see everyone's. */
  async tasks(actor: AiActor, q: { kind?: AiTaskKind | undefined; status?: AiTaskStatus | undefined; limit: number }) {
    const filter = { organizationId: actor.tenant.organizationId, ...(q.kind && { kind: q.kind }), ...(q.status && { status: q.status }), ...(!has(actor.tenant, PERMISSIONS.AI_USAGE_READ) && { requestedBy: actor.userId }) };
    const rows = await AiTaskModel.find(filter).sort({ createdAt: -1 }).limit(q.limit).lean<AiTask[]>();
    const refs = await new RefResolver(actor.tenant, actor.viewer).load({ users: rows.map((r) => r.requestedBy) });
    return rows.map((r) => this.taskDto(r, refs));
  }

  async task(actor: AiActor, id: string) {
    const t = await AiTaskModel.findOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, ...(!has(actor.tenant, PERMISSIONS.AI_USAGE_READ) && { requestedBy: actor.userId }) }).lean<AiTask>();
    if (!t) throw Errors.notFound('AI task');
    const refs = await new RefResolver(actor.tenant, actor.viewer).load({ users: [t.requestedBy] });
    return this.taskDto(t, refs);
  }

  private executionDto(e: AiExecution, refs: RefResolver, hasTrace: boolean): AiExecutionDto {
    return {
      id: String(e._id),
      agentId: e.agentId,
      agentVersion: e.agentVersion,
      operation: e.operation,
      provider: e.provider,
      model: e.model,
      fallbackFrom: e.fallbackFrom,
      status: e.status,
      actor: { type: e.actor.type, user: refs.user(e.actor.userId) },
      startedAt: e.startedAt.toISOString(),
      finishedAt: iso(e.finishedAt),
      durationMs: e.durationMs,
      attempts: e.attempts,
      usage: { inputTokens: e.usage.inputTokens, outputTokens: e.usage.outputTokens, totalTokens: e.usage.inputTokens + e.usage.outputTokens },
      cost: { usd: usd(e.costMicros), priced: e.costMicros !== null, priceAsOf: e.priceAsOf },
      contextVersion: e.contextVersion,
      toolCalls: e.toolCalls.map((t) => ({ name: t.name, ok: t.ok, durationMs: t.durationMs, error: t.error })),
      error: e.error,
      taskId: e.taskId ? String(e.taskId) : null,
      outputRef: e.outputRef ? { type: e.outputRef.type, id: String(e.outputRef.id) } : null,
      hasTrace,
    };
  }

  async executions(actor: AiActor, q: AiExecutionsQuery) {
    const filter = { organizationId: actor.tenant.organizationId, ...(q.agentId && { agentId: q.agentId }), ...(q.status && { status: q.status }) };
    const [rows, total] = await Promise.all([AiExecutionModel.find(filter).sort({ startedAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<AiExecution[]>(), AiExecutionModel.countDocuments(filter)]);
    const traces = await AiExecutionTraceModel.find({ organizationId: actor.tenant.organizationId, executionId: { $in: rows.map((r) => r._id) } }, { executionId: 1 }).lean();
    const withTrace = new Set(traces.map((t) => String(t.executionId)));
    const refs = await new RefResolver(actor.tenant, actor.viewer).load({ users: rows.map((r) => r.actor.userId) });
    return { items: rows.map((r) => this.executionDto(r, refs, withTrace.has(String(r._id)))), pagination: { page: q.page, limit: q.limit, total, totalPages: Math.max(1, Math.ceil(total / q.limit)) } };
  }

  /** Redacted prompt / response excerpts — administrators only; every view is audited. */
  async trace(req: Request, actor: AiActor, executionId: string): Promise<AiExecutionTraceDto> {
    const t = await AiExecutionTraceModel.findOne({ organizationId: actor.tenant.organizationId, executionId: new Types.ObjectId(executionId) }).lean();
    if (!t) throw Errors.notFound('Execution trace');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_EXECUTION_INSPECT, resourceType: 'AiExecution', resourceId: executionId, metadata: {} });
    return { executionId, redacted: true, prompt: t.prompt, response: t.response, createdAt: t.createdAt.toISOString() };
  }

  async usage(actor: AiActor): Promise<AiUsageDto> {
    const { limits, ledger } = await this.orchestrator.budget.usage(actor.tenant.organizationId);
    const settings = await this.orchestrator.budget.settings(actor.tenant.organizationId);
    const shares = [limits.monthlyTokens ? ledger.usedTokens / limits.monthlyTokens : null, limits.monthlyCostMicros ? ledger.usedCostMicros / limits.monthlyCostMicros : null].filter((x): x is number => x !== null);
    const percentUsed = shares.length ? Math.round(Math.max(...shares) * 1000) / 10 : null;
    return {
      month: ledger.month,
      limits: { monthlyTokens: limits.monthlyTokens, monthlyCostUsd: usd(limits.monthlyCostMicros), warnAtPercent: limits.warnAtPercent },
      used: { tokens: ledger.usedTokens, costUsd: usd(ledger.usedCostMicros) ?? '0.00', unpricedTokens: ledger.unpricedTokens, reservedTokens: ledger.reservedTokens },
      percentUsed,
      warning: percentUsed !== null && percentUsed >= limits.warnAtPercent ? `AI usage is at ${percentUsed}% of this month's budget.` : null,
      byProvider: Object.entries(ledger.byModel ?? {}).map(([key, v]) => {
        const [provider, ...rest] = key.split(':');
        return { provider: provider!, model: rest.join(':'), tokens: v.tokens, costUsd: v.costMicros === null ? null : usd(v.costMicros), runs: v.runs };
      }),
      byAgent: AI_AGENT_IDS.map((agentId) => ({ agentId, tokens: ledger.byAgent?.[agentId]?.tokens ?? 0, runs: ledger.byAgent?.[agentId]?.runs ?? 0, failures: ledger.byAgent?.[agentId]?.failures ?? 0, limit: settings.customized ? (settings.agents?.[agentId]?.monthlyTokens ?? null) : null })),
      pricing: Object.entries(this.ctx.config.ai.pricing).map(([key, p]) => ({ key, ...p })),
    };
  }

  private settingsDto(s: AiSettings): AiSettingsDto {
    const limits = this.orchestrator.budget.limits(s);
    return {
      budgets: { monthlyTokens: limits.monthlyTokens, monthlyCostUsd: limits.monthlyCostMicros === null ? null : limits.monthlyCostMicros / 1_000_000, warnAtPercent: limits.warnAtPercent },
      agents: Object.fromEntries(AI_AGENT_IDS.map((id) => [id, { enabled: s.agents?.[id]?.enabled !== false, provider: s.agents?.[id]?.provider ?? null, model: s.agents?.[id]?.model ?? null, monthlyTokens: s.agents?.[id]?.monthlyTokens ?? null }])) as AiSettingsDto['agents'],
      brainAutoRefresh: s.brainAutoRefresh,
      autopilot: s.autopilot !== false,
      autopilotCadenceHours: { ...AUTOPILOT_CADENCE_DEFAULTS, ...(s.autopilotCadenceHours ?? {}) },
      limits: { maxConcurrent: this.ctx.config.ai.defaults.maxConcurrent, maxRunsPerHour: this.ctx.config.ai.defaults.maxRunsPerHour, maxOutputTokens: this.ctx.config.ai.maxOutputTokens, maxContextChars: AI_LIMITS.maxContextChars },
      version: s.version,
    };
  }

  async settings(actor: AiActor) {
    return this.settingsDto(await this.orchestrator.budget.settings(actor.tenant.organizationId));
  }

  async updateSettings(req: Request, actor: AiActor, body: AiSettingsInput) {
    const before = await this.orchestrator.budget.settings(actor.tenant.organizationId);
    // Every agent uses the organization's single active provider; only a model of that provider can differ.
    const active = await this.ctx.ai.providers.state(String(actor.tenant.organizationId));
    for (const [id, a] of Object.entries(body.agents) as Array<[AiAgentId, AiSettingsInput['agents'][AiAgentId] | undefined]>) {
      if (a?.provider && a.provider !== active.selected) throw new AppError(409, 'CONFLICT', `Agents always use the organization's active provider (${active.selected ?? 'none selected'}); ${a.provider} cannot be chosen for the ${id} agent.`);
    }
    const r = await AiSettingsModel.updateOne(
      { organizationId: actor.tenant.organizationId, version: body.version },
      {
        $set: {
          budgets: { monthlyTokens: body.budgets.monthlyTokens, monthlyCostMicros: body.budgets.monthlyCostUsd === null ? null : Math.round(body.budgets.monthlyCostUsd * 1_000_000), warnAtPercent: body.budgets.warnAtPercent },
          // Agents omitted by older clients keep their previous settings.
          agents: { ...(before.agents ?? {}), ...Object.fromEntries(Object.entries(body.agents).filter(([, a]) => a).map(([id, a]) => [id, { enabled: a.enabled, provider: a.provider, model: a.model ?? null, monthlyTokens: a.monthlyTokens }])) },
          brainAutoRefresh: body.brainAutoRefresh,
          ...(body.autopilot !== undefined && { autopilot: body.autopilot }),
          ...(body.autopilotCadenceHours !== undefined && { autopilotCadenceHours: body.autopilotCadenceHours }),
          customized: true,
          updatedBy: actor.userId,
        },
        $inc: { version: 1 },
      },
    );
    if (r.matchedCount !== 1) throw Errors.conflict('AI settings were changed by someone else. Reload and try again.');
    const changedAgents = AI_AGENT_IDS.filter((id) => body.agents[id] && JSON.stringify(before.agents?.[id] ?? null) !== JSON.stringify(body.agents[id]));
    await this.ctx.audit.recordFromRequest(req, {
      action: AUDIT_ACTIONS.AI_SETTINGS_UPDATE,
      resourceType: 'AiSettings',
      metadata: { monthlyTokens: body.budgets.monthlyTokens, monthlyCostUsd: body.budgets.monthlyCostUsd, warnAtPercent: body.budgets.warnAtPercent, brainAutoRefresh: body.brainAutoRefresh, changedAgents, providerOverrides: Object.fromEntries(AI_AGENT_IDS.filter((id) => body.agents[id]).map((id) => [id, body.agents[id]!.provider])) },
    });
    return this.settings(actor);
  }

  /** Live connectivity check of one provider's saved credentials (one small real request; audited). */
  async checkProvider(req: Request, actor: AiActor, provider: AiProviderId) {
    const r = await this.ctx.services.test(req, actor.tenant.organizationId, aiServiceKey(provider));
    return { ok: r.ok, latencyMs: r.latencyMs, category: r.category, message: r.message, usage: null };
  }
}
