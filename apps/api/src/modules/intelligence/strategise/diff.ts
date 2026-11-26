import type { StrategyChangeDto } from '@mp/types';

type Content = Record<string, unknown>;
const clip = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const arr = <T = Record<string, unknown>>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

function text(section: string, a: unknown, b: unknown, out: StrategyChangeDto[]) {
  const x = str(a);
  const y = str(b);
  if (x === y) return;
  out.push({ section, change: !x ? 'ADDED' : !y ? 'REMOVED' : 'CHANGED', before: x ? clip(x) : null, after: y ? clip(y) : null });
}

/** Compares keyed list items: added, removed, and changed where the described value differs. */
function list(section: string, prev: unknown, next: unknown, key: string, value: (item: Record<string, unknown>) => string, out: StrategyChangeDto[]) {
  const p = new Map(arr(prev).map((i) => [str(i[key]).toLowerCase(), i]));
  const n = new Map(arr(next).map((i) => [str(i[key]).toLowerCase(), i]));
  for (const [k, item] of n) {
    const before = p.get(k);
    if (!k) continue;
    if (!before) out.push({ section, change: 'ADDED', before: null, after: clip(`${str(item[key])}${value(item) ? ` — ${value(item)}` : ''}`) });
    else if (value(before) !== value(item)) out.push({ section, change: 'CHANGED', before: clip(`${str(before[key])} — ${value(before)}`), after: clip(`${str(item[key])} — ${value(item)}`) });
  }
  for (const [k, item] of p) if (k && !n.has(k)) out.push({ section, change: 'REMOVED', before: clip(str(item[key])), after: null });
}

/**
 * What a revision changed against the strategy it revises, computed from the two stored
 * documents (not written by the model), so a reviewer sees real differences.
 */
export function diffStrategies(prev: Content, next: Content): StrategyChangeDto[] {
  const out: StrategyChangeDto[] = [];
  text('Business objective', prev.businessObjective, next.businessObjective, out);
  text('Target audience', prev.targetAudience, next.targetAudience, out);
  text('Positioning', prev.positioning, next.positioning, out);
  list('Channel priorities', prev.channelStrategy, next.channelStrategy, 'channel', (i) => str(i.role), out);
  list('Initiatives', prev.initiatives, next.initiatives, 'title', (i) => `${str(i.priority).toLowerCase()} priority, ${str(i.objective)}`, out);
  list('KPI targets', prev.kpiTargets, next.kpiTargets, 'kpi', (i) => str(i.target), out);
  list('Budget direction', prev.budgetAllocation, next.budgetAllocation, 'channel', (i) => str(i.share), out);
  list('Content pillars', prev.contentPillars, next.contentPillars, 'pillar', (i) => str(i.description), out);
  const objectives = (c: Content) => arr<string>(c.campaignObjectives).map((o) => ({ o }));
  list('Campaign objectives', objectives(prev), objectives(next), 'o', () => '', out);
  return out;
}
