'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { ArrowRight, CircleAlert, LoaderCircle, RefreshCw, Sparkles } from 'lucide-react';
import { ASSESSMENT_DECISION_LABELS, EVIDENCE_PREFIX_SOURCES } from '@mp/shared';
import type { AssessmentDto, GenerationStateDto, StrategiseOverviewDto, StrategyCardDto, StrategyGroup, StrategyReadinessDto } from '@mp/types';
import { Button, ButtonLink } from '@/components/ui/button';
import { LevelMeter } from '@/components/ui/level-meter';
import { Alert, Badge, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { errorMessage } from '@/features/crm/presentation';
import { Muted, Panel } from '@/features/workflow/ui';
import { useEnsureStrategy, useReassess, useStrategise } from './hooks';

const PRIORITY_TONE = { HIGH: 'danger', MEDIUM: 'primary', LOW: 'neutral' } as const;
const GROUPS: Array<{ key: StrategyGroup; title: string; hint: string; collapsed?: boolean }> = [
  { key: 'AWAITING_REVIEW', title: 'Awaiting review', hint: 'Generated from your evidence. Nothing runs until a reviewer approves it.' },
  { key: 'REVISION_PROPOSED', title: 'Revision proposed', hint: 'New evidence suggests changes to an approved strategy. The approved version stays in force until you decide.' },
  { key: 'ACTIVE', title: 'Approved and active', hint: 'Guides planning, content and campaign decisions. Approval never launches or changes anything by itself.' },
  { key: 'DECLINED', title: 'Declined', hint: 'Rejected with feedback; the next proposal takes that feedback into account.', collapsed: true },
  { key: 'SUPERSEDED', title: 'Superseded', hint: 'Replaced by a newer approved revision. Their approval records are kept.', collapsed: true },
];

const day = (iso: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso));
function ago(iso: string, now = Date.now()) {
  const mins = Math.floor((now - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.floor(mins / 60);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} days ago`;
}

/** Where strategy generation stands, in words a business owner can act on. */
function StatusBand({ o, canManage }: { o: StrategiseOverviewDto; canManage: boolean }) {
  const reassess = useReassess();
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const g = o.generation;
  const tone = { GENERATING: 'primary', WAITING: 'primary', IDLE: 'success', FAILED: 'danger', UNAVAILABLE: 'warning', INSUFFICIENT: 'warning' } as const;
  const label: Record<GenerationStateDto['state'], string> = { GENERATING: 'Generating', WAITING: 'Preparing', IDLE: 'Up to date', FAILED: 'Failed', UNAVAILABLE: 'AI unavailable', INSUFFICIENT: 'Needs evidence' };
  const a = g.lastAssessment;

  async function run() {
    setError(null);
    setNote(null);
    try {
      const r = await reassess.mutateAsync(undefined);
      setNote(r.taskId ? 'Reassessment started. Any proposal will appear below for review.' : r.reason);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="pg-hero pg-rise space-y-3 rounded-3xl border border-border p-5 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={tone[g.state]}>{label[g.state]}</Badge>
            <h2 className="text-base font-semibold">{g.headline}</h2>
          </div>
          <p className="text-sm text-muted" aria-live="polite">{g.detail}</p>
          <p className="text-xs text-subtle">
            {a ? `Last assessment ${ago(a.updatedAt)}: ${ASSESSMENT_DECISION_LABELS[a.decision].toLowerCase()}${a.checks > 1 ? ` (checked ${a.checks} times)` : ''}.` : 'No assessment has run yet.'}
            {g.nextEligibleAt ? ` Automatic reassessment resumes ${day(g.nextEligibleAt)}.` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManage && (
            <Button size="sm" variant="secondary" loading={reassess.isPending} disabled={!g.canReassess} title={g.reassessBlockedReason ?? undefined} onClick={() => void run()}>
              <RefreshCw className="size-4" aria-hidden />Reassess strategy
            </Button>
          )}
          {canManage && <ButtonLink href="/intelligence/strategy?new=1" size="sm" variant="ghost">Generate additional direction</ButtonLink>}
          <ButtonLink href="/intelligence/strategy" size="sm" variant="ghost">Strategy tool</ButtonLink>
        </div>
      </div>
      {g.state === 'GENERATING' && g.progress && (
        <div role="status" aria-live="polite">
          <p className="flex items-center gap-2 text-sm"><LoaderCircle className="size-4 animate-spin text-primary" aria-hidden />{g.progress.message ?? g.progress.stage}</p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-muted" aria-hidden>
            <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${Math.max(5, g.progress.percent)}%` }} />
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-1.5 text-xs">
        <Badge tone={o.counts.awaitingReview ? 'warning' : 'neutral'}>{o.counts.awaitingReview} awaiting review</Badge>
        {o.counts.revisionProposed > 0 && <Badge tone="warning">{o.counts.revisionProposed} revision proposed</Badge>}
        <Badge tone={o.counts.active ? 'success' : 'neutral'}>{o.counts.active} active</Badge>
      </div>
      {o.freshness.stale && (
        <Alert tone="info" title="Newer evidence exists">
          <ul className="list-disc space-y-0.5 pl-4">
            {o.freshness.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <span className="mt-1 block text-xs">The approved strategy is unchanged. A revision is proposed for your review when the change is meaningful.</span>
        </Alert>
      )}
      {note && <Alert tone="info">{note}</Alert>}
      {error && <Alert tone="danger">{error}</Alert>}
    </div>
  );
}

/** What is missing, why it matters and the step that unlocks it. Shown instead of generic output. */
function Readiness({ r }: { r: StrategyReadinessDto }) {
  if (r.level === 'FULL') return null;
  const blocked = !r.eligible;
  return (
    <Panel title={blocked ? 'What the strategy is waiting for' : 'Strategy will be limited'} description={blocked ? 'A strategy is written only from real evidence. Add any of the following and it is generated automatically.' : 'There is enough to begin. More evidence makes it stronger.'}>
      <ul className="divide-y divide-border">
        {r.missing.map((m) => (
          <li key={m.id} className="flex flex-wrap items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-sm font-medium"><CircleAlert className="size-4 text-warning" aria-hidden />{m.what}</span>
              <span className="block pl-5.5 text-xs text-muted">{m.why}</span>
            </span>
            <Link href={m.action.href} className="shrink-0 text-xs font-medium text-primary hover:underline">{m.action.label}</Link>
          </li>
        ))}
      </ul>
      {!blocked && r.limitations.length > 0 && (
        <details className="mt-3 text-xs text-muted">
          <summary className="cursor-pointer text-subtle hover:text-foreground">What the strategy will state it could not use</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {r.limitations.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </details>
      )}
    </Panel>
  );
}

const STATUS_BADGE: Record<StrategyGroup, { label: string; tone: 'warning' | 'success' | 'neutral' | 'danger' }> = {
  AWAITING_REVIEW: { label: 'Awaiting review', tone: 'warning' },
  REVISION_PROPOSED: { label: 'Revision proposed', tone: 'warning' },
  ACTIVE: { label: 'Approved', tone: 'success' },
  SUPERSEDED: { label: 'Superseded', tone: 'neutral' },
  DECLINED: { label: 'Declined', tone: 'danger' },
};

function StrategyCard({ s }: { s: StrategyCardDto }) {
  const badge = STATUS_BADGE[s.group];
  const needsDecision = s.group === 'AWAITING_REVIEW' || s.group === 'REVISION_PROPOSED';
  const kinds = Object.entries(s.evidenceByKind);
  return (
    <li className="pg-lift space-y-2 rounded-2xl border border-border bg-surface p-4 shadow-card">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={badge.tone}>{badge.label}</Badge>
        <Badge tone={PRIORITY_TONE[s.priority]}>{s.priority.toLowerCase()} priority</Badge>
        {s.origin === 'AUTO' && <Badge>Generated automatically</Badge>}
        {s.revision > 1 && <Badge>Revision {s.revision}</Badge>}
        {s.outdated && <Badge tone="warning">May be out of date</Badge>}
        {s.provider === 'test' && <Badge tone="warning">Test output</Badge>}
      </div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-semibold">{s.title}</h4>
          {s.objective && <p className="text-sm text-muted"><span className="font-medium text-foreground">Objective:</span> {s.objective}</p>}
        </div>
        <ButtonLink href={`/intelligence/strategy/${s.id}`} size="sm" variant={needsDecision ? 'primary' : 'secondary'}>
          {needsDecision ? 'Review' : 'View strategy'}<ArrowRight className="size-4" aria-hidden />
        </ButtonLink>
      </div>
      {s.summary && <p className="line-clamp-2 text-sm text-muted">{s.summary}</p>}
      {s.initiatives.length > 0 && (
        <p className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-subtle">{s.initiativeCount} initiative{s.initiativeCount === 1 ? '' : 's'}:</span>
          {s.initiatives.map((i) => (
            <Badge key={i.title} tone={PRIORITY_TONE[i.priority]}>{i.title}</Badge>
          ))}
          {s.initiativeCount > s.initiatives.length && <span className="text-subtle">+{s.initiativeCount - s.initiatives.length} more</span>}
        </p>
      )}
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-subtle">
        <span>{s.evidenceCount === 0 ? 'No cited evidence' : `${s.evidenceCount} piece${s.evidenceCount === 1 ? '' : 's'} of evidence`}</span>
        {kinds.length > 0 && (
          <span className="flex flex-wrap gap-x-2">
            {kinds.map(([k, n]) => {
              const src = EVIDENCE_PREFIX_SOURCES[k];
              return src ? (
                <Link key={k} href={src.href} className="hover:text-foreground hover:underline" title={src.label}>{src.label.replace(/^(Discover|Analyse): /, '')} {n}</Link>
              ) : null;
            })}
          </span>
        )}
        {s.confidence && <LevelMeter level={s.confidence} label="Confidence" />}
        {s.limitationCount > 0 && <span>{s.limitationCount} stated limitation{s.limitationCount === 1 ? '' : 's'}</span>}
        {s.recommendationCount > 0 && <span>{s.recommendationCount} linked recommendation{s.recommendationCount === 1 ? '' : 's'}</span>}
        <span>Updated {ago(s.updatedAt)}</span>
      </p>
    </li>
  );
}

function Group({ title, hint, items, collapsed }: { title: string; hint: string; items: StrategyCardDto[]; collapsed?: boolean }) {
  if (!items.length) return null;
  const body = (
    <ul className="grid gap-3 xl:grid-cols-2">
      {items.map((s) => (
        <StrategyCard key={s.id} s={s} />
      ))}
    </ul>
  );
  return collapsed ? (
    <details className="group space-y-3">
      <summary className="cursor-pointer list-none text-sm font-semibold">
        {title} <span className="font-normal text-muted">({items.length})</span> <span className="text-xs font-normal text-subtle group-open:hidden">Show</span>
      </summary>
      <p className="mb-3 text-xs text-muted">{hint}</p>
      {body}
    </details>
  ) : (
    <section className="space-y-2" aria-label={title}>
      <div>
        <h3 className="text-sm font-semibold">{title} <span className="font-normal text-muted">({items.length})</span></h3>
        <p className="text-xs text-muted">{hint}</p>
      </div>
      {body}
    </section>
  );
}

function History({ rows }: { rows: AssessmentDto[] }) {
  if (!rows.length) return null;
  return (
    <details className="rounded-xl border border-border bg-surface">
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium">Strategic history <span className="font-normal text-muted">· what the system assessed and decided</span></summary>
      <ul className="divide-y divide-border border-t border-border">
        {rows.map((a) => (
          <li key={a.id} className="flex flex-wrap items-start justify-between gap-2 px-4 py-2.5 text-sm">
            <span className="min-w-0 flex-1">
              <span className="font-medium">{ASSESSMENT_DECISION_LABELS[a.decision]}</span>
              <span className="block text-xs text-muted">{a.reason}{a.checks > 1 ? ` Checked ${a.checks} times.` : ''}</span>
            </span>
            <span className="flex items-center gap-3 text-xs text-subtle">
              {a.strategyId && <Link href={`/intelligence/strategy/${a.strategyId}`} className="text-primary hover:underline">Open strategy</Link>}
              <span>{ago(a.createdAt)} · {a.trigger.toLowerCase()}</span>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Priorities({ o }: { o: StrategiseOverviewDto }) {
  if (!o.priorities.length) return null;
  return (
    <Panel title="Strategic priorities" description="The highest-priority initiatives of your approved strategies">
      <ul className="divide-y divide-border">
        {o.priorities.map((p) => (
          <li key={`${p.strategyId}-${p.title}`} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm first:pt-0 last:pb-0">
            <span className="min-w-0"><span className="font-medium">{p.title}</span> <span className="text-xs text-muted">· {p.strategyTitle}</span></span>
            <Badge tone={PRIORITY_TONE[p.priority]}>{p.priority.toLowerCase()}</Badge>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Recommendations({ o }: { o: StrategiseOverviewDto }) {
  const r = o.recommendations;
  if (!r.pendingReview && !r.approved) return null;
  return (
    <Panel title="Recommendations" description="Individual proposed actions. A strategy groups related ones under its initiatives." action={<Link href="/intelligence/recommendations" className="text-xs font-medium text-primary hover:underline">All recommendations</Link>}>
      <p className="text-sm text-muted">
        {r.pendingReview > 0 && <><span className="font-medium text-foreground">{r.pendingReview}</span> awaiting review. </>}
        <span className="font-medium text-foreground">{r.approved}</span> approved{r.approved > 0 ? `: ${r.linkedToStrategy} grouped under a strategy initiative, ${r.notLinked} not yet grouped` : ''}.
      </p>
    </Panel>
  );
}

function Empty({ o }: { o: StrategiseOverviewDto }) {
  const g = o.generation;
  const icon = g.state === 'GENERATING' || g.state === 'WAITING';
  return (
    <div className="flex items-start gap-3 rounded-xl border border-dashed border-border px-4 py-5 text-sm text-muted">
      {icon ? <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-primary" aria-hidden /> : <Sparkles className="mt-0.5 size-4 shrink-0 text-subtle" aria-hidden />}
      <span>
        {g.state === 'GENERATING' ? 'The first strategy is being written. It will appear here for review.' : g.state === 'WAITING' ? 'There is enough evidence. The first strategy is generated automatically and appears here for review. There is nothing to create by hand.' : g.state === 'INSUFFICIENT' ? 'No strategy yet, because there is not enough evidence to write an honest one. See what it is waiting for above.' : g.state === 'UNAVAILABLE' ? 'No strategy yet. Strategies are written as soon as an AI provider is available.' : g.state === 'FAILED' ? 'The strategy could not be written. It is retried automatically, or use “Reassess strategy”.' : 'No strategies yet.'}
      </span>
    </div>
  );
}

/**
 * The Strategise stage. Strategies are generated and kept current automatically from Discover,
 * Analyse, competitors and business context; people review, refine and approve. Manual
 * generation lives in the Strategy tool, not here.
 */
export function StrategiseWorkspace(): ReactNode {
  const { data: o, isError, error, refetch } = useStrategise();
  useEnsureStrategy(Boolean(o?.canManage));
  if (isError && !o) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!o) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading strategies">
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-48 rounded-xl" />
      </div>
    );
  }
  const visible = o.strategies.length > 0;
  return (
    <div className="space-y-6">
      <StatusBand o={o} canManage={o.canManage} />
      <Readiness r={o.readiness} />
      {visible ? GROUPS.map((g) => <Group key={g.key} title={g.title} hint={g.hint} collapsed={g.collapsed} items={o.strategies.filter((s) => s.group === g.key)} />) : <Empty o={o} />}
      <div className="grid gap-4 lg:grid-cols-2">
        <Priorities o={o} />
        <Recommendations o={o} />
      </div>
      <History rows={o.history} />
      <Muted>Approving a strategy sets direction for planning, content and campaign decisions. It never launches an ad, changes a budget, publishes content or sends anything; those still need their own approvals.</Muted>
    </div>
  );
}
