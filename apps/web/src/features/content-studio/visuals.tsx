'use client';

import Link from 'next/link';
import { CONTENT_STATUS_LABELS, type ContentStatus } from '@mp/shared';
import { cn } from '@/lib/cn';

const SEGMENT: Record<string, string> = {
  DRAFT: 'bg-border-strong',
  CHANGES_REQUESTED: 'bg-warning',
  PENDING_REVIEW: 'bg-accent',
  APPROVED: 'bg-success',
  SCHEDULED: 'bg-primary',
  PUBLISHED: 'bg-foreground/70',
};

/**
 * Where content stands, as one proportional bar plus a legend of links into the library. Segment
 * widths come from real counts; the legend carries the numbers and names, so colour is never alone.
 */
export function PipelineBar({ order, counts }: { order: ContentStatus[]; counts: Partial<Record<ContentStatus, number>> }) {
  const total = order.reduce((n, s) => n + (counts[s] ?? 0), 0);
  return (
    <div className="space-y-3">
      <div className="flex h-3 gap-0.5 overflow-hidden rounded-full bg-surface-muted" aria-hidden>
        {total > 0 &&
          order.map((s) => {
            const n = counts[s] ?? 0;
            return n > 0 ? <span key={s} className={cn('pg-draw h-full min-w-1.5 first:rounded-l-full last:rounded-r-full', SEGMENT[s])} style={{ flexGrow: n }} /> : null;
          })}
      </div>
      <ul className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3 lg:grid-cols-6">
        {order.map((s) => (
          <li key={s}>
            <Link href={`/content-studio/library?status=${s}`} className="group flex items-center gap-2 rounded-lg px-1 py-1 text-sm transition-colors hover:bg-surface-hover">
              <span aria-hidden className={cn('size-2.5 shrink-0 rounded-full', SEGMENT[s])} />
              <span className="font-semibold tabular-nums text-foreground">{counts[s] ?? 0}</span>
              <span className="truncate text-xs text-muted">{CONTENT_STATUS_LABELS[s]}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface StripEvent {
  id: string;
  title: string;
  /** ISO day, YYYY-MM-DD. */
  date: string;
}

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The next 14 days as a strip: a dot per scheduled item, so a quiet or crowded week is visible at once. */
export function UpcomingStrip({ events, today = new Date() }: { events: StripEvent[]; today?: Date }) {
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    const key = dayKey(d);
    return { key, d, items: events.filter((e) => e.date.slice(0, 10) === key) };
  });
  const fmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  return (
    <ol aria-label="Scheduled content in the next 14 days" className="grid grid-cols-7 gap-1.5">
      {days.map(({ key, d, items }, i) => (
        <li key={key}>
          <Link
            href="/content-studio/calendar"
            aria-label={`${fmt.format(d)}: ${items.length === 0 ? 'nothing scheduled' : `${items.length} scheduled: ${items.map((x) => x.title).join(', ')}`}`}
            title={items.map((x) => x.title).join('\n') || undefined}
            className={cn('flex h-full flex-col items-center rounded-xl border px-1 py-1.5 text-center transition-colors hover:border-primary/40 hover:bg-surface-hover', i === 0 ? 'border-primary/50 bg-primary-soft' : 'border-border')}
          >
            <span className="text-[10px] font-medium uppercase text-subtle">{d.toLocaleDateString(undefined, { weekday: 'short' }).slice(0, 2)}</span>
            <span className="text-sm font-semibold tabular-nums text-foreground">{d.getDate()}</span>
            <span aria-hidden className="mt-1 flex min-h-2 items-center gap-0.5">
              {items.slice(0, 3).map((x) => (
                <span key={x.id} className="size-1.5 rounded-full bg-primary" />
              ))}
              {items.length > 3 && <span className="text-[9px] leading-none text-muted">+{items.length - 3}</span>}
            </span>
          </Link>
        </li>
      ))}
    </ol>
  );
}
