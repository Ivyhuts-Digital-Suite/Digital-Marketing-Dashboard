'use client';

import { ChartColumn, Hourglass, Plug } from 'lucide-react';
import { ButtonLink } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { useOverview, type AnalyticsFilters } from './api';
import { ChangeIndicator } from './kpi';
import { classifyDataState } from './data-state';
import { formatMetric, formatMoney } from './format';

const LAST_30: AnalyticsFilters = { preset: 'last_30_days', compare: true, providers: [], accountIds: [] };

/** Dashboard card: last-30-day spend, conversions and leads per currency, or why there is none. */
export function AdvertisingSummaryCard() {
  const overview = useOverview(LAST_30);
  const data = overview.data;
  const kind = classifyDataState(data?.dataState);
  const link = (
    <ButtonLink href="/marketing-analytics" variant="ghost" size="sm">
      Analytics
    </ButtonLink>
  );

  let body;
  if (overview.isPending) body = <LoadingState />;
  else if (overview.error) body = <ErrorState error={overview.error} onRetry={() => overview.refetch()} />;
  else if (kind === 'no_accounts')
    body = (
      <EmptyState
        icon={Plug}
        title="No connected ad account"
        description="Performance metrics appear here after a Google Ads or Meta Ads account is connected and synced."
        action={
          <ButtonLink href="/workspace/integrations" variant="secondary" size="sm">
            View integrations
          </ButtonLink>
        }
        className="py-8"
      />
    );
  else if (kind === 'sync_pending') body = <EmptyState icon={Hourglass} title="Synchronization in progress" description="Historical performance data is being imported." className="py-8" />;
  else if (kind !== 'ready' || !data?.currencies.length)
    body = <EmptyState icon={ChartColumn} title={kind === 'sync_failed' ? 'Synchronization failed' : 'No advertising data in the last 30 days'} className="py-8" />;
  else
    body = (
      <ul className="divide-y divide-border">
        {data.currencies.map((c) => (
          <li key={c.currency} className="px-5 py-4">
            <p className="text-xs text-muted">Spend · last 30 days{data.currencies.length > 1 ? ` · ${c.currency}` : ''}</p>
            <div className="mt-1 flex items-baseline gap-2">
              <p className="text-2xl font-semibold tabular-nums tracking-tight text-foreground">{formatMoney(c.current.totals.spendMicros, c.currency)}</p>
              <ChangeIndicator comparison={c.comparison.spend} />
            </div>
            <dl className="mt-3 grid grid-cols-3 gap-3 text-sm">
              <div>
                <dt className="text-xs text-muted">Conversions</dt>
                <dd className="tabular-nums text-foreground">{formatMetric('conversions', c.current.totals.conversions, c.currency)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Leads</dt>
                <dd className="tabular-nums text-foreground">{c.current.totals.leads === null ? 'n/a' : formatMetric('leads', c.current.totals.leads, c.currency)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">CPL</dt>
                <dd className="tabular-nums text-foreground">{formatMoney(c.current.derived.cplMicros, c.currency)}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
    );

  return (
    <Card>
      <CardHeader title="Advertising performance" action={link} />
      {body}
    </Card>
  );
}
