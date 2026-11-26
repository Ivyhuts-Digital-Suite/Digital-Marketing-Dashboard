import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

const STROKE = { primary: 'var(--primary)', success: 'var(--success)', warning: 'var(--warning)', danger: 'var(--danger)', muted: 'var(--border-strong)' } as const;

/**
 * A ring that shows how far along something is. `value` is 0 to 100. The centre holds the number or
 * a short word; `label` is what assistive technology reads. Colour is never the only signal: the
 * centre text and label carry the meaning.
 */
export function ProgressRing({ value, size = 72, thickness = 7, tone = 'primary', label, children, className }: { value: number; size?: number; thickness?: number; tone?: keyof typeof STROKE; label: string; children?: ReactNode; className?: string }) {
  const v = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div role="img" aria-label={`${label}: ${Math.round(v)} percent`} className={cn('relative inline-flex shrink-0 items-center justify-center', className)} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-muted)" strokeWidth={thickness} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={STROKE[tone]} strokeWidth={thickness} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - v / 100)} className="pg-draw" />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center text-center text-sm font-semibold tabular-nums text-foreground">{children ?? `${Math.round(v)}%`}</span>
    </div>
  );
}
