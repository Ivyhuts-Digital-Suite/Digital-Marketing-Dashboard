import { cn } from '@/lib/cn';

/**
 * Minimal trend line. Null values are gaps (unavailable), never zero. Decorative: the value and
 * change next to it carry the meaning, so it is hidden from assistive technology.
 */
export function Sparkline({ values, className, tone = 'primary' }: { values: Array<number | null>; className?: string; tone?: 'primary' | 'success' | 'danger' | 'muted' }) {
  const points = values.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v !== null && Number.isFinite(p.v));
  if (points.length < 2) return null;
  const w = 100;
  const h = 28;
  const min = Math.min(...points.map((p) => p.v));
  const max = Math.max(...points.map((p) => p.v));
  const span = max - min || 1;
  const x = (i: number) => (i / Math.max(1, values.length - 1)) * w;
  const y = (v: number) => h - 3 - ((v - min) / span) * (h - 6);
  // Break the line wherever a value is missing.
  let d = '';
  let prev = -2;
  for (const p of points) {
    d += `${p.i === prev + 1 ? 'L' : 'M'}${x(p.i).toFixed(1)} ${y(p.v).toFixed(1)} `;
    prev = p.i;
  }
  const stroke = { primary: 'var(--primary)', success: 'var(--success)', danger: 'var(--danger)', muted: 'var(--subtle)' }[tone];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden className={cn('h-7 w-full overflow-visible', className)}>
      <path d={d} fill="none" stroke={stroke} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
