'use client';

import Link from 'next/link';
import { ArrowRight, CircleAlert, Lightbulb, Sparkles, TriangleAlert } from 'lucide-react';
import type { CommandCenterDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { ButtonLink } from '@/components/ui/button';
import { Badge, Skeleton } from '@/components/ui/primitives';
import { ProgressRing } from '@/components/ui/progress-ring';
import { ErrorState } from '@/components/ui/states';
import { useIntegrationCatalog, useMembers } from '@/features/workspace/queries';
import { WhyButton } from '@/features/intelligence/why';
import { ago, useNow } from '@/features/intelligence/overview';
import { STAGE_BY_ID, STAGE_IDS, type StageId } from '@/lib/workflow';
import { WorkflowLoop } from './loop';
import { PulseChart } from './pulse';
import { Figure, KnowledgeBadge, Muted, Panel, ToolLinkCard, knowledgeOfClass, plural } from './ui';
import { useWorkflow } from './use-workflow';

type Health = { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral'; why: string };

/** One honest word for marketing health, with the reason. Never a made-up score. */
function healthOf(d: CommandCenterDto, pending: number): Health {
  const critical = d.attention.filter((a) => a.severity === 'critical').length;
  const warnings = d.attention.filter((a) => a.severity === 'warning').length;
  if (critical > 0) return { label: 'Needs action', tone: 'danger', why: `${plural(critical, 'critical issue')} found` };
  if (!d.campaigns.available || !d.campaigns.intelligence.available) return { label: 'Not enough data', tone: 'neutral', why: d.campaigns.available ? (d.campaigns.intelligence.reason ?? 'No campaign data to analyse yet') : d.campaigns.reason };
  if (warnings > 0 || pending > 0) return { label: 'Needs attention', tone: 'warning', why: [warnings ? plural(warnings, 'warning') : null, pending ? plural(pending, 'decision') + ' waiting' : null].filter(Boolean).join(', ') };
  return { label: 'Healthy', tone: 'success', why: 'No issues found and nothing waiting for you' };
}

const HEALTH_TONE = { success: 'success', warning: 'warning', danger: 'danger', neutral: 'muted' } as const;

/**
 * The top of the home screen in one glance: how far the lifecycle has come, how marketing is doing,
 * what is waiting, and the single most useful next step with a direct action.
 */
function Hero({ d, derived, health, loading }: { d: CommandCenterDto | undefined; derived: ReturnType<typeof useWorkflow>['derived']; health: Health | null; loading: boolean }) {
  if (loading || !derived || !health || !d) return <Skeleton className="h-44 rounded-3xl" />;
  const next = derived.next;
  const stage = STAGE_BY_ID[next.stage];
  const pct = derived.progress.total ? (derived.progress.done / derived.progress.total) * 100 : 0;
  const attention = STAGE_IDS.filter((id) => derived.stages[id].state === 'attention');
  return (
    <section aria-labelledby="hero-title" className="pg-hero pg-rise grid gap-5 rounded-3xl border border-border p-5 shadow-card sm:p-6 lg:grid-cols-[auto_1fr_auto] lg:items-center">
      <div className="flex items-center gap-4">
        <ProgressRing value={pct} size={88} thickness={9} tone={HEALTH_TONE[health.tone]} label="Workflow stages in use or in good shape">
          <span className="text-lg leading-none">
            {derived.progress.done}
            <span className="text-xs font-normal text-muted">/{derived.progress.total}</span>
          </span>
        </ProgressRing>
        <div>
          <p className="text-xs font-medium text-muted">Marketing health</p>
          <p className="flex items-center gap-2">
            <Badge tone={health.tone} className="text-sm">{health.label}</Badge>
          </p>
          <p className="mt-1 max-w-52 text-xs text-muted">{health.why}</p>
        </div>
      </div>
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted">
          <Sparkles className="size-3.5 text-accent" aria-hidden />
          <span id="hero-title">Next best step</span>
          <Badge>{stage.title}</Badge>
        </p>
        <h2 className="mt-1.5 text-lg font-semibold leading-snug tracking-tight text-foreground sm:text-xl">{next.title}</h2>
        <p className="mt-1 line-clamp-2 max-w-2xl text-sm text-muted">{next.why}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <ButtonLink href={next.href}>
            {next.label}
            <ArrowRight className="size-4" aria-hidden />
          </ButtonLink>
          {derived.pending.total > 0 && (
            <Link href="/approvals" className="inline-flex items-center gap-1.5 rounded-lg bg-warning-soft px-2.5 py-1.5 text-sm font-medium text-warning transition-colors hover:opacity-90">
              <span className="tabular-nums">{derived.pending.total}</span> waiting for your decision
            </Link>
          )}
        </div>
      </div>
      {attention.length > 0 && (
        <p className="hidden max-w-40 text-xs text-muted lg:block">
          <span className="font-semibold text-warning">{attention.length}</span> stage{attention.length === 1 ? '' : 's'} need{attention.length === 1 ? 's' : ''} attention: {attention.map((id) => STAGE_BY_ID[id].short).join(', ')}
        </p>
      )}
    </section>
  );
}

function IssuesPanel({ d }: { d: CommandCenterDto }) {
  const issues = d.attention.filter((a) => a.severity !== 'info').slice(0, 4);
  return (
    <Panel title="Critical issues" description="Problems found in your data, with the evidence behind each" action={issues.length > 0 ? <Badge tone="danger">{d.attention.filter((a) => a.severity !== 'info').length}</Badge> : undefined}>
      {issues.length === 0 ? (
        <Muted>No critical issues or warnings right now.</Muted>
      ) : (
        <ul className="divide-y divide-border">
          {issues.map((a) => (
            <li key={a.id} className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
              {a.severity === 'critical' ? <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden /> : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />}
              <span className="min-w-0 flex-1">
                <Link href={a.href} className="text-sm font-medium text-foreground hover:underline">{a.title}</Link>
              </span>
              <WhyButton title={a.title} explanation={a.explanation} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function OpportunitiesPanel({ d }: { d: CommandCenterDto }) {
  const trends = d.trends.available ? d.trends.items.slice(0, 2) : [];
  const recs = d.priorities.available ? d.priorities.items.slice(0, 3 - trends.length) : [];
  const empty = trends.length + recs.length === 0;
  return (
    <Panel title="Discovered opportunities" description="Found automatically from your market and performance data" action={<Link href="/workflow/discover" className="text-xs font-medium text-primary hover:underline">Open Discover</Link>}>
      {empty ? (
        <Muted>{d.trends.available || d.priorities.available ? 'Nothing found yet. Track competitors and run a trend scan so the system has something to discover.' : 'Opportunity discovery is unavailable for this workspace.'}</Muted>
      ) : (
        <ul className="space-y-3">
          {trends.map((t) => (
            <li key={t.id} className="flex items-start gap-3">
              <Lightbulb className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
              <span className="min-w-0 flex-1">
                <Link href="/intelligence/trends" className="text-sm font-medium hover:underline">{t.title}</Link>
                <span className="mt-0.5 line-clamp-2 block text-xs text-muted">{t.explanation.opportunity || t.description}</span>
                <span className="mt-1 flex flex-wrap gap-1.5">
                  <Badge>Trend · seen {t.lastSeenAt.slice(0, 10)}</Badge>
                  <Badge>{t.confidence.toLowerCase()} confidence</Badge>
                </span>
              </span>
              <WhyButton title={t.title} explanation={t.explanation} />
            </li>
          ))}
          {recs.map((r) => (
            <li key={r.id} className="flex items-start gap-3">
              <Lightbulb className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
              <span className="min-w-0 flex-1">
                <Link href={r.nextAction?.href ?? '/intelligence/recommendations'} className="text-sm font-medium hover:underline">{r.title}</Link>
                <span className="mt-0.5 line-clamp-2 block text-xs text-muted">{r.expectedImpact || r.whyItMatters}</span>
                <span className="mt-1 flex flex-wrap gap-1.5">
                  <KnowledgeBadge kind={knowledgeOfClass(r.findingClass)} />
                  <Badge>{r.priority.toLowerCase()} priority</Badge>
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function OutcomesPanel({ d }: { d: CommandCenterDto }) {
  const now = useNow();
  if (!d.measurement.available) return <Panel title="Recent outcomes"><Muted>{d.measurement.reason}</Muted></Panel>;
  const m = d.measurement;
  const hasAny = m.published.count > 0 || m.crm.leads !== null;
  return (
    <Panel title="Recent measurable outcomes" description="Verified counts from your records. Nothing is estimated." action={<Link href="/workflow/measure" className="text-xs font-medium text-primary hover:underline">Open Measure &amp; Learn</Link>}>
      {!hasAny ? (
        <Muted>No outcomes recorded yet. Published content and CRM leads appear here once they exist.</Muted>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Figure label="Published (30 days)" value={m.published.last30Days} hint={`${m.published.count} in total`} />
          <Figure label="Leads" value={m.crm.leads ?? '—'} hint={m.crm.leads === null ? 'Not visible to your role' : undefined} />
          <Figure label="Qualified" value={m.crm.qualified ?? '—'} />
          <Figure label="Won deals" value={m.crm.wonDeals ?? '—'} />
        </div>
      )}
      {d.recentChanges.length > 0 && (
        <div className="mt-4 border-t border-border pt-3">
          <p className="text-xs font-medium text-muted">What changed recently</p>
          <ul className="mt-1 space-y-1">
            {d.recentChanges.slice(0, 3).map((e) => (
              <li key={e.id} className="flex items-baseline justify-between gap-3 text-xs">
                <span className="min-w-0 truncate text-foreground">{e.summary}</span>
                <span className="shrink-0 text-subtle">{ago(e.createdAt, now)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

function SetupNudge() {
  const members = useMembers();
  const catalog = useIntegrationCatalog();
  const connected = catalog.data?.reduce((sum, p) => sum + p.connections.length, 0) ?? 0;
  if (catalog.isPending || members.isPending || connected > 0) return null;
  return (
    <ToolLinkCard href="/workspace/integrations" title="Connect an advertising account" description="Analysis, measurement and execution use real campaign data. Until an account is connected, those stages stay empty rather than guess." />
  );
}

/**
 * The home of the platform. It reflects the organisation's actual workflow state: health, the
 * current stage, what is waiting, and one prioritised next step. No widget exists for its own sake.
 */
export function WorkflowOverview() {
  const { organization } = useWorkspace();
  const { data: d, derived, isError, error, refetch, isPending } = useWorkflow();
  const now = useNow();

  if (isError && !d) return <PageContainer><ErrorState error={error} onRetry={() => void refetch()} /></PageContainer>;

  const health = d && derived ? healthOf(d, derived.pending.total) : null;
  // The "current" stage: where the next step points, else the first stage that is not finished.
  const currentStage: StageId | null = derived ? derived.next.stage : null;

  return (
    <PageContainer className="max-w-350 space-y-6">
      <PageHeader
        title={`Marketing overview`}
        description={`${organization.name}: where the marketing stands and what to do about it.`}
        actions={
          <>
            <ButtonLink href="/workflow" variant="secondary" size="sm">Open workflow</ButtonLink>
            <ButtonLink href="/approvals" size="sm">
              Approvals{derived && derived.pending.total > 0 ? ` (${derived.pending.total})` : ''}
            </ButtonLink>
          </>
        }
      />

      <Hero d={d} derived={derived} health={health} loading={isPending} />
      <SetupNudge />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <PulseChart />
        <section aria-labelledby="loop-title" className="rounded-2xl border border-border bg-surface p-4 shadow-card">
          <div className="mb-1 flex items-end justify-between gap-3">
            <h2 id="loop-title" className="text-base font-semibold tracking-tight">Your marketing loop</h2>
            <Link href="/workflow" className="text-sm font-medium text-primary hover:underline">Full map</Link>
          </div>
          <p className="mb-2 text-xs text-muted">Select any stage. What you learn feeds the next round.</p>
          <WorkflowLoop stages={derived?.stages} current={currentStage} done={derived?.progress.done ?? 0} total={derived?.progress.total ?? STAGE_IDS.length} />
        </section>
      </div>

      {d && (
        <div className="grid gap-4 lg:grid-cols-2">
          <IssuesPanel d={d} />
          <OpportunitiesPanel d={d} />
          <PendingPanel d={d} />
          <OutcomesPanel d={d} />
        </div>
      )}

      {d && (
        <p className="text-xs text-muted" aria-live="polite">
          Updated {ago(d.generatedAt, now)}.
          {d.autopilot.available && d.autopilot.pausedReason ? ` Automatic AI work is paused: ${d.autopilot.pausedReason}` : ' The AI refreshes research and analysis in the background and only proposes; you approve.'}{' '}
          <Link href="/command-center" className="text-primary hover:underline">Detailed Command Center</Link>
        </p>
      )}
    </PageContainer>
  );
}

function PendingPanel({ d }: { d: CommandCenterDto }) {
  const rows: Array<{ label: string; n: number; href: string }> = [];
  const a = d.autopilot.available ? d.autopilot.awaitingApproval : null;
  if (a) {
    rows.push({ label: 'Strategies to approve', n: a.strategies, href: '/approvals#strategy' });
    rows.push({ label: 'Recommendations to review', n: a.recommendations, href: '/approvals#recommendations' });
    rows.push({ label: 'Budget & optimization changes', n: a.optimizationActions, href: '/approvals#budget' });
  }
  if (d.content.available) {
    rows.push({ label: 'Content drafts to review', n: d.content.pendingReview.length + d.content.images.awaitingApproval, href: '/approvals#content' });
    rows.push({ label: 'Videos in review', n: d.content.videos.byStatus.IN_REVIEW ?? 0, href: '/approvals#videos' });
  }
  const open = rows.filter((r) => r.n > 0);
  return (
    <Panel title="Pending decisions" description="Everything that needs a person" action={<Link href="/approvals" className="text-xs font-medium text-primary hover:underline">Open Approvals</Link>}>
      {open.length === 0 ? (
        <Muted>You are all caught up. New proposals appear here as the AI prepares them.</Muted>
      ) : (
        <ul className="divide-y divide-border">
          {open.map((r) => (
            <li key={r.label}>
              <Link href={r.href} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-primary">
                {r.label}
                <Badge tone="warning">{r.n}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
