'use client';

import { useState, type ReactNode } from 'react';
import { BREAKDOWN_LABELS, type BreakdownType, type IntegrationProvider } from '@mp/shared';
import type { BreakdownRowDto, EntityPerformanceRowDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { BarList, MetricToggle } from './charts';
import { formatCount, formatMetric, formatMoney, formatPercent, humanize, PROVIDER_COLORS } from './format';
import { StatusBadge } from './campaigns-page';

const VALUE_LABELS: Record<string, string> = {
  CONTENT: 'Display Network',
  SEARCH: 'Google Search',
  SEARCH_PARTNERS: 'Search partners',
  YOUTUBE_SEARCH: 'YouTube search',
  YOUTUBE_WATCH: 'YouTube videos',
  YOUTUBE: 'YouTube',
  MIXED: 'Cross-network',
  CONNECTED_TV: 'Connected TV',
  TABLET: 'Tablet',
  MOBILE: 'Mobile',
  DESKTOP: 'Desktop',
  OTHER: 'Other',
  UNSPECIFIED: 'Unspecified',
  UNKNOWN: 'Unknown',
  audience_network: 'Audience Network',
  messenger: 'Messenger',
  facebook: 'Facebook',
  instagram: 'Instagram',
  threads: 'Threads',
  mobile_app: 'Mobile app',
  mobile_web: 'Mobile web',
  desktop: 'Desktop',
  unknown: 'Unknown',
};

function labelPart(part: string) {
  if (VALUE_LABELS[part]) return VALUE_LABELS[part];
  // Provider enums (UPPER_SNAKE or lower_snake) are humanized; names (e.g. countries) are kept.
  return /^[A-Z0-9_]+$/.test(part) || /^[a-z0-9_]+$/.test(part) ? humanize(part) : part;
}

/** "25-34|female" → "25-34 · Female"; "instagram|instagram_stories" → "Instagram · Instagram stories". */
export function breakdownValueLabel(value: string) {
  return value.split('|').map(labelPart).join(' · ');
}

export interface EntityColumn {
  label: string;
  render: (row: EntityPerformanceRowDto) => ReactNode;
}

const ENTITY_COLUMNS: Record<string, EntityColumn> = {
  spend: { label: 'Spend', render: (r) => formatMoney(r.totals.spendMicros, r.currency) },
  impressions: { label: 'Impr.', render: (r) => formatCount(r.totals.impressions) },
  reach: { label: 'Reach', render: (r) => formatCount(r.totals.reach) },
  clicks: { label: 'Clicks', render: (r) => formatCount(r.totals.clicks) },
  linkClicks: { label: 'Link clicks', render: (r) => formatCount(r.totals.linkClicks) },
  ctr: { label: 'CTR', render: (r) => formatPercent(r.derived.ctr) },
  cpc: { label: 'CPC', render: (r) => formatMoney(r.derived.cpcMicros, r.currency) },
  conversions: { label: 'Conv.', render: (r) => formatMetric('conversions', r.totals.conversions, r.currency) },
  conversionRate: { label: 'Conv. rate', render: (r) => formatPercent(r.derived.conversionRate) },
  cpa: { label: 'CPA', render: (r) => formatMoney(r.derived.costPerConversionMicros, r.currency) },
  leads: { label: 'Leads', render: (r) => (r.totals.leads === null ? 'n/a' : formatMetric('leads', r.totals.leads, r.currency)) },
  cpl: { label: 'CPL', render: (r) => formatMoney(r.derived.cplMicros, r.currency) },
  roas: { label: 'ROAS', render: (r) => formatMetric('roas', r.derived.roas, r.currency) },
  videoViews: { label: 'Video views', render: (r) => formatCount(r.totals.videoViews) },
  thruPlays: { label: 'ThruPlays', render: (r) => formatCount(r.totals.thruPlays) },
};

export const DEFAULT_ENTITY_COLUMNS: Record<IntegrationProvider, string[]> = {
  GOOGLE_ADS: ['spend', 'impressions', 'clicks', 'ctr', 'cpc', 'conversions', 'cpa', 'leads', 'cpl'],
  META_ADS: ['spend', 'impressions', 'reach', 'linkClicks', 'ctr', 'cpc', 'conversions', 'leads', 'cpl'],
};

/** Performance table for ad groups, ad sets, ads, keywords or search terms. */
export function EntityTable({
  rows,
  nameLabel,
  columns,
  showStatus = true,
  emptyText,
  limit,
}: {
  rows: EntityPerformanceRowDto[];
  nameLabel: string;
  columns: string[];
  showStatus?: boolean;
  emptyText: string;
  limit?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!rows.length) return <p className="px-5 py-8 text-center text-sm text-muted">{emptyText}</p>;
  const visible = limit && !expanded ? rows.slice(0, limit) : rows;
  return (
    <div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-border">
            <tr className="text-xs text-muted">
              <th scope="col" className="px-5 py-2 text-left font-medium">{nameLabel}</th>
              {showStatus && <th scope="col" className="px-3 py-2 text-left font-medium">Status</th>}
              {columns.map((key) => (
                <th key={key} scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium last:pr-5">
                  {ENTITY_COLUMNS[key]!.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {visible.map((row) => (
              <tr key={`${row.campaignExternalId}:${row.adGroupExternalId}:${row.externalId}`}>
                <th scope="row" className="max-w-80 px-5 py-2.5 text-left font-medium text-foreground">
                  <span className="block truncate" title={row.name}>
                    {row.name}
                  </span>
                </th>
                {showStatus && (
                  <td className="px-3 py-2.5">
                    <StatusBadge status={row.status} />
                  </td>
                )}
                {columns.map((key) => (
                  <td key={key} className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-foreground last:pr-5">
                    {ENTITY_COLUMNS[key]!.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {limit && rows.length > limit && (
        <button type="button" onClick={() => setExpanded((v) => !v)} className="w-full border-t border-border px-5 py-2.5 text-left text-xs font-medium text-primary hover:bg-surface-hover">
          {expanded ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      )}
    </div>
  );
}

type BreakdownMetric = 'spend' | 'impressions' | 'clicks' | 'conversions';

const BREAKDOWN_METRIC_VALUE: Record<BreakdownMetric, (r: BreakdownRowDto) => number> = {
  spend: (r) => r.totals.spendMicros,
  impressions: (r) => r.totals.impressions,
  clicks: (r) => r.totals.clicks,
  conversions: (r) => r.totals.conversions,
};

/**
 * Breakdown explorer: one dimension at a time, bars of the chosen metric with CTR / CPC /
 * conversions alongside. Breakdown rows split campaign totals; they are never added to them.
 */
export function BreakdownPanel({
  rows,
  provider,
  types,
  className,
}: {
  rows: BreakdownRowDto[];
  provider: IntegrationProvider;
  /** Restrict and order the dimensions shown. */
  types?: BreakdownType[];
  className?: string;
}) {
  const available = (types ?? ([...new Set(rows.map((r) => r.breakdownType))] as BreakdownType[])).filter((t) => rows.some((r) => r.breakdownType === t));
  const [selected, setSelected] = useState<BreakdownType | null>(null);
  const [metric, setMetric] = useState<BreakdownMetric>('spend');
  const type = selected && available.includes(selected) ? selected : available[0];
  if (!type) return <p className={cn('py-8 text-center text-sm text-muted', className)}>No breakdown data for this period.</p>;

  const currency = rows.find((r) => r.breakdownType === type)?.currency ?? 'USD';
  const items = rows
    .filter((r) => r.breakdownType === type && r.currency === currency)
    .sort((a, b) => BREAKDOWN_METRIC_VALUE[metric](b) - BREAKDOWN_METRIC_VALUE[metric](a))
    .slice(0, 12)
    .map((r) => ({
      key: r.value,
      label: breakdownValueLabel(r.value),
      value: BREAKDOWN_METRIC_VALUE[metric](r),
      display: metric === 'spend' ? formatMoney(r.totals.spendMicros, r.currency) : formatMetric(metric, BREAKDOWN_METRIC_VALUE[metric](r), r.currency, { compact: true }),
      color: PROVIDER_COLORS[provider],
      hint: `CTR ${formatPercent(r.derived.ctr)} · CPC ${formatMoney(r.derived.cpcMicros, r.currency)} · ${formatMetric('conversions', r.totals.conversions, r.currency)} conversions`,
    }));

  return (
    <div className={className}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {available.length > 1 ? (
          <MetricToggle label="Breakdown dimension" value={type} onChange={setSelected} options={available.map((t) => ({ value: t, label: BREAKDOWN_LABELS[t].replace(/ \(.*\)$/, '') }))} />
        ) : (
          <p className="text-sm font-medium text-foreground">{BREAKDOWN_LABELS[type]}</p>
        )}
        <MetricToggle
          label="Breakdown metric"
          value={metric}
          onChange={setMetric}
          options={[
            { value: 'spend', label: 'Spend' },
            { value: 'impressions', label: 'Impr.' },
            { value: 'clicks', label: 'Clicks' },
            { value: 'conversions', label: 'Conv.' },
          ]}
        />
      </div>
      <BarList items={items} caption={`${BREAKDOWN_LABELS[type]} by ${metric}`} emptyText="No data for this dimension." />
      <p className="mt-3 text-xs text-muted">Hover a row for CTR, CPC and conversions. Showing up to 12 values.</p>
    </div>
  );
}
