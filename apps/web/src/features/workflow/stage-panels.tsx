'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { ArrowRight, Briefcase, CalendarClock, CircleCheck, FileSpreadsheet, Package, Palette, Search, Send, ShieldCheck, Target, TriangleAlert, UsersRound, type LucideIcon } from 'lucide-react';
import { CONTENT_STATUS_LABELS, OPTIMIZATION_ACTION_STATUS_LABELS, VIDEO_PROJECT_STATUS_LABELS } from '@mp/shared';
import type { AiPage, CommandCenterDto, OptimizationActionDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { Button, ButtonLink } from '@/components/ui/button';
import { Funnel } from '@/components/ui/funnel';
import { ProgressRing } from '@/components/ui/progress-ring';
import { StatusFlow } from '@/components/ui/status-flow';
import { Alert, Badge } from '@/components/ui/primitives';
import { errorMessage } from '@/features/crm/presentation';
import { useAi } from '@/features/ai/api';
import { useOverview as useContentOverview } from '@/features/content-studio/api';
import { useApiMutation } from '@/features/intelligence/api';
import { AnalyseWorkspace } from '@/features/analyse/workspace';
import { StrategicDirection } from '@/features/strategise/direction';
import { StrategiseWorkspace } from '@/features/strategise/workspace';
import { CompetitorIntelWorkspace } from '@/features/intelligence/competitor-intel/workspace';
import { WhyButton } from '@/features/intelligence/why';
import { ago, useNow } from '@/features/intelligence/overview';
import { ApprovalsCenter } from './approvals';
import { Figure, KnowledgeBadge, Muted, Panel, knowledgeOf, knowledgeOfClass, plural, type KnowledgeKind } from './ui';
import { InsightMarketPanel } from '@/features/insight/market-panel';
import { RecommendationsPanel } from '@/features/insight/recommendations';

const day = (iso: string) => iso.slice(0, 10);

function Unavailable({ reason }: { reason: string }) {
  return <Alert tone="info">{reason}</Alert>;
}

/** A legend that states how each kind of statement is supported. Shown wherever AI interpretation appears. */
function Legend({ kinds }: { kinds: KnowledgeKind[] }) {
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
      {kinds.map((k) => (
        <KnowledgeBadge key={k} kind={k} />
      ))}
    </p>
  );
}

// ── 1. Understand ────────────────────────────────────────────────────────────

export function UnderstandPanels({ d }: { d: CommandCenterDto }) {
  if (!d.business.available) return <Unavailable reason={d.business.reason} />;
  const b = d.business;
  const wb = d.competitors.available ? d.competitors.workbook : null;
  const rows: Array<{ label: string; known: boolean; detail: string; href: string; icon: LucideIcon }> = [
    { label: 'Business profile', known: Boolean(b.description), detail: b.description ?? 'Not described yet', href: '/intelligence/brain', icon: Briefcase },
    { label: 'Goals', known: b.objectives.length > 0, detail: b.objectives.length ? b.objectives.slice(0, 2).join(' · ') : 'No goals recorded', href: '/intelligence/brain', icon: Target },
    { label: 'Products and services', known: b.products > 0, detail: b.products > 0 ? plural(b.products, 'product or service') : 'None recorded', href: '/intelligence/brain', icon: Package },
    { label: 'Market workbook', known: Boolean(wb), detail: wb ? `${plural(wb.records, 'record')} · version ${wb.version}` : 'Nothing imported', href: '/intelligence/market-workbook', icon: FileSpreadsheet },
    { label: 'Audience', known: false, detail: 'Review the segments found', href: '/intelligence/audience', icon: UsersRound },
    { label: 'Brand voice', known: false, detail: 'Review voice and rules', href: '/content-studio/settings', icon: Palette },
  ];
  const { filled, total } = b.profileCompleteness;
  const pct = total ? (filled / total) * 100 : 0;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-4 rounded-2xl border border-border bg-surface p-4 shadow-card">
        <ProgressRing value={pct} size={76} tone={filled === total ? 'success' : 'primary'} label="Business profile completeness">
          <span className="text-sm leading-none">{filled}<span className="text-[11px] font-normal text-muted">/{total}</span></span>
        </ProgressRing>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">What Pulse Grow knows about your business</h3>
          <p className="text-sm text-muted">{filled === total ? 'The profile is complete. Revisit it whenever the business changes.' : `${total - filled} section${total - filled === 1 ? '' : 's'} still missing. The AI never guesses them: add them once and every stage uses them.`}</p>
        </div>
        <ButtonLink href="/intelligence/brain" size="sm">Open Marketing Brain<ArrowRight className="size-4" aria-hidden /></ButtonLink>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {rows.map((r) => (
          <li key={r.label}>
            <Link href={r.href} className={cn('pg-lift flex h-full items-start gap-3 rounded-2xl border p-4', r.known ? 'border-border bg-surface shadow-card' : 'border-dashed border-border-strong bg-surface-muted/50')}>
              <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-xl', r.known ? 'bg-success-soft text-success' : 'bg-surface text-muted')}>
                <r.icon className="size-5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2 text-sm font-medium">
                  {r.label}
                  {r.known ? <CircleCheck className="size-4 shrink-0 text-success" aria-label="Known" /> : <Badge>Review</Badge>}
                </span>
                <span className="mt-0.5 line-clamp-2 block text-xs text-muted">{r.detail}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── 2. Discover ──────────────────────────────────────────────────────────────

export function DiscoverPanels({ d }: { d: CommandCenterDto }) {
  const now = useNow();
  if (!d.trends.available && !d.competitors.available) return <Unavailable reason={d.trends.available ? '' : d.trends.reason} />;
  return (
    <div className="space-y-4">
      <Legend kinds={['verified', 'interpretation', 'hypothesis']} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Market developments" description="Trends with dated evidence" action={<Link href="/intelligence/trends" className="text-xs font-medium text-primary hover:underline">All trends</Link>}>
          {!d.trends.available ? (
            <Muted>{d.trends.reason}</Muted>
          ) : d.trends.items.length === 0 ? (
            <Muted>No trends found yet. Run a trend scan to look for developments in your market.</Muted>
          ) : (
            <ul className="space-y-3">
              {d.trends.items.slice(0, 5).map((t) => {
                const first = t.evidence[0];
                return (
                  <li key={t.id} className="flex items-start gap-3">
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{t.title}</span>
                      <span className="line-clamp-2 block text-xs text-muted">{t.explanation.opportunity || t.description}</span>
                      <span className="mt-1 flex flex-wrap gap-1.5 text-xs">
                        <Badge tone={t.direction === 'DECLINING' ? 'warning' : 'primary'}>{t.direction.toLowerCase()}</Badge>
                        <Badge>{t.confidence.toLowerCase()} confidence</Badge>
                        <Badge>{plural(t.evidence.length, 'source')}</Badge>
                        {first && <Badge>retrieved {day(first.retrievedAt)}</Badge>}
                        {first && <KnowledgeBadge kind={knowledgeOf(first.evidence)} />}
                      </span>
                    </span>
                    <WhyButton title={t.title} explanation={t.explanation} />
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel title="Competitor activity" description="Latest observed changes" action={<Link href="/intelligence/competitors" className="text-xs font-medium text-primary hover:underline">All competitors</Link>}>
          {!d.competitors.available ? (
            <Muted>{d.competitors.reason}</Muted>
          ) : (
            <>
              <p className="mb-3 text-sm text-muted">{plural(d.competitors.tracked, 'competitor')} tracked{!d.competitors.scansAvailable && d.competitors.scanReason ? `. Automatic scans are off: ${d.competitors.scanReason}` : ''}.</p>
              {d.competitors.recent.length === 0 ? (
                <Muted>No competitor observations yet.</Muted>
              ) : (
                <ul className="divide-y divide-border">
                  {d.competitors.recent.slice(0, 5).map((c) => (
                    <li key={`${c.id}-${c.capturedAt}`} className="py-2 first:pt-0 last:pb-0">
                      <Link href={`/intelligence/competitors/${c.id}`} className="text-sm font-medium hover:underline">{c.name}</Link>
                      <span className="line-clamp-2 block text-xs text-muted">{c.changes[0] ?? c.summary}</span>
                      <span className="text-xs text-subtle">{c.kind === 'AD_LIBRARY' ? 'Meta Ad Library' : 'Public web scan'} · {ago(c.capturedAt, now)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </Panel>
      </div>
      <CompetitorIntelWorkspace />
      <Panel title="Research a specific topic" description="Automatic discovery covers your market. Ask for more only when you need it.">
        <ButtonLink href="/intelligence/research" size="sm" variant="secondary"><Search className="size-4" aria-hidden />Research a specific topic</ButtonLink>
      </Panel>
    </div>
  );
}

// ── 3. Analyse ───────────────────────────────────────────────────────────────

/** The stage is its own connected workspace; it reads its own data and does not need the command-center summary. */
export function AnalysePanels() {
  return <AnalyseWorkspace />;
}

// ── 4. Strategise ────────────────────────────────────────────────────────────

/** Strategies are generated and kept current automatically; the stage shows them, their evidence and their review state. */
export function StrategisePanels() {
  return <StrategiseWorkspace />;
}

// ── 5. Plan ──────────────────────────────────────────────────────────────────

function TurnStrategyIntoPlan({ strategyId }: { strategyId: string }) {
  const { can } = useWorkspace();
  const [result, setResult] = useState<string | null>(null);
  const plan = useApiMutation(() => ({ path: '/content-studio/plans', method: 'POST', body: { strategyId } }));
  if (!can('content:create')) return null;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        size="sm"
        loading={plan.isPending}
        onClick={() =>
          plan.mutate(undefined, {
            onSuccess: (r) => {
              const x = r as { created: unknown[]; skipped: unknown[] };
              setResult(`${x.created.length} brief${x.created.length === 1 ? '' : 's'} created${x.skipped.length ? `, ${x.skipped.length} already existed` : ''}`);
            },
          })
        }
      >
        Turn the strategy into planned briefs
      </Button>
      {result && <Link href="/content-studio/briefs" className="text-sm text-primary hover:underline">{result}: open briefs</Link>}
      {plan.isError && <span className="text-sm text-danger">{errorMessage(plan.error)}</span>}
    </div>
  );
}

export function PlanPanels({ d }: { d: CommandCenterDto }) {
  const active = d.strategy.available ? d.strategy.active : null;
  return (
    <div className="space-y-4">
      {active && (
        <Panel title="From the approved strategy" description={`Each action stays linked to “${active.title}”, its evidence and its objective.`}>
          <TurnStrategyIntoPlan strategyId={active.id} />
          <p className="mt-2 text-xs text-muted">This creates draft briefs from the strategy&apos;s content pillars and video, social and SEO recommendations. Nothing is published or executed.</p>
        </Panel>
      )}
      <Panel title="Planned actions" description="Open recommendations, by priority" action={<Link href="/intelligence/recommendations" className="text-xs font-medium text-primary hover:underline">All recommendations</Link>}>
        {!d.priorities.available ? (
          <Muted>{d.priorities.reason}</Muted>
        ) : d.priorities.items.length === 0 ? (
          <Muted>No open recommendations. They appear after analysis and strategy work.</Muted>
        ) : (
          <ul className="divide-y divide-border">
            {d.priorities.items.slice(0, 6).map((r) => (
              <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{r.title}</span>
                  <span className="mt-0.5 line-clamp-2 block text-xs text-muted">{r.proposedAction}</span>
                  <span className="mt-1 flex flex-wrap gap-1.5 text-xs">
                    <Badge tone={r.priority === 'CRITICAL' ? 'danger' : r.priority === 'HIGH' ? 'warning' : 'neutral'}>{r.priority.toLowerCase()}</Badge>
                    <Badge>{r.status.replace(/_/g, ' ').toLowerCase()}</Badge>
                    <KnowledgeBadge kind={knowledgeOfClass(r.findingClass)} />
                    {r.businessObjective && <Badge className="max-w-64 truncate">Objective: {r.businessObjective}</Badge>}
                    {r.evidence.length > 0 && <Badge>{plural(r.evidence.length, 'evidence item')}</Badge>}
                  </span>
                </span>
                {r.nextAction && <ButtonLink size="sm" variant="secondary" href={r.nextAction.href}>{r.nextAction.label}</ButtonLink>}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {d.content.available && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Figure label="Briefs in draft" value={d.content.briefs.draft} />
          <Figure label="Briefs ready" value={d.content.briefs.ready} />
          <Figure label="Briefs out of date" value={d.content.briefs.outdated} tone={d.content.briefs.outdated > 0 ? 'warning' : undefined} hint={d.content.briefs.outdated > 0 ? 'Intelligence changed since they were written' : undefined} />
        </div>
      )}
      {d.content.available && d.content.upcoming.length > 0 && (
        <Panel title="Scheduled on the content calendar" action={<Link href="/content-studio/calendar" className="text-xs font-medium text-primary hover:underline">Calendar</Link>}>
          <ul className="divide-y divide-border">
            {d.content.upcoming.slice(0, 5).map((u) => (
              <li key={u.id} className="flex items-center justify-between gap-3 py-2 text-sm first:pt-0 last:pb-0">
                <Link className="min-w-0 truncate hover:underline" href={u.contentId ? `/content-studio/${u.contentId}` : '/content-studio/calendar'}>{u.title}</Link>
                <span className="shrink-0 text-xs text-muted">{u.date} · {u.platform.replace(/_/g, ' ').toLowerCase()}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

// ── 6. Create ────────────────────────────────────────────────────────────────

export function CreatePanels({ d }: { d: CommandCenterDto }) {
  const { can } = useWorkspace();
  if (!d.content.available) return <Unavailable reason={d.content.reason} />;
  const c = d.content;
  const statuses = Object.entries(c.byStatus).filter(([, n]) => (n ?? 0) > 0);
  const videoStatuses = Object.entries(c.videos.byStatus).filter(([, n]) => (n ?? 0) > 0);
  return (
    <div className="space-y-4">
      <StrategicDirection stage="create" />
      <Panel title="Start from the plan" description="Open a brief to generate the asset it calls for. Brand guidelines, research references and the video SOP are applied automatically.">
        <div className="flex flex-wrap gap-2">
          {can('content:create') && <ButtonLink size="sm" href="/content-studio/briefs">Open planned briefs ({c.briefs.draft + c.briefs.ready})</ButtonLink>}
          {can('content:create') && <ButtonLink size="sm" variant="secondary" href="/content-studio/create">Create content</ButtonLink>}
          {can('content:create') && <ButtonLink size="sm" variant="secondary" href="/content-studio/video?new=1">Plan a video</ButtonLink>}
        </div>
      </Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Content" description="Copy, blogs and images" action={<Link href="/content-studio/library" className="text-xs font-medium text-primary hover:underline">Library</Link>}>
          {statuses.length === 0 ? (
            <Muted>No content yet.</Muted>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {statuses.map(([status, n]) => (
                <li key={status}><Badge>{CONTENT_STATUS_LABELS[status as keyof typeof CONTENT_STATUS_LABELS] ?? status}: {n}</Badge></li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-muted">{plural(c.images.generated, 'image')} generated, {c.images.awaitingApproval} awaiting approval.</p>
        </Panel>
        <Panel title="Videos" description="SOP-governed vertical video" action={<Link href="/content-studio/video" className="text-xs font-medium text-primary hover:underline">All videos</Link>}>
          {videoStatuses.length === 0 ? (
            <Muted>No videos yet.</Muted>
          ) : (
            <ul className="mb-3 flex flex-wrap gap-2">
              {videoStatuses.map(([status, n]) => (
                <li key={status}><Badge tone={status.endsWith('FAILED') ? 'danger' : 'neutral'}>{VIDEO_PROJECT_STATUS_LABELS[status as keyof typeof VIDEO_PROJECT_STATUS_LABELS] ?? status}: {n}</Badge></li>
              ))}
            </ul>
          )}
          <ul className="divide-y divide-border">
            {c.videos.recent.slice(0, 4).map((v) => (
              <li key={v.id} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                <Link className="min-w-0 truncate hover:underline" href={`/content-studio/video/${v.id}`}>{v.title}</Link>
                <Badge>{VIDEO_PROJECT_STATUS_LABELS[v.status as keyof typeof VIDEO_PROJECT_STATUS_LABELS] ?? v.status}</Badge>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}

// ── 7. Review & Approve ──────────────────────────────────────────────────────

export function ReviewPanels() {
  return <ApprovalsCenter />;
}

// ── 8. Execute ───────────────────────────────────────────────────────────────

export function ExecutePanels({ d }: { d: CommandCenterDto }) {
  const { can } = useWorkspace();
  const publishing = useContentOverview();
  const actions = useAi<AiPage<OptimizationActionDto>>('/optimization/actions?limit=50&group=history', 'optimization:read');
  const openActions = useAi<AiPage<OptimizationActionDto>>('/optimization/actions?limit=50&group=open', 'optimization:read');
  const items = [...(openActions.data?.items ?? []), ...(actions.data?.items ?? [])];
  const by = (...s: OptimizationActionDto['status'][]) => items.filter((a) => s.includes(a.status));
  const executed = by('SUCCEEDED').filter((a) => a.execution.verified);
  const unverified = by('SUCCEEDED').filter((a) => !a.execution.verified);
  const failed = by('FAILED', 'UNCERTAIN');
  const approved = by('APPROVED', 'EXECUTING');
  const s = d.content.available ? d.content.byStatus : {};

  return (
    <div className="space-y-4">
      <StrategicDirection stage="execute" />
      <Alert tone="info" title="Status is only what an integration confirms">
        {publishing.data ? publishing.data.publishing.reason : 'Content is never reported as published unless a publishing integration confirms it.'}
      </Alert>
      <StatusFlow
        caption="Where approved work stands, from approval to published"
        steps={[
          { key: 'approved', label: 'Approved, ready to go', count: (s.APPROVED ?? 0) + approved.length, icon: ShieldCheck, tone: 'primary', href: '/approvals', hint: 'Content and budget actions a person approved' },
          { key: 'scheduled', label: 'Scheduled', count: s.SCHEDULED ?? 0, icon: CalendarClock, tone: 'primary', href: '/content-studio/calendar', hint: 'On the internal calendar. Nothing is posted automatically.' },
          { key: 'executed', label: 'Confirmed on the platform', count: executed.length, icon: CircleCheck, tone: 'success', href: '/intelligence/optimization/actions', hint: 'Changes the ad platform confirmed' },
          { key: 'published', label: 'Marked as published', count: s.PUBLISHED ?? 0, icon: Send, tone: 'success', href: '/content-studio/library?status=PUBLISHED', hint: 'Recorded by a person' },
          { key: 'failed', label: 'Needs attention', count: failed.length, icon: TriangleAlert, tone: failed.length ? 'danger' : 'neutral', href: '/intelligence/optimization/actions', hint: 'Failed or uncertain' },
        ]}
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Campaign changes" description="Approved budget and status changes" action={<Link href="/intelligence/optimization/actions" className="text-xs font-medium text-primary hover:underline">Approvals & history</Link>}>
          {!can('optimization:read') ? (
            <Muted>Your role does not include Optimization.</Muted>
          ) : items.length === 0 ? (
            <Muted>No campaign changes have been proposed.</Muted>
          ) : (
            <ul className="divide-y divide-border">
              {items.slice(0, 6).map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 py-2 text-sm first:pt-0 last:pb-0">
                  <Link href={`/intelligence/optimization/actions/${a.id}`} className="min-w-0 truncate hover:underline">{a.campaign.name}: {a.summary}</Link>
                  <Badge tone={a.status === 'SUCCEEDED' && a.execution.verified ? 'success' : a.status === 'FAILED' || a.status === 'UNCERTAIN' ? 'danger' : 'neutral'}>
                    {a.status === 'SUCCEEDED' && !a.execution.verified ? 'Succeeded, unverified' : OPTIMIZATION_ACTION_STATUS_LABELS[a.status]}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
          {unverified.length > 0 && <p className="mt-2 text-xs text-warning">{plural(unverified.length, 'change')} not yet verified against the live platform.</p>}
        </Panel>
        <Panel title="Active campaigns" description="Synced from connected ad accounts">
          <div className="flex flex-wrap gap-2">
            <ButtonLink size="sm" variant="secondary" href="/campaigns">All campaigns</ButtonLink>
            <ButtonLink size="sm" variant="secondary" href="/campaigns/google-ads">Google Ads</ButtonLink>
            <ButtonLink size="sm" variant="secondary" href="/campaigns/meta-ads">Meta Ads</ButtonLink>
            <ButtonLink size="sm" variant="secondary" href="/campaigns/budget">Budgets</ButtonLink>
            <ButtonLink size="sm" variant="secondary" href="/workspace/integrations">Integrations</ButtonLink>
          </div>
          <p className="mt-3 text-xs text-muted">Campaign status shown there is what the ad platform last reported.</p>
        </Panel>
      </div>
    </div>
  );
}

// ── 9. Measure & Learn ───────────────────────────────────────────────────────

export function MeasurePanels({ d }: { d: CommandCenterDto }) {
  if (!d.measurement.available) return <Unavailable reason={d.measurement.reason} />;
  const m = d.measurement;
  const objectives = d.business.available ? d.business.objectives : [];
  const strategy = d.strategy.available ? d.strategy.active : null;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Panel title="From enquiry to sale" description="Verified counts from your CRM records">
          {m.crm.leads === null ? (
            <Muted>Your role does not include CRM leads, so the sales funnel is not shown.</Muted>
          ) : (
            <Funnel
              caption="Leads, qualified leads and won deals"
              steps={[
                { key: 'leads', label: 'Leads received', value: m.crm.leads, hint: 'People who enquired' },
                { key: 'qualified', label: 'Qualified', value: m.crm.qualified ?? 0, hint: 'Judged a genuine opportunity' },
                { key: 'won', label: 'Won deals', value: m.crm.wonDeals ?? 0, hint: 'Closed as won' },
              ]}
            />
          )}
        </Panel>
        <Panel title="Content published" description="Recorded as published by a person">
          <p className="text-3xl font-semibold tabular-nums">{m.published.last30Days}</p>
          <p className="text-sm text-muted">in the last 30 days, {m.published.count} in total</p>
          <Link href="/content-studio/library?status=PUBLISHED" className="mt-2 inline-block text-xs font-medium text-primary hover:underline">Open published content</Link>
        </Panel>
      </div>
      <Panel title="Outcomes against objectives" description="Objectives from the Marketing Brain compared with what the records show">
        {objectives.length === 0 ? (
          <Muted>No business objectives are recorded, so outcomes cannot be compared with goals. Add them in the Marketing Brain.</Muted>
        ) : (
          <ul className="divide-y divide-border">
            {objectives.slice(0, 5).map((o) => (
              <li key={o} className="flex items-center justify-between gap-3 py-2 text-sm first:pt-0 last:pb-0">
                <span>{o}</span>
                <Badge tone="neutral">No numeric target recorded</Badge>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted">{m.strategyEffectiveness}</p>
      </Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Content performance">
          <Muted>{m.contentPerformance.reason}</Muted>
        </Panel>
        <Panel title="What to learn next" description="Verified findings feed the Marketing Brain and the next research cycle">
          {d.recentChanges.length === 0 ? (
            <Muted>No intelligence changes recorded yet.</Muted>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {d.recentChanges.slice(0, 5).map((e) => (
                <li key={e.id}>
                  {e.summary}
                  {(e.affected.strategies > 0 || e.affected.briefs > 0) && <span className="text-xs text-muted"> · affects {plural(e.affected.strategies, 'strategy', 'strategies')}, {plural(e.affected.briefs, 'brief')}</span>}
                </li>
              ))}
            </ul>
          )}
          {strategy?.outdated && <p className="mt-2 text-xs text-warning">“{strategy.title}” may need revising based on these changes.</p>}
        </Panel>
      </div>
    </div>
  );
}

export function StagePanels({ stage, d }: { stage: string; d: CommandCenterDto }): ReactNode {
  switch (stage) {
    case 'understand':
      return <UnderstandPanels d={d} />;
    case 'discover':
      return (
        <div className="space-y-4">
          <RecommendationsPanel />
          <InsightMarketPanel />
          <DiscoverPanels d={d} />
        </div>
      );
    case 'analyse':
      return <AnalysePanels />;
    case 'strategise':
      return <StrategisePanels />;
    case 'plan':
      return <PlanPanels d={d} />;
    case 'create':
      return <CreatePanels d={d} />;
    case 'review':
      return <ReviewPanels />;
    case 'execute':
      return <ExecutePanels d={d} />;
    default:
      return <MeasurePanels d={d} />;
  }
}
