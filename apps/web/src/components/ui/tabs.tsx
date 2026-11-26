'use client';

import { cn } from '@/lib/cn';

/** Segmented control for switching views or filters. Arrow keys move between options. */
export function Segmented<T extends string>({ value, options, onChange, label, className }: { value: T; options: Array<{ value: T; label: string; count?: number }>; onChange: (v: T) => void; label: string; className?: string }) {
  const move = (dir: number) => {
    const i = options.findIndex((o) => o.value === value);
    const n = options[(i + dir + options.length) % options.length];
    if (n) onChange(n.value);
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          move(1);
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          move(-1);
        }
      }}
      className={cn('inline-flex max-w-full overflow-x-auto rounded-lg border border-border bg-surface-muted p-0.5', className)}
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(o.value)}
            className={cn('inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1 text-xs font-medium transition-colors', active ? 'bg-surface text-foreground shadow-xs' : 'text-muted hover:text-foreground')}
          >
            {o.label}
            {o.count !== undefined && <span className={cn('tabular-nums', active ? 'text-primary' : 'text-subtle')}>{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
