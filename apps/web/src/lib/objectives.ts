import { BriefcaseBusiness, Clapperboard, FileText, Megaphone, Mic, Search, type LucideIcon } from 'lucide-react';
import { PERMISSIONS, type Permission } from '@mp/shared';

/**
 * The six marketing objectives. One config drives the Objective Center cards, the sidebar,
 * the dedicated /objectives/[objective] workspace route and breadcrumbs, so they cannot drift apart.
 */
export const OBJECTIVE_SLUGS = ['remotion-videos', 'ugc-videos', 'blogs', 'meta-campaigns', 'linkedin-content', 'google-ads'] as const;
export type ObjectiveSlug = (typeof OBJECTIVE_SLUGS)[number];

/** Which live signal feeds an objective's status line. Each is derived from existing data only (see features/objectives/status.ts). */
export type ObjectiveSignal = 'videos' | 'blog' | 'linkedin' | 'meta' | 'google' | 'none';

export interface ObjectiveTool {
  title: string;
  href: string;
  /** Hidden from members without this permission. */
  permission?: Permission;
  /** One line: why you would open it for this objective. */
  hint: string;
}

export interface ObjectiveDef {
  slug: ObjectiveSlug;
  /** Sidebar and card title. */
  title: string;
  icon: LucideIcon;
  /** The result this objective produces, in the user's terms. */
  outcome: string;
  /** What it does, one short sentence. */
  description: string;
  /** Distinct visual identity: a CSS colour token and the composition used on the card. */
  accent: 'primary' | 'accent' | 'success' | 'meta' | 'google' | 'warning';
  composition: 'frames' | 'voices' | 'page' | 'audience' | 'network' | 'query';
  permission?: Permission;
  signal: ObjectiveSignal;
  /** The building blocks that already exist in the app and serve this objective today. */
  tools: ObjectiveTool[];
  /** What the dedicated workspace will deliver in a later phase. Shown honestly on the workspace page. */
  upcoming: string[];
  /** True when nothing in the product supports this objective yet. */
  foundation: 'ready' | 'partial' | 'none';
}

export const OBJECTIVES: ObjectiveDef[] = [
  {
    slug: 'remotion-videos',
    title: 'Remotion Videos',
    icon: Clapperboard,
    outcome: 'Publish-ready vertical videos that follow your brand SOP',
    description: 'Plan, quality-check and render videos from a brief.',
    accent: 'primary',
    composition: 'frames',
    permission: PERMISSIONS.CONTENT_READ,
    signal: 'videos',
    foundation: 'ready',
    tools: [
      { title: 'Video Production', href: '/content-studio/video', permission: PERMISSIONS.CONTENT_READ, hint: 'SOP-governed plan, QA, render and review' },
      { title: 'Briefs', href: '/content-studio/briefs', permission: PERMISSIONS.CONTENT_READ, hint: 'Objective, audience and evidence for a video' },
      { title: 'Review Queue', href: '/content-studio/review', permission: PERMISSIONS.CONTENT_READ, hint: 'Videos and content waiting for approval' },
    ],
    upcoming: ['A guided brief-to-render flow with one screen per step', 'Template and scene library', 'Render queue with per-video status'],
  },
  {
    slug: 'ugc-videos',
    title: 'UGC Videos',
    icon: Mic,
    outcome: 'Authentic creator-style videos that build trust with prospects',
    description: 'Scripts, creator briefs and testimonial-style video ideas.',
    accent: 'accent',
    composition: 'voices',
    permission: PERMISSIONS.CONTENT_READ,
    signal: 'none',
    foundation: 'none',
    tools: [
      { title: 'Briefs', href: '/content-studio/briefs', permission: PERMISSIONS.CONTENT_READ, hint: 'Start from the audience and message' },
      { title: 'Brand Guidelines', href: '/content-studio/settings', permission: PERMISSIONS.CONTENT_READ, hint: 'Voice and rules every script follows' },
      { title: 'Audience Intelligence', href: '/intelligence/audience', permission: PERMISSIONS.AUDIENCES_READ, hint: 'Who the creator should sound like' },
    ],
    upcoming: ['UGC script and creator-brief generator', 'Hook and testimonial angle library', 'Submission and approval tracking for creator footage'],
  },
  {
    slug: 'blogs',
    title: 'Blogs',
    icon: FileText,
    outcome: 'Search-ready articles that bring in organic traffic',
    description: 'Research a topic, draft the article and review it before it goes live.',
    accent: 'success',
    composition: 'page',
    permission: PERMISSIONS.CONTENT_READ,
    signal: 'blog',
    foundation: 'partial',
    tools: [
      { title: 'Blog drafts', href: '/content-studio/library?platform=BLOG', permission: PERMISSIONS.CONTENT_READ, hint: 'Every blog article in the library' },
      { title: 'Create content', href: '/content-studio/create', permission: PERMISSIONS.CONTENT_CREATE, hint: 'Draft a blog from a brief or from scratch' },
      { title: 'Content Calendar', href: '/content-studio/calendar', permission: PERMISSIONS.CONTENT_READ, hint: 'When each article is planned' },
    ],
    upcoming: ['Keyword and search-intent research step', 'Outline, draft and SEO check in one workspace', 'Publishing checklist'],
  },
  {
    slug: 'meta-campaigns',
    title: 'Meta Campaigns',
    icon: Megaphone,
    outcome: 'Facebook and Instagram ads that bring in qualified leads',
    description: 'Plan campaigns, approve the budget and prepare them for Ads Manager.',
    accent: 'meta',
    composition: 'audience',
    permission: PERMISSIONS.CAMPAIGNS_READ,
    signal: 'meta',
    foundation: 'partial',
    tools: [
      { title: 'Find opportunities', href: '/objectives/meta-campaigns/discover', permission: PERMISSIONS.CAMPAIGNS_UPDATE, hint: 'Campaign ideas from your market data and past results' },
      { title: 'Meta Ads analytics', href: '/campaigns/meta-ads', permission: PERMISSIONS.CAMPAIGNS_READ, hint: 'Ad sets, creatives, placements and audiences' },
      { title: 'Competitor ads', href: '/intelligence/competitors', permission: PERMISSIONS.INTELLIGENCE_READ, hint: 'Public Meta Ad Library history' },
      { title: 'Budget Management', href: '/campaigns/budget', permission: PERMISSIONS.CAMPAIGNS_READ, hint: 'Budgets against actual spend' },
    ],
    upcoming: ['Creating campaigns in Meta from here (today you create them in Ads Manager by hand)', 'Checking audiences and targeting options against your ad account', 'A/B test planning'],
  },
  {
    slug: 'linkedin-content',
    title: 'LinkedIn Content',
    icon: BriefcaseBusiness,
    outcome: 'Professional posts that build authority with decision makers',
    description: 'Posts and carousels written in your voice, reviewed before publishing.',
    accent: 'warning',
    composition: 'network',
    permission: PERMISSIONS.CONTENT_READ,
    signal: 'linkedin',
    foundation: 'partial',
    tools: [
      { title: 'Find opportunities', href: '/objectives/linkedin-content/discover', permission: PERMISSIONS.CONTENT_CREATE, hint: 'Posts and carousels from your market data and existing content' },
      { title: 'LinkedIn drafts', href: '/content-studio/library?platform=LINKEDIN', permission: PERMISSIONS.CONTENT_READ, hint: 'Every LinkedIn item in the library' },
      { title: 'Create content', href: '/content-studio/create', permission: PERMISSIONS.CONTENT_CREATE, hint: 'Draft a post or carousel' },
      { title: 'Market Trends', href: '/intelligence/trends', permission: PERMISSIONS.INTELLIGENCE_READ, hint: 'Topics worth posting about' },
    ],
    upcoming: ['Publishing to LinkedIn from here (today you publish by hand and record it)', 'LinkedIn analytics import (today you enter results by hand)', 'Weekly posting plan'],
  },
  {
    slug: 'google-ads',
    title: 'Google Ads / SEM',
    icon: Search,
    outcome: 'Search ads that capture people already looking for you',
    description: 'Plan search campaigns, approve the budget and prepare them for Google Ads.',
    accent: 'google',
    composition: 'query',
    permission: PERMISSIONS.CAMPAIGNS_READ,
    signal: 'google',
    foundation: 'partial',
    tools: [
      { title: 'Find opportunities', href: '/objectives/google-ads/discover', permission: PERMISSIONS.CAMPAIGNS_UPDATE, hint: 'Search ideas from your market data and past results' },
      { title: 'Google Ads analytics', href: '/campaigns/google-ads', permission: PERMISSIONS.CAMPAIGNS_READ, hint: 'Campaign types, keywords, search terms and locations' },
      { title: 'Optimization', href: '/intelligence/optimization', permission: PERMISSIONS.OPTIMIZATION_READ, hint: 'Evidence-backed budget proposals' },
      { title: 'Budget Management', href: '/campaigns/budget', permission: PERMISSIONS.CAMPAIGNS_READ, hint: 'Budgets against actual spend' },
    ],
    upcoming: ['Keyword volume and cost data (no keyword data provider is connected)', 'Creating campaigns in Google Ads from here (today you create them by hand)', 'Performance Max and other campaign types'],
  },
];

export const OBJECTIVE_BY_SLUG = Object.fromEntries(OBJECTIVES.map((o) => [o.slug, o])) as Record<ObjectiveSlug, ObjectiveDef>;
export const isObjectiveSlug = (value: string): value is ObjectiveSlug => (OBJECTIVE_SLUGS as readonly string[]).includes(value);
export const objectiveHref = (slug: ObjectiveSlug) => `/objectives/${slug}`;

/** The objective a pathname belongs to: its own workspace, or the existing tool that is that objective's home. */
export function objectiveForPath(pathname: string): ObjectiveSlug | null {
  const own = /^\/objectives\/([a-z-]+)/.exec(pathname);
  if (own && isObjectiveSlug(own[1]!)) return own[1];
  if (pathname === '/content-studio/video' || pathname.startsWith('/content-studio/video/')) return 'remotion-videos';
  if (pathname === '/campaigns/meta-ads') return 'meta-campaigns';
  if (pathname === '/campaigns/google-ads') return 'google-ads';
  return null;
}
