'use client';

import { ArrowDown, ArrowUp, Minus } from 'lucide-react';
import { metricDefinition, type MetricComparison, type MetricKey } from '@mp/shared';
import type { CurrencyKpis, KpiSet } from '@mp/types';
import { Card, Skeleton } from '@/components/ui/primitives';
import { cn } from '@/lib/cn';
import { formatChange, formatMetric, formatMoney } from './format';

/** Reads a KPI from a totals/derived set (money in micros), mirroring the API's comparison keys. */
export const KPI_VALUE: Record<string, (s: KpiSet) => number | null> = {
  spend: (s) => s.totals.spendMicros,
  impressions: (s) => s.totals.impressions,
  reach: (s) => s.totals.reach,
  frequency: (s) => s.derived.frequency,
  clicks: (s) => s.totals.clicks,
  linkClicks: (s) => s.totals.linkClicks,
  ctr: (s) => s.derived.ctr,
  cpc: (s) => s.derived.cpcMicros,
  cpm: (s) => s.derived.cpmMicros,
  conversions: (s) => s.totals.conversions,
  conversionRate: (s) => s.derived.conversionRate,
  costPerConversion: (s) => s.derived.costPerConversionMicros,
  leads: (s) => s.totals.leads,
  cpl: (s) => s.derived.cplMicros,
  conversionValue: (s) => (s.totals.hasConversionValue ? s.totals.conversionValueMicros : null),
  roas: (s) => s.derived.roas,
};

export const OVERVIEW_KPIS: Array<{ key: MetricKey; label: string; empty: string }> = [
  { key: 'spend', label: 'Total ad spend', empty: 'No spend' },
  { key: 'impressions', label: 'Impressions', empty: 'No impressions' },
  { key: 'reach', label: 'Reach', empty: 'Reported by Meta only' },
  { key: 'clicks', label: 'Clicks', empty: 'No clicks' },
  { key: 'ctr', label: 'CTR', empty: 'No impressions' },
  { key: 'conversions', label: 'Total conversions', empty: 'No conversions' },
  { key: 'leads', label: 'Total leads', empty: 'Lead tracking not reported' },
  { key: 'cpc', label: 'Average CPC', empty: 'No clicks' },
  { key: 'cpl', label: 'Average CPL', empty: 'No leads tracked' },
  { key: 'roas', label: 'ROAS', empty: 'No conversion value reported' },
];

const ASSESSMENT_CLASS = {
  improved: 'text-success',
  worsened: 'text-danger',
  neutral: 'text-muted',
  unavailable: 'text-subtle',
} as const;

const ASSESSMENT_WORD = { improved: 'better', worsened: 'worse', neutral: '', unavailable: '' } as const;

export function ChangeIndicator({ comparison, className }: { comparison: MetricComparison | undefined; className?: string }) {
  const text = formatChange(comparison);
  if (!comparison || !text) return <span className={cn('text-xs text-subtle', className)}>No prior data</span>;
  const Icon = comparison.direction === 'up' ? ArrowUp : comparison.direction === 'down' ? ArrowDown : Minus;
  const word = ASSESSMENT_WORD[comparison.assessment];
  return (
    <span className={cn('inline-flex items-center gap-0.5 text-xs font-medium tabular-nums', ASSESSMENT_CLASS[comparison.assessment], className)}>
      <Icon className="size-3" aria-hidden />
      {text}
      <span className="sr-only">
        {' '}
        {comparison.direction === 'up' ? 'increase' : comparison.direction === 'down' ? 'decrease' : 'no change'}
        {word ? `, ${word}` : ''}
      </span>
    </span>
  );
}

export function KpiCard({
  metric,
  label,
  empty,
  kpis,
  showComparison,
}: {
  metric: MetricKey;
  label: string;
  empty: string;
  kpis: CurrencyKpis;
  showComparison: boolean;
}) {
  const value = KPI_VALUE[metric]?.(kpis.current) ?? null;
  const previous = kpis.previous ? (KPI_VALUE[metric]?.(kpis.previous) ?? null) : null;
  const def = metricDefinition(metric);
  return (
    <Card className="p-4" title={def.formula ? `${def.description} Formula: ${def.formula}.` : def.description}>
      <p className="truncate text-xs font-medium text-muted">{label}</p>
      <p className={cn('mt-1.5 truncate font-semibold tabular-nums tracking-tight text-foreground', value === null ? 'text-base text-subtle' : 'text-xl')}>
        {value === null ? '—' : formatMetric(metric, value, kpis.currency, { compact: def.unit === 'count' && value >= 1e6 })}
      </p>
      {value === null ? (
        <p className="mt-1 truncate text-xs text-subtle">{empty}</p>
      ) : showComparison ? (
        <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-subtle">
          <ChangeIndicator comparison={kpis.comparison[metric]} />
          {previous !== null && <span className="truncate">vs {formatMetric(metric, previous, kpis.currency, { compact: true })}</span>}
        </p>
      ) : null}
    </Card>
  );
}

/** KPI grid for one currency. Money is never combined across currencies. */
export function KpiGrid({ kpis, showComparison, metrics = OVERVIEW_KPIS, heading }: { kpis: CurrencyKpis; showComparison: boolean; metrics?: typeof OVERVIEW_KPIS; heading?: boolean }) {
  return (
    <section aria-label={`Key metrics in ${kpis.currency}`}>
      {heading && (
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
          {kpis.currency} · {formatMoney(kpis.current.totals.spendMicros, kpis.currency)} spend
        </h2>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {metrics.map((m) => (
          <KpiCard key={m.key} metric={m.key} label={m.label} empty={m.empty} kpis={kpis} showComparison={showComparison} />
        ))}
      </div>
    </section>
  );
}

export function KpiGridSkeleton({ count = 10 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5" role="status" aria-label="Loading metrics">
      {Array.from({ length: count }, (_, i) => (
        <Card key={i} className="p-4">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="mt-3 h-6 w-24" />
          <Skeleton className="mt-2 h-3 w-16" />
        </Card>
      ))}
    </div>
  );
}
