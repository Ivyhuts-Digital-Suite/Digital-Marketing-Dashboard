import { cn } from '@/lib/cn';

const LEVELS = { HIGH: 3, MEDIUM: 2, LOW: 1 } as const;
export type Level = keyof typeof LEVELS;

/** Three-bar indicator for confidence or impact. The text label carries the meaning; the bars are a quick visual cue. */
export function LevelMeter({ level, label, className }: { level: Level; label: string; className?: string }) {
  const filled = LEVELS[level];
  const tone = level === 'HIGH' ? 'bg-success' : level === 'MEDIUM' ? 'bg-primary' : 'bg-subtle';
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs text-muted', className)}>
      <span className="flex items-end gap-0.5" aria-hidden>
        {[1, 2, 3].map((i) => (
          <span key={i} className={cn('w-1 rounded-sm', i === 1 ? 'h-1.5' : i === 2 ? 'h-2.5' : 'h-3.5', i <= filled ? tone : 'bg-border')} />
        ))}
      </span>
      <span>
        {label}: <span className="font-medium text-foreground">{level.charAt(0) + level.slice(1).toLowerCase()}</span>
      </span>
    </span>
  );
}
