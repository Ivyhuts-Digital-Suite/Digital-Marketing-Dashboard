'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ArrowRight, ChevronDown, ExternalLink, Lightbulb, Search } from 'lucide-react';
import { RECOMMENDATION_CATEGORY_LABELS, RECOMMENDATION_STATUS_LABELS, type RecommendationCategory, type RecommendationPriority, type RecommendationStatus } from '@mp/shared';
import type { AiPage, RecommendationDto } from '@mp/types';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button, ButtonLink } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { LevelMeter } from '@/components/ui/level-meter';
import { Card } from '@/components/ui/primitives';
import { Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { Segmented } from '@/components/ui/tabs';
import { InfoTip } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { dateTimeShort } from '@/features/crm/presentation';
import { useAi } from './api';
import { DECISIONS, useRecommendationDecision } from './recommendation-actions';
import { AiNoAccess, AiTabs, FindingClassBadge, RecommendationStatusBadge } from './shared';

/** Which decisions are offered in each status (review permission is checked per decision). */
const NEXT_STEPS: Record<RecommendationStatus, Array<{ key: string; review?: boolean }>> = {
  DRAFT: [{ key: 'submit' }, { key: 'archive' }],
  PENDING_REVIEW: [{ key: 'accept', review: true }, { key: 'reject', review: true }, { key: 'archive' }],
  ACCEPTED: [{ key: 'start' }, { key: 'complete' }, { key: 'archive' }],
  IN_PROGRESS: [{ key: 'complete' }, { key: 'archive' }],
  COMPLETED: [{ key: 'archive' }],
  REJECTED: [{ key: 'reopen' }, { key: 'archive' }],
  EXPIRED: [{ key: 'reopen' }, { key: 'archive' }],
  ARCHIVED: [],
};

const PRIORITY_ORDER: RecommendationPriority[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const PRIORITY_STYLE: Record<RecommendationPriority, { label: string; bar: string; dot: string }> = {
  CRITICAL: { label: 'Critical', bar: 'bg-danger', dot: 'bg-danger' },
  HIGH: { label: 'High priority', bar: 'bg-warning', dot: 'bg-warning' },
  MEDIUM: { label: 'Medium priority', bar: 'bg-primary', dot: 'bg-primary' },
  LOW: { label: 'Low priority', bar: 'bg-border-strong', dot: 'bg-subtle' },
};

function Detail({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</h4>
      <div className="mt-1 text-sm text-foreground">{children}</div>
    </div>
  );
}

function Bullets({ items }: { items: string[] }) {
  return items.length ? (
    <ul className="list-disc space-y-0.5 pl-4">
      {items.map((x) => (
        <li key={x}>{x}</li>
      ))}
    </ul>
  ) : (
    <span className="text-muted">None stated.</span>
  );
}

/**
 * One recommendation, compact by default: what to do, how sure we are, what it rests on, and the next
 * step. The full analysis (why, impact, assumptions, risks, evidence, history) is one click away.
 */
function RecommendationCard({ r }: { r: RecommendationDto }) {
  const { can } = useWorkspace();
  const [open, setOpen] = useState(false);
  const decision = useRecommendationDecision(r);
  const steps = NEXT_STEPS[r.status].filter((s) => (s.review ? can('ai:recommendations_review') : can('ai:use')));
  const style = PRIORITY_STYLE[r.priority];
  const detailsId = `rec-${r.id}`;
  return (
    <li className="relative overflow-hidden rounded-xl border border-border bg-surface shadow-xs">
      <span aria-hidden className={cn('absolute inset-y-0 left-0 w-1', style.bar)} />
      <div className="space-y-3 py-4 pl-5 pr-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
              <span className="font-medium text-foreground">{RECOMMENDATION_CATEGORY_LABELS[r.category]}</span>
              <span aria-hidden>·</span>
              <span>{r.source.label ?? 'Manual'}</span>
              <span aria-hidden>·</span>
              <span>updated {dateTimeShort(r.updatedAt)}</span>
              {r.status !== 'PENDING_REVIEW' && <RecommendationStatusBadge status={r.status} />}
            </div>
            <h3 className="mt-1 text-base font-semibold leading-snug text-foreground">{r.title}</h3>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <LevelMeter level={r.confidence} label="Confidence" />
            <FindingClassBadge value={r.findingClass} />
          </div>
        </div>

        {r.proposedAction && (
          <p className="text-sm text-foreground">
            <span className="font-medium text-primary">Do this: </span>
            {r.proposedAction}
          </p>
        )}
        {r.expectedBenefit && (
          <p className="text-sm text-muted">
            <span className="font-medium text-foreground">Expected outcome (estimate): </span>
            {r.expectedBenefit}
          </p>
        )}

        {r.evidence.length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label="Evidence preview">
            {r.evidence.slice(0, 3).map((e) => (
              <li key={e.id} className="max-w-full truncate rounded-md bg-surface-muted px-2 py-1 text-xs text-muted">
                {e.label}: <span className="font-medium tabular-nums text-foreground">{e.value}</span>
              </li>
            ))}
            {r.evidence.length > 3 && <li className="px-1 py-1 text-xs text-subtle">+{r.evidence.length - 3} more</li>}
          </ul>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen((v) => !v)} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
            <ChevronDown className={cn('size-4 transition-transform', open && 'rotate-180')} aria-hidden />
            {open ? 'Hide analysis' : 'Why, evidence and risks'}
          </button>
          <div className="flex flex-wrap items-center gap-2">
            {r.nextAction && (
              <ButtonLink href={r.nextAction.href} size="sm" variant="secondary">
                {r.nextAction.label}
                <ArrowRight className="size-3.5" aria-hidden />
              </ButtonLink>
            )}
            {steps.map((s) => {
              const kind = DECISIONS[s.key]!;
              return (
                <Button key={s.key} size="sm" variant={s.key === 'accept' ? 'primary' : 'secondary'} loading={decision.busy === kind.action} onClick={() => decision.request(kind)}>
                  {kind.label}
                </Button>
              );
            })}
          </div>
        </div>

        {open && (
          <div id={detailsId} className="grid gap-4 border-t border-border pt-4 lg:grid-cols-2">
            <div className="space-y-3">
              <Detail title="Why it matters">
                <p className="whitespace-pre-wrap">{r.description || 'Not stated.'}</p>
              </Detail>
              {r.businessObjective && <Detail title="Business objective">{r.businessObjective}</Detail>}
              <Detail title="Assumptions">
                <Bullets items={r.assumptions} />
              </Detail>
              <Detail title="Risks and limits">
                <Bullets items={r.risks} />
              </Detail>
              {r.related.length > 0 && <p className="text-xs text-muted">Related: {r.related.map((x) => `${x.name} (${x.type.toLowerCase()})`).join(', ')}</p>}
            </div>
            <div className="space-y-3">
              <Detail title={`Evidence (${r.evidence.length})`}>
                <ul className="space-y-1.5">
                  {r.evidence.map((e) => (
                    <li key={e.id}>
                      <span className="text-muted">{e.label}: </span>
                      {e.url ? (
                        <a href={e.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 break-all text-primary hover:underline">
                          {e.value}
                          <ExternalLink className="size-3" aria-hidden />
                        </a>
                      ) : (
                        <strong className="tabular-nums">{e.value}</strong>
                      )}
                      {(e.source || e.observedAt) && <span className="block text-xs text-subtle">{[e.source, e.observedAt ? `observed ${dateTimeShort(e.observedAt)}` : null].filter(Boolean).join(' · ')}</span>}
                    </li>
                  ))}
                </ul>
                {r.evidenceCheckedAt && <p className="mt-1 text-xs text-subtle">Evidence last re-checked {dateTimeShort(r.evidenceCheckedAt)}.</p>}
              </Detail>
              {r.history.length > 0 && (
                <Detail title="Review history">
                  <ol className="space-y-0.5 text-xs text-muted">
                    {r.history.map((h, i) => (
                      <li key={i}>
                        {dateTimeShort(h.at)} · {h.by?.name ?? 'System'}: {RECOMMENDATION_STATUS_LABELS[h.from]} → {RECOMMENDATION_STATUS_LABELS[h.to]}
                        {h.note ? ` — “${h.note}”` : ''}
                      </li>
                    ))}
                  </ol>
                </Detail>
              )}
              <p className="text-xs text-muted">Approving records your decision. It never changes campaigns, budgets, audiences or content: do that in the linked workflow.</p>
            </div>
          </div>
        )}
      </div>
      {decision.dialog}
    </li>
  );
}

const STATUS_OPTIONS: Array<{ value: RecommendationStatus; label: string }> = [
  { value: 'PENDING_REVIEW', label: 'Pending review' },
  { value: 'DRAFT', label: 'New' },
  { value: 'ACCEPTED', label: 'Approved' },
  { value: 'IN_PROGRESS', label: 'In progress' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'ARCHIVED', label: 'Archived' },
];

export function RecommendationsPage() {
  const { can } = useWorkspace();
  const [status, setStatus] = useState<RecommendationStatus>('PENDING_REVIEW');
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const list = useAi<AiPage<RecommendationDto>>(`/ai/recommendations?limit=50&status=${status}`, 'ai:read', { keepPrevious: true });

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (list.data?.items ?? []).filter((r) => (!category || r.category === category) && (!q || `${r.title} ${r.proposedAction} ${r.description}`.toLowerCase().includes(q)));
  }, [list.data, category, query]);
  const groups = PRIORITY_ORDER.map((p) => ({ priority: p, items: items.filter((r) => r.priority === p) })).filter((g) => g.items.length);
  const filtered = Boolean(category || query.trim());

  if (!can('ai:read')) return <AiNoAccess title="Recommendations" />;
  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="Recommendations"
        description="What to do next, why, and the evidence behind it. Approving records your decision; it never changes campaigns."
        badge={
          <InfoTip label="How recommendations work">
            Autopilot and analyses propose actions only when your data, a retrieved source or a scan supports them. You decide; nothing is applied automatically.
          </InfoTip>
        }
      />
      <AiTabs />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmented label="Status" value={status} options={STATUS_OPTIONS} onChange={setStatus} />
        <div className="relative min-w-48 flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-subtle" aria-hidden />
          <Input aria-label="Search recommendations" placeholder="Search recommendations" className="pl-8" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <Select aria-label="Category" className="w-auto" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {(Object.entries(RECOMMENDATION_CATEGORY_LABELS) as Array<[RecommendationCategory, string]>).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </Select>
        {list.data && (
          <p className="text-sm text-muted" aria-live="polite">
            {items.length} {items.length === 1 ? 'recommendation' : 'recommendations'}
            {list.data.pagination.total > list.data.items.length && !filtered ? ` (showing ${list.data.items.length} of ${list.data.pagination.total})` : ''}
          </p>
        )}
      </div>

      {list.isPending ? (
        <div className="space-y-3" role="status" aria-label="Loading recommendations">
          {[0, 1, 2].map((k) => (
            <Skeleton key={k} className="h-36 rounded-xl" />
          ))}
        </div>
      ) : list.isError ? (
        <Card>
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        </Card>
      ) : !items.length ? (
        <Card>
          <EmptyState
            icon={Lightbulb}
            title={filtered ? 'No recommendations match your filters' : `Nothing ${status === 'PENDING_REVIEW' ? 'waiting for review' : `in “${RECOMMENDATION_STATUS_LABELS[status]}”`}`}
            description={filtered ? 'Try a different category or search.' : 'Recommendations appear as Autopilot and analyses find evidence-backed opportunities.'}
            action={
              filtered ? (
                <Button variant="secondary" size="sm" onClick={() => { setCategory(''); setQuery(''); }}>
                  Clear filters
                </Button>
              ) : (
                <Link href="/intelligence/activity" className="text-sm font-medium text-primary hover:underline">
                  See what Autopilot is doing
                </Link>
              )
            }
          />
        </Card>
      ) : (
        <div className="space-y-6">
          {groups.map((g) => (
            <section key={g.priority} aria-labelledby={`prio-${g.priority}`}>
              <h2 id={`prio-${g.priority}`} className="mb-2 flex items-center gap-2 text-sm font-semibold text-foreground">
                <span aria-hidden className={cn('size-2 rounded-full', PRIORITY_STYLE[g.priority].dot)} />
                {PRIORITY_STYLE[g.priority].label}
                <span className="font-normal text-muted">{g.items.length}</span>
              </h2>
              <ul className="space-y-3">
                {g.items.map((r) => (
                  <RecommendationCard key={r.id} r={r} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </PageContainer>
  );
}
