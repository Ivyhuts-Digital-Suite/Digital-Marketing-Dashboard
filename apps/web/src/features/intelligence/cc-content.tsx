'use client';

import Link from 'next/link';
import { ArrowRight, Clapperboard, Lightbulb, PenSquare } from 'lucide-react';
import { CONTENT_STATUS_LABELS, VIDEO_PROJECT_STATUS_LABELS, type ContentStatus, type VideoProjectStatus } from '@mp/shared';
import type { CommandCenterDto } from '@mp/types';
import { ButtonLink } from '@/components/ui/button';
import { Section, SectionNote } from '@/components/ui/section';
import { useWorkspace } from '@/lib/session';

interface Opportunity {
  id: string;
  topic: string;
  /** Where the idea came from, so it can be trusted or ignored. */
  source: string;
  sourceHref: string;
  strategyId?: string;
}

const brief = (o: Opportunity) => `/content-studio/briefs/new?topic=${encodeURIComponent(o.topic.slice(0, 200))}${o.strategyId ? `&strategyId=${o.strategyId}` : ''}`;
const day = (iso: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso.length === 10 ? `${iso}T12:00:00` : iso));

/** Content ideas found by the system, from existing intelligence only: content recommendations, trend ideas, strategy pillars. */
export function contentOpportunities(d: CommandCenterDto): Opportunity[] {
  const out: Opportunity[] = [];
  if (d.priorities.available)
    for (const r of d.priorities.items.filter((x) => x.category === 'CONTENT'))
      out.push({ id: `rec-${r.id}`, topic: r.title, source: 'Recommendation', sourceHref: '/intelligence/recommendations' });
  if (d.trends.available)
    for (const t of d.trends.items) for (const idea of t.explanation.contentIdeas.slice(0, 2)) out.push({ id: `trend-${t.id}-${idea}`, topic: idea, source: `Trend: ${t.title}`, sourceHref: '/intelligence/trends' });
  if (d.strategy.available && d.strategy.active)
    for (const p of d.strategy.active.pillars.slice(0, 3)) out.push({ id: `pillar-${p}`, topic: p, source: `Strategy pillar: ${d.strategy.active.title}`, sourceHref: `/intelligence/strategy/${d.strategy.active.id}`, strategyId: d.strategy.active.id });
  return out.slice(0, 6);
}

/** Ideas to create from, plus where content production stands. Creating opens the existing brief editor prefilled. */
export function ContentSection({ d }: { d: CommandCenterDto }) {
  const { can } = useWorkspace();
  const canCreate = can('content:create');
  const ideas = contentOpportunities(d);
  const c = d.content;
  return (
    <Section
      id="content"
      title="Content opportunities"
      description="Ideas the system found in your recommendations, trends and strategy. Start a brief in one click."
      href="/content-studio"
      linkLabel="Open Content Studio"
    >
      {ideas.length ? (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {ideas.map((o) => (
            <li key={o.id} className="flex flex-col rounded-xl border border-border bg-surface p-4 shadow-xs">
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary">
                  <Lightbulb className="size-4" aria-hidden />
                </span>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold leading-snug text-foreground">{o.topic}</h3>
                  <Link href={o.sourceHref} className="mt-0.5 block truncate text-xs text-muted hover:text-primary hover:underline">
                    {o.source}
                  </Link>
                </div>
              </div>
              <div className="mt-auto pt-3">
                {canCreate ? (
                  <ButtonLink href={brief(o)} size="sm" variant="secondary">
                    <PenSquare className="size-3.5" aria-hidden />
                    Start a brief
                  </ButtonLink>
                ) : (
                  <p className="text-xs text-subtle">Your role cannot create content.</p>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <SectionNote action={canCreate ? <ButtonLink href="/content-studio/create" size="sm" variant="secondary">Create content</ButtonLink> : undefined}>
          No content ideas yet. They appear when Autopilot finds a content recommendation, a trend with ideas, or you accept a strategy with content pillars.
        </SectionNote>
      )}

      {c.available && (
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <Link href="/content-studio/review" className="rounded-xl border border-border bg-surface p-4 shadow-xs transition-colors hover:border-border-strong">
            <p className="text-xs font-medium text-muted">Waiting for review</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{c.byStatus.PENDING_REVIEW ?? 0}</p>
            <p className="mt-1 truncate text-xs text-subtle">{c.pendingReview[0] ? `Next: ${c.pendingReview[0].title}` : `${CONTENT_STATUS_LABELS['DRAFT' as ContentStatus]}: ${c.byStatus.DRAFT ?? 0}`}</p>
          </Link>
          <Link href="/content-studio/calendar" className="rounded-xl border border-border bg-surface p-4 shadow-xs transition-colors hover:border-border-strong">
            <p className="text-xs font-medium text-muted">Scheduled next</p>
            <p className="mt-1 truncate text-sm font-semibold text-foreground">{c.upcoming[0] ? c.upcoming[0].title : 'Nothing scheduled'}</p>
            <p className="mt-1 text-xs text-subtle">{c.upcoming[0] ? day(c.upcoming[0].date) : 'Plan content in the calendar'}</p>
          </Link>
          <Link href={c.videos.recent[0] ? `/content-studio/video/${c.videos.recent[0].id}` : '/content-studio/video'} className="rounded-xl border border-border bg-surface p-4 shadow-xs transition-colors hover:border-border-strong">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted">
              <Clapperboard className="size-3.5" aria-hidden />
              Latest video
            </p>
            <p className="mt-1 truncate text-sm font-semibold text-foreground">{c.videos.recent[0]?.title ?? 'No video projects'}</p>
            <p className="mt-1 inline-flex items-center gap-1 text-xs text-subtle">
              {c.videos.recent[0] ? VIDEO_PROJECT_STATUS_LABELS[c.videos.recent[0].status as VideoProjectStatus] : 'Start a video'}
              <ArrowRight className="size-3" aria-hidden />
            </p>
          </Link>
        </div>
      )}
    </Section>
  );
}
