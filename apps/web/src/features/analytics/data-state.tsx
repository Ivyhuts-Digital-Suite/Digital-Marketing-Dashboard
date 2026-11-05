'use client';

import Link from 'next/link';
import { CalendarX2, ChartColumn, CircleAlert, Hourglass, Plug } from 'lucide-react';
import type { AnalyticsDataState } from '@mp/types';
import { ButtonLink } from '@/components/ui/button';
import { Alert, Card } from '@/components/ui/primitives';
import { EmptyState } from '@/components/ui/states';
import { formatDateTime } from './format';

export type DataStateKind = 'no_accounts' | 'sync_pending' | 'sync_failed' | 'no_data' | 'no_data_in_range' | 'ready';

/**
 * Classifies why a view may be empty. Order matters: with no connected account nothing else
 * applies; a pending first sync explains missing data better than "no campaigns"; a failed
 * sync with no data at all is a failure, not an empty account.
 */
export function classifyDataState(state: AnalyticsDataState | undefined): DataStateKind {
  if (!state) return 'ready';
  if (state.connectedAccounts === 0 || state.selectedAccounts === 0) return 'no_accounts';
  if (!state.hasAnyData && state.pendingAccounts > 0) return 'sync_pending';
  if (!state.hasAnyData && state.failedAccounts > 0) return 'sync_failed';
  if (!state.hasAnyData) return 'no_data';
  if (!state.hasDataInRange) return 'no_data_in_range';
  return 'ready';
}

/** Full-card empty state for a view with nothing to chart. Returns null when data exists. */
export function DataStateEmpty({ state, onResetRange }: { state: AnalyticsDataState | undefined; onResetRange?: () => void }) {
  const kind = classifyDataState(state);
  if (kind === 'ready') return null;
  const content = {
    no_accounts: {
      icon: Plug,
      title: 'No connected ad account',
      description:
        state && state.connectedAccounts > 0
          ? 'Ad platforms are connected, but no ad account is selected for synchronization. Select accounts to start importing performance data.'
          : 'Connect Google Ads or Meta Ads and select ad accounts. Performance data appears after the first synchronization.',
      action: (
        <ButtonLink href="/workspace/integrations" variant="secondary" size="sm">
          Go to integrations
        </ButtonLink>
      ),
    },
    sync_pending: {
      icon: Hourglass,
      title: 'Synchronization in progress',
      description: `Historical performance data is being imported for ${state?.pendingAccounts} ad account${state?.pendingAccounts === 1 ? '' : 's'}. This page updates automatically when it is ready.`,
      action: null,
    },
    sync_failed: {
      icon: CircleAlert,
      title: 'Synchronization failed',
      description: `Performance data could not be imported for ${state?.failedAccounts} ad account${state?.failedAccounts === 1 ? '' : 's'}. Check the connection status and retry from Integrations.`,
      action: (
        <ButtonLink href="/workspace/integrations" variant="secondary" size="sm">
          Review connections
        </ButtonLink>
      ),
    },
    no_data: {
      icon: ChartColumn,
      title: 'No campaign data',
      description: 'The selected ad accounts were synchronized but reported no campaign activity. Data appears once campaigns serve impressions.',
      action: null,
    },
    no_data_in_range: {
      icon: CalendarX2,
      title: 'No data for the selected dates',
      description: 'There is synchronized data, but none in this date range for the current filters. Try a wider range or clear filters.',
      action: onResetRange ? (
        <button type="button" onClick={onResetRange} className="text-sm font-medium text-primary hover:underline">
          Show last 90 days
        </button>
      ) : null,
    },
  }[kind];

  return (
    <Card>
      <EmptyState icon={content.icon} title={content.title} description={content.description} action={content.action ?? undefined} className="py-16" />
    </Card>
  );
}

/** Inline banner shown above data when some accounts are still syncing or failing. */
export function DataStateBanner({ state }: { state: AnalyticsDataState | undefined }) {
  if (!state || !state.hasAnyData) return null;
  return (
    <div className="mb-4 space-y-2 empty:hidden">
      {state.pendingAccounts > 0 && (
        <Alert tone="info" title="Synchronization in progress">
          Historical data is still importing for {state.pendingAccounts} account{state.pendingAccounts === 1 ? '' : 's'}; totals will change when it completes.
        </Alert>
      )}
      {state.failedAccounts > 0 && (
        <Alert tone="warning" title="Some accounts failed to synchronize">
          The latest synchronization failed for {state.failedAccounts} account{state.failedAccounts === 1 ? '' : 's'}; their figures may be out of date.{' '}
          <Link href="/workspace/integrations" className="font-medium text-primary hover:underline">
            Review connections
          </Link>
        </Alert>
      )}
    </div>
  );
}

export function FreshnessNote({ state }: { state: AnalyticsDataState | undefined }) {
  if (!state?.latestSuccessfulSyncAt) return null;
  const sameTime = state.oldestSuccessfulSyncAt === state.latestSuccessfulSyncAt;
  return (
    <span className="text-xs text-muted">
      Data synced {sameTime ? formatDateTime(state.latestSuccessfulSyncAt) : `${formatDateTime(state.oldestSuccessfulSyncAt)} – ${formatDateTime(state.latestSuccessfulSyncAt)}`}
    </span>
  );
}
