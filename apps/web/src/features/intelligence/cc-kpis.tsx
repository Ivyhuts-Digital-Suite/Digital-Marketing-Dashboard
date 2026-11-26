'use client';

import type { MetricComparison, MetricKey } from '@mp/shared';
import type { AnalyticsOverviewDto, CommandCenterDto, CurrencyKpis, TrendsDto } from '@mp/types';
import { MetricCard, MetricCardSkeleton, type MetricChange } from '@/components/ui/metric-card';
import { Alert } from '@/components/ui/primitives';
import { formatChange, formatMetric } from '@/features/analytics/format';
import { KPI_VALUE } from '@/features/analytics/kpi';
import { cplSeries, conversionRateSeries, conversionSeries, healthStatus, leadSeries, spendSeries } from './cc-data';

function toChange(c: MetricComparison | undefined): MetricChange | null {
  const text = formatChange(c);
  if (!c || !text || c.direction === 'unavailable') return null;
  return { text, direction: c.direction, assessment: c.assessment === 'improved' || c.assessment === 'worsened' ? c.assessment : 'neutral' };
}

const trendTone = (c: MetricComparison | undefined) => (c?.assessment === 'improved' ? 'success' : c?.assessment === 'worsened' ? 'danger' : 'primary');

/**
 * The KPI row: marketing status, spend, leads, CPL, conversion rate, campaign performance, content
 * performance. Everything comes from the analytics API for the selected period and currency.
 * Unavailable data is shown as unavailable with the reason, never as zero.
 */
export function HealthKpis({ d, overview, trends, currency, loading, error, canRead }: {
  d: CommandCenterDto;
  overview: AnalyticsOverviewDto | undefined;
  trends: TrendsDto | undefined;
  currency: string | null;
  loading: boolean;
  error: boolean;
  canRead: boolean;
}) {
  const health = healthStatus(d.attention);
  const hasSignals = d.attention.length > 0 || (d.campaigns.available && d.campaigns.intelligence.available);
  const kpis: CurrencyKpis | undefined = overview?.currencies.find((c) => c.currency === currency);

  const money = (metric: MetricKey) => {
    const value = kpis ? (KPI_VALUE[metric]?.(kpis.current) ?? null) : null;
    return value === null || !kpis ? null : formatMetric(metric, value, kpis.currency, { compact: metric === 'spend' });
  };
  const noData = !canRead ? 'No access to campaign data' : error ? 'Could not load performance data' : !kpis ? (overview?.dataState.connectedAccounts === 0 ? 'Connect an ad account' : 'No data in this period') : undefined;
  const metric = (key: MetricKey, label: string, info: string, series: Array<number | null>, empty: string, opts: { href?: string; hint?: string } = {}) => {
    const value = kpis ? money(key) : null;
    const comparison = kpis?.comparison[key];
    return (
      <MetricCard
        label={label}
        value={value}
        info={info}
        change={value !== null ? toChange(comparison) : null}
        trend={series}
        trendTone={trendTone(comparison)}
        unavailable={noData ?? empty}
        {...(opts.href && { href: opts.href })}
        {...(opts.hint && { hint: opts.hint })}
      />
    );
  };

  if (loading) return <KpiSkeleton />;
  const crmLeads = d.measurement.available ? d.measurement.crm.leads : null;
  return (
    <section aria-label="Key metrics" className="space-y-3">
      {!canRead && <Alert tone="info">Your role does not include campaign performance, so ad metrics are hidden.</Alert>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-7">
        <MetricCard
          label="Status"
          value={hasSignals ? health.label : null}
          tone={health.tone}
          hint={health.detail}
          unavailable="Connect data sources to monitor"
          href="#insights"
          info="Summarises the issues found automatically: “Needs action” if any is critical, “Watch” if there are warnings, otherwise “On track”. It is a status, not a score."
        />
        {metric('spend', 'Ad spend', 'Total advertising spend across connected platforms for the selected period. Change is versus the previous period of the same length.', spendSeries(trends, currency), 'No spend in this period', { href: '/marketing-analytics' })}
        {metric('leads', 'Leads', 'Leads reported by Google Ads and Meta Ads (conversions classified as leads). CRM leads are counted separately.', leadSeries(trends, currency), 'Lead tracking not reported', { href: '/marketing-analytics', ...(crmLeads !== null && { hint: `CRM: ${crmLeads}` }) })}
        {metric('cpl', 'Cost per lead', 'Spend on lead-tracking campaigns divided by leads. Lower is better.', cplSeries(trends, currency), 'No leads tracked', { href: '/marketing-analytics' })}
        {metric('conversionRate', 'Conversion rate', 'Conversions per click. Higher is better.', conversionRateSeries(trends, currency), 'No clicks in this period', { href: '/marketing-analytics' })}
        {metric('conversions', 'Results', 'Conversions recorded by the ad platforms (each platform’s own definition).', conversionSeries(trends, currency), 'No conversions', { href: '/campaigns' })}
        <MetricCard
          label="Content results"
          value={null}
          unavailable="Not measured yet"
          href="/content-studio"
          info={d.measurement.available ? d.measurement.contentPerformance.reason : d.measurement.reason}
        />
      </div>
    </section>
  );
}

export function KpiSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-7" role="status" aria-label="Loading metrics">
      {Array.from({ length: 7 }, (_, i) => (
        <MetricCardSkeleton key={i} />
      ))}
    </div>
  );
}
