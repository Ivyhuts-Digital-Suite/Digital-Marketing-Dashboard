import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Badge, Card } from '@/components/ui/primitives';
import { STATE_LABEL, type StageState } from '@/lib/workflow';

const STATE_TONE = { complete: 'success', active: 'primary', attention: 'warning', 'not-started': 'neutral', unavailable: 'neutral' } as const;

export function StatePill({ state }: { state: StageState }) {
  return <Badge tone={STATE_TONE[state]}>{STATE_LABEL[state]}</Badge>;
}

/** How a statement is supported. The four labels the product promises never to blur. */
export const KNOWLEDGE = {
  verified: { label: 'Verified data', tone: 'success' },
  interpretation: { label: 'AI interpretation', tone: 'neutral' },
  hypothesis: { label: 'Hypothesis', tone: 'warning' },
  missing: { label: 'Missing information', tone: 'danger' },
} as const;
export type KnowledgeKind = keyof typeof KNOWLEDGE;

export function KnowledgeBadge({ kind }: { kind: KnowledgeKind }) {
  return <Badge tone={KNOWLEDGE[kind].tone}>{KNOWLEDGE[kind].label}</Badge>;
}

/** Map evidence types from the intelligence engine onto the four labels. */
export function knowledgeOf(evidence: string | null | undefined): KnowledgeKind {
  if (evidence === 'VERIFIED_FACT' || evidence === 'CALCULATION' || evidence === 'EXTERNAL_RESEARCH' || evidence === 'APPROVED_PLAN') return 'verified';
  if (evidence === 'AI_HYPOTHESIS' || evidence === 'ESTIMATE' || evidence === 'UNVERIFIED_FACT') return 'hypothesis';
  return 'interpretation';
}

/** Map a recommendation finding class onto the four labels. */
export function knowledgeOfClass(findingClass: string): KnowledgeKind {
  return findingClass === 'YOUR_DATA' || findingClass === 'SOURCED' ? 'verified' : findingClass === 'HYPOTHESIS' ? 'hypothesis' : 'interpretation';
}

export function Figure({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'warning' | 'danger' | 'success' }) {
  return (
    <div className="rounded-2xl border border-border bg-surface px-4 py-3 shadow-card">
      <p className="text-xs text-muted">{label}</p>
      <p className={cn('mt-0.5 text-2xl font-semibold tabular-nums', tone === 'warning' ? 'text-warning' : tone === 'danger' ? 'text-danger' : tone === 'success' ? 'text-success' : 'text-foreground')}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-subtle">{hint}</p>}
    </div>
  );
}

/** A compact link card used for "tools in this stage" and cross-stage links. */
export function ToolLinkCard({ href, title, description, icon: Icon }: { href: string; title: string; description?: string; icon?: React.ComponentType<{ className?: string }> }) {
  return (
    <Link href={href} className="group pg-lift flex items-start gap-3 rounded-2xl border border-border bg-surface px-4 py-3 shadow-card hover:border-border-strong">
      {Icon && <Icon className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />}
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">{title}</span>
        {description && <span className="mt-0.5 line-clamp-2 block text-xs text-muted">{description}</span>}
      </span>
      <ArrowRight className="mt-0.5 size-4 shrink-0 text-subtle transition-transform group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}

export function Panel({ title, description, action, children, className }: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={cn('overflow-hidden', className)}>
      <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-3.5">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          {description && <p className="mt-0.5 text-xs text-muted">{description}</p>}
        </div>
        {action}
      </div>
      <div className="px-5 py-4">{children}</div>
    </Card>
  );
}

export function Muted({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted">{children}</p>;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
