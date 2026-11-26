import { cn } from '@/lib/cn';

/** The Pulse Grow mark: a pulse line on a rounded tile, in the brand teal with a coral spark. Decorative. */
export function PulseMark({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn('relative flex shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-card', className)}>
      <svg viewBox="0 0 24 24" className="size-[62%]" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.5 12.5h4.2l2.3-6.5 4 12 2.4-7.2 1.3 1.7h4.8" />
      </svg>
      <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-accent ring-2 ring-surface" />
    </span>
  );
}
