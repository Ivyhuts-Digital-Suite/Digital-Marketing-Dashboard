'use client';

import Link from 'next/link';
import { EVIDENCE_PREFIX_SOURCES } from '@mp/shared';
import type { StrategyContentDto } from '@mp/types';
import { Badge, Card, CardHeader } from '@/components/ui/primitives';
import { Disclosure } from '@/components/ui/disclosure';
import { PriorityBoard } from '@/components/ui/priority-board';
import { Timeline } from '@/components/ui/timeline';
import { useStrategyContext } from './hooks';

const PRIORITY_TONE = { HIGH: 'danger', MEDIUM: 'primary', LOW: 'neutral' } as const;
const LAYER = {
  VERIFIED: { label: 'Verified data', tone: 'success' },
  INTERPRETATION: { label: 'Interpretation', tone: 'neutral' },
  HYPOTHESIS: { label: 'Hypothesis', tone: 'warning' },
  ASSUMPTION: { label: 'Assumption', tone: 'warning' },
} as const;
const CHECK = { VALIDATED: { label: 'Supported by new evidence', tone: 'success' }, INVALIDATED: { label: 'Contradicted by new evidence', tone: 'danger' }, UNCERTAIN: { label: 'Still uncertain', tone: 'neutral' } } as const;

/** A citation id that links to the stage it came from. */
export function EvidenceRef({ id }: { id: string }) {
  const src = EVIDENCE_PREFIX_SOURCES[id.charAt(0)];
  return src ? (
    <Link href={src.href} title={src.label} className="font-mono text-xs text-primary hover:underline">{id}</Link>
  ) : (
    <span className="font-mono text-xs text-muted">{id}</span>
  );
}

function Refs({ ids }: { ids: string[] }) {
  if (!ids.length) return null;
  return (
    <span className="ml-1 inline-flex flex-wrap gap-1.5 text-xs text-muted">
      (evidence{' '}
      {ids.map((id) => (
        <EvidenceRef key={id} id={id} />
      ))}
      )
    </span>
  );
}

/** The parts of a strategy that make it a plan: initiatives by priority, an ordered roadmap, labelled insights, confidence and limits. */
export function PlanOverview({ c }: { c: StrategyContentDto }) {
  const initiatives = [...(c.initiatives ?? [])].sort((a, b) => ['HIGH', 'MEDIUM', 'LOW'].indexOf(a.priority) - ['HIGH', 'MEDIUM', 'LOW'].indexOf(b.priority));
  const roadmap = c.roadmap ?? [];
  const insights = c.keyInsights ?? [];
  if (!initiatives.length && !roadmap.length && !insights.length && !c.confidence && !(c.limitations?.length)) return null;
  return (
    <div className="space-y-5 rounded-lg border border-border bg-surface-muted/40 p-4">
      {c.confidence && (
        <section className="space-y-1">
          <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            Confidence <Badge tone={c.confidence.level === 'HIGH' ? 'success' : c.confidence.level === 'MEDIUM' ? 'primary' : 'warning'}>{c.confidence.level.toLowerCase()}</Badge>
            {c.priority && <Badge tone={PRIORITY_TONE[c.priority]}>{c.priority.toLowerCase()} priority</Badge>}
          </h3>
          {c.confidence.rationale && <p className="text-sm text-muted">{c.confidence.rationale}</p>}
          <p className="text-xs text-subtle">Confidence is capped by how much real evidence the strategy cites; it is never higher than the evidence supports.</p>
        </section>
      )}
      {(c.limitations?.length ?? 0) > 0 && (
        <section className="space-y-1">
          <h3 className="text-sm font-semibold">What this strategy could not use</h3>
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-muted">
            {c.limitations!.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </section>
      )}
      {initiatives.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">What matters most, and when</h3>
          <PriorityBoard
            caption="Initiatives by priority and phase"
            phases={[...new Set([...roadmap.map((r) => r.phase), ...initiatives.map((i) => i.phase).filter(Boolean)])]}
            items={initiatives.map((i) => ({ key: i.id, title: i.title, priority: i.priority, phase: i.phase }))}
          />
          <Disclosure summary={`Initiative details (${initiatives.length})`}>
            <ul className="space-y-2">
            {initiatives.map((i) => (
              <li key={i.id} className="rounded-lg border border-border bg-surface p-3 text-sm">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={PRIORITY_TONE[i.priority]}>{i.priority.toLowerCase()}</Badge>
                  <strong>{i.title}</strong>
                  {i.phase && <span className="text-xs text-muted">· {i.phase}</span>}
                </div>
                <p className="mt-1 text-muted">{i.objective}</p>
                {i.rationale && <p className="mt-1 text-muted"><span className="font-medium text-foreground">Why:</span> {i.rationale}<Refs ids={i.evidenceIds} /></p>}
                <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                  {i.channels.length > 0 && <span>Channels: {i.channels.join(', ')}</span>}
                  {i.kpis.length > 0 && <span>KPIs: {i.kpis.join(', ')}</span>}
                  {i.dependencies.length > 0 && <span>Depends on: {i.dependencies.join(', ')}</span>}
                  {i.recommendationIds.length > 0 && <span>{i.recommendationIds.length} grouped recommendation{i.recommendationIds.length === 1 ? '' : 's'}</span>}
                </p>
              </li>
            ))}
          </ul>
          </Disclosure>
        </section>
      )}
      {roadmap.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Roadmap</h3>
          <Timeline
            caption="Strategy roadmap by phase"
            phases={roadmap.map((r) => ({
              key: r.phase,
              label: r.phase,
              when: r.timeframe,
              focus: r.focus,
              items: r.initiativeIds.map((id) => {
                const i = initiatives.find((x) => x.id === id);
                return { key: id, title: i?.title ?? id, ...(i && { priority: i.priority }) };
              }),
            }))}
          />
        </section>
      )}
      {insights.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Key insights and how they are supported</h3>
          <ul className="space-y-1.5 text-sm">
            {insights.map((k, n) => (
              <li key={n}>
                <Badge tone={LAYER[k.layer].tone} className="mr-1.5">{LAYER[k.layer].label}</Badge>
                {k.text}
                <Refs ids={k.evidenceIds} />
              </li>
            ))}
          </ul>
          <p className="text-xs text-subtle">Only “verified” statements rest on cited data. Hypotheses and assumptions are things to test, not facts.</p>
        </section>
      )}
    </div>
  );
}

/** Supersession, what changed against the previous version, grouped recommendations and assumption checks. */
export function StrategyContextCards({ id }: { id: string }) {
  const { data: c } = useStrategyContext(id);
  if (!c) return null;
  const hasChanges = c.changes.length > 0 || c.aiChangeSummary;
  return (
    <>
      {c.supersededBy && (
        <Card className="px-5 py-4 text-sm">
          <p className="font-medium">Superseded</p>
          <p className="text-muted">Replaced by an approved newer revision. This version and its approval record are kept.</p>
          <Link href={`/intelligence/strategy/${c.supersededBy.id}`} className="mt-1 inline-block text-primary hover:underline">Open revision {c.supersededBy.revision}</Link>
        </Card>
      )}
      {hasChanges && (
        <Card>
          <CardHeader title="What changed" description={c.previous ? `Compared with revision ${c.previous.revision}${c.previous.status === 'ACCEPTED' ? ', which is currently approved' : ''}` : undefined} />
          <div className="space-y-3 px-5 py-4 text-sm">
            {c.aiChangeSummary && (
              <div>
                <p className="mb-1 text-xs font-medium text-muted">Summary written with the revision</p>
                <ul className="list-disc space-y-0.5 pl-5">
                  {c.aiChangeSummary.changes.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
                {c.aiChangeSummary.reasons.length > 0 && (
                  <p className="mt-1 text-muted">
                    <span className="font-medium text-foreground">Why:</span> {c.aiChangeSummary.reasons.join(' ')}
                    <Refs ids={c.aiChangeSummary.evidenceIds} />
                  </p>
                )}
              </div>
            )}
            {c.changes.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-medium text-muted">Differences in the plan</p>
                <ul className="space-y-1.5">
                  {c.changes.map((x, n) => (
                    <li key={n}>
                      <Badge tone={x.change === 'ADDED' ? 'success' : x.change === 'REMOVED' ? 'danger' : 'warning'} className="mr-1.5">{x.change.toLowerCase()}</Badge>
                      <strong>{x.section}</strong>
                      {x.before && <span className="block text-xs text-muted line-through">{x.before}</span>}
                      {x.after && <span className="block text-xs text-muted">{x.after}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {c.previous && <Link href={`/intelligence/strategy/${c.previous.id}`} className="text-xs text-primary hover:underline">Open revision {c.previous.revision}</Link>}
          </div>
        </Card>
      )}
      {c.assumptionChecks.length > 0 && (
        <Card>
          <CardHeader title="Assumptions rechecked" description="Earlier assumptions against the newest evidence" />
          <ul className="divide-y divide-border">
            {c.assumptionChecks.map((a) => (
              <li key={a.assumption} className="px-5 py-2 text-sm">
                <Badge tone={CHECK[a.status].tone} className="mr-1.5">{CHECK[a.status].label}</Badge>
                {a.assumption}
                {a.note && <span className="block text-xs text-muted">{a.note}</span>}
                <Refs ids={a.evidenceIds} />
              </li>
            ))}
          </ul>
        </Card>
      )}
      {c.recommendations.length > 0 && (
        <Card>
          <CardHeader title="Grouped recommendations" description="Approved actions this strategy organises under its initiatives" />
          <ul className="divide-y divide-border">
            {c.recommendations.map((r) => (
              <li key={r.id} className="px-5 py-2 text-sm">
                <Link href="/intelligence/recommendations" className="font-medium text-primary hover:underline">{r.title}</Link>
                <span className="block text-xs text-muted">{r.status.toLowerCase().replace('_', ' ')} · {r.priority.toLowerCase()} priority · under {r.initiatives.join(', ')}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
