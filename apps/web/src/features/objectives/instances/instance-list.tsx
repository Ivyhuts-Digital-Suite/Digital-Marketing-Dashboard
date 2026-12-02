'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowRight, Plus } from 'lucide-react';
import { OBJECTIVE_TYPE_DEFS, type ObjectiveType } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/tabs';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { Skeleton } from '@/components/ui/primitives';
import { MetaRowStatus, useAdStatuses } from '@/features/meta-campaigns/list-status';
import { ago, useNow } from '@/features/intelligence/overview';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { useObjectiveList, useObjectiveSummary, type ObjectiveLane } from './api';
import { NewObjectiveDialog } from './new-dialog';
import { nextHint, ObjectiveStatusBadge, ProgressBar } from './visuals';

const LANE_EMPTY: Record<ObjectiveLane, string> = { active: 'Nothing is in progress.', done: 'Nothing has been completed yet.', archived: 'Nothing is archived or cancelled.' };

/** The instances of one objective type: resume what is open, look back at what is done. */
export function InstanceList({ type }: { type: ObjectiveType }) {
  const def = OBJECTIVE_TYPE_DEFS[type];
  const { can } = useWorkspace();
  const now = useNow();
  const [lane, setLane] = useState<ObjectiveLane>('active');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const list = useObjectiveList(type, lane, page);
  const summary = useObjectiveSummary();
  const counts = summary.data?.types.find((t) => t.type === type);
  const canCreate = can(def.permissions.create);
  const items = list.data?.items ?? [];
  const pagination = list.data?.pagination;
  const isAd = type === 'META_CAMPAIGN' || type === 'GOOGLE_ADS';
  const adStatus = useAdStatuses(type, isAd ? items.map((o) => o.id) : []);

  return (
    <section aria-labelledby="instances-title" className="rounded-2xl border border-border bg-surface shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
        <div>
          <h2 id="instances-title" className="text-base font-semibold tracking-tight">Your {def.noun}s</h2>
          <p className="text-xs text-muted">Each one has its own workflow. Open one to carry on where you stopped.</p>
        </div>
        {canCreate && (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus className="size-4" aria-hidden /> New {def.noun}
          </Button>
        )}
      </div>
      <div className="px-5 pt-4">
        <Segmented
          label="Show"
          value={lane}
          onChange={(v) => (setLane(v), setPage(1))}
          options={[
            { value: 'active', label: 'In progress', ...(counts && { count: counts.active }) },
            { value: 'done', label: 'Completed', ...(counts && { count: counts.completed }) },
            { value: 'archived', label: 'Archived' },
          ]}
        />
      </div>

      <div className="px-2 py-2 sm:px-3">
        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.isPending ? (
          <div className="space-y-2 p-2"><Skeleton className="h-14 rounded-xl" /><Skeleton className="h-14 rounded-xl" /></div>
        ) : items.length === 0 ? (
          <EmptyState
            title={lane === 'active' ? `Start your first ${def.noun}` : LANE_EMPTY[lane]}
            description={lane === 'active' ? `Create a ${def.noun} and work through its steps at your own pace. Everything is saved as you go.` : undefined}
            action={lane === 'active' && canCreate ? <Button onClick={() => setCreating(true)}><Plus className="size-4" aria-hidden /> New {def.noun}</Button> : undefined}
            hint={lane === 'active' && !canCreate ? 'Your role can view these but not create them.' : undefined}
            className="py-8"
          />
        ) : (
          <ul className={cn('divide-y divide-border', list.isPlaceholderData && 'opacity-60')}>
            {items.map((o) => (
              <li key={o.id}>
                <Link href={`/objectives/${def.slug}/${o.id}`} className="group grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5 rounded-xl px-2 py-3 hover:bg-surface-hover sm:grid-cols-[minmax(0,1fr)_11rem_auto]">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-foreground group-hover:underline">{o.title}</span>
                    <span className="block truncate text-xs text-muted">{nextHint(o)}{o.owner ? ` · ${o.owner.name}` : ''} · updated {ago(o.updatedAt, now)}</span>
                    {isAd && <MetaRowStatus status={adStatus.get(o.id)} />}
                  </span>
                  <span className="order-3 col-span-2 sm:order-none sm:col-span-1">
                    <ProgressBar percent={o.progress.percent} tone={o.status === 'COMPLETED' ? 'success' : 'primary'} />
                    <span className="mt-1 block text-[11px] text-subtle">{o.progress.requiredCompleted} of {o.progress.requiredTotal} required steps</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <ObjectiveStatusBadge status={o.status} type={o.type} />
                    <ArrowRight className="hidden size-4 text-subtle transition-transform group-hover:translate-x-0.5 sm:block" aria-hidden />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {pagination && pagination.totalPages > 1 && (
          <div className="flex items-center justify-between px-2 py-2 text-xs text-muted">
            <span>Page {pagination.page} of {pagination.totalPages}</span>
            <span className="flex gap-2">
              <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <Button size="sm" variant="ghost" disabled={page >= pagination.totalPages} onClick={() => setPage(page + 1)}>Next</Button>
            </span>
          </div>
        )}
      </div>
      <NewObjectiveDialog type={type} open={creating} onClose={() => setCreating(false)} />
    </section>
  );
}
