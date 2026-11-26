'use client';

import Link from 'next/link';
import { ArrowRight, CalendarDays, ClipboardList, FilePlus2, Sparkles } from 'lucide-react';
import { CONTENT_PLATFORM_LABELS, type ContentStatus } from '@mp/shared';
import type { ContentListItemDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { ButtonLink } from '@/components/ui/button';
import { Alert, Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { Disclosure } from '@/components/ui/disclosure';
import { InsightCard } from '@/components/ui/insight-card';
import { useOverview } from './api';
import { PipelineBar, UpcomingStrip } from './visuals';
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
            <Section title="Where your content stands" description="Every piece of content by status. Select a status to open it in the library.">
              <PipelineBar order={PIPELINE} counts={o.totals.byStatus} />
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
              <UpcomingStrip events={o.upcoming.map((e) => ({ id: e.id, title: e.title, date: e.date }))} />
              {o.upcoming.length ? (
                <ul className="mt-3 divide-y divide-border">
                  {o.upcoming.slice(0, 3).map((e) => (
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
                <p className="mt-3 text-sm text-muted">Nothing is scheduled in the next two weeks. Approved content can be placed on the calendar.</p>
              )}
            </Section>
            <Section title="What the studio knows" description="The marketing intelligence content is grounded in.">
              <Disclosure summary="Show the sources available right now">
                <AvailabilityList items={o.intelligence.filter((a) => !['BRIEF', 'REFERENCE', 'CONTENT_HISTORY'].includes(a.kind))} />
              </Disclosure>
            </Section>
          </div>

          {o.opportunities.length > 0 && (
            <Section title="Content worth making" description="Suggested from your approved strategy, research and Marketing Brain.">
              <ul className="grid gap-3 lg:grid-cols-2">
                {o.opportunities.slice(0, 4).map((op) => (
                  <li key={op.id}>
                    <InsightCard
                      kind="opportunity"
                      title={op.title}
                      why={op.reason}
                      action={
                        can('content:create') ? (
                          <ButtonLink size="sm" variant="secondary" href={`/content-studio/briefs/new?topic=${encodeURIComponent(op.topic)}${op.platform ? `&platform=${op.platform}` : ''}${op.format ? `&format=${op.format}` : ''}${op.purpose ? `&purpose=${op.purpose}` : ''}`}>
                            Start a brief <ArrowRight className="size-3.5" aria-hidden />
                          </ButtonLink>
                        ) : undefined
                      }
                    />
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
