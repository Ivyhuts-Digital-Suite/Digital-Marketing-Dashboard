import type { DatePreset } from '@mp/shared';
import type { TrendsDto } from '@mp/types';
import type { AnalyticsFilters } from '@/features/analytics/api';

/** Command Center periods. Each maps to an analytics date preset so every number uses the same range. */
export const PERIODS: Array<{ days: 7 | 14 | 30 | 90; preset: DatePreset; label: string }> = [
  { days: 7, preset: 'last_7_days', label: '7 days' },
  { days: 14, preset: 'last_14_days', label: '14 days' },
  { days: 30, preset: 'last_30_days', label: '30 days' },
  { days: 90, preset: 'last_90_days', label: '90 days' },
];

export const filtersFor = (days: number, currency?: string): AnalyticsFilters => ({
  preset: PERIODS.find((p) => p.days === days)?.preset ?? 'last_30_days',
  compare: true,
  providers: [],
  accountIds: [],
  ...(currency && { currency }),
});

type Totals = TrendsDto['points'][number]['totals'];

const sum = (values: Array<number | null>) => {
  const present = values.filter((v): v is number => v !== null);
  // Not tracked in any row of the bucket: unavailable, never zero.
  return present.length ? present.reduce((a, b) => a + b, 0) : null;
};

/** One value per day (or bucket) across platforms, for one currency, for sparklines. */
export function bucketSeries(trends: TrendsDto | undefined, currency: string | null, read: (totals: Totals[]) => number | null) {
  if (!trends || !currency) return [];
  return trends.buckets.map((bucket) => {
    const rows = trends.points.filter((p) => p.bucket === bucket && p.currency === currency).map((p) => p.totals);
    return rows.length ? read(rows) : null;
  });
}

export const spendSeries = (t: TrendsDto | undefined, c: string | null) => bucketSeries(t, c, (rows) => sum(rows.map((r) => r.spendMicros)));
export const leadSeries = (t: TrendsDto | undefined, c: string | null) => bucketSeries(t, c, (rows) => sum(rows.map((r) => r.leads)));
export const conversionSeries = (t: TrendsDto | undefined, c: string | null) => bucketSeries(t, c, (rows) => sum(rows.map((r) => r.conversions)));
export const cplSeries = (t: TrendsDto | undefined, c: string | null) =>
  bucketSeries(t, c, (rows) => {
    // Same definition as the CPL KPI: only spend from rows that track leads is divided by leads.
    const spend = sum(rows.map((r) => r.leadSpendMicros));
    const leads = sum(rows.map((r) => r.leads));
    return spend !== null && leads !== null && leads > 0 ? spend / leads : null;
  });
export const conversionRateSeries = (t: TrendsDto | undefined, c: string | null) =>
  bucketSeries(t, c, (rows) => {
    const conversions = sum(rows.map((r) => r.conversions));
    const clicks = sum(rows.map((r) => r.clicks));
    return conversions !== null && clicks !== null && clicks > 0 ? (conversions / clicks) * 100 : null;
  });

/** Plain-language status from the attention list. A documented rule, not a score. */
export function healthStatus(attention: Array<{ severity: 'critical' | 'warning' | 'info' }>) {
  const critical = attention.filter((a) => a.severity === 'critical').length;
  const warnings = attention.filter((a) => a.severity === 'warning').length;
  if (critical) return { label: 'Needs action', tone: 'danger' as const, detail: `${critical} critical${warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}` };
  if (warnings) return { label: 'Watch', tone: 'warning' as const, detail: `${warnings} warning${warnings === 1 ? '' : 's'}` };
  return { label: 'On track', tone: 'success' as const, detail: 'No open issues' };
}
