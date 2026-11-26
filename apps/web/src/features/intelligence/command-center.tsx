'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { Activity } from 'lucide-react';
import type { CommandCenterDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Skeleton } from '@/components/ui/primitives';
import { Segmented } from '@/components/ui/tabs';
import { ErrorState } from '@/components/ui/states';
import { chartCurrency } from '@/features/analytics/overview-page';
import { useOverview, useTrends } from '@/features/analytics/api';
import { PriorityActions } from './cc-actions';
import { filtersFor, PERIODS } from './cc-data';
import { ContentSection } from './cc-content';
import { InsightsSection } from './cc-insights';
import { HealthKpis, KpiSkeleton } from './cc-kpis';
import { MarketSection } from './cc-market';
import { PerformanceSection } from './cc-performance';
import { useApi } from './api';
import { ago, useAutopilotStatus, useNow } from './overview';

/** One quiet line for system state; the detail lives on the System Activity page. */
function SystemStatus({ d }: { d: CommandCenterDto }) {
  const { status } = useAutopilotStatus();
  const now = useNow();
  if (!d.autopilot.available) return null;
  const waiting = Object.values(d.autopilot.awaitingApproval).reduce((a, b) => a + b, 0);
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
      <Activity className="size-3.5" aria-hidden />
      <span>{d.autopilot.pausedReason ? `Automatic AI work paused: ${d.autopilot.pausedReason}` : status?.running ? 'Autopilot is running' : status?.lastSuccessAt ? `Intelligence updated ${ago(status.lastSuccessAt, now)}` : 'Autopilot has not completed a cycle yet'}</span>
      {waiting > 0 && <span>{waiting} item{waiting === 1 ? '' : 's'} awaiting your decision</span>}
      <Link href="/workspace/activity" className="font-medium text-primary hover:underline">System activity</Link>
    </p>
  );
}

export function CommandCenterPage() {
  return <CommandCenterView />;
}

/**
 * The daily operating view. It answers: what is happening, and what should I do next?
 * Order: key metrics → insights → priority actions → performance → market → content.
 * Technical detail (Autopilot cycles, audit events) lives on the System Activity page.
 */
export function CommandCenterView({ footer }: { footer?: ReactNode }) {
  const { organization, can } = useWorkspace();
  const [days, setDays] = useState<number>(30);
  const [category, setCategory] = useState('');
  const [currencyChoice, setCurrencyChoice] = useState<string | null>(null);
  const canRead = can('campaigns:read');

  const cc = useApi<CommandCenterDto>(`/intelligence/command-center?days=${days}${category ? `&category=${category}` : ''}`, { permission: null, keepPrevious: true });
  const filters = filtersFor(days);
  const overview = useOverview(filters);
  // The chart/KPI currency: the member's choice if it still exists, else the one with most spend.
  const currencies = overview.data?.currencies.map((c) => c.currency) ?? [];
  const currency = overview.data ? (currencyChoice && currencies.includes(currencyChoice) ? currencyChoice : chartCurrency(overview.data)) : null;
  const trends = useTrends({ ...filters, ...(currency && { currency }) }, 'day');
  const d = cc.data;

  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="Command Center"
        description={`What is happening in ${organization.name}'s marketing, and what to do next.`}
        actions={
          <>
            <Segmented label="Period" value={String(days)} onChange={(v) => setDays(Number(v))} options={PERIODS.map((p) => ({ value: String(p.days), label: p.label }))} />
          </>
        }
      />
      {cc.isError ? (
        <ErrorState error={cc.error} onRetry={() => void cc.refetch()} />
      ) : !d ? (
        <div className="space-y-8" role="status" aria-label="Loading the Command Center">
          <KpiSkeleton />
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((k) => <Skeleton key={k} className="h-40 rounded-xl" />)}</div>
          <Skeleton className="h-72 rounded-xl" />
        </div>
      ) : (
        <div className="space-y-8">
          <div className="space-y-2">
            <HealthKpis d={d} overview={overview.data} trends={trends.data} currency={currency} loading={overview.isPending && canRead} error={overview.isError} canRead={canRead} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SystemStatus d={d} />
              <p className="text-xs text-muted" aria-live="polite">
                Updated {new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(d.generatedAt))}
                {cc.isFetching ? ' · refreshing…' : ''}
              </p>
            </div>
          </div>
          <InsightsSection d={d} />
          <PriorityActions section={d.priorities} category={category} onCategory={setCategory} />
          <PerformanceSection days={days} overview={overview.data} trends={trends.data} trendsLoading={trends.isPending} currency={currency} onCurrency={setCurrencyChoice} canRead={canRead} />
          <MarketSection d={d} />
          <ContentSection d={d} />
        </div>
      )}
      {footer}
    </PageContainer>
  );
}
