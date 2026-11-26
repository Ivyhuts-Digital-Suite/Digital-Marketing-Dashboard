import type { CommandCenterDto, IntegrationCatalogEntryDto } from '@mp/types';
import { OBJECTIVES, objectiveHref, type ObjectiveSlug } from '@/lib/objectives';

/**
 * Everything the Objective Center shows about an objective is derived here from data the product
 * already holds (the Command Center payload and the integration catalog). Nothing is estimated:
 * where a number does not exist the field is null and the UI says so.
 */

const sum = (values: Array<number | undefined>) => values.reduce<number>((a, b) => a + (b ?? 0), 0);
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export type StatusTone = 'success' | 'warning' | 'danger' | 'neutral';

export interface ObjectiveStatus {
  /** One factual line, e.g. "2 videos in review". */
  headline: string;
  tone: StatusTone;
  /** Items being worked on (drafts, renders, items waiting). Null when it cannot be known. */
  active: number | null;
  /** Items waiting for a person's decision. */
  waiting: number;
}

const PLATFORM_OBJECTIVE: Record<string, ObjectiveSlug | undefined> = { BLOG: 'blogs', LINKEDIN: 'linkedin-content' };
const PROVIDER_OBJECTIVE = { META_ADS: 'meta-campaigns', GOOGLE_ADS: 'google-ads' } as const;

export function connectedAccounts(catalog: IntegrationCatalogEntryDto[] | undefined, provider: 'META_ADS' | 'GOOGLE_ADS'): number | null {
  if (!catalog) return null;
  return catalog.find((p) => p.provider === provider)?.connections.length ?? 0;
}

export function objectiveStatus(slug: ObjectiveSlug, d: CommandCenterDto | undefined, catalog: IntegrationCatalogEntryDto[] | undefined): ObjectiveStatus {
  const unknown: ObjectiveStatus = { headline: 'Status unavailable', tone: 'neutral', active: null, waiting: 0 };
  switch (slug) {
    case 'remotion-videos': {
      if (!d?.content.available) return unknown;
      const by = d.content.videos.byStatus;
      const total = sum(Object.values(by));
      const failed = (by.PLAN_FAILED ?? 0) + (by.RENDER_FAILED ?? 0);
      const waiting = by.IN_REVIEW ?? 0;
      const active = total - (by.APPROVED ?? 0);
      if (total === 0) return { headline: 'No videos yet', tone: 'neutral', active: 0, waiting: 0 };
      if (failed > 0) return { headline: `${count(failed, 'video')} failed`, tone: 'danger', active, waiting };
      if (waiting > 0) return { headline: `${count(waiting, 'video')} in review`, tone: 'warning', active, waiting };
      return { headline: `${count(total, 'video')}, ${by.APPROVED ?? 0} approved`, tone: 'success', active, waiting };
    }
    case 'blogs':
    case 'linkedin-content': {
      if (!d?.content.available) return unknown;
      const platform = slug === 'blogs' ? 'BLOG' : 'LINKEDIN';
      const waiting = d.content.pendingReview.filter((c) => c.platform === platform).length;
      const scheduled = d.content.upcoming.filter((c) => c.platform === platform).length;
      if (waiting > 0) return { headline: `${count(waiting, 'draft')} awaiting review`, tone: 'warning', active: waiting + scheduled, waiting };
      if (scheduled > 0) return { headline: `${scheduled} planned on the calendar`, tone: 'success', active: scheduled, waiting: 0 };
      return { headline: 'Nothing in progress', tone: 'neutral', active: 0, waiting: 0 };
    }
    case 'meta-campaigns':
    case 'google-ads': {
      const provider = slug === 'meta-campaigns' ? 'META_ADS' : 'GOOGLE_ADS';
      const n = connectedAccounts(catalog, provider);
      if (n === null) return unknown;
      if (n === 0) return { headline: 'No account connected', tone: 'neutral', active: 0, waiting: 0 };
      const findings = d?.campaigns.available ? d.campaigns.intelligence.findings.filter((f) => f.campaign?.provider === provider && (f.severity === 'critical' || f.severity === 'warning')) : [];
      if (findings.length > 0) return { headline: `${count(findings.length, 'issue')} found in your data`, tone: findings.some((f) => f.severity === 'critical') ? 'danger' : 'warning', active: null, waiting: 0 };
      return { headline: `${count(n, 'account')} connected`, tone: 'success', active: null, waiting: 0 };
    }
    case 'ugc-videos':
      return { headline: 'Workspace arrives in Phase 2', tone: 'neutral', active: null, waiting: 0 };
  }
}

export interface WorkItem {
  id: string;
  title: string;
  /** What kind of work it is, in plain words. */
  kind: string;
  status: string;
  href: string;
  objective: ObjectiveSlug | null;
  attention: boolean;
}

const VIDEO_STATUS: Record<string, string> = { DRAFT: 'Draft', PLANNING: 'Planning', PLANNED: 'Planned', PLAN_FAILED: 'Plan failed', RENDERING: 'Rendering', RENDERED: 'Rendered', RENDER_FAILED: 'Render failed', IN_REVIEW: 'In review', CHANGES_REQUESTED: 'Changes requested', APPROVED: 'Approved' };

/** Work that exists and is not finished: unapproved videos, drafts waiting for review, planned calendar items. */
export function inProgressWork(d: CommandCenterDto): WorkItem[] {
  if (!d.content.available) return [];
  const videos: WorkItem[] = d.content.videos.recent
    .filter((v) => v.status !== 'APPROVED')
    .map((v) => ({
      id: `video-${v.id}`,
      title: v.title,
      kind: 'Video',
      status: VIDEO_STATUS[v.status] ?? v.status,
      href: `/content-studio/video/${v.id}`,
      objective: 'remotion-videos',
      attention: v.status === 'PLAN_FAILED' || v.status === 'RENDER_FAILED' || v.status === 'IN_REVIEW' || v.status === 'CHANGES_REQUESTED',
    }));
  const review: WorkItem[] = d.content.pendingReview.map((c) => ({
    id: `content-${c.id}`,
    title: c.title,
    kind: c.platform === 'BLOG' ? 'Blog' : c.platform === 'LINKEDIN' ? 'LinkedIn post' : 'Post',
    status: 'Awaiting review',
    href: `/content-studio/${c.id}`,
    objective: PLATFORM_OBJECTIVE[c.platform] ?? null,
    attention: true,
  }));
  return [...videos, ...review];
}

export interface UpcomingItem {
  id: string;
  title: string;
  /** ISO date. */
  date: string;
  kind: string;
  href: string;
  objective: ObjectiveSlug | null;
}

/** Calendar entries that already exist, soonest first. */
export function upcomingWork(d: CommandCenterDto): UpcomingItem[] {
  if (!d.content.available) return [];
  return [...d.content.upcoming]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((u) => ({ id: u.id, title: u.title, date: u.date, kind: u.platform, href: u.contentId ? `/content-studio/${u.contentId}` : '/content-studio/calendar', objective: PLATFORM_OBJECTIVE[u.platform] ?? null }));
}

export interface Recommended {
  slug: ObjectiveSlug;
  /** Why, from the data. */
  reason: string;
  /** What opening it does. */
  cta: string;
}

/**
 * Objectives the data points at, most urgent first. Every entry carries the evidence that put it
 * here; with no signals the list is empty and the UI shows an empty state instead of a default pick.
 */
export function recommendedObjectives(d: CommandCenterDto | undefined, catalog: IntegrationCatalogEntryDto[] | undefined): Recommended[] {
  if (!d) return [];
  const out: Recommended[] = [];
  const add = (r: Recommended) => out.some((o) => o.slug === r.slug) || out.push(r);

  if (d.content.available) {
    const by = d.content.videos.byStatus;
    const failed = (by.PLAN_FAILED ?? 0) + (by.RENDER_FAILED ?? 0);
    if (failed > 0) add({ slug: 'remotion-videos', reason: `${count(failed, 'video')} failed to plan or render`, cta: 'Fix videos' });
    if ((by.IN_REVIEW ?? 0) > 0) add({ slug: 'remotion-videos', reason: `${count(by.IN_REVIEW ?? 0, 'video')} waiting for review`, cta: 'Review videos' });
  }
  if (d.campaigns.available && d.campaigns.intelligence.available) {
    for (const [provider, slug] of Object.entries(PROVIDER_OBJECTIVE)) {
      const hits = d.campaigns.intelligence.findings.filter((f) => f.campaign?.provider === provider && f.severity === 'critical');
      if (hits.length > 0 && (connectedAccounts(catalog, provider as 'META_ADS' | 'GOOGLE_ADS') ?? 0) > 0) add({ slug, reason: `${count(hits.length, 'critical issue')}: ${hits[0]!.title}`, cta: 'Investigate' });
    }
  }
  if (d.content.available) {
    const blog = d.content.pendingReview.filter((c) => c.platform === 'BLOG').length;
    if (blog > 0) add({ slug: 'blogs', reason: `${count(blog, 'blog draft')} awaiting review`, cta: 'Review drafts' });
    const li = d.content.pendingReview.filter((c) => c.platform === 'LINKEDIN').length;
    if (li > 0) add({ slug: 'linkedin-content', reason: `${count(li, 'LinkedIn draft')} awaiting review`, cta: 'Review drafts' });
  }
  if (d.trends.available && d.trends.items.length > 0) {
    const t = d.trends.items[0]!;
    add({ slug: 'linkedin-content', reason: `Trend found: ${t.title}`, cta: 'Turn it into a post' });
  }
  return out.slice(0, 3);
}

export const objectiveTitle = (slug: ObjectiveSlug) => OBJECTIVES.find((o) => o.slug === slug)!.title;
export const objectiveLink = objectiveHref;
