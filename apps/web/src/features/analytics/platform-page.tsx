'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { IntegrationProvider } from '@mp/shared';
import type { BreakdownRowDto, CurrencyKpis, PlatformAnalyticsDto } from '@mp/types';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Alert, Card, CardHeader } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { useAnalyticsFilters, usePlatformAnalytics } from './api';
import { ExportMenu, SyncNowButton } from './actions';
import { BarList } from './charts';
import { DataStateBanner, DataStateEmpty, FreshnessNote, classifyDataState } from './data-state';
import { AnalyticsFilterBar } from './filters';
import { formatCount, formatMetric, formatMoney, formatPercent, formatRange, humanize, PROVIDER_COLORS, PROVIDER_LABELS } from './format';
import { KpiGrid, KpiGridSkeleton, type OVERVIEW_KPIS } from './kpi';
import { BreakdownPanel, breakdownValueLabel, EntityTable } from './tables';

const GOOGLE_KPIS: typeof OVERVIEW_KPIS = [
  { key: 'spend', label: 'Spend', empty: 'No spend' },
  { key: 'impressions', label: 'Impressions', empty: 'No impressions' },
  { key: 'clicks', label: 'Clicks', empty: 'No clicks' },
  { key: 'ctr', label: 'CTR', empty: 'No impressions' },
  { key: 'cpc', label: 'Avg. CPC', empty: 'No clicks' },
  { key: 'conversions', label: 'Conversions', empty: 'No conversions' },
  { key: 'costPerConversion', label: 'Cost / conversion', empty: 'No conversions' },
  { key: 'leads', label: 'Leads', empty: 'No lead conversion actions' },
  { key: 'cpl', label: 'CPL', empty: 'No leads tracked' },
  { key: 'roas', label: 'ROAS', empty: 'No conversion value reported' },
];

const META_KPIS: typeof OVERVIEW_KPIS = [
  { key: 'spend', label: 'Spend', empty: 'No spend' },
  { key: 'impressions', label: 'Impressions', empty: 'No impressions' },
  { key: 'reach', label: 'Reach (sum of daily)', empty: 'No reach' },
  { key: 'frequency', label: 'Frequency', empty: 'No reach' },
  { key: 'linkClicks', label: 'Link clicks', empty: 'No link clicks' },
  { key: 'ctr', label: 'CTR (all)', empty: 'No impressions' },
  { key: 'cpc', label: 'CPC (all)', empty: 'No clicks' },
  { key: 'conversions', label: 'Conversions', empty: 'No conversion events' },
  { key: 'leads', label: 'Leads', empty: 'No lead events tracked' },
  { key: 'cpl', label: 'CPL', empty: 'No leads tracked' },
];

/** Campaign types the Google page always lists, so an absent type reads as "none", not "missing". */
const GOOGLE_TYPES = [
  { type: 'SEARCH', label: 'Search' },
  { type: 'DISPLAY', label: 'Display' },
  { type: 'VIDEO', label: 'Video' },
  { type: 'PERFORMANCE_MAX', label: 'Performance Max' },
];

type TypeRow = PlatformAnalyticsDto['byCampaignType'][number];

function CampaignTypeTable({ rows, provider, currency }: { rows: TypeRow[]; provider: IntegrationProvider; currency: string }) {
  const isGoogle = provider === 'GOOGLE_ADS';
  const listed = isGoogle
    ? [...GOOGLE_TYPES.map((t) => ({ ...t, row: rows.find((r) => r.type === t.type && r.currency === currency) ?? null })), ...rows.filter((r) => r.currency === currency && !GOOGLE_TYPES.some((t) => t.type === r.type)).map((r) => ({ type: r.type, label: humanize(r.type), row: r }))]
    : rows.filter((r) => r.currency === currency).map((r) => ({ type: r.type, label: humanize(r.type), row: r }));
  if (!listed.length) return <p className="px-5 py-8 text-center text-sm text-muted">No campaigns in this period.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b border-border text-xs text-muted">
          <tr>
            <th scope="col" className="px-5 py-2 text-left font-medium">{isGoogle ? 'Campaign type' : 'Objective'}</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Campaigns</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Spend</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Impr.</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Clicks</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">CTR</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">CPC</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Conv.</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">CPA</th>
            <th scope="col" className={`px-3 py-2 text-right font-medium ${isGoogle ? '' : 'pr-5'}`}>CPL</th>
            {isGoogle && <th scope="col" className="px-5 py-2 text-right font-medium" title="Search & Shopping only">Search IS</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {listed.map(({ type, label, row }) =>
            row ? (
              <tr key={type}>
                <th scope="row" className="px-5 py-2.5 text-left font-medium text-foreground">{label}</th>
                <td className="px-3 py-2.5 text-right tabular-nums">{row.campaigns}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(row.totals.spendMicros, currency)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{formatCount(row.totals.impressions)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{formatCount(row.totals.clicks)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{formatPercent(row.derived.ctr)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(row.derived.cpcMicros, currency)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{formatMetric('conversions', row.totals.conversions, currency)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(row.derived.costPerConversionMicros, currency)}</td>
                <td className={`px-3 py-2.5 text-right tabular-nums ${isGoogle ? '' : 'pr-5'}`}>{formatMoney(row.derived.cplMicros, currency)}</td>
                {isGoogle && <td className="px-5 py-2.5 text-right tabular-nums">{type === 'SEARCH' || type === 'SHOPPING' ? formatPercent(row.derived.searchImpressionShare, 1) : '—'}</td>}
              </tr>
            ) : (
              <tr key={type}>
                <th scope="row" className="px-5 py-2.5 text-left font-medium text-muted">{label}</th>
                <td colSpan={isGoogle ? 10 : 9} className="px-5 py-2.5 text-right text-xs text-subtle">
                  No {label} campaigns with delivery in this period
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Facebook vs Instagram (and other Meta surfaces) side by side, from the publisher-platform breakdown. */
function PublisherComparison({ rows, currency }: { rows: BreakdownRowDto[]; currency: string }) {
  const platforms = rows.filter((r) => r.breakdownType === 'publisher_platform' && r.currency === currency).sort((a, b) => b.totals.spendMicros - a.totals.spendMicros);
  if (!platforms.length) return <p className="px-5 py-8 text-center text-sm text-muted">No publisher platform data in this period.</p>;
  const totalSpend = platforms.reduce((s, r) => s + r.totals.spendMicros, 0);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b border-border text-xs text-muted">
          <tr>
            <th scope="col" className="px-5 py-2 text-left font-medium">Platform</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Spend share</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Spend</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Impr.</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Reach</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">CTR</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">CPC</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">CPM</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Conv.</th>
            <th scope="col" className="px-5 py-2 text-right font-medium">CPL</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {platforms.map((r) => (
            <tr key={r.value}>
              <th scope="row" className="px-5 py-2.5 text-left font-medium text-foreground">{breakdownValueLabel(r.value)}</th>
              <td className="px-3 py-2.5 text-right">
                <span className="flex items-center justify-end gap-2 tabular-nums">
                  <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-surface-muted sm:block" aria-hidden>
                    <span className="block h-full rounded-full" style={{ width: `${totalSpend ? (r.totals.spendMicros / totalSpend) * 100 : 0}%`, background: PROVIDER_COLORS.META_ADS }} />
                  </span>
                  {totalSpend ? formatPercent((r.totals.spendMicros / totalSpend) * 100, 1) : '—'}
                </span>
              </td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(r.totals.spendMicros, currency)}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatCount(r.totals.impressions)}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatCount(r.totals.reach)}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatPercent(r.derived.ctr)}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(r.derived.cpcMicros, currency)}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(r.derived.cpmMicros, currency)}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatMetric('conversions', r.totals.conversions, currency)}</td>
              <td className="px-5 py-2.5 text-right tabular-nums">{formatMoney(r.derived.cplMicros, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function VideoEngagement({ kpis }: { kpis: CurrencyKpis }) {
  const t = kpis.current.totals;
  const steps = [
    { key: 'views', label: '3-second views', value: t.videoViews },
    { key: 'p25', label: 'Watched 25%', value: t.videoP25 },
    { key: 'p50', label: 'Watched 50%', value: t.videoP50 },
    { key: 'p75', label: 'Watched 75%', value: t.videoP75 },
    { key: 'p100', label: 'Watched 100%', value: t.videoP100 },
    { key: 'thruplays', label: 'ThruPlays', value: t.thruPlays },
  ];
  const base = t.videoViews || 0;
  return (
    <BarList
      caption="Video engagement funnel"
      emptyText="No video views in this period."
      items={steps.map((s) => ({
        key: s.key,
        label: s.label,
        value: s.value,
        display: `${formatCount(s.value)}${base && s.value !== null && s.key !== 'views' ? ` · ${formatPercent((s.value / base) * 100, 1)}` : ''}`,
        color: PROVIDER_COLORS.META_ADS,
      }))}
    />
  );
}

export function PlatformAnalyticsPage({ provider }: { provider: IntegrationProvider }) {
  const { filters, setFilters } = useAnalyticsFilters();
  const query = usePlatformAnalytics(provider, filters);
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger' | 'info'; text: string } | null>(null);
  const data = query.data;
  const isGoogle = provider === 'GOOGLE_ADS';
  const ready = data && classifyDataState(data.dataState) === 'ready';
  const visible = data ? data.currencies.filter((c) => !filters.currency || c.currency === filters.currency) : [];
  const primary = [...visible].sort((a, b) => b.current.totals.spendMicros - a.current.totals.spendMicros)[0];
  const currency = primary?.currency ?? 'USD';
  const scoped = { ...filters, providers: [provider] };
  // Entity tables follow the same single currency as the breakdowns (never mixed in one ranking).
  const inCurrency = <T extends { currency: string }>(rows: T[]) => rows.filter((r) => r.currency === currency);

  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title={`${PROVIDER_LABELS[provider]} analytics`}
        description={
          isGoogle
            ? 'Search, Display, Video and Performance Max campaigns, keywords, search terms, devices and locations.'
            : 'Facebook vs Instagram, campaigns, ad sets, creatives, placements, audiences and video engagement.'
        }
        actions={
          <>
            <FreshnessNote state={data?.dataState} />
            <SyncNowButton accountIds={filters.accountIds} onResult={setNotice} />
            <ExportMenu filters={scoped} types={['campaigns', 'ad_groups', 'ads', 'daily', 'accounts']} onError={(text) => setNotice(text ? { tone: 'danger', text } : null)} />
          </>
        }
      />
      {notice && (
        <Alert tone={notice.tone} className="mb-4">
          {notice.text}
        </Alert>
      )}
      <AnalyticsFilterBar filters={filters} onChange={(patch) => setFilters(patch)} provider={provider} currencies={data?.currencies.map((c) => c.currency)} />

      {query.error && !data ? (
        <Card>
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        </Card>
      ) : !data ? (
        <KpiGridSkeleton />
      ) : !ready ? (
        <DataStateEmpty state={data.dataState} onResetRange={() => setFilters({ preset: 'last_90_days', from: undefined, to: undefined })} />
      ) : (
        <>
          <DataStateBanner state={data.dataState} />
          <p className="mb-4 text-sm text-muted">
            {formatRange(data.range)}
            {data.previousRange && <> · compared with {formatRange(data.previousRange)}</>}
          </p>
          <div className="space-y-5">
            {visible.map((kpis) => (
              <KpiGrid key={kpis.currency} kpis={kpis} showComparison={!!data.previousRange} metrics={isGoogle ? GOOGLE_KPIS : META_KPIS} heading={visible.length > 1} />
            ))}
          </div>
          {visible.length > 1 && <p className="mt-3 text-xs text-muted">Tables and breakdowns below show {currency}. Select a currency to switch.</p>}

          <div className="mt-6 space-y-5">
            {isGoogle ? (
              <>
                <Card>
                  <CardHeader title="Campaign types" description="Search, Display, Video and Performance Max. Only metrics each type reports are shown." />
                  <CampaignTypeTable rows={data.byCampaignType} provider={provider} currency={currency} />
                </Card>
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <Card>
                    <CardHeader title="Device analytics" />
                    <BreakdownPanel rows={data.breakdowns} provider={provider} types={['device']} className="p-5" />
                  </Card>
                  <Card>
                    <CardHeader title="Geographic analytics" description="By country (location of presence)" />
                    <BreakdownPanel rows={data.breakdowns} provider={provider} types={['country']} className="p-5" />
                  </Card>
                </div>
                <Card>
                  <CardHeader title="Network" description="Google Search, search partners, Display Network and YouTube" />
                  <BreakdownPanel rows={data.breakdowns} provider={provider} types={['network']} className="p-5" />
                </Card>
                <Card>
                  <CardHeader title="Keyword performance" description="Search keywords by spend (Search campaigns only)" />
                  <EntityTable rows={inCurrency(data.topSecondary)} nameLabel="Keyword" columns={['spend', 'impressions', 'clicks', 'ctr', 'cpc', 'conversions', 'cpa']} emptyText="No keyword data in this period. Keywords apply to Search campaigns." limit={15} />
                </Card>
                <Card>
                  <CardHeader title="Search terms" description="Queries that triggered your ads" />
                  <EntityTable rows={inCurrency(data.topTertiary)} nameLabel="Search term" showStatus={false} columns={['spend', 'impressions', 'clicks', 'ctr', 'cpc', 'conversions']} emptyText="No search term data in this period." limit={15} />
                </Card>
              </>
            ) : (
              <>
                <Card>
                  <CardHeader title="Facebook vs Instagram" description="Delivery by publisher platform" />
                  <PublisherComparison rows={data.breakdowns} currency={currency} />
                </Card>
                <Card>
                  <CardHeader title="Campaign analytics" description="By campaign objective" />
                  <CampaignTypeTable rows={data.byCampaignType} provider={provider} currency={currency} />
                </Card>
                <Card>
                  <CardHeader title="Ad set analytics" />
                  <EntityTable rows={inCurrency(data.topSecondary)} nameLabel="Ad set" columns={['spend', 'impressions', 'reach', 'linkClicks', 'ctr', 'cpc', 'conversions', 'leads', 'cpl']} emptyText="No ad set data in this period." limit={15} />
                </Card>
                <Card>
                  <CardHeader title="Creative performance" description="Ads by spend" />
                  <EntityTable rows={inCurrency(data.topTertiary)} nameLabel="Ad" columns={['spend', 'impressions', 'linkClicks', 'ctr', 'conversions', 'cpl', 'videoViews', 'thruPlays']} emptyText="No ad data in this period." limit={15} />
                </Card>
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <Card>
                    <CardHeader title="Placement analytics" description="Platform and position" />
                    <BreakdownPanel rows={data.breakdowns} provider={provider} types={['placement']} className="p-5" />
                  </Card>
                  <Card>
                    <CardHeader title="Video engagement" description="Share of 3-second views" />
                    <div className="p-5">{primary && <VideoEngagement kpis={primary} />}</div>
                  </Card>
                </div>
                <Card>
                  <CardHeader title="Audience breakdowns" description="Age & gender, location and device" />
                  <BreakdownPanel rows={data.breakdowns} provider={provider} types={['age_gender', 'meta_country', 'region', 'device_platform']} className="p-5" />
                </Card>
              </>
            )}
            <Card>
              <CardHeader title="Top campaigns" action={<Link href={`/campaigns?providers=${provider}`} className="text-xs font-medium text-primary hover:underline">All campaigns</Link>} />
              <EntityTable rows={inCurrency(data.topCampaigns)} nameLabel="Campaign" columns={isGoogle ? ['spend', 'impressions', 'clicks', 'ctr', 'cpc', 'conversions', 'cpa', 'leads', 'cpl'] : ['spend', 'impressions', 'reach', 'linkClicks', 'ctr', 'conversions', 'leads', 'cpl']} emptyText="No campaign data in this period." limit={10} />
            </Card>
          </div>
        </>
      )}
    </PageContainer>
  );
}
