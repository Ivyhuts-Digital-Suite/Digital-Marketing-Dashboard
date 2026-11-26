'use client';

import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type ReactNode } from 'react';
import { CircleCheck, Clock, ExternalLink, PenLine, ShieldCheck, X } from 'lucide-react';
import { OPTIMIZATION_ACTION_STATUS_LABELS, VIDEO_PROJECT_STATUS_LABELS } from '@mp/shared';
import type { AiPage, ContentListItemDto, OptimizationActionDto, RecommendationDto, StrategyDto, VideoProjectListItemDto } from '@mp/types';
import { orgKey, useWorkspace } from '@/lib/session';
import { Button, ButtonLink } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/form';
import { Alert, Badge, Skeleton } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { EmptyState } from '@/components/ui/states';
import { usePersisted } from '@/lib/persisted';
import { errorMessage } from '@/features/crm/presentation';
import { PriorityBadge, ConfidenceBadge } from '@/features/ai/shared';
import { useAi, useAiMutation } from '@/features/ai/api';
import { useOverview as useContentOverview } from '@/features/content-studio/api';
import { useApi } from '@/features/intelligence/api';
import { useNow } from '@/features/intelligence/overview';
import { DECISIONS, useRecommendationDecision } from '@/features/ai/recommendation-actions';
import { KnowledgeBadge, knowledgeOf, knowledgeOfClass, plural } from './ui';

interface EvidenceRow {
  label: string;
  value: string;
  source?: string | null;
  at?: string | null;
  url?: string | null;
  kind?: string | null;
}

const DAY = 24 * 60 * 60 * 1000;

/** "Decide later": a per-browser snooze. It hides an item for a day and records nothing on the server. */
function useDeferred(now: number) {
  const { organization } = useWorkspace();
  const [raw, setRaw] = usePersisted(`mp:deferred:${organization.id}`, '{}');
  const map = useMemo<Record<string, number>>(() => {
    try {
      const parsed = JSON.parse(raw) as Record<string, number>;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }, [raw]);
  return {
    isDeferred: (id: string, now: number) => (map[id] ?? 0) > now,
    defer: (id: string) => {
      const next = Object.fromEntries(Object.entries(map).filter(([, until]) => until > now));
      next[id] = now + DAY;
      setRaw(JSON.stringify(next));
    },
    clear: () => setRaw('{}'),
    count: Object.values(map).filter((until) => until > now).length,
  };
}

/** One decision, with the same answers every time: what, why, evidence, impact, risk. */
function DecisionCard({ title, kind, badges, what, why, impact, risks, evidence, href, hrefLabel, actions, note }: {
  title: string;
  kind: string;
  badges?: ReactNode;
  what: string;
  why?: string | null;
  impact?: string | null;
  risks?: string[];
  evidence?: EvidenceRow[];
  href: string;
  hrefLabel: string;
  actions: ReactNode;
  note?: ReactNode;
}) {
  const hasEvidence = Boolean(evidence?.length);
  return (
    <li className="rounded-xl border border-border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <span className="font-medium uppercase tracking-wide">{kind}</span>
            {badges}
          </p>
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        </div>
        <Link href={href} className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary hover:underline">
          {hrefLabel}
          <ExternalLink className="size-3" aria-hidden />
        </Link>
      </div>
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm md:grid-cols-2">
        <div className="md:col-span-2">
          <dt className="text-xs font-medium text-muted">Needs your decision</dt>
          <dd className="text-foreground">{what}</dd>
        </div>
        {why && (
          <div>
            <dt className="text-xs font-medium text-muted">Why it matters</dt>
            <dd>{why}</dd>
          </div>
        )}
        {impact && (
          <div>
            <dt className="text-xs font-medium text-muted">Expected impact</dt>
            <dd>{impact}</dd>
          </div>
        )}
        {risks && risks.length > 0 && (
          <div className="md:col-span-2">
            <dt className="text-xs font-medium text-muted">Risks</dt>
            <dd>
              <ul className="list-disc pl-4">
                {risks.slice(0, 3).map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </dd>
          </div>
        )}
      </dl>
      {hasEvidence && (
        <details className="mt-3 rounded-lg border border-border">
          <summary className="cursor-pointer select-none px-3 py-2 text-xs font-medium text-muted hover:text-foreground">Supporting evidence ({evidence!.length})</summary>
          <ul className="divide-y divide-border border-t border-border">
            {evidence!.slice(0, 6).map((e, i) => (
              <li key={`${e.label}-${i}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                <span className="min-w-0">
                  <span className="block text-foreground">
                    {e.url ? (
                      <a href={e.url} target="_blank" rel="noopener noreferrer nofollow" className="text-primary hover:underline">{e.label}</a>
                    ) : (
                      e.label
                    )}
                  </span>
                  <span className="text-muted">{[e.source, e.at ? `observed ${e.at.slice(0, 10)}` : null].filter(Boolean).join(' · ') || 'Source not recorded'}</span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="font-medium tabular-nums">{e.value}</span>
                  <KnowledgeBadge kind={knowledgeOf(e.kind)} />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {note && <div className="mt-3">{note}</div>}
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">{actions}</div>
    </li>
  );
}

function Group({ id, title, count, hint, children }: { id: string; title: string; count: number; hint: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`} className="scroll-mt-32">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={`${id}-title`} className="text-base font-semibold tracking-tight">{title}</h2>
        <Badge tone={count > 0 ? 'warning' : 'success'}>{count > 0 ? `${count} waiting` : 'Clear'}</Badge>
        <span className="text-xs text-muted">{hint}</span>
      </div>
      {children}
    </section>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-border px-4 py-4 text-sm text-muted">{children}</p>;
}

function useRefreshAll() {
  const queryClient = useQueryClient();
  const { organization } = useWorkspace();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'intelligence') }),
      queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'ai') }),
      queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'content-studio') }),
    ]);
}

// ── Recommendations (inline decisions; they only record the outcome) ─────────

function RecommendationDecision({ r, onDefer }: { r: RecommendationDto; onDefer: () => void }) {
  const { can } = useWorkspace();
  const decision = useRecommendationDecision(r);
  const allowed = can('ai:recommendations_review');
  return (
    <DecisionCard
      title={r.title}
      kind="Campaign recommendation"
      badges={
        <>
          <PriorityBadge priority={r.priority} />
          <ConfidenceBadge level={r.confidence} />
          <KnowledgeBadge kind={knowledgeOfClass(r.findingClass)} />
        </>
      }
      what={r.proposedAction}
      why={r.businessObjective || r.description}
      impact={r.expectedBenefit}
      risks={r.risks}
      evidence={r.evidence.map((e) => ({ label: e.label, value: e.value, source: e.source, at: e.observedAt, url: e.url, kind: e.evidenceType }))}
      href="/intelligence/recommendations"
      hrefLabel="Open in Recommendations"
      note={<p className="text-xs text-muted">Approving records your decision and lets the team start. It does not change any campaign, budget or content by itself.</p>}
      actions={
        <>
          <Button size="sm" disabled={!allowed} loading={decision.busy === 'accept'} onClick={() => decision.request(DECISIONS.accept!)}>
            <CircleCheck className="size-4" aria-hidden />
            Approve
          </Button>
          <Button size="sm" variant="secondary" disabled={!allowed} loading={decision.busy === 'reject'} onClick={() => decision.request(DECISIONS.reject!)}>
            <X className="size-4" aria-hidden />
            Reject
          </Button>
          <ButtonLink size="sm" variant="ghost" href="/intelligence/recommendations">
            <PenLine className="size-4" aria-hidden />
            Request changes
          </ButtonLink>
          <Button size="sm" variant="ghost" onClick={onDefer}>
            <Clock className="size-4" aria-hidden />
            Decide later
          </Button>
          {!allowed && <span className="text-xs text-muted">Your role cannot review recommendations.</span>}
          {decision.dialog}
        </>
      }
    />
  );
}

// ── Strategies (accept/reject record the decision; nothing is executed) ──────

function StrategyDecision({ s, onDefer }: { s: StrategyDto; onDefer: () => void }) {
  const { can } = useWorkspace();
  const toast = useToast();
  const refresh = useRefreshAll();
  const [pending, setPending] = useState<'accept' | 'reject' | null>(null);
  const [note, setNote] = useState('');
  const decide = useAiMutation((b: { action: string; note?: string }) => ({
    path: `/ai/strategies/${s.id}/decision`,
    method: 'POST',
    body: { action: b.action, version: s.version, ...(b.note?.trim() && { note: b.note.trim() }) },
  }));
  const allowed = can('ai:recommendations_review');
  const c = s.content;
  const run = () => {
    if (!pending) return;
    const action = pending;
    decide.mutate(
      { action, note },
      {
        onSuccess: () => {
          void refresh();
          toast.show(action === 'accept' ? `Strategy approved: ${s.title}` : `Strategy rejected: ${s.title}`);
          setPending(null);
          setNote('');
        },
        onError: (e) => toast.show(errorMessage(e), 'danger'),
      },
    );
  };
  return (
    <DecisionCard
      title={s.title}
      kind="Marketing strategy"
      badges={s.outdated ? <Badge tone="warning">May be out of date</Badge> : undefined}
      what={`Approve this strategy as the foundation for planning: “${c.businessObjective}”`}
      why={c.executiveSummary}
      impact={c.expectedOutcomes[0] ? `${c.expectedOutcomes[0].outcome} (${c.expectedOutcomes[0].label.toLowerCase()})` : null}
      risks={c.risks}
      evidence={c.evidence.map((e) => ({ label: e.label, value: e.value, source: e.source, at: e.observedAt, url: e.url, kind: e.evidenceType }))}
      href={`/intelligence/strategy/${s.id}`}
      hrefLabel="Open full strategy"
      note={s.outdated ? <Alert tone="warning">{s.outdated.reasons[0]?.summary ?? 'Intelligence it relied on has changed.'}</Alert> : undefined}
      actions={
        <>
          <Button size="sm" disabled={!allowed} onClick={() => { decide.reset(); setPending('accept'); }}>
            <CircleCheck className="size-4" aria-hidden />
            Approve
          </Button>
          <Button size="sm" variant="secondary" disabled={!allowed} onClick={() => { decide.reset(); setPending('reject'); }}>
            <X className="size-4" aria-hidden />
            Reject
          </Button>
          <ButtonLink size="sm" variant="ghost" href={`/intelligence/strategy/${s.id}`}>
            <PenLine className="size-4" aria-hidden />
            Request changes
          </ButtonLink>
          <Button size="sm" variant="ghost" onClick={onDefer}>
            <Clock className="size-4" aria-hidden />
            Decide later
          </Button>
          {!allowed && <span className="text-xs text-muted">Your role cannot review strategies.</span>}
          <Dialog
            open={Boolean(pending)}
            onClose={() => !decide.isPending && setPending(null)}
            title={pending === 'accept' ? 'Approve this strategy?' : 'Reject this strategy?'}
            description={pending === 'accept' ? 'Approving records your decision. It becomes the foundation for planning and does not change any campaign, budget or content.' : 'It moves to Rejected. You can reopen it later from the Strategy page.'}
          >
            <div className="space-y-3">
              <p className="truncate text-sm font-medium">{s.title}</p>
              <Input aria-label="Note (optional)" placeholder="Note (optional)" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
              {decide.isError && <Alert tone="danger">{errorMessage(decide.error)}</Alert>}
              <div className="flex justify-end gap-2">
                <Button variant="secondary" onClick={() => setPending(null)} disabled={decide.isPending}>Cancel</Button>
                <Button loading={decide.isPending} onClick={run}>{pending === 'accept' ? 'Approve strategy' : 'Reject strategy'}</Button>
              </div>
            </div>
          </Dialog>
        </>
      }
    />
  );
}

// ── Items whose decision carries consequences keep their own safeguarded screen ──

function ContentDecision({ c, onDefer }: { c: ContentListItemDto; onDefer: () => void }) {
  return (
    <DecisionCard
      title={c.title}
      kind="Content"
      badges={<Badge>{c.platform.replace(/_/g, ' ').toLowerCase()}</Badge>}
      what={`Review the draft${c.objective ? ` written to “${c.objective}”` : ''} and approve it, or ask for changes.`}
      why="Approved content can be scheduled. Brand rules and evidence checks are shown on the review screen."
      href={`/content-studio/${c.id}`}
      hrefLabel="Open draft"
      actions={
        <>
          <ButtonLink size="sm" href={`/content-studio/${c.id}`}>
            <ShieldCheck className="size-4" aria-hidden />
            Review &amp; decide
          </ButtonLink>
          <Button size="sm" variant="ghost" onClick={onDefer}>
            <Clock className="size-4" aria-hidden />
            Decide later
          </Button>
        </>
      }
    />
  );
}

function VideoDecision({ v, onDefer }: { v: VideoProjectListItemDto; onDefer: () => void }) {
  return (
    <DecisionCard
      title={v.title}
      kind="Video"
      badges={<Badge tone={v.blockers > 0 ? 'danger' : 'neutral'}>{VIDEO_PROJECT_STATUS_LABELS[v.status]}</Badge>}
      what="Watch the render and check it against the SOP before approving."
      why={v.sopName ? `Quality checks run against ${v.sopName}.` : 'No SOP is attached to this video.'}
      risks={v.blockers > 0 ? [`${plural(v.blockers, 'SOP blocker')} must be resolved before approval.`] : undefined}
      href={`/content-studio/video/${v.id}`}
      hrefLabel="Open video"
      actions={
        <>
          <ButtonLink size="sm" href={`/content-studio/video/${v.id}`}>
            <ShieldCheck className="size-4" aria-hidden />
            Review &amp; decide
          </ButtonLink>
          <Button size="sm" variant="ghost" onClick={onDefer}>
            <Clock className="size-4" aria-hidden />
            Decide later
          </Button>
        </>
      }
    />
  );
}

function OptimizationDecision({ a, onDefer }: { a: OptimizationActionDto; onDefer: () => void }) {
  return (
    <DecisionCard
      title={`${a.campaign.name}: ${a.summary}`}
      kind="Budget & optimization"
      badges={<Badge tone="warning">{OPTIMIZATION_ACTION_STATUS_LABELS[a.status]}</Badge>}
      what={a.summary}
      why={a.reason}
      impact={a.changePercent !== null ? `${a.changePercent > 0 ? '+' : ''}${a.changePercent}% change to the live campaign` : null}
      risks={['Approving sends this change to the ad platform. The platform re-checks permissions, limits and live values first; if anything differs, nothing is changed.']}
      href={`/intelligence/optimization/actions/${a.id}`}
      hrefLabel="Open action"
      note={a.approveBlockedReason ? <Alert tone="warning">{a.approveBlockedReason}</Alert> : <p className="text-xs text-muted">This change affects a live campaign, so approval happens on the action screen, with its acknowledgement step.</p>}
      actions={
        <>
          <ButtonLink size="sm" href={`/intelligence/optimization/actions/${a.id}`}>
            <ShieldCheck className="size-4" aria-hidden />
            Review &amp; decide
          </ButtonLink>
          <Button size="sm" variant="ghost" onClick={onDefer}>
            <Clock className="size-4" aria-hidden />
            Decide later
          </Button>
        </>
      }
    />
  );
}

/**
 * The single review centre. Strategy and recommendation decisions are made here (they only record
 * an outcome). Content, video and budget decisions open their own screens, where the existing
 * checks and confirmations apply: approval never silently executes anything.
 */
export function ApprovalsCenter({ compact = false }: { compact?: boolean }) {
  const { can, organization } = useWorkspace();
  const now = useNow();
  const deferred = useDeferred(now);
  const aiRead = can('ai:read');
  const strategies = useAi<AiPage<StrategyDto>>('/ai/strategies?limit=50&status=PENDING_REVIEW', 'ai:read', { refetchInterval: 60_000 });
  const recs = useAi<AiPage<RecommendationDto>>('/ai/recommendations?limit=50&status=PENDING_REVIEW', 'ai:read', { refetchInterval: 60_000 });
  const content = useContentOverview();
  const videos = useApi<{ items: VideoProjectListItemDto[] }>('/video/projects', { permission: 'content:read' });
  const actions = useAi<AiPage<OptimizationActionDto>>('/optimization/actions?limit=50&status=PENDING_APPROVAL', 'optimization:read', { refetchInterval: 30_000 });

  const visible = <T extends { id: string }>(items: T[] | undefined) => (items ?? []).filter((i) => !deferred.isDeferred(i.id, now));
  const s = visible(strategies.data?.items);
  const r = visible(recs.data?.items);
  const c = visible(content.data?.pendingReview);
  const v = visible(videos.data?.items.filter((x) => x.status === 'IN_REVIEW'));
  const o = visible(actions.data?.items);
  const total = s.length + r.length + c.length + v.length + o.length;
  const queries = [strategies, recs, content, videos, actions];
  const loading = queries.some((q) => q.isPending && q.fetchStatus !== 'idle');
  const failed = queries.find((q) => q.isError);

  const groups: Array<{ id: string; title: string; hint: string; count: number; body: ReactNode; allowed: boolean; denied: string }> = [
    { id: 'strategy', title: 'Marketing strategy', hint: 'Foundations for planning', count: s.length, allowed: aiRead, denied: 'Your role does not include AI Intelligence.', body: s.map((x) => <StrategyDecision key={x.id} s={x} onDefer={() => deferred.defer(x.id)} />) },
    { id: 'recommendations', title: 'Campaign recommendations', hint: 'Proposals from analysis', count: r.length, allowed: aiRead, denied: 'Your role does not include AI Intelligence.', body: r.map((x) => <RecommendationDecision key={x.id} r={x} onDefer={() => deferred.defer(x.id)} />) },
    { id: 'content', title: 'Content', hint: 'Drafts waiting for review', count: c.length, allowed: can('content:read'), denied: 'Your role does not include Content Studio.', body: c.map((x) => <ContentDecision key={x.id} c={x} onDefer={() => deferred.defer(x.id)} />) },
    { id: 'videos', title: 'Videos', hint: 'Rendered and ready for QA', count: v.length, allowed: can('content:read'), denied: 'Your role does not include Content Studio.', body: v.map((x) => <VideoDecision key={x.id} v={x} onDefer={() => deferred.defer(x.id)} />) },
    { id: 'budget', title: 'Budget & optimization', hint: 'Changes to live campaigns', count: o.length, allowed: can('optimization:read'), denied: 'Your role does not include Optimization.', body: o.map((x) => <OptimizationDecision key={x.id} a={x} onDefer={() => deferred.defer(x.id)} />) },
  ];

  return (
    <div className="space-y-6" data-testid="approvals-center">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-3 text-sm">
        <p>
          {loading ? (
            'Checking for pending decisions…'
          ) : total === 0 ? (
            `Nothing is waiting for a decision in ${organization.name}.`
          ) : (
            <>
              <strong className="tabular-nums">{total}</strong> {total === 1 ? 'decision is' : 'decisions are'} waiting.
            </>
          )}
          <span className="ml-2 text-muted">Nothing here runs without your approval.</span>
        </p>
        {deferred.count > 0 && (
          <Button size="sm" variant="ghost" onClick={deferred.clear}>
            Show {deferred.count} deferred
          </Button>
        )}
      </div>
      {failed && <Alert tone="danger">Some decisions could not be loaded: {errorMessage(failed.error)}</Alert>}
      {loading && (
        <div className="space-y-3">
          {[0, 1].map((k) => (
            <Skeleton key={k} className="h-32 rounded-xl" />
          ))}
        </div>
      )}
      {!loading && total === 0 && !failed && (
        <div className="rounded-xl border border-border bg-surface">
          <EmptyState icon={CircleCheck} title="You're all caught up" description="New strategies, recommendations, drafts, videos and budget proposals appear here as the AI prepares them." />
        </div>
      )}
      {!loading &&
        groups
          .filter((g) => !compact || g.count > 0)
          .map((g) => (
            <Group key={g.id} id={g.id} title={g.title} count={g.count} hint={g.hint}>
              {!g.allowed ? <Quiet>{g.denied}</Quiet> : g.count === 0 ? <Quiet>Nothing waiting.</Quiet> : <ul className="space-y-3">{g.body}</ul>}
            </Group>
          ))}
    </div>
  );
}
