'use client';

import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { eachDay, type MetricKey } from '@mp/shared';
import type { CampaignDetailDto, SyncRunDto } from '@mp/types';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Alert, Badge, Card, CardHeader, type BadgeTone } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { ApiError } from '@/lib/api-client';
import { useAnalyticsFilters, useCampaignDetail } from './api';
import { ExportMenu } from './actions';
import { MetricToggle, TrendLineChart, type TrendRow } from './charts';
import { AnalyticsFilterBar } from './filters';
import { budgetLabel, StatusBadge } from './campaigns-page';
import { formatBucket, formatCount, formatDateTime, formatDay, formatMetric, formatMoney, formatPercent, formatRange, humanize, PROVIDER_COLORS, PROVIDER_LABELS } from './format';
import { KPI_VALUE, KpiGrid, OVERVIEW_KPIS } from './kpi';
import { BreakdownPanel, DEFAULT_ENTITY_COLUMNS, EntityTable } from './tables';

const KPI_SETS = {
  GOOGLE_ADS: [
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
  ],
  META_ADS: [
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
  ],
} satisfies Record<string, typeof OVERVIEW_KPIS>;

const HISTORY_METRICS: Array<{ value: MetricKey; label: string }> = [
  { value: 'spend', label: 'Spend' },
  { value: 'impressions', label: 'Impr.' },
  { value: 'clicks', label: 'Clicks' },
  { value: 'ctr', label: 'CTR' },
  { value: 'cpc', label: 'CPC' },
  { value: 'conversions', label: 'Conv.' },
  { value: 'leads', label: 'Leads' },
];

const RUN_TONES: Record<string, BadgeTone> = { SUCCEEDED: 'success', PARTIAL: 'warning', RUNNING: 'primary', RATE_LIMITED: 'warning', FAILED: 'danger' };

function dailyRows(detail: CampaignDetailDto) {
  const byDay = new Map(detail.daily.map((p) => [p.bucket, p]));
  return eachDay(detail.range).map((day) => ({ day, point: byDay.get(day) ?? null }));
}

function InfoItem({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 truncate text-sm text-foreground">{children}</dd>
    </div>
  );
}

function SyncHistory({ runs }: { runs: SyncRunDto[] }) {
  if (!runs.length) return <p className="px-5 py-8 text-center text-sm text-muted">No performance synchronization has run for this account yet.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b border-border text-xs text-muted">
          <tr>
            <th scope="col" className="px-5 py-2 text-left font-medium">Started</th>
            <th scope="col" className="px-3 py-2 text-left font-medium">Type</th>
            <th scope="col" className="px-3 py-2 text-left font-medium">Status</th>
            <th scope="col" className="px-3 py-2 text-left font-medium">Dates</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Records</th>
            <th scope="col" className="px-5 py-2 text-left font-medium">Errors</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {runs.map((run) => (
            <tr key={run.id}>
              <td className="whitespace-nowrap px-5 py-2.5 text-foreground">{formatDateTime(run.startedAt)}</td>
              <td className="px-3 py-2.5 text-muted">
                {humanize(run.mode)} · {humanize(run.trigger)}
              </td>
              <td className="px-3 py-2.5">
                <Badge tone={RUN_TONES[run.status] ?? 'neutral'}>{humanize(run.status)}</Badge>
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-muted">{formatRange({ from: run.requestedFrom, to: run.requestedTo })}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatCount(run.recordsImported)}</td>
              <td className="max-w-80 px-5 py-2.5 text-xs text-muted">
                {run.errors.length ? <span title={run.errors.map((e) => `${e.part ?? ''} ${e.code}: ${e.message}`).join('\n')}>{run.errors[0]!.message}{run.errors.length > 1 ? ` (+${run.errors.length - 1})` : ''}</span> : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BudgetInfo({ detail }: { detail: CampaignDetailDto }) {
  const { campaign } = detail;
  const days = dailyRows(detail);
  const spend = detail.kpis.current.totals.spendMicros;
  const avgDaily = days.length ? Math.round(spend / days.length) : null;
  const budget = campaign.budget;
  return (
    <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
      <InfoItem label="Platform budget">{budgetLabel(budget, campaign.currency)}</InfoItem>
      {budget?.type === 'LIFETIME' && <InfoItem label="Lifetime remaining (platform)">{formatMoney(budget.remainingMicros, campaign.currency)}</InfoItem>}
      <InfoItem label="Spend in period">{formatMoney(spend, campaign.currency)}</InfoItem>
      <InfoItem label="Average daily spend (calculated)">{formatMoney(avgDaily, campaign.currency)}</InfoItem>
      {budget?.type === 'DAILY' && budget.amountMicros && avgDaily !== null && (
        <InfoItem label="Avg. daily utilization (calculated)">{formatPercent((avgDaily / budget.amountMicros) * 100, 0)}</InfoItem>
      )}
    </dl>
  );
}

export function CampaignDetailPage({ campaignId }: { campaignId: string }) {
  const { filters, setFilters, params } = useAnalyticsFilters();
  const detail = useCampaignDetail(campaignId, filters);
  const [metric, setMetric] = useState<MetricKey>('spend');
  const [notice, setNotice] = useState<string | null>(null);
  const backHref = `/campaigns?${params.toString()}`;

  if (detail.isPending) return <LoadingState label="Loading campaign…" />;
  if (detail.error) {
    return (
      <PageContainer>
        <Link href={backHref} className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden /> All campaigns
        </Link>
        <Card>
          <ErrorState
            error={detail.error}
            title={detail.error instanceof ApiError && detail.error.status === 404 ? 'Campaign not found' : undefined}
            onRetry={detail.error instanceof ApiError && detail.error.status === 404 ? undefined : () => detail.refetch()}
          />
        </Card>
      </PageContainer>
    );
  }

  const d = detail.data;
  const { campaign } = d;
  const provider = campaign.provider;
  const days = dailyRows(d);
  const historyRows: TrendRow[] = days.map(({ day, point }) => ({
    bucket: day,
    label: formatBucket(day, 'day'),
    value: point ? KPI_VALUE[metric]!(point) : ['spend', 'impressions', 'clicks', 'conversions', 'leads'].includes(metric) ? 0 : null,
  }));
  const kpiSet = KPI_SETS[provider];
  const isMeta = provider === 'META_ADS';

  return (
    <PageContainer className="max-w-350">
      <Link href={backHref} className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> All campaigns
      </Link>
      <PageHeader
        title={campaign.name}
        badge={<StatusBadge status={campaign.status} />}
        description={
          <>
            {PROVIDER_LABELS[provider]} · {campaign.accountName} · {humanize(campaign.objective ?? campaign.channelType)}
          </>
        }
        actions={<ExportMenu filters={filters} campaignId={campaignId} types={['daily', 'ad_groups', 'ads']} onError={setNotice} />}
      />
      {notice && (
        <Alert tone="danger" className="mb-4">
          {notice}
        </Alert>
      )}
      <AnalyticsFilterBar filters={filters} onChange={(patch) => setFilters(patch)} showPlatform={false} showAccounts={false} />

      <Card className="mb-6">
        <CardHeader title="Campaign information" description="As reported by the platform at the last synchronization. Read-only." />
        <dl className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-3 lg:grid-cols-6">
          <InfoItem label="Platform">{PROVIDER_LABELS[provider]}</InfoItem>
          <InfoItem label="Account">{campaign.accountName}</InfoItem>
          <InfoItem label={isMeta ? 'Objective' : 'Campaign type'}>{humanize(campaign.objective ?? campaign.channelType)}</InfoItem>
          <InfoItem label="Platform status">{campaign.providerStatus ? humanize(campaign.providerStatus) : humanize(campaign.status)}</InfoItem>
          <InfoItem label="Campaign ID">
            <span className="font-mono text-xs">{campaign.externalId}</span>
          </InfoItem>
          <InfoItem label="Metrics synced">{formatDateTime(campaign.metricsSyncedAt)}</InfoItem>
        </dl>
      </Card>

      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">Performance overview</h2>
        <p className="text-sm text-muted">
          {formatRange(d.range)}
          {d.previousRange && <> · vs {formatRange(d.previousRange)}</>}
        </p>
      </div>
      <KpiGrid kpis={d.kpis} showComparison={!!d.previousRange} metrics={kpiSet} />
      {d.costPerResult && (
        <p className="mt-2 text-xs text-muted">
          Cost per result ({humanize(d.costPerResult.result)}, calculated from the campaign objective): <span className="font-medium text-foreground">{formatMoney(d.costPerResult.valueMicros, campaign.currency)}</span>
        </p>
      )}

      <div className="mt-6 grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Historical performance" description="Daily values in the account time zone" action={<MetricToggle label="History metric" value={metric} onChange={setMetric} options={HISTORY_METRICS} />} />
          <div className="p-5">
            <TrendLineChart rows={historyRows} series={[{ key: 'value', label: campaign.name, color: PROVIDER_COLORS[provider] }]} metric={metric} currency={campaign.currency} caption={`Daily ${metric} for ${campaign.name}`} />
          </div>
        </Card>
        <Card>
          <CardHeader title="Budget" description="Platform budget vs. figures calculated here" />
          <div className="p-5">
            <BudgetInfo detail={d} />
            <p className="mt-4 text-xs text-muted">Budgets are read-only. Budget changes will arrive in a later milestone with approval controls.</p>
          </div>
        </Card>
      </div>

      <Card className="mt-5">
        <CardHeader title="Daily metrics" />
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 border-b border-border bg-surface text-xs text-muted">
              <tr>
                <th scope="col" className="px-5 py-2 text-left font-medium">Date</th>
                {['Spend', 'Impr.', 'Clicks', 'CTR', 'CPC', 'Conv.', 'Leads', 'CPL'].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2 text-right font-medium last:pr-5">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {[...days].reverse().map(({ day, point }) => (
                <tr key={day}>
                  <th scope="row" className="whitespace-nowrap px-5 py-2 text-left font-normal text-foreground">
                    {formatDay(day, { weekday: 'short', month: 'short', day: 'numeric' })}
                  </th>
                  {point ? (
                    <>
                      <td className="px-3 py-2 text-right tabular-nums">{formatMoney(point.totals.spendMicros, campaign.currency)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatCount(point.totals.impressions)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatCount(point.totals.clicks)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatPercent(point.derived.ctr)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatMoney(point.derived.cpcMicros, campaign.currency)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatMetric('conversions', point.totals.conversions, campaign.currency)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{point.totals.leads === null ? 'n/a' : formatMetric('leads', point.totals.leads, campaign.currency)}</td>
                      <td className="px-5 py-2 text-right tabular-nums">{formatMoney(point.derived.cplMicros, campaign.currency)}</td>
                    </>
                  ) : (
                    <td colSpan={8} className="px-5 py-2 text-right text-xs text-subtle">
                      No delivery
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="mt-5 grid grid-cols-1 gap-5">
        <Card>
          <CardHeader title={isMeta ? 'Ad set performance' : 'Ad group performance'} />
          <EntityTable rows={d.adGroups} nameLabel={isMeta ? 'Ad set' : 'Ad group'} columns={DEFAULT_ENTITY_COLUMNS[provider]} emptyText={`No ${isMeta ? 'ad set' : 'ad group'} data in this period.`} limit={10} />
        </Card>
        <Card>
          <CardHeader title="Ad performance" />
          <EntityTable rows={d.ads} nameLabel="Ad" columns={DEFAULT_ENTITY_COLUMNS[provider]} emptyText="No ad data in this period." limit={10} />
        </Card>
        <Card>
          <CardHeader title="Breakdowns" description="Campaign delivery split by dimension" />
          <BreakdownPanel rows={d.breakdowns} provider={provider} className="p-5" />
        </Card>
        <Card>
          <CardHeader title="Synchronization history" description={`Performance syncs for ${campaign.accountName}`} />
          <SyncHistory runs={d.syncHistory} />
        </Card>
      </div>
    </PageContainer>
  );
}
