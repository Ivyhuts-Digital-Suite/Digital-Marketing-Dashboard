'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowDown, ArrowUp, Minus } from 'lucide-react';
import { metricDefinition, type MetricComparison, type MetricKey } from '@mp/shared';
import { Skeleton } from '@/components/ui/primitives';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { useOverview, useTrends } from '@/features/analytics/api';
import { pivotByProvider, TrendLineChart } from '@/features/analytics/charts';
import { formatChange, formatMetric } from '@/features/analytics/format';
import { KPI_VALUE } from '@/features/analytics/kpi';
import { chartCurrency } from '@/features/analytics/overview-page';
import { describeMetric } from '@/features/analytics/plain-language';
import { filtersFor } from '@/features/intelligence/cc-data';

const TABS: Array<{ key: MetricKey; label: string; ask: string }> = [
  { key: 'spend', label: 'Ad spend', ask: 'What you spent' },
  { key: 'leads', label: 'Leads from ads', ask: 'What it brought in' },
  { key: 'cpl', label: 'Cost per lead', ask: 'What each lead cost' },
];

const assessment = (c: MetricComparison | undefined) => (c?.assessment === 'improved' ? 'text-success' : c?.assessment === 'worsened' ? 'text-danger' : 'text-muted');

/**
 * The marketing pulse as one interactive chart. The three tiles are the selector: choose spend,
 * leads or cost per lead and the chart beneath redraws for the last 30 days, split by platform.
 * Missing data stays missing (no invented line), and each tile explains itself in plain words.
 */
export function PulseChart() {
  const { can } = useWorkspace();
  const [metric, setMetric] = useState<MetricKey>('spend');
  const filters = filtersFor(30);
  const overview = useOverview(filters);
  const currency = overview.data ? chartCurrency(overview.data) : null;
  const trends = useTrends({ ...filters, ...(currency && { currency }) }, 'day');
  if (!can('campaigns:read')) return null;
  if (overview.isPending) return <Skeleton className="h-96 rounded-2xl" />;

  const kpis = overview.data?.currencies.find((c) => c.currency === currency);
  const none = overview.isError ? 'Could not load performance data.' : overview.data?.dataState.connectedAccounts === 0 ? 'Connect an ad account to see how your advertising performs.' : 'No advertising data in the last 30 days.';
  const chart = trends.data && currency && kpis ? pivotByProvider(trends.data, metric, currency) : null;
  const selectedRaw = kpis ? (KPI_VALUE[metric]?.(kpis.current) ?? null) : null;
  const sentence = describeMetric(metric === 'leads' ? 'leads' : metric, selectedRaw, currency);

  return (
    <section aria-label="Marketing pulse" className="rounded-2xl border border-border bg-surface p-4 shadow-card">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight">
          Marketing pulse <span className="ml-1 text-sm font-normal text-muted">last 30 days{currency ? `, ${currency}` : ''}</span>
        </h2>
        <Link href="/workflow/analyse" className="text-sm font-medium text-primary hover:underline">Open the full analysis</Link>
      </div>
      <div role="tablist" aria-label="Choose what to chart" className="grid grid-cols-3 gap-2">
        {TABS.map((t) => {
          const raw = kpis ? (KPI_VALUE[t.key]?.(kpis.current) ?? null) : null;
          const value = raw === null || !kpis ? null : formatMetric(t.key, raw, kpis.currency, { compact: t.key === 'spend' });
          const cmp = kpis?.comparison[t.key];
          const change = value !== null ? formatChange(cmp) : null;
          const selected = metric === t.key;
          const Icon = cmp?.direction === 'up' ? ArrowUp : cmp?.direction === 'down' ? ArrowDown : Minus;
          return (
            <button key={t.key} type="button" role="tab" aria-selected={selected} onClick={() => setMetric(t.key)} className={cn('rounded-xl border px-3 py-2.5 text-left transition-all', selected ? 'border-primary bg-primary-soft shadow-card' : 'border-border hover:border-border-strong hover:bg-surface-hover')}>
              <span className="block truncate text-xs font-medium text-muted">{t.label}</span>
              <span className="mt-0.5 block truncate text-xl font-semibold tabular-nums text-foreground sm:text-2xl">{value ?? '—'}</span>
              <span className={cn('flex min-h-4 items-center gap-0.5 text-xs font-medium tabular-nums', assessment(cmp))}>
                {change ? (
                  <>
                    <Icon className="size-3" aria-hidden />
                    {change}
                    <span className="sr-only"> compared with the 30 days before</span>
                  </>
                ) : (
                  <span className="font-normal text-subtle">{value === null ? 'Not available' : 'No comparison'}</span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <div role="tabpanel" aria-label={`${metricDefinition(metric).label} by day`} className="mt-4">
        {chart && selectedRaw !== null ? (
          <>
            <TrendLineChart rows={chart.rows} series={chart.series} metric={metric} currency={currency!} caption={`${metricDefinition(metric).label} by day, last 30 days`} height="h-56" />
            {sentence && <p className="mt-2 text-sm text-muted">{sentence}</p>}
          </>
        ) : (
          <p className="flex h-56 items-center justify-center px-6 text-center text-sm text-muted">{metric === 'cpl' || metric === 'leads' ? (kpis ? 'Your campaigns do not report lead conversions, so this cannot be charted.' : none) : none}</p>
        )}
      </div>
    </section>
  );
}
