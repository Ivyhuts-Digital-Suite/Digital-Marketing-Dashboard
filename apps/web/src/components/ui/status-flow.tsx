import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/cn';

export interface FlowStep {
  key: string;
  label: string;
  /** Null means the count is not known (not shown as zero). */
  count: number | null;
  icon: LucideIcon;
  tone: 'neutral' | 'primary' | 'warning' | 'success' | 'danger';
  href?: string;
  hint?: string;
}

const TONE: Record<FlowStep['tone'], string> = {
  neutral: 'bg-surface-muted text-muted',
  primary: 'bg-primary-soft text-primary',
  warning: 'bg-warning-soft text-warning',
  success: 'bg-success-soft text-success',
  danger: 'bg-danger-soft text-danger',
};

/**
 * Work moving through states, left to right: each step shows its icon, name and real count, and
 * links to where those items live. Steps with a zero count are quieter; an unknown count shows a dash.
 */
export function StatusFlow({ steps, caption }: { steps: FlowStep[]; caption: string }) {
  return (
    <ol aria-label={caption} className="flex flex-col gap-2 sm:flex-row sm:items-stretch">
      {steps.map((s, i) => {
        const quiet = s.count === 0;
        const body = (
          <>
            <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-xl', TONE[s.tone], quiet && 'opacity-60')}>
              <s.icon className="size-4" aria-hidden />
            </span>
            <span className="min-w-0">
              <span className={cn('block text-xl font-semibold leading-none tabular-nums', quiet ? 'text-subtle' : 'text-foreground')}>{s.count === null ? '—' : s.count}</span>
              <span className="mt-0.5 block truncate text-xs text-muted">{s.label}</span>
            </span>
          </>
        );
        const cls = 'flex flex-1 items-center gap-3 rounded-2xl border border-border bg-surface px-3 py-2.5 shadow-card';
        return (
          <li key={s.key} className="flex flex-1 items-center gap-2" title={s.hint}>
            {s.href ? (
              <Link href={s.href} className={cn(cls, 'pg-lift')}>
                {body}
              </Link>
            ) : (
              <div className={cls}>{body}</div>
            )}
            {i < steps.length - 1 && <ChevronRight aria-hidden className="hidden size-4 shrink-0 text-border-strong sm:block" />}
          </li>
        );
      })}
    </ol>
  );
}
