'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { AnalyseFindingDto, AnalyseOverviewDto, AnalyseRecommendationDto } from '@mp/types';
import { Button } from '@/components/ui/button';
import { InsightCard } from '@/components/ui/insight-card';
import { Alert, Badge } from '@/components/ui/primitives';
import { errorMessage } from '@/features/crm/presentation';
import { Muted } from '@/features/workflow/ui';
import { useSend } from './hooks';
import { CONFIDENCE_LABEL, Empty, LayerBadge, PRIORITY_TONE, TextLink } from './parts';

const TYPE = { PROBLEM: { label: 'Problem', tone: 'danger' }, OPPORTUNITY: { label: 'Opportunity', tone: 'primary' }, POSITIVE: { label: 'Working well', tone: 'success' } } as const;
type Filter = 'ALL' | AnalyseFindingDto['type'];

const KIND_OF = { PROBLEM: 'problem', OPPORTUNITY: 'opportunity', POSITIVE: 'positive' } as const;
const LAYER_OF = { OBSERVED: 'verified', INTERPRETATION: 'interpretation', HYPOTHESIS: 'hypothesis' } as const;

/** One finding as a compact insight: the headline, why it matters and the next step; the proof is one click away. */
function Finding({ f }: { f: AnalyseFindingDto }) {
  return (
    <li>
      <InsightCard
        kind={KIND_OF[f.type]}
        title={f.title}
        why={f.businessImpact}
        next={f.nextStep}
        layer={LAYER_OF[f.layer]}
        confidence={CONFIDENCE_LABEL[f.confidence]}
        meta={f.priority === 'CRITICAL' || f.priority === 'HIGH' ? <Badge tone={PRIORITY_TONE[f.priority]}>{f.priority.toLowerCase()} priority</Badge> : null}
        evidence={
          <div className="space-y-2 text-xs text-muted">
            <p>{f.description}</p>
            <ul className="space-y-0.5">
              {f.evidence.map((e, i) => (
                <li key={`${e.label}-${i}`}>
                  <span className="text-foreground">{e.label}:</span> {e.value} <span className="text-subtle">({e.source})</span>
                </li>
              ))}
            </ul>
            {f.possibleCauses.length > 0 && (
              <div className="flex gap-1.5">
                <LayerBadge layer="HYPOTHESIS" />
                <ul className="list-disc space-y-0.5 pl-4">
                  {f.possibleCauses.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </div>
            )}
            {f.limitations.map((l) => (
              <p key={l} className="text-subtle">Limit: {l}</p>
            ))}
          </div>
        }
        action={
          f.affected.some((a) => a.href) || f.links.length > 0 ? (
            <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
              {f.affected.filter((a) => a.href).map((a) => (
                <TextLink key={a.name} href={a.href!}>{a.name}</TextLink>
              ))}
              {f.links.map((l) => (
                <TextLink key={l.href} href={l.href}>{l.label}</TextLink>
              ))}
            </p>
          ) : undefined
        }
      />
    </li>
  );
}

/** Prioritised problems and opportunities, each with evidence, impact, confidence and a next step. */
export function ProblemsAndOpportunities({ o }: { o: AnalyseOverviewDto }) {
  const [filter, setFilter] = useState<Filter>('ALL');
  if (!o.findings.length) return <Empty>No problems or opportunities stand out in this period. That is a result, not a gap: findings appear when the data shows a clear change or imbalance.</Empty>;
  const shown = o.findings.filter((f) => filter === 'ALL' || f.type === filter);
  const count = (t: Filter) => (t === 'ALL' ? o.findings.length : o.findings.filter((f) => f.type === t).length);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter findings">
        {(['ALL', 'PROBLEM', 'OPPORTUNITY', 'POSITIVE'] as const).map((t) =>
          t !== 'ALL' && count(t) === 0 ? null : (
            <button key={t} type="button" aria-pressed={filter === t} onClick={() => setFilter(t)} className={`rounded-full border px-3 py-1 text-xs font-medium ${filter === t ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted hover:text-foreground'}`}>
              {t === 'ALL' ? 'All' : TYPE[t].label} ({count(t)})
            </button>
          ),
        )}
      </div>
      <ul className="grid gap-3 xl:grid-cols-2">
        {shown.map((f) => (
          <Finding key={f.id} f={f} />
        ))}
      </ul>
    </div>
  );
}

function Recommendation({ r, selected, onToggle, disabled }: { r: AnalyseRecommendationDto; selected: boolean; onToggle: () => void; disabled: boolean }) {
  return (
    <li className="space-y-2 rounded-xl border border-border bg-surface p-4">
      <div className="flex items-start gap-3">
        <input type="checkbox" className="mt-1 size-4" checked={selected} onChange={onToggle} disabled={disabled} aria-label={`Select: ${r.title}`} />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={PRIORITY_TONE[r.priority]}>{r.priority.toLowerCase()} priority</Badge>
            <Badge>{CONFIDENCE_LABEL[r.confidence]}</Badge>
            <Badge tone={r.origin === 'AI' ? 'neutral' : 'primary'}>{r.origin === 'AI' ? 'AI recommendation' : 'Rule-based'}</Badge>
            {r.availableToStrategy && <Badge tone="success">Available to Strategise</Badge>}
            {r.status === 'PENDING_REVIEW' && <Badge tone="warning">Awaiting approval</Badge>}
          </div>
          <h4 className="text-sm font-semibold">{r.what}</h4>
          <p className="text-sm"><span className="font-medium">Why:</span> <span className="text-muted">{r.why}</span></p>
          <p className="text-sm"><LayerBadge layer="HYPOTHESIS" /> <span className="ml-1 text-muted">{r.expectedOutcome.replace(/^Hypothesis:\s*/i, '')}</span></p>
          <p className="text-sm"><span className="font-medium">How:</span> <span className="text-muted">{r.approach}</span></p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
            {r.supportingFindings.length > 0 && <span>Based on: {r.supportingFindings.map((s) => s.replace(/^rule:/, '').replace(/[:_-]+/g, ' ')).join(' · ')}</span>}
            {r.affected.length > 0 && (
              <span>
                Affects:{' '}
                {r.affected.map((a, i) => (
                  <span key={`${a.name}-${i}`}>
                    {i > 0 && ', '}
                    {a.href ? <TextLink href={a.href}>{a.name}</TextLink> : a.name}
                  </span>
                ))}
              </span>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

/**
 * Recommended actions. Sending is the existing approval step: it makes a recommendation available
 * to Strategise as input. It never edits a campaign, budget or audience.
 */
export function RecommendedActions({ o, days }: { o: AnalyseOverviewDto; days: number }) {
  const send = useSend();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<{ approved: number; submitted: number; skipped: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recs = o.recommendations;
  if (!recs.length) return <Empty>Recommendations appear when there are findings to act on.</Empty>;
  const canSend = o.state.canSendToStrategy;
  const toggle = (key: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  async function submit() {
    setError(null);
    setResult(null);
    try {
      const r = await send.mutateAsync({ keys: [...picked], days });
      setResult({ approved: r.approved, submitted: r.submitted, skipped: r.skipped.length });
      setPicked(new Set());
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Muted>Select what to take forward. This makes the recommendation available to Strategise; it does not change any campaign, budget or audience.</Muted>
        {canSend && (
          <Button size="sm" disabled={picked.size === 0} loading={send.isPending} onClick={() => void submit()}>
            Send {picked.size > 0 ? picked.size : ''} to Strategise<ArrowRight className="size-4" aria-hidden />
          </Button>
        )}
      </div>
      {result && (
        <Alert tone="success" title="Sent">
          {result.approved > 0 && <span>{result.approved} approved and available to Strategise. </span>}
          {result.submitted > 0 && <span>{result.submitted} submitted for approval by a reviewer. </span>}
          {result.skipped > 0 && <span>{result.skipped} could not be sent. </span>}
          <Link href="/workflow/strategise" className="font-medium text-primary hover:underline">Open Strategise</Link>
        </Alert>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      <ul className="space-y-3">
        {recs.map((r) => (
          <Recommendation key={r.key} r={r} selected={picked.has(r.key)} onToggle={() => toggle(r.key)} disabled={!canSend || r.availableToStrategy} />
        ))}
      </ul>
    </div>
  );
}
