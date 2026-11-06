/**
 * Token accounting, pricing and budgets. Money is in micro-USD (integers). Pricing is
 * configuration with an "as of" date — never assumed — and a model without configured pricing
 * has an unknown cost rather than a guessed one.
 */

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ModelPrice {
  /** USD per million input tokens. */
  inputPerMTok: number;
  /** USD per million output tokens. */
  outputPerMTok: number;
  /** Date the price was taken from the provider's price list (YYYY-MM-DD). */
  asOf: string;
}

export const addUsage = (a: TokenUsage, b: TokenUsage): TokenUsage => ({ inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens });
export const totalTokens = (u: TokenUsage) => u.inputTokens + u.outputTokens;

/** Estimated cost in micro-USD, or null when no price is configured for the model. */
export function costMicros(usage: TokenUsage, price: ModelPrice | null | undefined): number | null {
  if (!price) return null;
  return Math.ceil(usage.inputTokens * price.inputPerMTok + usage.outputTokens * price.outputPerMTok);
}

/** Rough token estimate for budgeting before a request (about 4 characters per token, rounded up). */
export const estimateTokens = (chars: number) => Math.ceil(chars / 4);

export interface BudgetLimits {
  /** Monthly token limit for the organization (null = unlimited). */
  monthlyTokens: number | null;
  /** Monthly estimated-cost limit in micro-USD (null = unlimited). */
  monthlyCostMicros: number | null;
  /** Percentage of a limit at which members are warned. */
  warnAtPercent: number;
}

export interface BudgetState {
  usedTokens: number;
  reservedTokens: number;
  usedCostMicros: number;
  reservedCostMicros: number;
  /** Tokens spent on models without configured pricing (cost unknown). */
  unpricedTokens: number;
}

export type BudgetDecision = { ok: true; warning: string | null } | { ok: false; reason: string };

/**
 * Whether a request needing `tokens` (and `cost`, when priced) fits the remaining budget,
 * counting tokens already reserved by in-flight executions. Unpriced spend can't be checked
 * against a cost limit, so a cost limit with unpriced usage refuses rather than guessing.
 */
export function checkBudget(limits: BudgetLimits, state: BudgetState, need: { tokens: number; costMicros: number | null }): BudgetDecision {
  if (limits.monthlyTokens !== null) {
    const after = state.usedTokens + state.reservedTokens + need.tokens;
    if (after > limits.monthlyTokens) return { ok: false, reason: 'The monthly AI token budget would be exceeded' };
  }
  if (limits.monthlyCostMicros !== null) {
    if (need.costMicros === null) return { ok: false, reason: 'A cost budget is set, but this model has no configured pricing, so its cost cannot be checked' };
    const after = state.usedCostMicros + state.reservedCostMicros + need.costMicros;
    if (after > limits.monthlyCostMicros) return { ok: false, reason: 'The monthly AI cost budget would be exceeded' };
  }
  const shares = [
    limits.monthlyTokens ? (state.usedTokens + need.tokens) / limits.monthlyTokens : 0,
    limits.monthlyCostMicros && need.costMicros !== null ? (state.usedCostMicros + need.costMicros) / limits.monthlyCostMicros : 0,
  ];
  const used = Math.max(...shares) * 100;
  return { ok: true, warning: used >= limits.warnAtPercent ? `AI usage is at ${Math.round(used)}% of this month's budget` : null };
}

export const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

/** Percentage change; null when the base is zero/missing (undefined change, not infinite). */
export function percentChange(current: number | null | undefined, previous: number | null | undefined): number | null {
  if (current === null || current === undefined || previous === null || previous === undefined || previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}
