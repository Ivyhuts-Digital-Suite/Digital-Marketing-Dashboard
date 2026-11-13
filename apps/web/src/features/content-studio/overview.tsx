'use client';

import Link from 'next/link';
import { ArrowRight, CalendarDays, ClipboardList, FilePlus2, Sparkles } from 'lucide-react';
import { CONTENT_PLATFORM_LABELS, CONTENT_STATUS_LABELS, type ContentStatus } from '@mp/shared';
import type { ContentListItemDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { ButtonLink } from '@/components/ui/button';
import { Alert, Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { useOverview } from './api';
import { AvailabilityList, ContentNoAccess, ContentStatusBadge, ContentTabs, dateShort, FormatLabel, GeneratorNotice, Section } from './shared';

const PIPELINE: ContentStatus[] = ['DRAFT', 'CHANGES_REQUESTED', 'PENDING_REVIEW', 'APPROVED', 'SCHEDULED', 'PUBLISHED'];

export function ItemRows({ items, empty }: { items: ContentListItemDto[]; empty: string }) {
  if (!items.length) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-border">
      {items.map((i) => (
        <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
          <div className="min-w-0">
            <Link href={`/content-studio/${i.id}`} className="block truncate text-sm font-medium text-foreground hover:text-primary hover:underline">
              {i.title}
            </Link>
            <p className="text-xs">
              <FormatLabel platform={i.platform} format={i.format} />
              {i.owner && <span className="text-muted"> · {i.owner.name}</span>}
              <span className="text-subtle"> · updated {dateShort(i.updatedAt)}</span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {i.generationStatus === 'PENDING' && <span className="text-xs text-primary">Generating…</span>}
            {i.generationStatus === 'FAILED' && <span className="text-xs text-danger">Generation failed</span>}
            <ContentStatusBadge status={i.status} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ContentOverviewPage() {
  const { can } = useWorkspace();
  const overview = useOverview();
  if (!can('content:read'))
    return (
      <PageContainer>
        <ContentNoAccess />
      </PageContainer>
    );
  const o = overview.data;
  return (
    <PageContainer>
      <PageHeader
        title="Content Studio"
        description="Plan, create, review and schedule content grounded in your Marketing Brain, research, strategy and performance data."
        actions={
          can('content:create') && (
            <>
              <ButtonLink href="/content-studio/briefs/new" variant="secondary">
                <ClipboardList className="size-4" aria-hidden /> New brief
              </ButtonLink>
              <ButtonLink href="/content-studio/create">
                <FilePlus2 className="size-4" aria-hidden /> Create content
              </ButtonLink>
            </>
          )
        }
      />
      <ContentTabs />
      {overview.isError ? (
        <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
      ) : !o ? (
        <div className="grid gap-4 md:grid-cols-3">
          {[0, 1, 2].map((k) => (
            <Skeleton key={k} className="h-32" />
          ))}
        </div>
      ) : (
        <div className="space-y-5">
          <GeneratorNotice />
          {o.totals.all === 0 && o.briefs.draft + o.briefs.ready === 0 ? (
            <Section title="Get started">
              <EmptyState
                icon={Sparkles}
                title="No content yet"
                description="Start with a brief: state the objective and audience, and the studio collects supporting evidence from your marketing intelligence."
                action={can('content:create') ? <ButtonLink href="/content-studio/briefs/new">Create a brief</ButtonLink> : undefined}
              />
            </Section>
          ) : (
            <Section title="Production pipeline" description="Counts of your organization's content by status (archived excluded).">
              <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {PIPELINE.map((s) => (
                  <li key={s}>
                    <Link href={`/content-studio/library?status=${s}`} className="block rounded-lg border border-border p-3 hover:border-primary/40 hover:bg-surface-hover">
                      <span className="block text-2xl font-semibold tabular-nums text-foreground">{o.totals.byStatus[s] ?? 0}</span>
                      <span className="text-xs text-muted">{CONTENT_STATUS_LABELS[s]}</span>
                    </Link>
                  </li>
                ))}
              </ol>
              <p className="mt-3 text-xs text-muted">
                Briefs: {o.briefs.draft} draft · {o.briefs.ready} ready ·{' '}
                <Link href="/content-studio/briefs" className="text-primary hover:underline">
                  view briefs
                </Link>
                {Object.keys(o.totals.byPlatform).length > 0 && <> · By platform: {Object.entries(o.totals.byPlatform).map(([p, n]) => `${CONTENT_PLATFORM_LABELS[p as keyof typeof CONTENT_PLATFORM_LABELS]} ${n}`).join(', ')}</>}
              </p>
            </Section>
          )}

          <div className="grid gap-5 lg:grid-cols-2">
            <Section title="Waiting for review" action={<Link href="/content-studio/review" className="text-xs font-medium text-primary hover:underline">Review queue</Link>}>
              <ItemRows items={o.pendingReview} empty="Nothing is waiting for review." />
            </Section>
            <Section title="Recently updated" action={<Link href="/content-studio/library" className="text-xs font-medium text-primary hover:underline">Library</Link>}>
              <ItemRows items={o.recent} empty="No content yet." />
            </Section>
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            <Section title="Next 14 days" description="Internal calendar only — nothing is posted automatically." action={<Link href="/content-studio/calendar" className="text-xs font-medium text-primary hover:underline">Calendar</Link>}>
              {o.upcoming.length ? (
                <ul className="divide-y divide-border">
                  {o.upcoming.map((e) => (
                    <li key={e.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-foreground">{e.content ? <Link href={`/content-studio/${e.content.id}`} className="hover:text-primary hover:underline">{e.title}</Link> : e.title}</span>
                        <span className="text-xs text-muted">{CONTENT_PLATFORM_LABELS[e.platform]}{e.kind === 'PLAN' ? ' · planned slot' : ''}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1 text-xs text-muted">
                        <CalendarDays className="size-3.5" aria-hidden /> {dateShort(e.date)}
                        {e.time ? ` ${e.time}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted">Nothing scheduled in the next two weeks.</p>
              )}
            </Section>
            <Section title="Intelligence available to content" description="Sources the studio can use as evidence right now.">
              <AvailabilityList items={o.intelligence.filter((a) => !['BRIEF', 'REFERENCE', 'CONTENT_HISTORY'].includes(a.kind))} />
            </Section>
          </div>

          {o.opportunities.length > 0 && (
            <Section title="Content opportunities" description="Derived from your accepted strategy, sourced research and Marketing Brain — each says why it is suggested.">
              <ul className="divide-y divide-border">
                {o.opportunities.map((op) => (
                  <li key={op.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-foreground">{op.title}</span>
                      <span className="text-xs text-muted">{op.reason}</span>
                    </span>
                    {can('content:create') && (
                      <ButtonLink href={`/content-studio/briefs/new?topic=${encodeURIComponent(op.topic)}${op.platform ? `&platform=${op.platform}` : ''}${op.format ? `&format=${op.format}` : ''}${op.purpose ? `&purpose=${op.purpose}` : ''}`} variant="secondary" size="sm">
                        Brief this <ArrowRight className="size-3.5" aria-hidden />
                      </ButtonLink>
                    )}
                  </li>
                ))}
              </ul>
            </Section>
          )}
          <Alert tone="info">{o.publishing.reason}</Alert>
        </div>
      )}
    </PageContainer>
  );
}
