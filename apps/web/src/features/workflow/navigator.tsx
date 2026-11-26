'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowRight, Check, TriangleAlert } from 'lucide-react';
import { cn } from '@/lib/cn';
import { STAGES, STATE_LABEL, stageForPath, type StageState, type StageStatus } from '@/lib/workflow';
import { useWorkflow } from './use-workflow';

export const STATE_DOT: Record<StageState, string> = {
  complete: 'bg-success',
  active: 'bg-primary',
  attention: 'bg-warning',
  'not-started': 'bg-border-strong',
  unavailable: 'bg-border',
};

/** Pages that show the lifecycle bar. Workspace administration deliberately does not. */
const SHOWS_BAR = (pathname: string) =>
  pathname === '/dashboard' || pathname.startsWith('/workflow') || pathname.startsWith('/approvals') || pathname.startsWith('/assistant') || pathname === '/command-center' || stageForPath(pathname) !== null || pathname.startsWith('/intelligence/chat');

export function StageChip({ stage, status, current, index }: { stage: (typeof STAGES)[number]; status: StageStatus | undefined; current: boolean; index: number }) {
  const state = status?.state ?? 'not-started';
  const pending = status?.pending ?? 0;
  const label = `${stage.title}: ${STATE_LABEL[state]}${pending ? `, ${pending} pending` : ''}${status?.headline ? `. ${status.headline}` : ''}`;
  return (
    <Link
      href={`/workflow/${stage.id}`}
      aria-current={current ? 'step' : undefined}
      aria-label={label}
      title={label}
      className={cn(
        'group relative flex shrink-0 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-sm transition-colors',
        current ? 'border-primary bg-primary-soft font-medium text-primary' : 'border-transparent text-muted hover:bg-surface-hover hover:text-foreground',
      )}
    >
      <span className={cn('relative flex size-5 items-center justify-center rounded-full text-[11px] font-semibold', current ? 'bg-primary text-primary-foreground' : 'bg-surface-muted text-muted')}>
        {state === 'complete' ? <Check className="size-3" aria-hidden /> : index + 1}
        <span aria-hidden className={cn('absolute -right-0.5 -top-0.5 size-2 rounded-full ring-2 ring-surface', STATE_DOT[state])} />
      </span>
      <span className="whitespace-nowrap">{stage.short}</span>
      {pending > 0 && <span className="rounded-full bg-warning-soft px-1.5 text-[11px] font-semibold tabular-nums text-warning">{pending}</span>}
    </Link>
  );
}

/**
 * The persistent lifecycle bar: where you are, what is done, what needs you, and the next step.
 * Stages are links, not gates: open any of them at any time.
 */
export function WorkflowNavigator() {
  const pathname = usePathname();
  const { derived, isPending } = useWorkflow();
  if (!SHOWS_BAR(pathname)) return null;
  const current = stageForPath(pathname);
  const next = derived?.next;
  return (
    <div className="sticky top-14 z-20 border-b border-border bg-surface/90 backdrop-blur">
      <nav aria-label="Marketing lifecycle" className="flex items-center gap-2 px-4 py-1.5 sm:px-6">
        <ol className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:thin]">
          {STAGES.map((stage, i) => (
            <li key={stage.id} className="flex items-center">
              <StageChip stage={stage} status={derived?.stages[stage.id]} current={current === stage.id} index={i} />
              {i < STAGES.length - 1 && <span aria-hidden className="mx-0.5 h-px w-2 shrink-0 bg-border" />}
            </li>
          ))}
        </ol>
        {derived && next && (
          <Link
            href={next.href}
            className="hidden shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover xl:inline-flex"
            title={next.why}
          >
            {next.tone === 'critical' && <TriangleAlert className="size-3.5" aria-hidden />}
            <span className="max-w-56 truncate">Next: {next.label}</span>
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        )}
        {isPending && !derived && <span className="sr-only" role="status">Loading workflow status</span>}
      </nav>
      {derived && derived.progress.total > 0 && (
        // A hairline that fills as stages come into use, so progress is felt without another widget.
        <div className="h-0.5 bg-surface-muted" role="progressbar" aria-label="Lifecycle stages in use" aria-valuemin={0} aria-valuemax={derived.progress.total} aria-valuenow={derived.progress.done}>
          <div className="pg-draw h-full bg-primary" style={{ width: `${(derived.progress.done / derived.progress.total) * 100}%` }} />
        </div>
      )}
    </div>
  );
}
