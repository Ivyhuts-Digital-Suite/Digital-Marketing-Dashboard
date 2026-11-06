import { type Types } from 'mongoose';
import { checkBudget, costMicros, monthKey, type AiAgentId, type BudgetLimits, type ModelPrice, type TokenUsage } from '@mp/shared';
import type { AiConfig } from '@mp/config/server-env';
import { AiSettingsModel, type AiSettings } from '../models/brain.models';
import { AiExecutionModel, AiUsageMonthModel, type AiUsageMonth } from '../models/runtime.models';
import { AiProviderError } from '../providers/types';

export interface Reservation {
  month: string;
  tokens: number;
  costMicros: number;
  warning: string | null;
}

/** Concurrent first-time upserts can race on the unique index; the loser simply re-reads. */
async function upsertOnce<T>(op: () => PromiseLike<T | null>): Promise<T> {
  try {
    return (await op())!;
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    return (await op())!;
  }
}

/** Mongo field-path safe key for "provider:model". */
export const modelKey = (provider: string, model: string) => `${provider}:${model}`.replace(/[.$]/g, '_');

/**
 * Organization AI budgets. Every execution reserves its worst-case tokens (and cost, when the
 * model is priced) before calling a provider, in one compare-and-set update of the monthly
 * ledger that also enforces the concurrent-run limit. Settlement replaces the reservation with
 * actual usage. Failed and retried attempts are settled too, so they cannot bypass the budget.
 */
export class AiBudgetService {
  constructor(private readonly config: AiConfig) {}

  price(provider: string, model: string): ModelPrice | null {
    return this.config.pricing[`${provider}:${model}`] ?? null;
  }

  async settings(organizationId: Types.ObjectId): Promise<AiSettings> {
    return upsertOnce(() => AiSettingsModel.findOneAndUpdate({ organizationId }, { $setOnInsert: { organizationId } }, { upsert: true, returnDocument: 'after' }).lean<AiSettings>());
  }

  limits(settings: AiSettings): BudgetLimits {
    if (!settings.customized) return { monthlyTokens: this.config.defaults.monthlyTokens, monthlyCostMicros: this.config.defaults.monthlyCostMicros, warnAtPercent: 80 };
    return { monthlyTokens: settings.budgets.monthlyTokens, monthlyCostMicros: settings.budgets.monthlyCostMicros, warnAtPercent: settings.budgets.warnAtPercent };
  }

  private async ledger(organizationId: Types.ObjectId, month: string) {
    return upsertOnce(() => AiUsageMonthModel.findOneAndUpdate({ organizationId, month }, { $setOnInsert: { organizationId, month } }, { upsert: true, returnDocument: 'after' }).lean<AiUsageMonth>());
  }

  /** Reserves budget for one execution or throws BUDGET_EXCEEDED / LIMIT_EXCEEDED. */
  async reserve(organizationId: Types.ObjectId, agentId: AiAgentId, need: { tokens: number; provider: string; model: string }, now = new Date()): Promise<Reservation> {
    const settings = await this.settings(organizationId);
    const limits = this.limits(settings);
    const month = monthKey(now);
    const price = this.price(need.provider, need.model);
    const costNeed = need.provider === 'test' ? 0 : costMicros({ inputTokens: need.tokens, outputTokens: 0 }, price ? { ...price, inputPerMTok: Math.max(price.inputPerMTok, price.outputPerMTok) } : null);

    const hourAgo = new Date(now.getTime() - 3_600_000);
    const recentRuns = await AiExecutionModel.countDocuments({ organizationId, startedAt: { $gte: hourAgo }, provider: { $ne: null } });
    if (recentRuns >= this.config.defaults.maxRunsPerHour) throw new AiProviderError('LIMIT_EXCEEDED', 'The hourly AI run limit for this organization was reached. Try again later.');

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const state = await this.ledger(organizationId, month);
      if (state.running >= this.config.defaults.maxConcurrent) throw new AiProviderError('LIMIT_EXCEEDED', 'Too many AI tasks are running for this organization. The task will be retried.');
      const agentLimit = settings.customized ? (settings.agents?.[agentId]?.monthlyTokens ?? null) : null;
      if (agentLimit !== null && (state.byAgent[agentId]?.tokens ?? 0) + need.tokens > agentLimit) throw new AiProviderError('BUDGET_EXCEEDED', `The monthly token limit for this agent would be exceeded`);
      const decision = checkBudget(limits, state, { tokens: need.tokens, costMicros: costNeed });
      if (!decision.ok) throw new AiProviderError('BUDGET_EXCEEDED', decision.reason);
      // Compare-and-set on the fields the decision was based on.
      const updated = await AiUsageMonthModel.updateOne(
        { organizationId, month, usedTokens: state.usedTokens, reservedTokens: state.reservedTokens, usedCostMicros: state.usedCostMicros, reservedCostMicros: state.reservedCostMicros, running: state.running },
        { $inc: { reservedTokens: need.tokens, reservedCostMicros: costNeed ?? 0, running: 1 } },
      );
      if (updated.modifiedCount === 1) return { month, tokens: need.tokens, costMicros: costNeed ?? 0, warning: decision.warning };
    }
    throw new AiProviderError('LIMIT_EXCEEDED', 'AI usage is changing too quickly; try again.');
  }

  /** Replaces a reservation with actual usage. Idempotent per execution (guarded by `reservation.settled`). */
  async settle(executionId: Types.ObjectId, organizationId: Types.ObjectId, outcome: { usage: TokenUsage; provider: string | null; model: string | null; agentId: AiAgentId; failed: boolean }) {
    const exec = await AiExecutionModel.findOneAndUpdate({ _id: executionId, organizationId, 'reservation.settled': false }, { $set: { 'reservation.settled': true } }, { returnDocument: 'before' }).lean();
    if (!exec) return { costMicros: null as number | null };
    const tokens = outcome.usage.inputTokens + outcome.usage.outputTokens;
    const price = outcome.provider && outcome.model ? this.price(outcome.provider, outcome.model) : null;
    const cost = outcome.provider === 'test' ? 0 : costMicros(outcome.usage, price);
    const month = monthKey(exec.startedAt);
    const mk = outcome.provider && outcome.model ? modelKey(outcome.provider, outcome.model) : null;
    await AiUsageMonthModel.updateOne(
      { organizationId, month },
      {
        $inc: {
          reservedTokens: -exec.reservation.tokens,
          reservedCostMicros: -exec.reservation.costMicros,
          running: -1,
          usedTokens: tokens,
          usedCostMicros: cost ?? 0,
          unpricedTokens: cost === null ? tokens : 0,
          [`byAgent.${outcome.agentId}.tokens`]: tokens,
          [`byAgent.${outcome.agentId}.runs`]: 1,
          [`byAgent.${outcome.agentId}.failures`]: outcome.failed ? 1 : 0,
          ...(mk && { [`byModel.${mk}.tokens`]: tokens, [`byModel.${mk}.runs`]: 1, [`byModel.${mk}.costMicros`]: cost ?? 0 }),
        },
      },
      { upsert: true },
    );
    return { costMicros: cost, priceAsOf: price?.asOf ?? null };
  }

  /** Releases a reservation that never reached a provider call. */
  async release(organizationId: Types.ObjectId, reservation: Reservation) {
    await AiUsageMonthModel.updateOne({ organizationId, month: reservation.month }, { $inc: { reservedTokens: -reservation.tokens, reservedCostMicros: -reservation.costMicros, running: -1 } });
  }

  async usage(organizationId: Types.ObjectId, now = new Date()) {
    const settings = await this.settings(organizationId);
    return { settings, limits: this.limits(settings), ledger: await this.ledger(organizationId, monthKey(now)) };
  }

  /**
   * Recomputes the current month's totals from executions (usage aggregation). Reservations of
   * in-flight runs are kept; this repairs drift after crashes.
   */
  async reconcile(organizationId: Types.ObjectId, now = new Date()) {
    const month = monthKey(now);
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const rows = await AiExecutionModel.aggregate<{ _id: { provider: string | null; model: string | null; agentId: string }; tokens: number; cost: number; unpriced: number; runs: number; failures: number }>([
      { $match: { organizationId, startedAt: { $gte: start }, 'reservation.settled': true } },
      {
        $group: {
          _id: { provider: '$provider', model: '$model', agentId: '$agentId' },
          tokens: { $sum: { $add: ['$usage.inputTokens', '$usage.outputTokens'] } },
          cost: { $sum: { $ifNull: ['$costMicros', 0] } },
          unpriced: { $sum: { $cond: [{ $eq: ['$costMicros', null] }, { $add: ['$usage.inputTokens', '$usage.outputTokens'] }, 0] } },
          runs: { $sum: 1 },
          failures: { $sum: { $cond: [{ $in: ['$status', ['FAILED', 'BLOCKED']] }, 1, 0] } },
        },
      },
    ]);
    const byModel: Record<string, { tokens: number; costMicros: number; runs: number }> = {};
    const byAgent: Record<string, { tokens: number; runs: number; failures: number }> = {};
    for (const r of rows) {
      if (r._id.provider && r._id.model) {
        const k = modelKey(r._id.provider, r._id.model);
        const m = (byModel[k] ??= { tokens: 0, costMicros: 0, runs: 0 });
        m.tokens += r.tokens;
        m.costMicros += r.cost;
        m.runs += r.runs;
      }
      const a = (byAgent[r._id.agentId] ??= { tokens: 0, runs: 0, failures: 0 });
      a.tokens += r.tokens;
      a.runs += r.runs;
      a.failures += r.failures;
    }
    const sum = (k: 'tokens' | 'cost' | 'unpriced') => rows.reduce((n, r) => n + r[k], 0);
    await AiUsageMonthModel.updateOne({ organizationId, month }, { $set: { usedTokens: sum('tokens'), usedCostMicros: sum('cost'), unpricedTokens: sum('unpriced'), byModel, byAgent } }, { upsert: true });
  }
}
