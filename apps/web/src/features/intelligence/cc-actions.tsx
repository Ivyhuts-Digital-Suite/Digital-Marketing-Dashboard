'use client';

import { useState } from 'react';
import { ArrowRight, ExternalLink, ListChecks } from 'lucide-react';
import { RECOMMENDATION_CATEGORY_LABELS, type RecommendationCategory, type RecommendationPriority } from '@mp/shared';
import type { CommandCenterDto, PriorityRecommendationDto } from '@mp/types';
import { Button, ButtonLink } from '@/components/ui/button';
import { Drawer } from '@/components/ui/drawer';
import { Select } from '@/components/ui/form';
import { LevelMeter } from '@/components/ui/level-meter';
import { Section, SectionNote } from '@/components/ui/section';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { DECISIONS, useRecommendationDecision } from '@/features/ai/recommendation-actions';
import { FindingClassBadge } from '@/features/ai/shared';

const BAR: Record<string, string> = { CRITICAL: 'bg-danger', HIGH: 'bg-warning', MEDIUM: 'bg-primary', LOW: 'bg-border-strong' };
const LABEL: Record<string, string> = { CRITICAL: 'Critical', HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low' };
const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso)) : null);

function ActionCard({ r }: { r: PriorityRecommendationDto }) {
  const { can } = useWorkspace();
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const decision = useRecommendationDecision(r);
  const pending = r.status === 'PENDING_REVIEW' || r.status === 'DRAFT';
  const canReview = can('ai:recommendations_review');
  return (
    <li className="relative flex flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-xs">
      <span aria-hidden className={cn('absolute inset-y-0 left-0 w-1', BAR[r.priority])} />
      <div className="flex flex-1 flex-col gap-2 py-4 pl-5 pr-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="font-semibold text-foreground">{LABEL[r.priority]} priority</span>
          <span className="text-muted">{RECOMMENDATION_CATEGORY_LABELS[r.category as RecommendationCategory] ?? r.category}</span>
        </div>
        <h3 className="text-sm font-semibold leading-snug text-foreground">{r.title}</h3>
        <p className="line-clamp-2 text-sm text-muted">{r.whyItMatters || r.proposedAction}</p>
        {r.proposedAction && r.whyItMatters && (
          <p className="line-clamp-2 text-sm text-foreground">
            <span className="font-medium text-primary">Do this: </span>
            {r.proposedAction}
          </p>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <LevelMeter level={r.confidence} label="Confidence" />
          <FindingClassBadge value={r.findingClass} />
          {r.expectedImpact && <span className="max-w-full truncate rounded-md bg-surface-muted px-2 py-0.5 text-xs text-muted" title={r.expectedImpact}>Impact (estimate): {r.expectedImpact}</span>}
        </div>
        <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
          {r.nextAction && (
            <ButtonLink href={r.nextAction.href} size="sm">
              {r.nextAction.label}
              <ArrowRight className="size-3.5" aria-hidden />
            </ButtonLink>
          )}
          <Button size="sm" variant="secondary" onClick={() => setEvidenceOpen(true)} aria-haspopup="dialog">
            Evidence ({r.evidence.length})
          </Button>
          {pending && canReview && (
            <>
              <Button size="sm" variant="ghost" loading={decision.busy === 'accept'} onClick={() => decision.request(DECISIONS.accept!)}>
                Approve
              </Button>
              <Button size="sm" variant="ghost" loading={decision.busy === 'reject'} onClick={() => decision.request(DECISIONS.reject!)}>
                Dismiss
              </Button>
            </>
          )}
          {r.status === 'ACCEPTED' && can('ai:use') && (
            <Button size="sm" variant="ghost" loading={decision.busy === 'start'} onClick={() => decision.request(DECISIONS.start!)}>
              Start work
            </Button>
          )}
          {r.status === 'IN_PROGRESS' && can('ai:use') && (
            <Button size="sm" variant="ghost" loading={decision.busy === 'complete'} onClick={() => decision.request(DECISIONS.complete!)}>
              Mark completed
            </Button>
          )}
        </div>
      </div>
      {decision.dialog}
      <Drawer open={evidenceOpen} onClose={() => setEvidenceOpen(false)} title={r.title} description="The evidence this recommendation rests on">
        <div className="space-y-4 text-sm">
          {r.businessObjective && (
            <p>
              <span className="text-muted">Objective: </span>
              {r.businessObjective}
            </p>
          )}
          {r.expectedImpact && (
            <p>
              <span className="text-muted">Expected impact (estimate): </span>
              {r.expectedImpact}
            </p>
          )}
          <ul className="divide-y divide-border rounded-lg border border-border">
            {r.evidence.map((e, i) => (
              <li key={i} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className="text-muted">
                  {e.label}
                  {e.observedAt && <span className="block text-xs text-subtle">{when(e.observedAt)}</span>}
                </span>
                {e.url ? (
                  <a href={e.url} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1 break-all text-primary hover:underline">
                    {e.value}
                    <ExternalLink className="size-3 shrink-0" aria-hidden />
                  </a>
                ) : (
                  <strong className="tabular-nums">{e.value}</strong>
                )}
              </li>
            ))}
            {!r.evidence.length && <li className="px-3 py-2 text-muted">No evidence items are attached.</li>}
          </ul>
          {r.related.length > 0 && <p className="text-xs text-muted">Related: {r.related.map((x) => x.name).join(', ')}</p>}
          <p className="text-xs text-muted">Approving records your decision. It never changes campaigns, budgets or content.</p>
        </div>
      </Drawer>
    </li>
  );
}

const CATEGORY_OPTIONS = Object.entries(RECOMMENDATION_CATEGORY_LABELS) as Array<[RecommendationCategory, string]>;

/** The action center: the open recommendations that matter most, each with its next step. */
export function PriorityActions({ section, category, onCategory }: { section: CommandCenterDto['priorities']; category: string; onCategory: (c: string) => void }) {
  if (!section.available) {
    return (
      <Section id="priorities" title="Priority actions">
        <SectionNote>{section.reason}</SectionNote>
      </Section>
    );
  }
  const counts = (['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as RecommendationPriority[]).filter((p) => section.byPriority[p] > 0).map((p) => `${section.byPriority[p]} ${LABEL[p]!.toLowerCase()}`);
  return (
    <Section
      id="priorities"
      title="Priority actions"
      description={section.total ? `${section.total} open · ${counts.join(' · ')}` : 'What to do next, with the reason and the evidence.'}
      href="/intelligence/recommendations"
      linkLabel={section.total > section.items.length ? `View all ${section.total}` : 'Open workspace'}
    >
      <div className="mb-3 flex justify-end">
        <Select aria-label="Filter actions by category" className="w-auto" value={category} onChange={(e) => onCategory(e.target.value)}>
          <option value="">All categories</option>
          {CATEGORY_OPTIONS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </div>
      {!section.items.length ? (
        <SectionNote>
          <ListChecks className="mr-2 inline size-4 align-text-bottom" aria-hidden />
          {category ? 'No open actions in this category.' : 'Nothing needs doing right now. Autopilot adds an action only when your data, a source or a scan supports it.'}
        </SectionNote>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {section.items.slice(0, 6).map((r) => (
            <ActionCard key={r.id} r={r} />
          ))}
        </ul>
      )}
    </Section>
  );
}
