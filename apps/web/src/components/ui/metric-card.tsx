import { ArrowDown, ArrowUp, Minus } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Skeleton } from './primitives';
import { Sparkline } from './sparkline';
import { InfoTip } from './tooltip';

export interface MetricChange {
  /** Pre-formatted, e.g. "+12.4%". */
  text: string;
  direction: 'up' | 'down' | 'flat';
  /** Whether the movement is good, bad or neutral for the business (a lower CPL is good). */
  assessment: 'improved' | 'worsened' | 'neutral';
}

const ASSESS = { improved: 'text-success', worsened: 'text-danger', neutral: 'text-muted' } as const;
const VALUE_TONE = { success: 'text-success', warning: 'text-warning', danger: 'text-danger' } as const;

/**
 * KPI tile: value, change vs the previous period, sparkline and an explanation tooltip.
 * `value: null` renders "unavailable" with the reason: unavailable is never shown as zero.
 */
export function MetricCard({ label, value, hint, info, change, trend, trendTone, unavailable, href, tone, className }: {
  label: string;
  value: ReactNode | null;
  hint?: ReactNode;
  info?: ReactNode;
  change?: MetricChange | null;
  trend?: Array<number | null>;
  trendTone?: 'primary' | 'success' | 'danger' | 'muted';
  unavailable?: string;
  href?: string;
  tone?: 'success' | 'warning' | 'danger';
  className?: string;
}) {
  const Icon = change?.direction === 'up' ? ArrowUp : change?.direction === 'down' ? ArrowDown : Minus;
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        {href ? (
          // Stretched link: the whole card is clickable while the tooltip button stays a separate control.
          <Link href={href} className="truncate text-xs font-medium text-muted after:absolute after:inset-0 after:rounded-2xl hover:text-primary">
            {label}
          </Link>
        ) : (
          <p className="truncate text-xs font-medium text-muted">{label}</p>
        )}
        {info && <InfoTip label={`About ${label}`} className="relative z-10">{info}</InfoTip>}
      </div>
      {value === null ? (
        <>
          <p className="mt-1.5 text-lg font-semibold text-subtle" aria-label={`${label}: unavailable`}>
            —
          </p>
          <p className="mt-1 text-xs text-subtle">{unavailable ?? 'Not available'}</p>
        </>
      ) : (
        <>
          <p className={cn('mt-1.5 truncate text-2xl font-semibold tabular-nums tracking-tight', tone ? VALUE_TONE[tone] : 'text-foreground')}>{value}</p>
          <div className="mt-1 flex min-h-4 flex-wrap items-center gap-x-1.5 text-xs">
            {change && (
              <span className={cn('inline-flex items-center gap-0.5 font-medium tabular-nums', ASSESS[change.assessment])}>
                <Icon className="size-3" aria-hidden />
                {change.text}
                <span className="sr-only">
                  {' '}
                  {change.direction === 'up' ? 'increase' : change.direction === 'down' ? 'decrease' : 'no change'}
                  {change.assessment === 'improved' ? ', better' : change.assessment === 'worsened' ? ', worse' : ''} than the previous period
                </span>
              </span>
            )}
            {hint && <span className="truncate text-subtle">{hint}</span>}
          </div>
          {trend && trend.length > 1 && <Sparkline values={trend} tone={trendTone ?? 'primary'} className="mt-2" />}
        </>
      )}
    </>
  );
  return <div className={cn('relative flex min-w-0 flex-col rounded-2xl border border-border bg-surface p-4 shadow-card', href && 'pg-lift hover:border-border-strong', className)}>{body}</div>;
}

export function MetricCardSkeleton() {
  return (
    <div className="rounded-2xl border border-border bg-surface p-4" role="status" aria-label="Loading metric">
      <Skeleton className="h-3 w-20" />
      <Skeleton className="mt-3 h-7 w-24" />
      <Skeleton className="mt-2 h-3 w-16" />
      <Skeleton className="mt-3 h-6 w-full" />
    </div>
  );
}
