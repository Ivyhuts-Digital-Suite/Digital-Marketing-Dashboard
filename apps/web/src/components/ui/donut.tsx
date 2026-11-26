'use client';

import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface DonutSegment {
  key: string;
  label: string;
  value: number;
  /** CSS colour (a design token such as var(--chart-google)). */
  color: string;
  /** Pre-formatted value for the legend, e.g. a currency amount. */
  display?: string;
}

const R = 15.9155; // circumference 100, so a segment's length is its percentage

/**
 * Share of a total, as a donut with a legend. Both the ring segments and the legend rows are
 * buttons: selecting one reports its key so a page can filter by it (drill-down). The legend carries
 * names, amounts and percentages, so colour is never the only signal. Zero or negative values are
 * left out; with nothing to show the caller should render its own empty state.
 */
export function Donut({ segments, selected, onSelect, center, caption, className }: { segments: DonutSegment[]; selected?: string | null; onSelect?: (key: string | null) => void; center?: ReactNode; caption: string; className?: string }) {
  const parts = segments.filter((s) => Number.isFinite(s.value) && s.value > 0);
  const total = parts.reduce((n, s) => n + s.value, 0);
  if (!parts.length || total <= 0) return null;
  // Each arc starts where the previous one ended; the running start is derived, not mutated.
  const arcs = parts.map((s, i) => {
    const pct = (s.value / total) * 100;
    const start = parts.slice(0, i).reduce((n, p) => n + (p.value / total) * 100, 0);
    const visible = Math.max(0, pct - 0.6);
    return { ...s, pct, dash: `${visible} ${100 - visible}`, offset: -start };
  });
  const toggle = (key: string) => onSelect?.(selected === key ? null : key);
  return (
    <div className={cn('flex flex-col items-center gap-4 sm:flex-row sm:items-center', className)}>
      <div role="group" aria-label={caption} className="relative size-36 shrink-0">
        <svg viewBox="0 0 36 36" className="size-full -rotate-90">
          <circle cx="18" cy="18" r={R} fill="none" stroke="var(--surface-muted)" strokeWidth="5" />
          {arcs.map((a) => (
            <circle
              key={a.key}
              cx="18"
              cy="18"
              r={R}
              fill="none"
              stroke={a.color}
              strokeWidth={selected === a.key ? 6.5 : 5}
              strokeDasharray={a.dash}
              strokeDashoffset={a.offset}
              opacity={selected && selected !== a.key ? 0.35 : 1}
              className={cn('transition-all duration-200', onSelect && 'cursor-pointer')}
              onClick={() => toggle(a.key)}
            >
              <title>{`${a.label}: ${a.display ?? a.value.toLocaleString()} (${Math.round(a.pct)}%)`}</title>
            </circle>
          ))}
        </svg>
        {center && <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">{center}</div>}
      </div>
      <ul className="min-w-0 flex-1 space-y-1 self-stretch">
        {arcs.map((a) => (
          <li key={a.key}>
            <button
              type="button"
              onClick={() => toggle(a.key)}
              aria-pressed={selected === a.key}
              className={cn('flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-surface-hover', selected === a.key && 'bg-primary-soft')}
            >
              <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: a.color }} />
              <span className="min-w-0 flex-1 truncate text-foreground">{a.label}</span>
              <span className="shrink-0 tabular-nums text-muted">{a.display ?? a.value.toLocaleString()}</span>
              <span className="w-10 shrink-0 text-right text-xs tabular-nums text-subtle">{Math.round(a.pct)}%</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

