'use client';

import Link from 'next/link';
import { ArrowLeft, Hammer, Lock } from 'lucide-react';
import { cn } from '@/lib/cn';
import { OBJECTIVE_BY_SLUG, type ObjectiveSlug } from '@/lib/objectives';
import { useWorkspace } from '@/lib/session';
import { PageContainer } from '@/components/layout/page';
import { Badge, Skeleton } from '@/components/ui/primitives';
import { EmptyState } from '@/components/ui/states';
import { useIntegrationCatalog } from '@/features/workspace/queries';
import { useWorkflow } from '@/features/workflow/use-workflow';
import { ToolLinkCard } from '@/features/workflow/ui';
import { formatDay } from '@/features/analytics/format';
import { objectiveTypeForSlug } from '@mp/shared';
import { useObjectiveSummary } from './instances/api';
import { InstanceList } from './instances/instance-list';
import { inProgressWork, objectiveStatus, upcomingWork } from './status';
import { ACCENT, ObjectiveArt } from './visuals';

const FOUNDATION = {
  ready: { tone: 'success', label: 'Production tools ready', note: 'The tools below already run this objective end to end. The dedicated workspace will bring them into one guided flow.' },
  partial: { tone: 'primary', label: 'Partly supported', note: 'Some of this objective is covered by existing tools, listed below. The dedicated workspace will close the gaps.' },
  none: { tone: 'neutral', label: 'Not built yet', note: 'Nothing in the product produces this yet. The links below are the closest supporting tools; the workspace itself comes in a later phase.' },
} as const;

/**
 * The single, config-driven workspace shell behind every /objectives/[objective] route. It is
 * deliberately honest: it shows live status and the existing tools that serve the objective, and
 * lists what the dedicated workspace will add, without pretending that workspace already exists.
 */
export function ObjectiveWorkspace({ slug }: { slug: ObjectiveSlug }) {
  const o = OBJECTIVE_BY_SLUG[slug];
  const a = ACCENT[o.accent];
  const { can } = useWorkspace();
  const { data: d, isPending } = useWorkflow();
  const catalog = useIntegrationCatalog();
  const summary = useObjectiveSummary();
  const allowed = !o.permission || can(o.permission);

  if (!allowed) {
    return (
      <PageContainer>
        <EmptyState icon={Lock} title={`${o.title} is not available to your role`} description="Ask an organization admin for access if you need this objective." action={<Link href="/dashboard" className="text-sm font-medium text-primary hover:underline">Back to the Objective Center</Link>} />
      </PageContainer>
    );
  }

  const counts = summary.data?.types.find((t) => t.type === objectiveTypeForSlug(o.slug));
  const base = objectiveStatus(slug, d, catalog.data);
  // Objectives you started here are the truest account of this workspace, so they lead the status.
  const status = counts && counts.active > 0
    ? { ...base, headline: `${counts.active} in progress${counts.waitingReview ? `, ${counts.waitingReview} waiting for review` : ''}`, active: counts.active, waiting: counts.waitingReview }
    : base;
  const tools = o.tools.filter((t) => !t.permission || can(t.permission));
  const work = d ? inProgressWork(d).filter((w) => w.objective === slug) : [];
  const planned = d ? upcomingWork(d).filter((u) => u.objective === slug).slice(0, 4) : [];
  const f = FOUNDATION[o.foundation];

  return (
    <PageContainer className="max-w-350 space-y-6">
      <Link href="/dashboard" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden />
        Objective Center
      </Link>

      <header className={cn('grid items-center gap-5 overflow-hidden rounded-3xl border border-border p-5 sm:p-6 md:grid-cols-[1fr_16rem]', a.soft, a.text)}>
        <div className="text-foreground">
          <span className={cn('flex size-10 items-center justify-center rounded-xl bg-surface shadow-card', a.text)}>
            <o.icon className="size-5" aria-hidden />
          </span>
          <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-muted">Objective</p>
          <h1 className="text-2xl font-semibold tracking-tight">{o.title}</h1>
          <p className="mt-1 max-w-xl text-lg leading-snug">{o.outcome}</p>
          <p className="mt-1 text-sm text-muted">{o.description}</p>
        </div>
        <ObjectiveArt composition={o.composition} className="hidden max-h-40 md:block" />
      </header>

      {slug === 'blogs' && can('content:create') && (
        <Link href="/objectives/blogs/discover" className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface p-4 shadow-card hover:border-border-strong">
          <span>
            <span className="block text-sm font-semibold">Find blog opportunities</span>
            <span className="text-xs text-muted">Topics built from your market, intake dates, Ivyhuts data, competitor scans and existing content.</span>
          </span>
          <span className="text-sm font-medium text-primary">Discover</span>
        </Link>
      )}

      {slug === 'remotion-videos' && can('content:create') && (
        <Link href="/objectives/remotion-videos/discover" className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface p-4 shadow-card hover:border-border-strong">
          <span>
            <span className="block text-sm font-semibold">Find video opportunities</span>
            <span className="text-xs text-muted">Topics built from your market, intake dates, Ivyhuts data, competitor video ads and existing content.</span>
          </span>
          <span className="text-sm font-medium text-primary">Discover</span>
        </Link>
      )}

      {slug === 'ugc-videos' && can('content:create') && (
        <Link href="/objectives/ugc-videos/discover" className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface p-4 shadow-card hover:border-border-strong">
          <span>
            <span className="block text-sm font-semibold">Find UGC opportunities</span>
            <span className="text-xs text-muted">Creator-led video ideas built from your market, intake dates, Ivyhuts data, competitor video ads and existing content.</span>
          </span>
          <span className="text-sm font-medium text-primary">Discover</span>
        </Link>
      )}

      {slug === 'linkedin-content' && can('content:create') && (
        <Link href="/objectives/linkedin-content/discover" className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface p-4 shadow-card hover:border-border-strong">
          <span>
            <span className="block text-sm font-semibold">Find LinkedIn opportunities</span>
            <span className="text-xs text-muted">Posts and carousels built from your market, intake dates, Ivyhuts data, competitor scans and existing blog or video content you could repurpose.</span>
          </span>
          <span className="text-sm font-medium text-primary">Discover</span>
        </Link>
      )}

      {slug === 'meta-campaigns' && can('campaigns:update') && (
        <Link href="/objectives/meta-campaigns/discover" className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface p-4 shadow-card hover:border-border-strong">
          <span>
            <span className="block text-sm font-semibold">Find campaign opportunities</span>
            <span className="text-xs text-muted">Campaign ideas built from your results, market, intake dates, Ivyhuts data, competitor scans, public Meta ads and existing content.</span>
          </span>
          <span className="text-sm font-medium text-primary">Discover</span>
        </Link>
      )}

      {slug === 'google-ads' && can('campaigns:update') && (
        <Link href="/objectives/google-ads/discover" className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface p-4 shadow-card hover:border-border-strong">
          <span>
            <span className="block text-sm font-semibold">Find search opportunities</span>
            <span className="text-xs text-muted">Search campaign ideas built from your results, past search terms, market, intake dates, Ivyhuts data, competitor scans and existing content.</span>
          </span>
          <span className="text-sm font-medium text-primary">Discover</span>
        </Link>
      )}

      <InstanceList type={objectiveTypeForSlug(o.slug)!} />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <section aria-label="Current status" className="rounded-2xl border border-border bg-surface p-4 shadow-card sm:p-5">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold tracking-tight">Where it stands</h2>
            <Badge tone={f.tone}>{f.label}</Badge>
          </div>
          {isPending && !d ? (
            <Skeleton className="h-16 rounded-xl" />
          ) : (
            <p className="text-xl font-semibold tracking-tight">{status.headline}</p>
          )}
          {status.active !== null && (
            <p className="mt-1 text-sm text-muted">
              {status.active} active{status.waiting > 0 ? `, ${status.waiting} waiting for a decision` : ''}
            </p>
          )}
          <p className="mt-3 text-sm text-muted">{f.note}</p>

          {(work.length > 0 || planned.length > 0) && (
            <div className="mt-4 border-t border-border pt-3">
              <h3 className="mb-2 text-xs font-medium text-muted">Open work</h3>
              <ul className="divide-y divide-border">
                {work.map((w) => (
                  <li key={w.id}>
                    <Link href={w.href} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-primary">
                      <span className="truncate">{w.title}</span>
                      <Badge tone={w.attention ? 'warning' : 'neutral'}>{w.status}</Badge>
                    </Link>
                  </li>
                ))}
                {planned.map((u) => (
                  <li key={u.id}>
                    <Link href={u.href} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-primary">
                      <span className="truncate">{u.title}</span>
                      <span className="shrink-0 text-xs text-muted">Planned {formatDay(u.date.slice(0, 10))}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section aria-label="Next phase" className="rounded-2xl border border-dashed border-border-strong bg-surface-muted p-4 sm:p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
            <Hammer className="size-4 text-muted" aria-hidden />
            Coming in the guided workspace
          </h2>
          <ul className="mt-3 space-y-2 text-sm text-muted">
            {o.upcoming.map((u) => (
              <li key={u} className="flex gap-2">
                <span aria-hidden className={cn('mt-2 size-1.5 shrink-0 rounded-full', a.bar)} />
                {u}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section aria-labelledby="tools-title">
        <h2 id="tools-title" className="mb-1 text-base font-semibold tracking-tight">Start with what already works</h2>
        <p className="mb-3 text-sm text-muted">These existing tools are unchanged and serve this objective today.</p>
        {tools.length === 0 ? (
          <p className="text-sm text-muted">None of the supporting tools are available to your role.</p>
        ) : (
          <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
            {tools.map((t) => (
              <ToolLinkCard key={t.href} href={t.href} title={t.title} description={t.hint} />
            ))}
          </div>
        )}
      </section>
    </PageContainer>
  );
}
