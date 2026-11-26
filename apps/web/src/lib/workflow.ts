import {
  BarChart3,
  Compass,
  Eye,
  FolderKanban,
  LineChart,
  Palette,
  Rocket,
  ShieldCheck,
  Target,
  type LucideIcon,
} from 'lucide-react';
import type { CommandCenterDto } from '@mp/types';

/**
 * The marketing lifecycle every page belongs to. Stages guide; they never lock: any stage can be
 * opened at any time and several can be active in parallel.
 */
export const STAGE_IDS = ['understand', 'discover', 'analyse', 'strategise', 'plan', 'create', 'review', 'execute', 'measure'] as const;
export type StageId = (typeof STAGE_IDS)[number];

export interface StageDef {
  id: StageId;
  title: string;
  /** Short label for the compact navigator. */
  short: string;
  icon: LucideIcon;
  /** One sentence: what this stage is for. */
  purpose: string;
  /** Every existing tool that belongs here (first = the primary one). Routes are unchanged. */
  tools: string[];
}

export const STAGES: StageDef[] = [
  {
    id: 'understand',
    title: 'Understand',
    short: 'Understand',
    icon: Compass,
    purpose: 'Establish what the AI knows about your business: profile, goals, audience, brand and market workbook.',
    tools: ['/intelligence/brain', '/intelligence/audience', '/content-studio/settings', '/intelligence/market-workbook', '/workspace/business'],
  },
  {
    id: 'discover',
    title: 'Discover',
    short: 'Discover',
    icon: Eye,
    purpose: 'See the external market: competitors, trends, audience needs and opportunities, each with its source and date.',
    tools: ['/research', '/intelligence/research', '/intelligence/competitors', '/intelligence/trends', '/intelligence/market-workbook'],
  },
  {
    id: 'analyse',
    title: 'Analyse',
    short: 'Analyse',
    icon: LineChart,
    purpose: 'Understand what is happening and why, across ads, campaigns, leads and pipeline.',
    tools: ['/intelligence/analytics', '/marketing-analytics', '/campaigns/google-ads', '/campaigns/meta-ads', '/intelligence/advanced', '/marketing-analytics/alerts', '/crm', '/crm/leads', '/crm/lead-sources', '/crm/pipeline', '/crm/deals', '/crm/contacts', '/crm/companies', '/crm/activities', '/crm/settings', '/intelligence/audience'],
  },
  {
    id: 'strategise',
    title: 'Strategise',
    short: 'Strategise',
    icon: Target,
    purpose: 'Turn discovery and analysis into evidence-based marketing direction you can review and approve.',
    tools: ['/intelligence/strategy'],
  },
  {
    id: 'plan',
    title: 'Plan',
    short: 'Plan',
    icon: FolderKanban,
    purpose: 'Convert approved strategies into prioritised actions, briefs and a content calendar.',
    tools: ['/intelligence/recommendations', '/intelligence/optimization', '/content-studio/briefs', '/content-studio/calendar'],
  },
  {
    id: 'create',
    title: 'Create',
    short: 'Create',
    icon: Palette,
    purpose: 'Produce the assets the plan calls for: copy, images, blogs and SOP-governed videos, on brand.',
    tools: ['/content-studio', '/content-studio/video', '/content-studio/library'],
  },
  {
    id: 'review',
    title: 'Review & Approve',
    short: 'Review',
    icon: ShieldCheck,
    purpose: 'One place for every pending decision: strategies, recommendations, content, videos and budget changes.',
    tools: ['/approvals', '/content-studio/review', '/intelligence/optimization/actions'],
  },
  {
    id: 'execute',
    title: 'Execute',
    short: 'Execute',
    icon: Rocket,
    purpose: 'Carry out approved work and track what was scheduled, executed, failed or published by hand.',
    tools: ['/campaigns', '/campaigns/google-ads', '/campaigns/meta-ads', '/campaigns/budget', '/content-studio/calendar', '/workspace/integrations'],
  },
  {
    id: 'measure',
    title: 'Measure & Learn',
    short: 'Measure',
    icon: BarChart3,
    purpose: 'Compare outcomes with objectives and feed verified learnings back into the next cycle.',
    tools: ['/reports', '/reports/scheduled', '/crm/reports', '/marketing-analytics', '/intelligence/brain'],
  },
];

export const STAGE_BY_ID = Object.fromEntries(STAGES.map((s) => [s.id, s])) as Record<StageId, StageDef>;
export const isStageId = (value: string): value is StageId => (STAGE_IDS as readonly string[]).includes(value);

/**
 * The stage a route primarily belongs to. Longest matching prefix wins, so `/crm/reports`
 * (Measure) beats `/crm` (Analyse). Routes outside the lifecycle (workspace, assistant) return null.
 */
const ROUTE_STAGE: Array<[string, StageId]> = [
  ['/intelligence/brain', 'understand'],
  ['/intelligence/audience', 'understand'],
  ['/intelligence/market-workbook', 'understand'],
  ['/content-studio/settings', 'understand'],
  ['/workspace/business', 'understand'],
  ['/research', 'discover'],
  ['/intelligence/research', 'discover'],
  ['/intelligence/competitors', 'discover'],
  ['/intelligence/trends', 'discover'],
  ['/marketing-analytics', 'analyse'],
  ['/intelligence/analytics', 'analyse'],
  ['/intelligence/advanced', 'analyse'],
  ['/campaigns/google-ads', 'analyse'],
  ['/campaigns/meta-ads', 'analyse'],
  ['/crm', 'analyse'],
  ['/intelligence/strategy', 'strategise'],
  ['/intelligence/recommendations', 'plan'],
  ['/intelligence/optimization', 'plan'],
  ['/content-studio/briefs', 'plan'],
  ['/content-studio/calendar', 'plan'],
  ['/content-studio', 'create'],
  ['/content-studio/review', 'review'],
  ['/intelligence/optimization/actions', 'review'],
  ['/approvals', 'review'],
  ['/campaigns', 'execute'],
  ['/campaigns/budget', 'execute'],
  ['/reports', 'measure'],
  ['/crm/reports', 'measure'],
  ['/intelligence/activity', 'measure'],
];

export function stageForPath(pathname: string): StageId | null {
  const workflow = /^\/workflow\/([a-z]+)/.exec(pathname);
  if (workflow && isStageId(workflow[1]!)) return workflow[1];
  let best: [string, StageId] | null = null;
  for (const entry of ROUTE_STAGE) {
    if ((pathname === entry[0] || pathname.startsWith(`${entry[0]}/`)) && (!best || entry[0].length > best[0].length)) best = entry;
  }
  return best?.[1] ?? null;
}

// ── Live stage status, derived only from the Command Center payload ─────────

export type StageState = 'complete' | 'active' | 'attention' | 'not-started' | 'unavailable';

export interface StageStatus {
  id: StageId;
  state: StageState;
  /** Decisions that wait for a person in this stage. */
  pending: number;
  /** A one-line, factual summary (never an invented number). */
  headline: string;
  /** 0–100 where a real ratio exists, otherwise null. */
  progress: number | null;
}

export interface NextStep {
  stage: StageId;
  title: string;
  why: string;
  label: string;
  href: string;
  tone: 'critical' | 'decision' | 'guidance';
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const sum = (values: Array<number | undefined>) => values.reduce<number>((a, b) => a + (b ?? 0), 0);

/** Decisions waiting across every approval flow (one place to count them). */
export function pendingDecisions(d: CommandCenterDto) {
  const a = d.autopilot.available ? d.autopilot.awaitingApproval : null;
  const content = d.content.available ? d.content.pendingReview.length : 0;
  const videos = d.content.available ? (d.content.videos.byStatus.IN_REVIEW ?? 0) : 0;
  const images = d.content.available ? d.content.images.awaitingApproval : 0;
  return {
    strategies: a?.strategies ?? 0,
    recommendations: a?.recommendations ?? 0,
    optimization: a?.optimizationActions ?? 0,
    research: a?.research ?? 0,
    analyses: a?.analyses ?? 0,
    content: content + images,
    videos,
    total: sum([a?.strategies, a?.recommendations, a?.optimizationActions, content, images, videos]),
  };
}

export function deriveStages(d: CommandCenterDto): Record<StageId, StageStatus> {
  const p = pendingDecisions(d);
  const out = {} as Record<StageId, StageStatus>;

  // Understand
  if (d.business.available) {
    const { filled, total } = d.business.profileCompleteness;
    const missing = total - filled;
    const progress = total > 0 ? Math.round((filled / total) * 100) : null;
    out.understand = {
      id: 'understand',
      state: missing === 0 && d.business.objectives.length > 0 ? 'complete' : filled === 0 ? 'not-started' : 'attention',
      pending: 0,
      progress,
      headline: missing === 0 ? `${d.business.name} profile is complete` : `${filled} of ${total} profile sections filled`,
    };
  } else out.understand = { id: 'understand', state: 'unavailable', pending: 0, progress: null, headline: d.business.reason };

  // Discover
  if (d.competitors.available && d.trends.available) {
    const tracked = d.competitors.tracked;
    const trends = d.trends.items.length;
    out.discover = {
      id: 'discover',
      state: p.research > 0 ? 'attention' : tracked + trends === 0 ? 'not-started' : 'active',
      pending: p.research,
      progress: null,
      headline: tracked + trends === 0 ? 'No competitors tracked and no trends found yet' : `${plural(tracked, 'competitor')} tracked, ${plural(trends, 'trend')} found`,
    };
  } else out.discover = { id: 'discover', state: 'unavailable', pending: 0, progress: null, headline: !d.competitors.available ? d.competitors.reason : !d.trends.available ? d.trends.reason : '' };

  // Analyse
  if (d.campaigns.available) {
    const ci = d.campaigns.intelligence;
    const critical = ci.findings.filter((f) => f.severity === 'critical').length;
    const warnings = ci.findings.filter((f) => f.severity === 'warning').length;
    out.analyse = {
      id: 'analyse',
      state: !ci.available ? 'not-started' : critical + warnings + p.analyses > 0 ? 'attention' : 'active',
      pending: p.analyses,
      progress: null,
      headline: !ci.available ? (ci.reason ?? 'Connect an ad account to analyse performance') : ci.findings.length === 0 ? 'No notable changes in the last period' : `${plural(ci.findings.length, 'finding')}${critical ? `, ${critical} critical` : ''}`,
    };
  } else out.analyse = { id: 'analyse', state: 'unavailable', pending: 0, progress: null, headline: d.campaigns.reason };

  // Strategise
  if (d.strategy.available) {
    const active = d.strategy.active;
    out.strategise = {
      id: 'strategise',
      state: p.strategies > 0 || active?.outdated ? 'attention' : active ? 'complete' : 'not-started',
      pending: p.strategies,
      progress: null,
      headline: active ? (active.outdated ? `“${active.title}” may be out of date` : `Approved: “${active.title}”`) : p.strategies > 0 ? `${plural(p.strategies, 'strategy', 'strategies')} awaiting review` : 'No approved strategy yet',
    };
  } else out.strategise = { id: 'strategise', state: 'unavailable', pending: 0, progress: null, headline: d.strategy.reason };

  // Plan
  if (d.strategy.available) {
    const r = d.strategy.recommendations;
    const outdatedBriefs = d.content.available ? d.content.briefs.outdated : 0;
    out.plan = {
      id: 'plan',
      state: r.pendingReview + outdatedBriefs > 0 ? 'attention' : r.accepted > 0 ? 'active' : 'not-started',
      pending: r.pendingReview,
      progress: null,
      headline: r.accepted + r.pendingReview === 0 ? 'No planned actions yet' : `${r.accepted} approved, ${r.pendingReview} awaiting review${outdatedBriefs ? `, ${plural(outdatedBriefs, 'brief')} outdated` : ''}`,
    };
  } else out.plan = { id: 'plan', state: 'unavailable', pending: 0, progress: null, headline: d.strategy.reason };

  // Create
  if (d.content.available) {
    const c = d.content;
    const total = sum(Object.values(c.byStatus));
    const videos = sum(Object.values(c.videos.byStatus));
    const drafts = c.byStatus.DRAFT ?? 0;
    const failed = (c.videos.byStatus.PLAN_FAILED ?? 0) + (c.videos.byStatus.RENDER_FAILED ?? 0);
    out.create = {
      id: 'create',
      state: failed > 0 ? 'attention' : total + videos === 0 ? 'not-started' : drafts + c.briefs.ready > 0 ? 'active' : 'complete',
      pending: 0,
      progress: null,
      headline: total + videos === 0 ? 'No content or videos yet' : `${plural(total, 'content item')}, ${plural(videos, 'video')}${c.briefs.ready ? `, ${plural(c.briefs.ready, 'brief')} ready` : ''}`,
    };
  } else out.create = { id: 'create', state: 'unavailable', pending: 0, progress: null, headline: d.content.reason };

  // Review
  out.review = {
    id: 'review',
    state: p.total > 0 ? 'attention' : 'complete',
    pending: p.total,
    progress: null,
    headline: p.total === 0 ? 'Nothing is waiting for a decision' : `${plural(p.total, 'decision')} waiting`,
  };

  // Execute
  if (d.content.available) {
    const s = d.content.byStatus;
    const scheduled = (s.SCHEDULED ?? 0) + (s.APPROVED ?? 0);
    out.execute = {
      id: 'execute',
      state: scheduled > 0 ? 'active' : (s.PUBLISHED ?? 0) > 0 ? 'complete' : 'not-started',
      pending: 0,
      progress: null,
      headline: scheduled > 0 ? `${plural(scheduled, 'item')} approved or scheduled` : 'Nothing approved for execution yet',
    };
  } else out.execute = { id: 'execute', state: 'unavailable', pending: 0, progress: null, headline: d.content.reason };

  // Measure
  if (d.measurement.available) {
    const m = d.measurement;
    out.measure = {
      id: 'measure',
      state: m.published.count > 0 || (m.crm.leads ?? 0) > 0 ? 'active' : 'not-started',
      pending: 0,
      progress: null,
      headline: m.crm.leads !== null ? `${plural(m.crm.leads, 'lead')} recorded, ${plural(m.published.count, 'item')} published` : `${plural(m.published.count, 'item')} published`,
    };
  } else out.measure = { id: 'measure', state: 'unavailable', pending: 0, progress: null, headline: d.measurement.reason };

  return out;
}

/** 0–100 share of lifecycle stages that are complete or in active use (not-started and unavailable do not count). */
export function lifecycleProgress(stages: Record<StageId, StageStatus>) {
  const done = STAGE_IDS.filter((id) => stages[id].state === 'complete' || stages[id].state === 'active').length;
  return { done, total: STAGE_IDS.length, percent: Math.round((done / STAGE_IDS.length) * 100) };
}

/**
 * "What should we do next?" Urgent issues first, then waiting decisions, then the earliest
 * lifecycle gap. Always a real route; the reason is drawn from the same payload.
 */
export function nextStep(d: CommandCenterDto): NextStep {
  const stages = deriveStages(d);
  const p = pendingDecisions(d);

  const critical = d.attention.find((a) => a.severity === 'critical');
  if (critical) return { stage: 'analyse', tone: 'critical', title: critical.title, why: critical.explanation.whyItMatters || critical.explanation.what, label: 'Investigate', href: critical.href };

  if (p.total > 0) {
    return { stage: 'review', tone: 'decision', title: `${plural(p.total, 'decision')} waiting for you`, why: 'Approved work cannot move forward until it is reviewed. Nothing is executed without your approval.', label: 'Review decisions', href: '/approvals' };
  }

  if (stages.understand.state === 'not-started' || stages.understand.state === 'attention') {
    return { stage: 'understand', tone: 'guidance', title: 'Complete your business profile', why: 'Every later stage uses this context. The more the AI knows, the fewer questions it asks.', label: 'Open Marketing Brain', href: '/intelligence/brain' };
  }
  if (d.strategy.available && d.strategy.active?.outdated) {
    return { stage: 'strategise', tone: 'guidance', title: 'Your approved strategy may be out of date', why: d.strategy.active.outdated.reasons[0]?.summary ?? 'Market or performance intelligence changed since it was approved.', label: 'Review strategy', href: `/intelligence/strategy/${d.strategy.active.id}` };
  }
  if (stages.discover.state === 'not-started') {
    return { stage: 'discover', tone: 'guidance', title: 'Discover your market', why: 'Track competitors and trends so strategy is built on evidence, not guesses.', label: 'Open Discover', href: '/workflow/discover' };
  }
  if (stages.strategise.state === 'not-started') {
    return { stage: 'strategise', tone: 'guidance', title: 'Create your first strategy', why: 'A strategy turns research and performance data into direction the whole plan can follow.', label: 'Open Strategise', href: '/workflow/strategise' };
  }
  if (d.strategy.available && d.strategy.recommendations.accepted > 0 && d.content.available && sum(Object.values(d.content.byStatus)) + sum(Object.values(d.content.videos.byStatus)) === 0) {
    return { stage: 'create', tone: 'guidance', title: 'Create the assets your plan calls for', why: `${plural(d.strategy.recommendations.accepted, 'approved action')} can now be produced.`, label: 'Open Create', href: '/workflow/create' };
  }
  if (d.content.available && (d.content.byStatus.DRAFT ?? 0) + d.content.briefs.ready > 0) {
    return { stage: 'create', tone: 'guidance', title: 'Finish and submit your drafts', why: `${plural((d.content.byStatus.DRAFT ?? 0) + d.content.briefs.ready, 'draft or ready brief')} can move to review.`, label: 'Open Create', href: '/workflow/create' };
  }
  if (stages.measure.state === 'active') {
    return { stage: 'measure', tone: 'guidance', title: 'Review what worked', why: 'Compare outcomes with your objectives and carry the learnings into the next cycle.', label: 'Open Measure & Learn', href: '/workflow/measure' };
  }
  return { stage: 'analyse', tone: 'guidance', title: 'Check how your marketing is performing', why: 'Connect an ad account or add leads so the system can analyse real results.', label: 'Open Analyse', href: '/workflow/analyse' };
}

export const STATE_LABEL: Record<StageState, string> = {
  complete: 'In good shape',
  active: 'In progress',
  attention: 'Needs attention',
  'not-started': 'Not started',
  unavailable: 'Unavailable',
};
