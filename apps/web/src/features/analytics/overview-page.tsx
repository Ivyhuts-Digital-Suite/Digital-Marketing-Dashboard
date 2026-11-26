'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import type { MetricKey } from '@mp/shared';
import type { AnalyticsOverviewDto, PlatformComparisonDto } from '@mp/types';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { ButtonLink } from '@/components/ui/button';
import { Alert, Card, CardHeader } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { useAnalyticsFilters, useCampaignList, useOverview, usePlatformComparison, useTrends } from './api';
import { ExportMenu, SyncNowButton } from './actions';
import { BarList, MetricToggle, ProviderDot, TrendLineChart, pivotByProvider } from './charts';
import { DataStateBanner, DataStateEmpty, FreshnessNote, classifyDataState } from './data-state';
import { AnalyticsFilterBar, PRESET_LABELS } from './filters';
import { formatMetric, formatMoney, formatPercent, formatRange, PROVIDER_COLORS, PROVIDER_LABELS } from './format';
import { ChangeIndicator, KpiGrid, KpiGridSkeleton } from './kpi';

type Granularity = 'day' | 'week' | 'month';

export function ChartCard({ title, description, action, children, className }: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={className}>
      <CardHeader title={title} description={description} action={action} />
      <div className="p-5">{children}</div>
    </Card>
  );
}

/** Charts show one currency at a time: the filtered one, else the currency with most spend. */
export function chartCurrency(overview: { currencies: Array<{ currency: string; current: { totals: { spendMicros: number } } }> }, selected?: string) {
  if (selected) return selected;
  return [...overview.currencies].sort((a, b) => b.current.totals.spendMicros - a.current.totals.spendMicros)[0]?.currency ?? null;
}

function RangeSummary({ data }: { data: AnalyticsOverviewDto }) {
  return (
    <p className="mb-4 text-sm text-muted">
      <span className="font-medium text-foreground">{PRESET_LABELS[data.preset as keyof typeof PRESET_LABELS] ?? 'Custom range'}</span> · {formatRange(data.range)}
      {data.previousRange && <> · compared with {formatRange(data.previousRange)}</>}
    </p>
  );
}

export function PlatformShare({ data, currency, metric }: { data: AnalyticsOverviewDto; currency: string; metric: 'spend' | 'leads' }) {
  const rows = data.byProvider.filter((p) => p.currency === currency);
  const total = rows.reduce((sum, r) => sum + (metric === 'spend' ? r.current.totals.spendMicros : (r.current.totals.leads ?? 0)), 0);
  const items = rows.map((r) => {
    const value = metric === 'spend' ? r.current.totals.spendMicros : r.current.totals.leads;
    const share = value !== null && total > 0 ? (value / total) * 100 : null;
    const display =
      metric === 'spend'
        ? formatMoney(value, currency)
        : value === null
          ? 'Not tracked'
          : `${formatMetric('leads', value, currency)}${r.current.derived.cplMicros !== null ? ` · CPL ${formatMoney(r.current.derived.cplMicros, currency)}` : ''}`;
    return {
      key: r.provider,
      label: (
        <span className="flex items-center gap-2">
          <ProviderDot provider={r.provider} />
          {PROVIDER_LABELS[r.provider]}
          {share !== null && <span className="text-xs text-muted">{formatPercent(share, 1)}</span>}
        </span>
      ),
      value,
      display,
      color: PROVIDER_COLORS[r.provider],
    };
  });
  return <BarList items={items} caption={metric === 'spend' ? `Spend by platform in ${currency}` : 'Leads by platform'} emptyText={metric === 'spend' ? 'No spend in this period.' : 'No leads tracked in this period.'} />;
}

export function CampaignPerformance({ filters, currency }: { filters: ReturnType<typeof useAnalyticsFilters>['filters']; currency: string }) {
  const list = useCampaignList({ ...filters, currency }, { sort: 'spend', order: 'desc', limit: 8 });
  if (list.isPending) return <LoadingState />;
  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />;
  const campaigns = list.data.campaigns.filter((c) => c.totals.spendMicros > 0 || c.totals.impressions > 0);
  if (!campaigns.length) return <p className="py-6 text-center text-sm text-muted">No campaign delivery in this period.</p>;
  const max = Math.max(...campaigns.map((c) => c.totals.spendMicros));
  return (
    <div className="-mx-5 overflow-x-auto">
      <table className="w-full min-w-[520px] table-fixed text-sm">
        <thead>
          <tr className="border-b border-border text-left text-xs text-muted">
            <th scope="col" className="w-[44%] px-5 py-2 font-medium">Campaign</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Spend</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Conv.</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">CPA</th>
            <th scope="col" className="px-5 py-2 text-right font-medium">CPL</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {campaigns.map((c) => (
            <tr key={c.id}>
              <td className="px-5 py-2.5">
                <Link href={`/campaigns/${c.id}`} className="flex min-w-0 items-center gap-2 font-medium text-foreground hover:text-primary">
                  <ProviderDot provider={c.provider} />
                  <span className="truncate">{c.name}</span>
                  <span className="sr-only">({PROVIDER_LABELS[c.provider]})</span>
                </Link>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-muted" aria-hidden>
                  <div className="h-full rounded-full" style={{ width: `${max ? Math.max(1.5, (c.totals.spendMicros / max) * 100) : 0}%`, background: PROVIDER_COLORS[c.provider] }} />
                </div>
              </td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(c.totals.spendMicros, c.currency)}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatMetric('conversions', c.totals.conversions, c.currency)}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(c.derived.costPerConversionMicros, c.currency)}</td>
              <td className="px-5 py-2.5 text-right tabular-nums">{formatMoney(c.derived.cplMicros, c.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const CONVERSION_METRICS: Array<{ key: MetricKey; label: string }> = [
  { key: 'conversions', label: 'Conversions' },
  { key: 'conversionRate', label: 'Conv. rate' },
  { key: 'costPerConversion', label: 'CPA' },
  { key: 'conversionValue', label: 'Conv. value' },
  { key: 'roas', label: 'ROAS' },
];

function ConversionPerformance({ data, currency }: { data: PlatformComparisonDto | undefined; currency: string }) {
  if (!data) return <LoadingState />;
  const order = ['GOOGLE_ADS', 'META_ADS'];
  const rows = data.platforms.filter((p) => p.currency === currency).sort((x, y) => order.indexOf(x.provider) - order.indexOf(y.provider));
  if (!rows.length) return <p className="py-6 text-center text-sm text-muted">No platform data in this period.</p>;
  const value = (row: (typeof rows)[number], key: MetricKey) => row.comparison[key]?.current ?? null;
  return (
    <div className="-mx-5 overflow-x-auto">
      <table className="w-full min-w-[520px] text-sm">
        <thead>
          <tr className="border-b border-border text-left text-xs text-muted">
            <th scope="col" className="px-5 py-2 font-medium">Platform</th>
            {CONVERSION_METRICS.map((m) => (
              <th key={m.key} scope="col" className="px-3 py-2 text-right font-medium last:pr-5">
                {m.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row) => (
            <tr key={row.provider}>
              <th scope="row" className="px-5 py-3 text-left font-medium text-foreground">
                <span className="flex items-center gap-2">
                  <ProviderDot provider={row.provider} />
                  {PROVIDER_LABELS[row.provider]}
                </span>
              </th>
              {CONVERSION_METRICS.map((m) => (
                <td key={m.key} className="px-3 py-3 text-right align-top last:pr-5">
                  <span className="block tabular-nums text-foreground">{formatMetric(m.key, value(row, m.key), currency)}</span>
                  {data.previousRange && value(row, m.key) !== null && <ChangeIndicator comparison={row.comparison[m.key]} />}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-5 pt-3 text-xs text-muted">
        Conversions follow each platform&apos;s definition (Google primary conversion actions; Meta configured conversion events). ROAS appears only where conversion value is reported.
      </p>
    </div>
  );
}

export function MarketingOverviewPage() {
  const { filters, setFilters, params, setParam } = useAnalyticsFilters();
  const granularity = (['day', 'week', 'month'].includes(params.get('granularity') ?? '') ? params.get('granularity') : 'day') as Granularity;
  const [leadMetric, setLeadMetric] = useState<'conversions' | 'leads'>('conversions');
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger' | 'info'; text: string } | null>(null);

  const overview = useOverview(filters);
  const ready = classifyDataState(overview.data?.dataState) === 'ready' && !!overview.data;
  const trends = useTrends(filters, granularity);
  const comparison = usePlatformComparison(filters);

  const data = overview.data;
  const currency = data ? chartCurrency(data, filters.currency) : null;
  const visibleCurrencies = data ? data.currencies.filter((c) => !filters.currency || c.currency === filters.currency) : [];
  const trend = (metric: MetricKey) => (trends.data && currency ? pivotByProvider(trends.data, metric, currency) : null);

  const trendChart = (metric: MetricKey, caption: string) => {
    if (trends.error) return <ErrorState error={trends.error} onRetry={() => trends.refetch()} />;
    const t = trend(metric);
    if (!t || !currency) return <LoadingState />;
    return <TrendLineChart rows={t.rows} series={t.series} metric={metric} currency={currency} caption={caption} />;
  };

  return (
    <PageContainer>
      <PageHeader
        title="Marketing Analytics"
        description="Cross-channel advertising performance from your connected Google Ads and Meta Ads accounts."
        actions={
          <>
            <FreshnessNote state={data?.dataState} />
            <SyncNowButton accountIds={filters.accountIds} onResult={setNotice} />
            <ExportMenu filters={filters} onError={(text) => setNotice(text ? { tone: 'danger', text } : null)} />
          </>
        }
      />
      {notice && (
        <Alert tone={notice.tone} className="mb-4">
          {notice.text}
        </Alert>
      )}

      <AnalyticsFilterBar filters={filters} onChange={(patch) => setFilters(patch)} currencies={data?.currencies.map((c) => c.currency)} />

      {overview.isPending ? (
        <KpiGridSkeleton />
      ) : overview.error ? (
        <Card>
          <ErrorState error={overview.error} onRetry={() => overview.refetch()} />
        </Card>
      ) : !ready ? (
        <DataStateEmpty state={data?.dataState} onResetRange={() => setFilters({ preset: 'last_90_days', from: undefined, to: undefined })} />
      ) : (
        <>
          <DataStateBanner state={data!.dataState} />
          <RangeSummary data={data!} />
          <div className="space-y-5">
            {visibleCurrencies.map((kpis) => (
              <KpiGrid key={kpis.currency} kpis={kpis} showComparison={!!data!.previousRange} heading={visibleCurrencies.length > 1} />
            ))}
          </div>
          {data!.currencies.length > 1 && !filters.currency && (
            <p className="mt-3 text-xs text-muted">
              Accounts report in {data!.currencies.length} currencies. Amounts are never converted or added across currencies; charts below show {currency}.
            </p>
          )}

          <div className="mb-3 mt-8 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-foreground">Trends {currency && <span className="font-normal text-muted">· {currency}</span>}</h2>
            <MetricToggle
              label="Trend interval"
              value={granularity}
              onChange={(g) => setParam({ granularity: g === 'day' ? undefined : g })}
              options={[
                { value: 'day', label: 'Daily' },
                { value: 'week', label: 'Weekly' },
                { value: 'month', label: 'Monthly' },
              ]}
            />
          </div>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <ChartCard title="Advertising spend over time" description="Spend per platform">
              {trendChart('spend', 'Advertising spend over time by platform')}
            </ChartCard>
            <ChartCard
              title="Leads and conversions over time"
              description="Per platform"
              action={
                <MetricToggle
                  label="Metric"
                  value={leadMetric}
                  onChange={setLeadMetric}
                  options={[
                    { value: 'conversions', label: 'Conversions' },
                    { value: 'leads', label: 'Leads' },
                  ]}
                />
              }
            >
              {trendChart(leadMetric, `${leadMetric === 'leads' ? 'Leads' : 'Conversions'} over time by platform`)}
            </ChartCard>
            <ChartCard title="Google vs Meta spending" description={`Share of spend in ${currency}`}>
              {currency && <PlatformShare data={data!} currency={currency} metric="spend" />}
            </ChartCard>
            <ChartCard title="Platform-wise leads" description="Leads from lead-classified conversions">
              {currency && <PlatformShare data={data!} currency={currency} metric="leads" />}
            </ChartCard>
            <ChartCard title="CPL trend" description="Cost per lead (spend on lead-tracking campaigns ÷ leads)">
              {trendChart('cpl', 'Cost per lead over time by platform')}
            </ChartCard>
            <ChartCard title="CPC trend" description="Average cost per click">
              {trendChart('cpc', 'Average cost per click over time by platform')}
            </ChartCard>
            <ChartCard
              title="Campaign performance"
              description="Top campaigns by spend"
              action={
                <ButtonLink href={`/campaigns?${params.toString()}`} variant="ghost" size="sm">
                  All campaigns
                </ButtonLink>
              }
            >
              {currency && <CampaignPerformance filters={filters} currency={currency} />}
            </ChartCard>
            <ChartCard title="Conversion performance" description={data!.previousRange ? 'By platform, with change vs previous period' : 'By platform'}>
              {comparison.error ? <ErrorState error={comparison.error} onRetry={() => comparison.refetch()} /> : currency && <ConversionPerformance data={comparison.data} currency={currency} />}
            </ChartCard>
          </div>
        </>
      )}
    </PageContainer>
  );
}
