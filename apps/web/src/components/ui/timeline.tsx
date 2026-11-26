import { cn } from '@/lib/cn';

export interface TimelinePhase {
  key: string;
  label: string;
  when?: string;
  focus?: string;
  items: Array<{ key: string; title: string; priority?: 'HIGH' | 'MEDIUM' | 'LOW' }>;
}

const DOT = { HIGH: 'bg-danger', MEDIUM: 'bg-primary', LOW: 'bg-border-strong' } as const;

/**
 * A roadmap as phases along a line. Columns scroll sideways on tablets and stack on phones;
 * priority is shown by a dot and a screen-reader label, never by colour alone.
 */
export function Timeline({ phases, caption }: { phases: TimelinePhase[]; caption: string }) {
  if (!phases.length) return null;
  return (
    <ol aria-label={caption} className="relative grid gap-4 sm:auto-cols-fr sm:grid-flow-col sm:overflow-x-auto sm:pb-1">
      {phases.map((p, i) => (
        <li key={p.key} className="relative min-w-44 sm:pt-5">
          <span aria-hidden className="absolute left-0 top-0 hidden size-3 rounded-full border-2 border-primary bg-surface sm:block" />
          {i < phases.length - 1 && <span aria-hidden className="absolute left-3 right-0 top-1.5 hidden h-px bg-border-strong sm:block" />}
          <p className="text-sm font-semibold text-foreground">{p.label}</p>
          {p.when && <p className="text-xs text-muted">{p.when}</p>}
          {p.focus && <p className="mt-1 text-xs text-muted">{p.focus}</p>}
          <ul className="mt-2 space-y-1">
            {p.items.map((it) => (
              <li key={it.key} className="flex items-start gap-1.5 text-sm">
                {it.priority && <span aria-hidden className={cn('mt-1.5 size-2 shrink-0 rounded-full', DOT[it.priority])} />}
                <span>
                  {it.title}
                  {it.priority && <span className="sr-only"> ({it.priority.toLowerCase()} priority)</span>}
                </span>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}
