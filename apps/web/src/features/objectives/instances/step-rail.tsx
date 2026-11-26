'use client';

import type { ObjectiveStepDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { STEP_LOOK } from './visuals';

/**
 * The visual workflow. Vertical on wide screens (a connected spine), a scrolling row on narrow
 * ones. Every step is always selectable: it is a map to move around, never a one-way wizard.
 */
export function StepRail({ steps, selected, current, onSelect }: { steps: ObjectiveStepDto[]; selected: string; current: string | null; onSelect: (id: string) => void }) {
  return (
    <nav aria-label="Workflow steps">
      <ol className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:gap-0 lg:overflow-visible lg:pb-0">
        {steps.map((s, i) => {
          const look = STEP_LOOK[s.status];
          const Icon = look.icon;
          const isSelected = s.id === selected;
          const last = i === steps.length - 1;
          return (
            <li key={s.id} className="relative shrink-0 lg:shrink">
              {/* The spine between nodes (wide screens). */}
              {!last && <span aria-hidden className={cn('absolute left-[1.05rem] top-9 hidden h-[calc(100%-1.5rem)] w-px lg:block', s.status === 'COMPLETED' ? 'bg-success/50' : 'bg-border')} />}
              <button
                type="button"
                onClick={() => onSelect(s.id)}
                aria-current={isSelected ? 'step' : undefined}
                className={cn(
                  'group relative flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors lg:py-2.5',
                  isSelected ? 'bg-primary-soft' : 'hover:bg-surface-hover',
                )}
              >
                <span className={cn('relative z-10 flex size-7 shrink-0 items-center justify-center rounded-full border-2', look.node)}>
                  <Icon className="size-3.5" aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className={cn('block whitespace-nowrap text-sm lg:whitespace-normal', isSelected ? 'font-semibold text-foreground' : 'font-medium text-foreground/90')}>
                    {s.label}
                    {s.id === current && !isSelected && <span className="ml-1.5 align-middle text-[10px] font-semibold uppercase tracking-wide text-primary">Here</span>}
                  </span>
                  <span className="hidden text-xs text-muted lg:block">
                    {look.label}
                    {!s.required && ' · optional'}
                    {s.evidence.length > 0 && ` · ${s.evidence.length} source${s.evidence.length === 1 ? '' : 's'}`}
                  </span>
                  <span className="sr-only lg:hidden">{look.label}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
