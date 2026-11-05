import type { PipelineStage } from 'mongoose';
import { emptyTotals, type MetricTotals } from '@mp/shared';
import { PerformanceMetricModel } from '../models/performance-metric.model';

/**
 * Shared $group accumulators that turn daily rows into MetricTotals.
 *
 * Nullable metrics are summed together with a count of rows that actually reported them, so
 * "not reported" (null) stays distinct from a reported zero after aggregation. `$gt: [x, null]`
 * is true only for real numbers (BSON orders numbers above null and missing).
 */
const reported = (field: string) => ({ $gt: [`$metrics.${field}`, null] });

const NULLABLE = [
  'reach',
  'linkClicks',
  'interactions',
  'allConversions',
  'viewThroughConversions',
  'leads',
  'purchases',
  'landingPageViews',
  'outboundClicks',
  'postEngagement',
  'videoViews',
  'thruPlays',
  'videoP25',
  'videoP50',
  'videoP75',
  'videoP100',
] as const;

const share = '$metrics.searchImpressionShare';
const hasShare = { $gt: [share, 0] };
const eligible = { $cond: [hasShare, { $divide: ['$metrics.impressions', share] }, 0] };

export function totalsAccumulators(): Record<string, unknown> {
  const acc: Record<string, unknown> = {
    spendMicros: { $sum: '$metrics.spendMicros' },
    impressions: { $sum: '$metrics.impressions' },
    clicks: { $sum: '$metrics.clicks' },
    conversions: { $sum: '$metrics.conversions' },
    conversionValueMicros: { $sum: { $ifNull: ['$metrics.conversionValueMicros', 0] } },
    hasConversionValue: { $max: { $cond: [reported('conversionValueMicros'), 1, 0] } },
    leadSpendMicros: { $sum: { $cond: [reported('leads'), '$metrics.spendMicros', 0] } },
    valueSpendMicros: { $sum: { $cond: [reported('conversionValueMicros'), '$metrics.spendMicros', 0] } },
    reachImpressions: { $sum: { $cond: [reported('reach'), '$metrics.impressions', 0] } },
    searchImpressionsWithShare: { $sum: { $cond: [hasShare, '$metrics.impressions', 0] } },
    searchEligibleImpressions: { $sum: eligible },
    searchBudgetLostWeighted: {
      $sum: { $cond: [{ $and: [hasShare, reported('searchBudgetLostImpressionShare')] }, { $multiply: [eligible, '$metrics.searchBudgetLostImpressionShare'] }, 0] },
    },
    searchRankLostWeighted: {
      $sum: { $cond: [{ $and: [hasShare, reported('searchRankLostImpressionShare')] }, { $multiply: [eligible, '$metrics.searchRankLostImpressionShare'] }, 0] },
    },
    rows: { $sum: 1 },
  };
  for (const field of NULLABLE) {
    acc[field] = { $sum: { $ifNull: [`$metrics.${field}`, 0] } };
    acc[`${field}__n`] = { $sum: { $cond: [reported(field), 1, 0] } };
  }
  return acc;
}

export function toTotals(doc: Record<string, unknown>): MetricTotals {
  const t = emptyTotals();
  const n = (key: string) => Number(doc[key] ?? 0);
  t.spendMicros = n('spendMicros');
  t.leadSpendMicros = n('leadSpendMicros');
  t.valueSpendMicros = n('valueSpendMicros');
  t.impressions = n('impressions');
  t.clicks = n('clicks');
  t.conversions = roundCount(n('conversions'));
  t.conversionValueMicros = n('conversionValueMicros');
  t.hasConversionValue = n('hasConversionValue') > 0;
  t.reachImpressions = n('reachImpressions');
  t.searchImpressionsWithShare = n('searchImpressionsWithShare');
  t.searchEligibleImpressions = n('searchEligibleImpressions') > 0 ? n('searchEligibleImpressions') : null;
  t.searchBudgetLostWeighted = t.searchEligibleImpressions ? n('searchBudgetLostWeighted') : null;
  t.searchRankLostWeighted = t.searchEligibleImpressions ? n('searchRankLostWeighted') : null;
  for (const field of NULLABLE) {
    (t as unknown as Record<string, number | null>)[field] = n(`${field}__n`) > 0 ? roundCount(n(field)) : null;
  }
  return t;
}

/** Adds two totals of the SAME currency (callers group by currency first). */
export function mergeTotals(a: MetricTotals, b: MetricTotals): MetricTotals {
  const out = { ...a } as unknown as Record<string, number | boolean | null>;
  const right = b as unknown as Record<string, number | boolean | null>;
  for (const [key, value] of Object.entries(right)) {
    const left = out[key];
    if (typeof value === 'boolean' || typeof left === 'boolean') out[key] = Boolean(left) || Boolean(value);
    else if (left === null && value === null) out[key] = null;
    else out[key] = roundCount(Number(left ?? 0) + Number(value ?? 0));
  }
  // Money must stay integral.
  for (const key of ['spendMicros', 'leadSpendMicros', 'valueSpendMicros', 'conversionValueMicros']) out[key] = Math.round(Number(out[key]));
  return out as unknown as MetricTotals;
}

/** Conversions can be fractional; trim float noise from summation to 4 decimals. */
const roundCount = (value: number) => Math.round(value * 10_000) / 10_000;

export interface AggregateOptions {
  match: Record<string, unknown>;
  /** $group _id expression; null for a single total. */
  groupBy: Record<string, unknown> | null;
  sort?: Record<string, 1 | -1>;
  limit?: number;
  /** Additional $group accumulators returned under `extra` (e.g. `{ name: { $last: '$entityName' } }`). */
  extra?: Record<string, unknown>;
}

/** Runs the aggregation; every match must include organizationId (enforced by the tenant guard). */
export async function aggregateTotals<K = Record<string, unknown>>(
  options: AggregateOptions,
): Promise<Array<{ key: K; totals: MetricTotals; rows: number; extra: Record<string, unknown> }>> {
  const extraKeys = Object.keys(options.extra ?? {});
  const pipeline: PipelineStage[] = [
    { $match: options.match },
    { $group: { _id: options.groupBy, ...totalsAccumulators(), ...options.extra } as PipelineStage.Group['$group'] },
  ];
  if (options.sort) pipeline.push({ $sort: options.sort });
  if (options.limit) pipeline.push({ $limit: options.limit });
  const docs = (await PerformanceMetricModel.aggregate(pipeline)) as Array<Record<string, unknown> & { _id: K }>;
  return docs.map((doc) => ({
    key: doc._id,
    totals: toTotals(doc),
    rows: Number(doc.rows ?? 0),
    extra: Object.fromEntries(extraKeys.map((k) => [k, doc[k]])),
  }));
}
