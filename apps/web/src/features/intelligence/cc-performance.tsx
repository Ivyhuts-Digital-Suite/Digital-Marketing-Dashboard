'use client';

import { useState } from 'react';
import type { MetricKey } from '@mp/shared';
import type { AnalyticsOverviewDto, TrendsDto } from '@mp/types';
import { Card } from '@/components/ui/primitives';
import { LoadingState } from '@/components/ui/states';
import { Section, SectionNote } from '@/components/ui/section';
import { Segmented } from '@/components/ui/tabs';
import { CampaignPerformance, PlatformShare } from '@/features/analytics/overview-page';
import { MetricToggle, TrendLineChart, pivotByProvider } from '@/features/analytics/charts';
import { DataStateEmpty, classifyDataState } from '@/features/analytics/data-state';
import { filtersFor, PERIODS } from './cc-data';

const CHART_METRICS: Array<{ value: MetricKey; label: string }> = [
  { value: 'spend', label: 'Spend' },
  { value: 'leads', label: 'Leads' },
  { value: 'cpl', label: 'CPL' },
  { value: 'conversions', label: 'Results' },
];

/**
 * Interactive performance view: a trend over the selected period (by platform), the channel split and
 * the top campaigns. Campaign names drill into the campaign page; "Open analytics" keeps the same range.
 */
export function PerformanceSection({ days, overview, trends, trendsLoading, currency, onCurrency, canRead }: {
  days: number;
  overview: AnalyticsOverviewDto | undefined;
  trends: TrendsDto | undefined;
  trendsLoading: boolean;
  currency: string | null;
  onCurrency: (c: string) => void;
  canRead: boolean;
}) {
  const [metric, setMetric] = useState<MetricKey>('spend');
  const [share, setShare] = useState<'spend' | 'leads'>('spend');
  const preset = PERIODS.find((p) => p.days === days)?.preset ?? 'last_30_days';

  if (!canRead)
    return (
      <Section id="performance" title="Performance">
        <SectionNote>Your role does not include campaign performance.</SectionNote>
      </Section>
    );
  const currencies = overview?.currencies.map((c) => c.currency) ?? [];
  const state = classifyDataState(overview?.dataState);
  const pivot = trends && currency ? pivotByProvider(trends, metric, currency) : null;

  return (
    <Section
      id="performance"
      title="Performance"
      description={`Last ${days} days${overview?.previousRange ? ', compared with the period before' : ''}. Click a campaign to drill in.`}
      href={`/marketing-analytics?preset=${preset}`}
      linkLabel="Open analytics"
      action={undefined}
    >
      {currencies.length > 1 && (
        <div className="mb-3">
          <Segmented label="Currency" value={currency ?? currencies[0]!} onChange={onCurrency} options={currencies.map((c) => ({ value: c, label: c }))} />
          <p className="mt-1 text-xs text-muted">Money is never converted or added across currencies.</p>
        </div>
      )}
      {!overview ? (
        <LoadingState />
      ) : state !== 'ready' || !currency ? (
        <DataStateEmpty state={overview.dataState} />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="min-w-0 p-4 lg:col-span-2">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">Trend by platform</h3>
                <MetricToggle label="Chart metric" value={metric} options={CHART_METRICS} onChange={setMetric} />
              </div>
              {trendsLoading || !pivot ? (
                <LoadingState />
              ) : (
                <TrendLineChart rows={pivot.rows} series={pivot.series} metric={metric} currency={currency} caption={`${CHART_METRICS.find((m) => m.value === metric)?.label} by platform`} />
              )}
            </Card>
            <Card className="min-w-0 p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">Channel comparison</h3>
                <MetricToggle label="Channel metric" value={share} options={[{ value: 'spend', label: 'Spend' }, { value: 'leads', label: 'Leads' }]} onChange={setShare} />
              </div>
              <PlatformShare data={overview} currency={currency} metric={share} />
            </Card>
          </div>
          <Card className="p-4">
            <h3 className="mb-3 text-sm font-semibold text-foreground">Top campaigns by spend</h3>
            <CampaignPerformance filters={filtersFor(days, currency)} currency={currency} />
          </Card>
        </div>
      )}
    </Section>
  );
}
