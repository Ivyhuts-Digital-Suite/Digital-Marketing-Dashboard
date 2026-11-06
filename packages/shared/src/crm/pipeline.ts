import type { DealStatus, StageCategory } from './constants';

/**
 * Pipeline and stage rules. Pure functions, so the API enforces them and the UI can explain
 * them with exactly the same logic.
 */
export interface StageRequirements {
  /** The deal needs an amount greater than zero to enter the stage. */
  amount?: boolean;
  expectedCloseDate?: boolean;
  primaryContact?: boolean;
}

export interface StageDefinition {
  id: string;
  name: string;
  category: StageCategory;
  /** Default win probability (%) of deals in this stage. WON is always 100, LOST always 0. */
  probability: number;
  order: number;
  archived: boolean;
  requirements: StageRequirements;
}

export const DEFAULT_PIPELINE_TEMPLATE: ReadonlyArray<Omit<StageDefinition, 'id' | 'archived'>> = [
  { name: 'Qualification', category: 'OPEN', probability: 10, order: 0, requirements: {} },
  { name: 'Discovery', category: 'OPEN', probability: 25, order: 1, requirements: {} },
  { name: 'Proposal', category: 'OPEN', probability: 50, order: 2, requirements: { amount: true } },
  { name: 'Negotiation', category: 'OPEN', probability: 75, order: 3, requirements: { amount: true, expectedCloseDate: true } },
  { name: 'Won', category: 'WON', probability: 100, order: 4, requirements: { amount: true } },
  { name: 'Lost', category: 'LOST', probability: 0, order: 5, requirements: {} },
];

export function statusForCategory(category: StageCategory): DealStatus {
  return category;
}

/** Validates a full stage list for a pipeline. Returns human-readable problems (empty = valid). */
export function validateStages(stages: ReadonlyArray<Pick<StageDefinition, 'name' | 'category' | 'probability' | 'archived'>>): string[] {
  const problems: string[] = [];
  const active = stages.filter((s) => !s.archived);
  const names = new Set<string>();
  for (const stage of stages) {
    const key = stage.name.trim().toLowerCase();
    if (!key) problems.push('Every stage needs a name');
    else if (names.has(key)) problems.push(`Stage names must be unique (“${stage.name}”)`);
    names.add(key);
    if (!Number.isInteger(stage.probability) || stage.probability < 0 || stage.probability > 100) problems.push(`Probability of “${stage.name}” must be a whole number from 0 to 100`);
    if (stage.category === 'WON' && stage.probability !== 100) problems.push(`Won stage “${stage.name}” must have probability 100`);
    if (stage.category === 'LOST' && stage.probability !== 0) problems.push(`Lost stage “${stage.name}” must have probability 0`);
  }
  if (!active.some((s) => s.category === 'OPEN')) problems.push('A pipeline needs at least one open stage');
  if (!active.some((s) => s.category === 'WON')) problems.push('A pipeline needs a won stage');
  if (!active.some((s) => s.category === 'LOST')) problems.push('A pipeline needs a lost stage');
  if (stages.length > 30) problems.push('A pipeline can have at most 30 stages');
  return problems;
}

export interface TransitionDeal {
  status: DealStatus;
  stageId: string;
  amountMinor: number | null;
  expectedCloseDate: string | null;
  primaryContactId: string | null;
  probability: number;
  probabilityOverridden: boolean;
}

export interface TransitionInput {
  actualCloseDate?: string | null;
  lostReason?: string | null;
  /** Today in the organization's time zone (YYYY-MM-DD); close dates may not be later. */
  today: string;
}

export type TransitionResult =
  | { ok: true; kind: 'MOVE' | 'WIN' | 'LOSE' | 'REOPEN'; status: DealStatus; probability: number; actualCloseDate: string | null; lostReason: string | null }
  | { ok: false; code: 'SAME_STAGE' | 'STAGE_ARCHIVED' | 'CLOSED_TO_CLOSED' | 'CLOSE_DATE_REQUIRED' | 'CLOSE_DATE_INVALID' | 'LOST_REASON_REQUIRED' | 'REQUIREMENT_UNMET'; message: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Decides whether `deal` may move from `from` to `to` and what follows:
 * - open → open: probability follows the stage unless overridden;
 * - open → WON / LOST: needs an actual close date (not in the future); LOST needs a reason;
 * - WON / LOST → open: a reopen (close date and lost reason are cleared, history keeps them);
 * - WON ↔ LOST directly is refused: reopen first, so every decision stays traceable.
 */
export function evaluateTransition(deal: TransitionDeal, from: StageDefinition, to: StageDefinition, input: TransitionInput): TransitionResult {
  if (from.id === to.id) return { ok: false, code: 'SAME_STAGE', message: 'The deal is already in this stage' };
  if (to.archived) return { ok: false, code: 'STAGE_ARCHIVED', message: `“${to.name}” is archived` };
  if (from.category !== 'OPEN' && to.category !== 'OPEN') {
    return { ok: false, code: 'CLOSED_TO_CLOSED', message: 'A closed deal must be reopened before it can be closed differently' };
  }
  const req = to.requirements ?? {};
  if (req.amount && !(deal.amountMinor && deal.amountMinor > 0)) return { ok: false, code: 'REQUIREMENT_UNMET', message: `“${to.name}” requires a deal amount` };
  if (req.expectedCloseDate && !deal.expectedCloseDate) return { ok: false, code: 'REQUIREMENT_UNMET', message: `“${to.name}” requires an expected close date` };
  if (req.primaryContact && !deal.primaryContactId) return { ok: false, code: 'REQUIREMENT_UNMET', message: `“${to.name}” requires a primary contact` };

  if (to.category === 'WON' || to.category === 'LOST') {
    const date = input.actualCloseDate ?? null;
    if (!date) return { ok: false, code: 'CLOSE_DATE_REQUIRED', message: 'An actual close date is required to close a deal' };
    if (!DAY.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || date > input.today) {
      return { ok: false, code: 'CLOSE_DATE_INVALID', message: 'The close date must be a valid date that is not in the future' };
    }
    if (to.category === 'LOST') {
      const reason = input.lostReason?.trim();
      if (!reason) return { ok: false, code: 'LOST_REASON_REQUIRED', message: 'A lost reason is required' };
      return { ok: true, kind: 'LOSE', status: 'LOST', probability: 0, actualCloseDate: date, lostReason: reason };
    }
    return { ok: true, kind: 'WIN', status: 'WON', probability: 100, actualCloseDate: date, lostReason: null };
  }

  const probability = deal.probabilityOverridden && from.category === 'OPEN' ? deal.probability : to.probability;
  return { ok: true, kind: from.category === 'OPEN' ? 'MOVE' : 'REOPEN', status: 'OPEN', probability, actualCloseDate: null, lostReason: null };
}

/** Calendar period of a YYYY-MM-DD date: "2026-11" (month) or "2026-Q4" (quarter). */
export function periodOf(day: string, granularity: 'month' | 'quarter'): string {
  const [year, month] = day.split('-');
  if (granularity === 'month') return `${year}-${month}`;
  return `${year}-Q${Math.floor((Number(month) - 1) / 3) + 1}`;
}

/** Every period between two days inclusive (for complete, gap-free forecast tables). */
export function periodsBetween(from: string, to: string, granularity: 'month' | 'quarter'): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number) as [number, number];
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  while (y < ty || (y === ty && m <= tm)) {
    const period = periodOf(`${y}-${String(m).padStart(2, '0')}-01`, granularity);
    if (out.at(-1) !== period) out.push(period);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (out.length > 240) break;
  }
  return out;
}

/** Whole days between two YYYY-MM-DD dates (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Win rate (%) from closed counts; null without closed deals. */
export function winRate(won: number, lost: number): number | null {
  return won + lost === 0 ? null : Math.round((won / (won + lost)) * 1000) / 10;
}
