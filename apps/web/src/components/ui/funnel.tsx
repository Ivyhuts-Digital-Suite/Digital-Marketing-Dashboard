import { cn } from '@/lib/cn';

export interface FunnelStep {
  key: string;
  label: string;
  value: number;
  /** Short plain-language note shown under the label. */
  hint?: string;
}

/** The share of the previous step that carried on. Null when the previous step is zero: a missing base is not a percentage. */
export function carriedShare(prev: number | null, value: number): number | null {
  return prev !== null && prev > 0 ? Math.round((value / prev) * 100) : null;
}

/**
 * A funnel: each step is a bar sized against the largest step, with the share that carried on from
 * the step before. Bars share one scale, so their lengths compare honestly.
 */
export function Funnel({ steps, caption, className }: { steps: FunnelStep[]; caption: string; className?: string }) {
  const top = Math.max(0, ...steps.map((s) => s.value));
  if (!steps.length || top === 0) return <p className="py-6 text-center text-sm text-muted">Nothing to show for this period yet.</p>;
  return (
    <ol aria-label={caption} className={cn('space-y-2.5', className)}>
      {steps.map((s, i) => {
        const carried = carriedShare(i > 0 ? steps[i - 1]!.value : null, s.value);
        const width = Math.max(s.value > 0 ? 3 : 0, (s.value / top) * 100);
        return (
          <li key={s.key}>
            <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate font-medium text-foreground">{s.label}</span>
              <span className="shrink-0 tabular-nums">
                <span className="font-semibold text-foreground">{s.value.toLocaleString()}</span>
                {carried !== null && <span className="ml-2 text-xs text-muted">{carried}% of the step before</span>}
              </span>
            </div>
            <div className="h-3 overflow-hidden rounded-full bg-surface-muted" aria-hidden>
              <div className="pg-draw h-full rounded-full" style={{ width: `${width}%`, background: `color-mix(in oklch, var(--primary) ${Math.max(35, 100 - i * 20)}%, var(--surface-muted))` }} />
            </div>
            {s.hint && <p className="mt-0.5 text-xs text-subtle">{s.hint}</p>}
          </li>
        );
      })}
    </ol>
  );
}
