'use client';

import { useId, type ReactNode } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from 'recharts';
import type { NameType, ValueType } from 'recharts/types/component/DefaultTooltipContent';
import { metricDefinition, type IntegrationProvider, type MetricKey } from '@mp/shared';
import type { TrendsDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { formatBucket, formatMetric, PROVIDER_COLORS, PROVIDER_LABELS } from './format';
import { KPI_VALUE } from './kpi';

const AXIS_TICK = { fill: 'var(--subtle)', fontSize: 11 };
const PROVIDER_ORDER: IntegrationProvider[] = ['GOOGLE_ADS', 'META_ADS'];

export interface SeriesSpec {
  key: string;
  label: string;
  color: string;
}

export interface TrendRow {
  bucket: string;
  label: string;
  [series: string]: string | number | null;
}

/** Pivots trend points into one row per bucket with a column per provider for one metric. */
export function pivotByProvider(trends: TrendsDto, metric: MetricKey, currency: string) {
  const providers = PROVIDER_ORDER.filter((p) => trends.points.some((pt) => pt.provider === p && pt.currency === currency));
  const read = KPI_VALUE[metric]!;
  const rows: TrendRow[] = trends.buckets.map((bucket) => {
    const row: TrendRow = { bucket, label: formatBucket(bucket, trends.granularity) };
    for (const provider of providers) {
      const point = trends.points.find((pt) => pt.bucket === bucket && pt.provider === provider && pt.currency === currency);
      // A bucket with no rows for a provider means no delivery: zero for additive counts, a gap for ratios.
      row[provider] = point ? read(point) : metricDefinition(metric).additive ? 0 : null;
    }
    return row;
  });
  const series: SeriesSpec[] = providers.map((p) => ({ key: p, label: PROVIDER_LABELS[p], color: PROVIDER_COLORS[p] }));
  return { rows, series };
}

function Legend({ series }: { series: SeriesSpec[] }) {
  if (series.length < 2) return null;
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted" aria-hidden>
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span className="h-0.5 w-3.5 rounded-full" style={{ background: s.color }} />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

function TrendTooltip({ active, payload, label, metric, currency, series }: TooltipContentProps<ValueType, NameType> & { metric: MetricKey; currency: string; series: SeriesSpec[] }) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload as TrendRow | undefined;
  return (
    <div className="min-w-40 rounded-lg border border-border bg-surface px-3 py-2 text-xs shadow-md">
      <p className="font-medium text-foreground">{row?.label ?? label}</p>
      <ul className="mt-1 space-y-0.5">
        {series.map((s) => (
          <li key={s.key} className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-muted">
              <span className="size-2 rounded-full" style={{ background: s.color }} aria-hidden />
              {s.label}
            </span>
            <span className="font-semibold tabular-nums text-foreground">{formatMetric(metric, (row?.[s.key] as number | null) ?? null, currency)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Change over time for one metric, one line per series (platform), on a single axis.
 * Crosshair tooltip, legend for ≥2 series, and an equivalent data table for screen readers.
 */
export function TrendLineChart({
  rows,
  series,
  metric,
  currency,
  caption,
  height = 'h-60',
}: {
  rows: TrendRow[];
  series: SeriesSpec[];
  metric: MetricKey;
  currency: string;
  caption: string;
  height?: string;
}) {
  const unit = metricDefinition(metric).unit;
  const hasValues = rows.some((r) => series.some((s) => r[s.key] !== null && r[s.key] !== 0));
  const dots = rows.length <= 2;
  if (!hasValues) {
    return <p className={cn('flex items-center justify-center text-sm text-muted', height)}>No {metricDefinition(metric).label.toLowerCase()} in this period.</p>;
  }
  return (
    <figure className="space-y-2">
      <Legend series={series} />
      <div className={height} aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} tick={AXIS_TICK} interval="preserveStartEnd" minTickGap={24} />
            <YAxis
              tickLine={false}
              axisLine={false}
              tick={AXIS_TICK}
              width={56}
              allowDecimals={unit !== 'count'}
              tickFormatter={(v: number) => formatMetric(metric, v, currency, { compact: true })}
            />
            <Tooltip
              content={(props) => <TrendTooltip {...props} metric={metric} currency={currency} series={series} />}
              cursor={{ stroke: 'var(--border-strong)', strokeWidth: 1 }}
            />
            {series.map((s) => (
              <Line
                key={s.key}
                type="monotone"
                dataKey={s.key}
                name={s.label}
                stroke={s.color}
                strokeWidth={2}
                dot={dots ? { r: 4, strokeWidth: 2, stroke: 'var(--surface)', fill: s.color } : false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--surface)' }}
                connectNulls={false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <DataTable caption={caption} rows={rows} series={series} format={(v) => formatMetric(metric, v, currency)} />
    </figure>
  );
}

export function DataTable({ caption, rows, series, format }: { caption: string; rows: TrendRow[]; series: SeriesSpec[]; format: (v: number | null) => string }) {
  return (
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Period</th>
          {series.map((s) => (
            <th key={s.key} scope="col">
              {s.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.bucket}>
            <th scope="row">{r.label}</th>
            {series.map((s) => (
              <td key={s.key}>{format((r[s.key] as number | null) ?? null)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export interface BarItem {
  key: string;
  label: ReactNode;
  value: number | null;
  display: string;
  color?: string;
  hint?: string;
}

/**
 * Horizontal magnitude bars with direct value labels (HTML, so labels never collide).
 * Bars share one scale within the list; null values are listed without a bar.
 */
export function BarList({ items, caption, emptyText = 'No data in this period.' }: { items: BarItem[]; caption: string; emptyText?: string }) {
  const id = useId();
  const max = Math.max(0, ...items.map((i) => i.value ?? 0));
  if (!items.length || max === 0) return <p className="py-6 text-center text-sm text-muted">{emptyText}</p>;
  return (
    <ul className="space-y-3" aria-labelledby={id}>
      <li id={id} className="sr-only">
        {caption}
      </li>
      {items.map((item) => (
        <li key={item.key} title={item.hint}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate text-foreground">{item.label}</span>
            <span className="shrink-0 font-semibold tabular-nums text-foreground">{item.display}</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-surface-muted" aria-hidden>
            {item.value !== null && item.value > 0 && (
              <div className="h-full rounded-full" style={{ width: `${Math.max(1.5, (item.value / max) * 100)}%`, background: item.color ?? 'var(--chart-1)' }} />
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Segmented control for switching the metric shown in a chart card. */
export function MetricToggle<T extends string>({ value, options, onChange, label }: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-border bg-surface-muted p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
            value === o.value ? 'bg-surface text-foreground shadow-xs' : 'text-muted hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function ProviderDot({ provider }: { provider: IntegrationProvider }) {
  return <span className="inline-block size-2 shrink-0 rounded-full" style={{ background: PROVIDER_COLORS[provider] }} aria-hidden />;
}
