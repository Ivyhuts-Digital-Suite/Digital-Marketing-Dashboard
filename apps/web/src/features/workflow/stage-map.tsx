'use client';

import Link from 'next/link';
import { ArrowRight, Check } from 'lucide-react';
import { cn } from '@/lib/cn';
import { STAGES, type StageId, type StageStatus } from '@/lib/workflow';
import { Skeleton } from '@/components/ui/primitives';
import { STATE_DOT } from './navigator';
import { StatePill } from './ui';

/**
 * The connected workflow map: nine stages in lifecycle order, each with live status. Cards are links
 * (never gates). The last stage feeds the first, so the loop is stated rather than implied.
 */
const CHIP = { complete: 'bg-success-soft text-success', active: 'bg-primary-soft text-primary', attention: 'bg-warning-soft text-warning', 'not-started': 'bg-surface-muted text-muted', unavailable: 'bg-surface-muted text-subtle' } as const;

export function StageMap({ stages, current = null }: { stages: Record<StageId, StageStatus> | undefined; current?: StageId | null }) {
  return (
    <ol className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Marketing lifecycle stages">
      {STAGES.map((stage, i) => {
        const status = stages?.[stage.id];
        const next = STAGES[i + 1];
        return (
          <li key={stage.id} className="relative">
            <Link
              href={`/workflow/${stage.id}`}
              aria-current={current === stage.id ? 'step' : undefined}
              className={cn(
                'group pg-lift flex h-full flex-col rounded-2xl border bg-surface p-4 shadow-card',
                current === stage.id ? 'border-primary ring-1 ring-primary' : 'border-border hover:border-border-strong',
              )}
            >
              <span className="flex items-start justify-between gap-2">
                <span className="flex items-center gap-2.5">
                  <span className={cn('flex size-9 items-center justify-center rounded-xl', CHIP[status?.state ?? 'not-started'])}>
                    {status?.state === 'complete' ? <Check className="size-4" aria-hidden /> : <stage.icon className="size-4" aria-hidden />}
                  </span>
                  <span>
                    <span className="block text-[11px] font-medium uppercase tracking-wide text-subtle">Stage {i + 1}</span>
                    <span className="block text-sm font-semibold text-foreground">{stage.title}</span>
                  </span>
                </span>
                {status ? <StatePill state={status.state} /> : <Skeleton className="h-5 w-20" />}
              </span>
              <span className="mt-3 line-clamp-2 text-sm text-muted">{status ? status.headline : <Skeleton className="h-4 w-3/4" />}</span>
              {status?.progress !== null && status?.progress !== undefined && (
                <span className="mt-3 block" aria-hidden>
                  <span className="block h-1.5 overflow-hidden rounded-full bg-surface-muted">
                    <span className={cn('block h-full rounded-full', STATE_DOT[status.state])} style={{ width: `${status.progress}%` }} />
                  </span>
                </span>
              )}
              <span className="mt-auto flex items-center justify-between pt-3 text-xs text-muted">
                <span>{status && status.pending > 0 ? <span className="font-semibold text-warning">{status.pending} need{status.pending === 1 ? 's' : ''} a decision</span> : <span className="text-subtle">{stage.tools.length} detailed tools</span>}</span>
                <span className="inline-flex items-center gap-1 text-primary transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-visible:opacity-100">
                  Open <ArrowRight className="size-3" aria-hidden />
                </span>
              </span>
            </Link>
            <span className="sr-only">{next ? `Leads to ${next.title}` : 'Learnings feed back into Understand and Discover for the next cycle'}</span>
          </li>
        );
      })}
    </ol>
  );
}
