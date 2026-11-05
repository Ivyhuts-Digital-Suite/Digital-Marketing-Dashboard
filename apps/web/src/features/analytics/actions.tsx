'use client';

import { Download, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { ApiError } from '@/lib/api-client';
import { useWorkspace } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { MenuItem, PopoverMenu } from '@/components/ui/menu';
import { downloadExport, useRequestPerformanceSync, type AnalyticsFilters } from './api';

export const EXPORT_LABELS = {
  campaigns: 'Campaign performance',
  ad_groups: 'Ad group / ad set performance',
  ads: 'Ad performance',
  accounts: 'Account performance',
  daily: 'Daily performance',
  platforms: 'Platform comparison',
} as const;

export type ExportType = keyof typeof EXPORT_LABELS;

/** CSV exports for the active filters. Hidden for members without report access. */
export function ExportMenu({
  filters,
  types = Object.keys(EXPORT_LABELS) as ExportType[],
  campaignId,
  onError,
}: {
  filters: AnalyticsFilters;
  types?: ExportType[];
  campaignId?: string;
  onError: (message: string | null) => void;
}) {
  const { organization, can } = useWorkspace();
  const [busy, setBusy] = useState<ExportType | null>(null);
  if (!can('reports:read') || !can('campaigns:read')) return null;

  const run = async (type: ExportType, close: () => void) => {
    close();
    setBusy(type);
    onError(null);
    try {
      await downloadExport(organization.id, type, filters, campaignId ? { campaignId } : {});
    } catch (error) {
      onError(error instanceof ApiError ? error.message : 'Export failed. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <PopoverMenu
      label="Export CSV"
      trigger={(props) => (
        <Button {...props} variant="secondary" size="sm" loading={busy !== null}>
          {busy === null && <Download className="size-3.5" aria-hidden />}
          Export CSV
        </Button>
      )}
    >
      {(close) => (
        <>
          <p className="px-2.5 pb-1 pt-1.5 text-xs text-muted">Uses the current filters and date range</p>
          {types.map((type) => (
            <MenuItem key={type} onSelect={() => run(type, close)}>
              {EXPORT_LABELS[type]}
            </MenuItem>
          ))}
        </>
      )}
    </PopoverMenu>
  );
}

/** Queues an incremental performance sync for the selected ad accounts (integrations:manage). */
export function SyncNowButton({ accountIds, onResult }: { accountIds?: string[]; onResult: (r: { tone: 'success' | 'danger' | 'info'; text: string } | null) => void }) {
  const { can } = useWorkspace();
  const sync = useRequestPerformanceSync();
  if (!can('integrations:manage')) return null;
  return (
    <Button
      variant="secondary"
      size="sm"
      loading={sync.isPending}
      onClick={() => {
        onResult(null);
        sync.mutate(accountIds?.length ? { accountIds, mode: 'incremental' } : { mode: 'incremental' }, {
          onSuccess: (r) =>
            onResult(
              r.accounts === 0
                ? { tone: 'info', text: 'No selected ad accounts to synchronize.' }
                : { tone: 'success', text: `Synchronization queued for ${r.queued} account${r.queued === 1 ? '' : 's'}${r.alreadyQueued ? ` (${r.alreadyQueued} already in progress)` : ''}.` },
            ),
          onError: (error) => onResult({ tone: 'danger', text: error instanceof ApiError ? error.message : 'Could not start synchronization.' }),
        });
      }}
    >
      {!sync.isPending && <RefreshCw className="size-3.5" aria-hidden />}
      Sync now
    </Button>
  );
}
