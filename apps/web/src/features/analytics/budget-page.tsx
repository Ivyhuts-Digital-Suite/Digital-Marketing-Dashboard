'use client';

import Link from 'next/link';
import { TrendingDown, TrendingUp } from 'lucide-react';
import { addDays } from '@mp/shared';
import type { BudgetRowDto } from '@mp/types';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Badge, Card, CardHeader } from '@/components/ui/primitives';
import { ErrorState, LoadingState, TableSkeleton } from '@/components/ui/states';
import { cn } from '@/lib/cn';
import { useAnalyticsFilters, useBudget, useTrends } from './api';
import { ProviderDot, TrendLineChart, pivotByProvider } from './charts';
import { DataStateBanner, DataStateEmpty, classifyDataState } from './data-state';
import { AnalyticsFilterBar } from './filters';
import { formatDay, formatMoney, formatPercent, humanize, PROVIDER_LABELS } from './format';
import { StatusBadge } from './campaigns-page';

function SourceTag({ kind }: { kind: 'platform' | 'calculated' }) {
  return kind === 'platform' ? (
    <Badge tone="primary" className="px-1.5 py-0 text-[10px]">Platform</Badge>
  ) : (
    <Badge tone="neutral" className="px-1.5 py-0 text-[10px]">Calculated</Badge>
  );
}

function Stat({ label, value, source, hint }: { label: string; value: string; source: 'platform' | 'calculated'; hint?: string }) {
  return (
    <Card className="p-4">
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted">
        {label} <SourceTag kind={source} />
      </p>
      <p className="mt-1.5 text-xl font-semibold tabular-nums tracking-tight text-foreground">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </Card>
  );
}

function FlagList({ rows, flag }: { rows: BudgetRowDto[]; flag: 'HIGH_SPEND' | 'LOW_SPEND' }) {
  const items = rows.filter((r) => r.flag === flag);
  const high = flag === 'HIGH_SPEND';
  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            {high ? <TrendingUp className="size-4 text-warning" aria-hidden /> : <TrendingDown className="size-4 text-muted" aria-hidden />}
            {high ? 'Campaigns with high spending' : 'Campaigns with unusually low spending'}
          </span>
        }
        description={high ? 'Utilization above 110% of the expected spend to date' : 'Utilization below 50% after at least 3 days this month'}
      />
      {items.length === 0 ? (
        <p className="px-5 py-6 text-center text-sm text-muted">None this month.</p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((r) => (
            <li key={r.campaignId} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
              <Link href={`/campaigns/${r.campaignId}?preset=this_month`} className="flex min-w-0 items-center gap-2 text-foreground hover:text-primary">
                <ProviderDot provider={r.provider} />
                <span className="truncate">{r.name}</span>
              </Link>
              <span className={cn('shrink-0 font-semibold tabular-nums', high ? 'text-warning' : 'text-muted')}>{formatPercent(r.utilizationPct, 0)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function BudgetPage() {
  const { filters, setFilters } = useAnalyticsFilters();
  const budget = useBudget(filters);
  const data = budget.data;
  // Month to date through yesterday: today's partial spend would read as a sudden drop.
  const throughYesterday = data && data.today > data.monthStart;
  const trends = useTrends(
    throughYesterday
      ? { ...filters, preset: 'custom', from: data.monthStart, to: addDays(data.today, -1), compare: false }
      : { ...filters, preset: 'this_month', from: undefined, to: undefined, compare: false },
    'day',
  );
  const state = classifyDataState(data?.dataState);
  const totals = data ? data.totals.filter((t) => !filters.currency || t.currency === filters.currency) : [];
  const chartCurrency = filters.currency ?? [...(data?.totals ?? [])].sort((a, b) => b.spendMonthToDateMicros - a.spendMonthToDateMicros)[0]?.currency;
  const trend = trends.data && chartCurrency ? pivotByProvider(trends.data, 'spend', chartCurrency) : null;
  const rows = data ? data.campaigns.filter((c) => !filters.currency || c.currency === filters.currency) : [];

  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="Budget Management"
        description="Platform-configured budgets compared with actual spend this month. Monitoring only — budgets are never changed from here."
      />
      <AnalyticsFilterBar filters={filters} onChange={(patch) => setFilters(patch)} showDates={false} showCompare={false} currencies={data?.totals.map((t) => t.currency)} />

      {budget.error && !data ? (
        <Card>
          <ErrorState error={budget.error} onRetry={() => budget.refetch()} />
        </Card>
      ) : !data ? (
        <Card>
          <TableSkeleton rows={6} />
        </Card>
      ) : state === 'no_accounts' || state === 'sync_pending' || state === 'sync_failed' || (data.campaigns.length === 0 && !data.dataState.hasAnyData) ? (
        <DataStateEmpty state={data.dataState} />
      ) : (
        <>
          <DataStateBanner state={data.dataState} />
          <p className="mb-4 text-sm text-muted">
            {formatDay(data.monthStart, { month: 'long', year: 'numeric' })} · day {data.daysElapsed} of {data.daysInMonth}. <SourceTag kind="platform" /> values come from Google Ads or Meta; <SourceTag kind="calculated" /> values are estimates computed here from
            platform budgets and spend.
          </p>
          <div className="space-y-4">
            {totals.map((t) => {
              // Compare like with like: only campaigns with a daily budget have a monthly estimate.
              const daily = rows.filter((r) => r.currency === t.currency && r.budgetType === 'DAILY');
              const dailySpend = daily.reduce((s, r) => s + r.spendMonthToDateMicros, 0);
              const remaining = daily.reduce((s, r) => s + (r.estimatedRemainingThisMonthMicros ?? 0), 0);
              return (
                <div key={t.currency} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <Stat label={`Daily budgets (${t.currency})`} value={formatMoney(t.dailyBudgetMicros, t.currency)} source="platform" hint="Sum of daily campaign budgets" />
                  <Stat label="Monthly budget estimate" value={formatMoney(t.estimatedMonthlyBudgetMicros, t.currency)} source="calculated" hint={`Daily budgets × ${data.daysInMonth} days`} />
                  <Stat label="Actual spend this month" value={formatMoney(t.spendMonthToDateMicros, t.currency)} source="platform" hint="All campaigns, as reported by the platforms" />
                  <Stat
                    label="Remaining estimate"
                    value={daily.length ? formatMoney(remaining, t.currency) : '—'}
                    source="calculated"
                    hint={t.estimatedMonthlyBudgetMicros ? `Daily-budget campaigns: ${formatPercent((dailySpend / t.estimatedMonthlyBudgetMicros) * 100, 0)} of estimate used` : 'No daily budgets'}
                  />
                </div>
              );
            })}
          </div>

          <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-3">
            <Card className="lg:col-span-3">
              <CardHeader title="Daily spending trend" description={`${throughYesterday ? 'This month through yesterday' : 'This month'}, ${chartCurrency ?? ''}`} />
              <div className="p-5">
                {trends.error ? (
                  <ErrorState error={trends.error} onRetry={() => trends.refetch()} />
                ) : trend && chartCurrency ? (
                  <TrendLineChart rows={trend.rows} series={trend.series} metric="spend" currency={chartCurrency} caption="Daily spend this month by platform" />
                ) : (
                  <LoadingState />
                )}
              </div>
            </Card>
          </div>
          <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
            <FlagList rows={rows} flag="HIGH_SPEND" />
            <FlagList rows={rows} flag="LOW_SPEND" />
          </div>

          <Card className="mt-5 overflow-hidden">
            <CardHeader title="Campaign budgets" description="Utilization = spend to date ÷ budget expected to date (daily budget × days elapsed; lifetime budgets use spend ÷ lifetime budget)" />
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-surface-muted text-xs text-muted">
                  <tr>
                    <th scope="col" className="px-5 py-2 text-left font-medium">Campaign</th>
                    <th scope="col" className="px-3 py-2 text-left font-medium">Status</th>
                    <th scope="col" className="px-3 py-2 text-left font-medium">Budget type</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Budget <SourceTag kind="platform" /></th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Lifetime remaining <SourceTag kind="platform" /></th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Monthly est. <SourceTag kind="calculated" /></th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Spend MTD</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Utilization <SourceTag kind="calculated" /></th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Yesterday</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Avg. daily <SourceTag kind="calculated" /></th>
                    <th scope="col" className="px-5 py-2 text-right font-medium">Remaining est. <SourceTag kind="calculated" /></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="px-5 py-10 text-center text-sm text-muted">
                        No campaigns with a configured budget.
                      </td>
                    </tr>
                  ) : (
                    rows.map((r) => (
                      <tr key={r.campaignId}>
                        <th scope="row" className="max-w-72 px-5 py-2.5 text-left font-medium">
                          <Link href={`/campaigns/${r.campaignId}?preset=this_month`} className="flex min-w-0 items-center gap-2 text-foreground hover:text-primary">
                            <ProviderDot provider={r.provider} />
                            <span className="truncate" title={`${r.name} · ${PROVIDER_LABELS[r.provider]} · ${r.accountName}`}>
                              {r.name}
                            </span>
                          </Link>
                        </th>
                        <td className="px-3 py-2.5">
                          <StatusBadge status={r.status} />
                        </td>
                        <td className="px-3 py-2.5 text-muted">{humanize(r.budgetType)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(r.platformBudgetMicros, r.currency)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(r.platformRemainingMicros, r.currency)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(r.estimatedMonthlyBudgetMicros, r.currency)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(r.spendMonthToDateMicros, r.currency)}</td>
                        <td className="px-3 py-2.5 text-right">
                          <span className="inline-flex items-center gap-1.5 tabular-nums">
                            {r.flag === 'HIGH_SPEND' && <Badge tone="warning">High</Badge>}
                            {r.flag === 'LOW_SPEND' && <Badge tone="neutral">Low</Badge>}
                            {formatPercent(r.utilizationPct, 0)}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(r.spendYesterdayMicros, r.currency)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(r.averageDailySpendMicros, r.currency)}</td>
                        <td className="px-5 py-2.5 text-right tabular-nums">{formatMoney(r.estimatedRemainingThisMonthMicros, r.currency)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </PageContainer>
  );
}
