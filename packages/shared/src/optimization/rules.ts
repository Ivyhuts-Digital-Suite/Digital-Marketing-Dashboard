import type { CampaignChangeState, OptimizationActionType, OptimizationLimits } from './constants';

/** Number of decimal places of a currency's minor unit (USD 2, JPY 0, KWD 3). */
export function minorUnitDigits(currency: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/**
 * Rounds a micros amount to the currency's minor unit (providers reject budgets that are not
 * whole cents / paise / yen). Rounds toward zero so a rounded change never exceeds a limit.
 */
export function roundBudgetMicros(micros: number, currency: string): number {
  const step = 10 ** Math.max(0, 6 - minorUnitDigits(currency));
  return Math.trunc(micros / step) * step;
}

export interface LimitCheck {
  ok: boolean;
  /** Human-readable reasons the change is not allowed. */
  violations: string[];
  /** Percentage change of the budget (signed), when applicable. */
  changePercent: number | null;
}

/**
 * Validates a proposed change against the organization's safety limits. Pure: used when an
 * action is proposed, when it is approved and again immediately before execution with the
 * provider's live state.
 */
export function checkActionLimits(type: OptimizationActionType, before: CampaignChangeState, after: CampaignChangeState, limits: OptimizationLimits): LimitCheck {
  const violations: string[] = [];
  let changePercent: number | null = null;
  if (!limits.allowedActions.includes(type)) violations.push('This action type is not allowed by the organization’s optimization settings.');
  if (type === 'PAUSE_CAMPAIGN') {
    if (before.status !== 'ACTIVE') violations.push('Only an active campaign can be paused.');
    if (after.status !== 'PAUSED') violations.push('A pause must set the campaign to paused.');
  } else if (type === 'RESUME_CAMPAIGN') {
    if (before.status !== 'PAUSED') violations.push('Only a paused campaign can be resumed.');
    if (after.status !== 'ACTIVE') violations.push('A resume must set the campaign to active.');
  } else {
    const from = before.dailyBudgetMicros ?? null;
    const to = after.dailyBudgetMicros ?? null;
    if (from === null || from <= 0) violations.push('The campaign has no daily budget that can be changed.');
    else if (to === null || !Number.isInteger(to) || to <= 0) violations.push('The new daily budget must be a positive amount.');
    else if (to === from) violations.push('The new daily budget equals the current budget.');
    else {
      changePercent = Math.round(((to - from) / from) * 10_000) / 100;
      if (changePercent > limits.maxBudgetIncreasePercent) violations.push(`A budget increase of ${changePercent}% exceeds the limit of ${limits.maxBudgetIncreasePercent}%.`);
      if (changePercent < -limits.maxBudgetDecreasePercent) violations.push(`A budget decrease of ${Math.abs(changePercent)}% exceeds the limit of ${limits.maxBudgetDecreasePercent}%.`);
    }
  }
  return { ok: violations.length === 0, violations, changePercent };
}

/** The fields an action changes — the only fields compared for staleness and verification. */
export function relevantFields(type: OptimizationActionType): Array<keyof CampaignChangeState> {
  return type === 'SET_DAILY_BUDGET' ? ['dailyBudgetMicros'] : ['status'];
}

/** True when the live state matches the expected state on the fields the action changes. */
export function stateMatches(type: OptimizationActionType, live: CampaignChangeState, expected: CampaignChangeState): boolean {
  return relevantFields(type).every((field) => (live[field] ?? null) === (expected[field] ?? null));
}

/** The inverse action that would restore `before` (all supported actions are reversible). */
export function inverseAction(type: OptimizationActionType): OptimizationActionType {
  if (type === 'PAUSE_CAMPAIGN') return 'RESUME_CAMPAIGN';
  if (type === 'RESUME_CAMPAIGN') return 'PAUSE_CAMPAIGN';
  return 'SET_DAILY_BUDGET';
}
