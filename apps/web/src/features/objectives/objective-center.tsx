'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { ArrowDown, ArrowRight, ArrowUp, CalendarClock, History, Lightbulb, Minus, Sparkles } from 'lucide-react';
import type { CommandCenterDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { cn } from '@/lib/cn';
import { OBJECTIVES, OBJECTIVE_BY_SLUG, objectiveHref, type ObjectiveSlug } from '@/lib/objectives';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { ButtonLink } from '@/components/ui/button';
import { Badge, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { useOverview } from '@/features/analytics/api';
import { chartCurrency } from '@/features/analytics/overview-page';
import { formatChange, formatDay, formatMetric } from '@/features/analytics/format';
import { KPI_VALUE } from '@/features/analytics/kpi';
import { filtersFor } from '@/features/intelligence/cc-data';
import { ago, useNow } from '@/features/intelligence/overview';
import { useIntegrationCatalog } from '@/features/workspace/queries';
import { useWorkflow } from '@/features/workflow/use-workflow';
import { objectiveTypeForSlug } from '@mp/shared';
import { useObjectiveSummary } from './instances/api';
import { nextHint, ObjectiveStatusBadge, ProgressBar } from './instances/visuals';
import { ObjectiveCard } from './objective-card';
import { count, inProgressWork, objectiveStatus, recommendedObjectives, upcomingWork } from './status';
import { ACCENT } from './visuals';
import { RecommendationsPanel } from '@/features/insight/recommendations';

/** Card proportions on the 12-column desktop grid: uneven on purpose, so the six read as six different things. */
const SPAN: Record<ObjectiveSlug, string> = {
  'remotion-videos': 'lg:col-span-5',
  'ugc-videos': 'lg:col-span-3',
  blogs: 'lg:col-span-4',
  'meta-campaigns': 'lg:col-span-4',
  'linkedin-content': 'lg:col-span-3',
  'google-ads': 'lg:col-span-5',
};

function Block({ title, icon: Icon, action, children, className }: { title: string; icon?: typeof Sparkles; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cn('rounded-2xl border border-border bg-surface p-4 shadow-card sm:p-5', className)}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground">
          {Icon && <Icon className="size-4 text-muted" aria-hidden />}
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const Quiet = ({ children }: { children: ReactNode }) => <p className="rounded-xl bg-surface-muted px-3 py-3 text-sm text-muted">{children}</p>;

function ObjectiveChip({ slug }: { slug: ObjectiveSlug | null }) {
  if (!slug) return null;
  const o = OBJECTIVE_BY_SLUG[slug];
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium', ACCENT[o.accent].soft, ACCENT[o.accent].text)}>
      <o.icon className="size-3" aria-hidden />
      {o.title}
    </span>
  );
}

const trendColor = (a: string | undefined) => (a === 'improved' ? 'text-success' : a === 'worsened' ? 'text-danger' : 'text-muted');

/** Ad spend, leads and cost per lead for 30 days, plus verified CRM and publishing counts. Missing data stays a dash. */
function PerformanceStrip({ d }: { d: CommandCenterDto | undefined }) {
  const { can } = useWorkspace();
  const overview = useOverview(filtersFor(30));
  const allowed = can('campaigns:read');
  const currency = overview.data ? chartCurrency(overview.data) : null;
  const kpis = overview.data?.currencies.find((c) => c.currency === currency);
  const m = d?.measurement.available ? d.measurement : null;

  const ad = (['spend', 'leads', 'cpl'] as const).map((key) => {
    const raw = kpis ? (KPI_VALUE[key]?.(kpis.current) ?? null) : null;
    return { key, label: key === 'spend' ? 'Ad spend' : key === 'leads' ? 'Leads from ads' : 'Cost per lead', value: raw === null || !kpis ? null : formatMetric(key, raw, kpis.currency, { compact: key === 'spend' }), cmp: kpis?.comparison[key] };
  });
  const tiles: Array<{ label: string; value: string | null; cmp?: (typeof ad)[number]['cmp']; hint?: string }> = [
    ...(allowed ? ad : []),
    { label: 'Published, 30 days', value: m ? String(m.published.last30Days) : null, hint: m ? `${m.published.count} in total` : undefined },
    { label: 'CRM leads', value: m?.crm.leads != null ? String(m.crm.leads) : null, hint: m?.crm.leads == null && m ? 'Not visible to your role' : undefined },
  ];
  const adEmpty = allowed && !overview.isPending && !kpis ? (overview.data?.dataState.connectedAccounts === 0 ? 'Connect an ad account to see advertising results.' : 'No advertising data in the last 30 days.') : null;

  return (
    <Block title="Performance, last 30 days" action={<Link href="/workflow/measure" className="text-xs font-medium text-primary hover:underline">Open Measure</Link>}>
      {overview.isPending && allowed ? (
        <Skeleton className="h-16 rounded-xl" />
      ) : (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 xl:grid-cols-5">
          {tiles.map((t) => {
            const change = t.value !== null ? formatChange(t.cmp) : null;
            const Icon = t.cmp?.direction === 'up' ? ArrowUp : t.cmp?.direction === 'down' ? ArrowDown : Minus;
            return (
              <div key={t.label} className="min-w-0 border-l-2 border-border pl-3">
                <dt className="truncate text-xs text-muted">{t.label}</dt>
                <dd className="mt-0.5 truncate text-xl font-semibold tabular-nums text-foreground">{t.value ?? '—'}</dd>
                <dd className={cn('flex items-center gap-0.5 text-xs tabular-nums', trendColor(t.cmp?.assessment))}>
                  {change ? (
                    <>
                      <Icon className="size-3" aria-hidden />
                      {change}
                      <span className="sr-only"> compared with the 30 days before</span>
                    </>
                  ) : (
                    <span className="text-subtle">{t.hint ?? (t.value === null ? 'No data yet' : '')}</span>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      {adEmpty && <p className="mt-3 text-xs text-muted">{adEmpty}</p>}
    </Block>
  );
}

/** Objective instances to pick up again, most recently touched first. Shown first because they are the work you started on purpose. */
function Resume({ summary }: { summary: ReturnType<typeof useObjectiveSummary> }) {
  const now = useNow();
  const rows = (summary.data?.types ?? []).flatMap((t) => t.recent).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);
  if (summary.isPending && summary.fetchStatus !== 'idle') return <Skeleton className="h-56 rounded-2xl" />;
  return (
    <Block title="Pick up where you left off">
      {rows.length === 0 ? (
        <Quiet>You have not started any objectives yet. Choose one above and press New; it appears here so you can resume it in one click.</Quiet>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((o) => {
            const obj = OBJECTIVES.find((x) => objectiveTypeForSlug(x.slug) === o.type)!;
            return (
              <li key={o.id}>
                <Link href={`${objectiveHref(obj.slug)}/${o.id}`} className="group block py-2.5 first:pt-0 last:pb-0">
                  <span className="flex items-center justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-foreground group-hover:underline">{o.title}</span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                        <ObjectiveChip slug={obj.slug} />
                        <span className="text-xs text-muted">{nextHint(o)} · {ago(o.updatedAt, now)}</span>
                      </span>
                    </span>
                    <ObjectiveStatusBadge status={o.status} type={o.type} />
                  </span>
                  <ProgressBar percent={o.progress.percent} className="mt-2 h-1" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Block>
  );
}

function InProgress({ d }: { d: CommandCenterDto }) {
  const items = inProgressWork(d).slice(0, 6);
  return (
    <Block title="Other work in progress" action={<Link href="/approvals" className="text-xs font-medium text-primary hover:underline">Approvals</Link>}>
      {!d.content.available ? (
        <Quiet>{d.content.reason}</Quiet>
      ) : items.length === 0 ? (
        <Quiet>No other drafts or videos are waiting. Work that is not part of an objective appears here.</Quiet>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((w) => (
            <li key={w.id}>
              <Link href={w.href} className="group flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground group-hover:underline">{w.title}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    <ObjectiveChip slug={w.objective} />
                    <span className="text-xs text-muted">{w.kind}</span>
                  </span>
                </span>
                <Badge tone={w.attention ? 'warning' : 'neutral'}>{w.status}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Block>
  );
}

function Recommended({ d, catalog }: { d: CommandCenterDto | undefined; catalog: ReturnType<typeof useIntegrationCatalog>['data'] }) {
  const recs = recommendedObjectives(d, catalog);
  return (
    <Block title="Recommended for you" icon={Sparkles}>
      {recs.length === 0 ? (
        <Quiet>No objective needs attention. Recommendations appear when your data points at one.</Quiet>
      ) : (
        <ul className="space-y-2">
          {recs.map((r) => {
            const o = OBJECTIVE_BY_SLUG[r.slug];
            return (
              <li key={`${r.slug}-${r.reason}`}>
                <Link href={objectiveHref(r.slug)} className={cn('group flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors', ACCENT[o.accent].soft, 'hover:opacity-90')}>
                  <o.icon className={cn('size-4 shrink-0', ACCENT[o.accent].text)} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">{o.title}</span>
                    <span className="line-clamp-2 block text-xs text-muted">{r.reason}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-foreground">
                    {r.cta}
                    <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Block>
  );
}

function ComingUp({ d }: { d: CommandCenterDto }) {
  const planned = upcomingWork(d).slice(0, 3);
  const trends = d.trends.available ? d.trends.items.slice(0, 3) : [];
  return (
    <Block title="Coming up and worth a look" icon={CalendarClock}>
      {planned.length + trends.length === 0 ? (
        <Quiet>{d.trends.available || d.content.available ? 'Nothing scheduled and no opportunities found yet. Track competitors and run a trend scan to surface some.' : 'Opportunity discovery is unavailable for this workspace.'}</Quiet>
      ) : (
        <ul className="space-y-3">
          {planned.map((u) => (
            <li key={u.id} className="flex items-start gap-3">
              <span className="w-12 shrink-0 rounded-lg bg-surface-muted py-1 text-center text-xs font-semibold leading-tight text-foreground">{formatDay(u.date.slice(0, 10))}</span>
              <span className="min-w-0 flex-1">
                <Link href={u.href} className="block truncate text-sm font-medium hover:underline">{u.title}</Link>
                <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">Planned <ObjectiveChip slug={u.objective} /></span>
              </span>
            </li>
          ))}
          {trends.map((t) => (
            <li key={t.id} className="flex items-start gap-3">
              <span className="flex w-12 shrink-0 justify-center py-1"><Lightbulb className="size-4 text-accent" aria-hidden /></span>
              <span className="min-w-0 flex-1">
                <Link href="/intelligence/trends" className="block text-sm font-medium hover:underline">{t.title}</Link>
                <span className="line-clamp-2 block text-xs text-muted">{t.explanation.opportunity || t.description}</span>
                <span className="text-[11px] text-subtle">Trend, last seen {t.lastSeenAt.slice(0, 10)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Block>
  );
}

function Activity({ d }: { d: CommandCenterDto }) {
  const now = useNow();
  const rows = [
    ...d.recentChanges.map((e) => ({ id: e.id, text: e.summary, at: e.createdAt })),
    ...(d.autopilot.available ? d.autopilot.activity.map((a, i) => ({ id: `auto-${i}`, text: `${a.kind.replace(/[_.]/g, ' ').toLowerCase()}: ${a.status.toLowerCase()}`, at: a.at })) : []),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 6);
  return (
    <Block title="Recent activity" icon={History} action={<Link href="/workspace/activity" className="text-xs font-medium text-primary hover:underline">All activity</Link>}>
      {rows.length === 0 ? (
        <Quiet>No activity recorded yet.</Quiet>
      ) : (
        <ol className="space-y-2.5 border-l border-border pl-4">
          {rows.map((r) => (
            <li key={r.id} className="relative text-sm">
              <span aria-hidden className="absolute -left-[21px] top-1.5 size-2 rounded-full bg-border-strong" />
              <span className="line-clamp-2 text-foreground first-letter:uppercase">{r.text}</span>
              <span className="text-xs text-subtle">{ago(r.at, now)}</span>
            </li>
          ))}
        </ol>
      )}
    </Block>
  );
}

/**
 * The landing screen: pick the outcome you are after. Live work, opportunities and results sit
 * beneath the six objectives, all derived from existing data; missing data is shown as missing.
 */
export function ObjectiveCenter() {
  const { organization } = useWorkspace();
  const { data: d, derived, isError, error, refetch } = useWorkflow();
  const catalog = useIntegrationCatalog();
  const instances = useObjectiveSummary();

  if (isError && !d) return <PageContainer><ErrorState error={error} onRetry={() => void refetch()} /></PageContainer>;

  const pending = derived?.pending.total ?? 0;
  const ownActive = instances.data?.types.reduce((n, t) => n + t.active, 0) ?? 0;
  const active = d ? inProgressWork(d).length + ownActive : null;
  return (
    <PageContainer className="max-w-350 space-y-6">
      <PageHeader
        title="Objective Center"
        description={`${organization.name}: choose the outcome you want to work towards.${active !== null ? ` ${active === 0 ? 'Nothing is in progress.' : `${count(active, 'item')} in progress.`}` : ''}`}
        actions={
          <>
            <ButtonLink href="/workflow" variant="secondary" size="sm">Marketing workflow</ButtonLink>
            <ButtonLink href="/approvals" size="sm">Approvals{pending > 0 ? ` (${pending})` : ''}</ButtonLink>
          </>
        }
      />

      <section aria-label="Marketing objectives" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-12">
        {OBJECTIVES.map((o) => (
          <ObjectiveCard key={o.slug} objective={o} instances={instances.data?.types.find((t) => t.type === objectiveTypeForSlug(o.slug))} size={o.slug === 'remotion-videos' || o.slug === 'google-ads' ? 'lg' : 'md'} status={d || catalog.data || !catalog.isPending ? objectiveStatus(o.slug, d, catalog.data) : undefined} className={SPAN[o.slug]} />
        ))}
      </section>

      <RecommendationsPanel />

      <PerformanceStrip d={d} />

      <div className="grid gap-4 lg:grid-cols-2">
        <Resume summary={instances} />
        {d ? <InProgress d={d} /> : <Skeleton className="h-56 rounded-2xl" />}
        <Recommended d={d} catalog={catalog.data} />
        {d ? <ComingUp d={d} /> : <Skeleton className="h-56 rounded-2xl" />}
        {d ? <Activity d={d} /> : <Skeleton className="h-56 rounded-2xl" />}
      </div>

      <p className="text-xs text-muted">
        Counts come from your own records; nothing is estimated. <Link href="/command-center" className="text-primary hover:underline">Detailed Command Center</Link>
      </p>
    </PageContainer>
  );
}
