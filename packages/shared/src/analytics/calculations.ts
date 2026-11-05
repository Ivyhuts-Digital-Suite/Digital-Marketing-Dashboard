import { metricDefinition, type MetricKey } from './metrics';

/**
 * Aggregated base metrics for one currency. Money is integer micros (1 unit = 1,000,000
 * micros); sums of integers below 2^53 (≈ 9 billion currency units) are exact, and money is
 * never added across currencies.
 */
export interface MetricTotals {
  spendMicros: number;
  /** Spend of rows that track leads — the CPL denominator (rows without lead tracking are excluded). */
  leadSpendMicros: number;
  /** Spend of rows that report conversion value — the ROAS denominator. */
  valueSpendMicros: number;
  impressions: number;
  /** Sum of daily reach (Meta only); null when no row reports reach. */
  reach: number | null;
  /** Impressions from rows that report reach — the correct numerator for frequency. */
  reachImpressions: number;
  clicks: number;
  linkClicks: number | null;
  interactions: number | null;
  conversions: number;
  allConversions: number | null;
  viewThroughConversions: number | null;
  conversionValueMicros: number;
  /** True when at least one row reported a conversion value (enables ROAS). */
  hasConversionValue: boolean;
  /** Null when no aggregated row tracks leads (CPL is then undefined, not zero). */
  leads: number | null;
  purchases: number | null;
  landingPageViews: number | null;
  outboundClicks: number | null;
  postEngagement: number | null;
  videoViews: number | null;
  thruPlays: number | null;
  videoP25: number | null;
  videoP50: number | null;
  videoP75: number | null;
  videoP100: number | null;
  /** Impressions of rows that report a Search impression share (numerator of the weighted share). */
  searchImpressionsWithShare: number;
  /** Estimated eligible Search impressions (Σ impressions / share) — weights impression-share averages. */
  searchEligibleImpressions: number | null;
  searchBudgetLostWeighted: number | null;
  searchRankLostWeighted: number | null;
}

export function emptyTotals(): MetricTotals {
  return {
    spendMicros: 0,
    leadSpendMicros: 0,
    valueSpendMicros: 0,
    impressions: 0,
    reach: null,
    reachImpressions: 0,
    clicks: 0,
    linkClicks: null,
    interactions: null,
    conversions: 0,
    allConversions: null,
    viewThroughConversions: null,
    conversionValueMicros: 0,
    hasConversionValue: false,
    leads: null,
    purchases: null,
    landingPageViews: null,
    outboundClicks: null,
    postEngagement: null,
    videoViews: null,
    thruPlays: null,
    videoP25: null,
    videoP50: null,
    videoP75: null,
    videoP100: null,
    searchImpressionsWithShare: 0,
    searchEligibleImpressions: null,
    searchBudgetLostWeighted: null,
    searchRankLostWeighted: null,
  };
}

/** Rounded to 4 decimals to keep JSON stable; ratios are display values, not money. */
const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** a / b, or null when the denominator is zero or missing (never Infinity or NaN). */
export function safeRatio(numerator: number | null, denominator: number | null): number | null {
  if (numerator === null || denominator === null || denominator === 0) return null;
  return numerator / denominator;
}

const percent = (n: number | null, d: number | null) => {
  const r = safeRatio(n, d);
  return r === null ? null : round4(r * 100);
};

/** Money ratio in micros: integer division rounded half-up. Inputs are exact integers. */
const moneyPer = (micros: number, per: number | null, scale = 1) => {
  if (per === null || per === 0) return null;
  return Math.round((micros * scale) / per);
};

export interface DerivedMetrics {
  ctr: number | null;
  linkCtr: number | null;
  interactionRate: number | null;
  cpcMicros: number | null;
  cpmMicros: number | null;
  conversionRate: number | null;
  costPerConversionMicros: number | null;
  cplMicros: number | null;
  roas: number | null;
  frequency: number | null;
  searchImpressionShare: number | null;
  searchBudgetLostImpressionShare: number | null;
  searchRankLostImpressionShare: number | null;
}

/**
 * KPIs calculated from aggregated totals (never by averaging per-day ratios):
 * CTR = clicks/impressions×100 · CPC = spend/clicks · CPM = spend/impressions×1000 ·
 * CPA = spend/conversions · CPL = spend of lead-tracking rows / leads ·
 * Conversion rate = conversions/clicks×100 · ROAS = value / spend of value-reporting rows.
 * Restricting the CPL and ROAS denominators keeps rows that cannot produce leads or value
 * (e.g. Google ad groups, accounts without value tracking) from distorting them.
 * Any zero or missing denominator yields null.
 */
export function deriveMetrics(t: MetricTotals): DerivedMetrics {
  const eligible = t.searchEligibleImpressions;
  return {
    ctr: percent(t.clicks, t.impressions),
    linkCtr: t.linkClicks === null ? null : percent(t.linkClicks, t.impressions),
    interactionRate: t.interactions === null ? null : percent(t.interactions, t.impressions),
    cpcMicros: moneyPer(t.spendMicros, t.clicks),
    cpmMicros: moneyPer(t.spendMicros, t.impressions, 1000),
    conversionRate: percent(t.conversions, t.clicks),
    costPerConversionMicros: moneyPer(t.spendMicros, t.conversions),
    cplMicros: t.leads === null ? null : moneyPer(t.leadSpendMicros, t.leads),
    roas: t.hasConversionValue && t.valueSpendMicros > 0 ? round4(t.conversionValueMicros / t.valueSpendMicros) : null,
    frequency: t.reach ? round4(t.reachImpressions / t.reach) : null,
    searchImpressionShare: eligible ? percent(t.searchImpressionsWithShare, eligible) : null,
    searchBudgetLostImpressionShare: eligible && t.searchBudgetLostWeighted !== null ? percent(t.searchBudgetLostWeighted, eligible) : null,
    searchRankLostImpressionShare: eligible && t.searchRankLostWeighted !== null ? percent(t.searchRankLostWeighted, eligible) : null,
  };
}

export type ChangeDirection = 'up' | 'down' | 'flat' | 'unavailable';
export type ChangeAssessment = 'improved' | 'worsened' | 'neutral' | 'unavailable';

export interface MetricComparison {
  current: number | null;
  previous: number | null;
  absoluteChange: number | null;
  /** Null when the previous value is zero or missing (a change from 0 has no percentage). */
  percentChange: number | null;
  direction: ChangeDirection;
  /**
   * Interpretation using the metric's polarity. Neutral metrics (spend, frequency) are never
   * judged: more spend is not "bad" and less spend is not "good".
   */
  assessment: ChangeAssessment;
}

const FLAT_EPSILON = 1e-9;

export function compareMetric(key: MetricKey, current: number | null, previous: number | null): MetricComparison {
  if (current === null || previous === null) {
    return { current, previous, absoluteChange: null, percentChange: null, direction: 'unavailable', assessment: 'unavailable' };
  }
  const absoluteChange = current - previous;
  const direction: ChangeDirection = Math.abs(absoluteChange) < FLAT_EPSILON ? 'flat' : absoluteChange > 0 ? 'up' : 'down';
  const percentChange = previous === 0 ? null : round4((absoluteChange / Math.abs(previous)) * 100);
  const polarity = metricDefinition(key).polarity;
  const assessment: ChangeAssessment =
    direction === 'flat' || polarity === 'neutral'
      ? 'neutral'
      : (direction === 'up') === (polarity === 'higher_is_better')
        ? 'improved'
        : 'worsened';
  return { current, previous, absoluteChange: Number.isInteger(absoluteChange) ? absoluteChange : round4(absoluteChange), percentChange, direction, assessment };
}

/** Converts a provider decimal amount in major units ("12.34") to integer micros without float drift. */
export function majorUnitsToMicros(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const text = typeof value === 'number' ? value.toFixed(6) : value.trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const [, sign, whole, fraction = ''] = match;
  const micros = Number(whole) * 1_000_000 + Number(fraction.padEnd(6, '0').slice(0, 6)) + (Number(fraction[6] ?? 0) >= 5 ? 1 : 0);
  if (!Number.isSafeInteger(micros)) return null;
  return sign === '-' ? -micros : micros;
}
