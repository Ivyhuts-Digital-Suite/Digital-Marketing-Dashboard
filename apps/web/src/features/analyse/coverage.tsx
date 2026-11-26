'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CircleAlert, CircleCheck, CircleDashed, CircleSlash, RefreshCw } from 'lucide-react';
import type { CoverageItemDto, CoverageState } from '@mp/types';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/features/crm/presentation';
import { useRefresh } from './hooks';
import { agoText } from './parts';

const STATE: Record<CoverageState, { label: string; icon: typeof CircleCheck; tone: string }> = {
  AVAILABLE: { label: 'Available', icon: CircleCheck, tone: 'text-success' },
  UNAVAILABLE: { label: 'Unavailable', icon: CircleSlash, tone: 'text-subtle' },
  SYNC_FAILED: { label: 'Sync failed', icon: CircleAlert, tone: 'text-danger' },
  NEEDS_CONFIGURATION: { label: 'Needs setup', icon: CircleDashed, tone: 'text-warning' },
  INSUFFICIENT: { label: 'Not enough data', icon: CircleAlert, tone: 'text-warning' },
};

/**
 * Data coverage and reliability: one compact line per source, explained and paired with the action
 * that fixes it. It informs; it never blocks the rest of the page.
 */
export function DataCoverage({ items, days, canAct }: { items: CoverageItemDto[]; days: number; canAct: boolean }) {
  const refresh = useRefresh();
  const [error, setError] = useState<string | null>(null);
  const good = items.filter((i) => i.state === 'AVAILABLE').length;
  const needAttention = items.filter((i) => i.state !== 'AVAILABLE' && i.state !== 'UNAVAILABLE').length;

  async function retry() {
    setError(null);
    try {
      await refresh.mutateAsync({ days, data: true, analysis: false });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <details open={needAttention > 0} className="group rounded-xl border border-border bg-surface">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
        <span className="font-medium">{good} of {items.length} data sources fully available{needAttention > 0 ? ` · ${needAttention} need${needAttention === 1 ? 's' : ''} attention` : ''}</span>
        <span className="text-xs text-subtle group-open:hidden">Show details</span>
        <span className="hidden text-xs text-subtle group-open:inline">Hide details</span>
      </summary>
      <ul className="divide-y divide-border border-t border-border">
        {items.map((i) => {
          const s = STATE[i.state];
          const Icon = s.icon;
          return (
            <li key={i.id} className="flex flex-wrap items-start gap-3 px-4 py-2.5">
              <Icon className={cn('mt-0.5 size-4 shrink-0', s.tone)} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{i.label} <span className={cn('ml-1 text-xs font-normal', s.tone)}>{s.label}</span></p>
                <p className="text-xs text-muted">{i.detail}{i.updatedAt && i.state === 'AVAILABLE' ? ` Updated ${agoText(i.updatedAt)}.` : ''}</p>
              </div>
              {i.action?.href && (
                <Link href={i.action.href} className="shrink-0 text-xs font-medium text-primary hover:underline">{i.action.label}</Link>
              )}
              {i.action?.kind === 'RETRY_SYNC' && canAct && (
                <Button size="sm" variant="secondary" loading={refresh.isPending} onClick={() => void retry()}>
                  <RefreshCw className="size-3.5" aria-hidden />{i.action.label}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {error && <p className="border-t border-border px-4 py-2 text-xs text-danger">{error}</p>}
    </details>
  );
}
