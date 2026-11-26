import { CircleAlert, Lightbulb, Sparkles, TrendingUp, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Badge } from './primitives';
import { Disclosure } from './disclosure';

export type InsightKind = 'problem' | 'opportunity' | 'positive' | 'info';
/** How a statement is supported. The same three labels everywhere an insight appears. */
export type InsightLayer = 'verified' | 'interpretation' | 'hypothesis';

const KIND: Record<InsightKind, { icon: LucideIcon; ring: string; label: string; tone: 'danger' | 'primary' | 'success' | 'neutral' }> = {
  problem: { icon: CircleAlert, ring: 'bg-danger-soft text-danger', label: 'Needs attention', tone: 'danger' },
  opportunity: { icon: Lightbulb, ring: 'bg-accent-soft text-accent', label: 'Opportunity', tone: 'primary' },
  positive: { icon: TrendingUp, ring: 'bg-success-soft text-success', label: 'Working well', tone: 'success' },
  info: { icon: Sparkles, ring: 'bg-primary-soft text-primary', label: 'Insight', tone: 'neutral' },
};
const LAYER: Record<InsightLayer, { label: string; tone: 'success' | 'neutral' | 'warning' }> = {
  verified: { label: 'From your data', tone: 'success' },
  interpretation: { label: 'AI interpretation', tone: 'neutral' },
  hypothesis: { label: 'To test', tone: 'warning' },
};

/**
 * The one shape for an insight: what happened (headline), why it matters, the next step, and the
 * evidence one click away. A coloured icon and a text label both carry the type, so colour is never alone.
 */
export function InsightCard({ kind, title, why, next, layer, confidence, meta, evidence, action, className }: { kind: InsightKind; title: string; why?: ReactNode; next?: ReactNode; layer?: InsightLayer; confidence?: string; meta?: ReactNode; evidence?: ReactNode; action?: ReactNode; className?: string }) {
  const k = KIND[kind];
  return (
    <article className={cn('pg-rise flex gap-3 rounded-2xl border border-border bg-surface p-4 shadow-card', className)}>
      <span className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl', k.ring)}>
        <k.icon className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={k.tone}>{k.label}</Badge>
          {layer && <Badge tone={LAYER[layer].tone}>{LAYER[layer].label}</Badge>}
          {meta}
          {confidence && <span className="text-xs text-subtle">{confidence}</span>}
        </div>
        <h3 className="text-sm font-semibold leading-snug text-foreground">{title}</h3>
        {why && <p className="text-sm text-muted">{why}</p>}
        {next && (
          <p className="flex items-start gap-1.5 text-sm text-foreground">
            <span aria-hidden className="mt-0.5 text-primary">
              →
            </span>
            <span>{next}</span>
          </p>
        )}
        {evidence && <Disclosure summary="Evidence and limits">{evidence}</Disclosure>}
        {action && <div className="pt-1">{action}</div>}
      </div>
    </article>
  );
}
