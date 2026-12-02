import { PERMISSIONS as P, type Permission } from '../rbac/permissions';

/**
 * Objective instances (Phase 2): a reusable workflow engine for marketing objectives. This file
 * holds the vocabulary shared by the API and the web app: objective types, workflow definitions
 * (versioned data, not code paths), statuses and the allowed state transitions.
 * Objective-specific production logic is NOT here; each later phase supplies its own step content.
 */

export const OBJECTIVE_TYPES = ['REMOTION_VIDEO', 'UGC_VIDEO', 'BLOG', 'META_CAMPAIGN', 'LINKEDIN_CONTENT', 'GOOGLE_ADS'] as const;
export type ObjectiveType = (typeof OBJECTIVE_TYPES)[number];

/** Objective types that take an uploaded standard operating procedure. */
export const OBJECTIVE_SOP_TYPES = ['BLOG', 'REMOTION_VIDEO', 'UGC_VIDEO', 'LINKEDIN_CONTENT'] as const;
export const OBJECTIVE_SOP_LIMITS = { fileBytes: 5 * 1024 * 1024, unpackedBytes: 10 * 1024 * 1024, minChars: 50, chars: 30_000 } as const;
export interface ObjectiveSopDto {
  fileName: string;
  sizeBytes: number;
  characters: number;
  uploadedAt: string;
  /** The text as it was read from the file, which is what the AI is given. */
  text: string;
}

export interface ObjectiveTypeDef {
  type: ObjectiveType;
  /** The Phase 1 route slug (/objectives/<slug>). */
  slug: string;
  label: string;
  /** What one instance is called ("video", "article", "campaign"). */
  noun: string;
  /** Existing permissions that govern instances of this type; no new role matrix. */
  permissions: { read: Permission; create: Permission; approve: Permission; manage: Permission };
}

const CONTENT = { read: P.CONTENT_READ, create: P.CONTENT_CREATE, approve: P.CONTENT_APPROVE, manage: P.CONTENT_MANAGE } as const;
const ADS = { read: P.CAMPAIGNS_READ, create: P.CAMPAIGNS_UPDATE, approve: P.CAMPAIGNS_BUDGET_UPDATE, manage: P.CAMPAIGNS_BUDGET_UPDATE } as const;

export const OBJECTIVE_TYPE_DEFS: Record<ObjectiveType, ObjectiveTypeDef> = {
  REMOTION_VIDEO: { type: 'REMOTION_VIDEO', slug: 'remotion-videos', label: 'Remotion Videos', noun: 'video', permissions: CONTENT },
  UGC_VIDEO: { type: 'UGC_VIDEO', slug: 'ugc-videos', label: 'UGC Videos', noun: 'video', permissions: CONTENT },
  BLOG: { type: 'BLOG', slug: 'blogs', label: 'Blogs', noun: 'article', permissions: CONTENT },
  META_CAMPAIGN: { type: 'META_CAMPAIGN', slug: 'meta-campaigns', label: 'Meta Campaigns', noun: 'campaign', permissions: ADS },
  LINKEDIN_CONTENT: { type: 'LINKEDIN_CONTENT', slug: 'linkedin-content', label: 'LinkedIn Content', noun: 'post series', permissions: CONTENT },
  GOOGLE_ADS: { type: 'GOOGLE_ADS', slug: 'google-ads', label: 'Google Ads / SEM', noun: 'campaign', permissions: ADS },
};

export const objectiveTypeForSlug = (slug: string): ObjectiveType | null => OBJECTIVE_TYPES.find((t) => OBJECTIVE_TYPE_DEFS[t].slug === slug) ?? null;

// ── Workflow definitions ─────────────────────────────────────────────────────────────────────

export interface WorkflowStepDef {
  /** Stable identifier inside a definition version (lower-case, a-z0-9-). */
  id: string;
  label: string;
  description: string;
  required: boolean;
  /** Steps that must be complete before this one can be completed. Default: the previous step. */
  dependsOn: string[];
  /** Output keys that must be non-empty for the step to be completed. Empty = no output needed. */
  criteria: string[];
  /** Which kind of specialised surface a later phase attaches here (the engine never reads it). */
  surface?: 'research' | 'strategy' | 'editor' | 'preview' | 'builder' | 'review' | 'publish' | 'measure' | 'selection' | 'upload';
}

export interface WorkflowDefinition {
  /** Workflow key; one per objective type today, a type may later have several. */
  key: string;
  type: ObjectiveType;
  /** Bumped whenever steps change. Instances keep the version they were created with. */
  version: number;
  label: string;
  steps: WorkflowStepDef[];
}

type Row = [id: string, label: string, description: string, opts?: { required?: boolean; surface?: WorkflowStepDef['surface']; criteria?: string[]; dependsOn?: string[] }];

/** Compact builder: a linear definition where each step depends on the one before it. */
function linear(rows: Row[]): WorkflowStepDef[] {
  return rows.map(([id, label, description, opts], i) => ({
    id,
    label,
    description,
    required: opts?.required ?? true,
    dependsOn: opts?.dependsOn ?? (i === 0 ? [] : [rows[i - 1]![0]]),
    criteria: opts?.criteria ?? [],
    ...(opts?.surface && { surface: opts.surface }),
  }));
}

const OPPORTUNITY: Row = ['opportunity', 'Opportunity', 'Decide what this is for and why now.', { surface: 'research' }];
const MEASUREMENT: Row = ['measurement', 'Measurement', 'Compare results with the goal and record what was learned.', { required: false, surface: 'measure' }];
const PUBLISHING: Row = ['publishing', 'Publishing', 'Prepare to publish. Nothing is published automatically.', { surface: 'publish' }];
const LAUNCH: Row = ['launch', 'Launch', 'Launch the campaign. Approval never launches it by itself.', { surface: 'publish' }];

/**
 * Illustrative sequences for the six objectives. Later phases replace or extend these by adding
 * a new version; existing instances keep the version (and step snapshot) they started with.
 */
export const WORKFLOW_DEFINITIONS: WorkflowDefinition[] = [
  {
    key: 'blog', type: 'BLOG', version: 1, label: 'Blog workflow',
    steps: linear([
      OPPORTUNITY,
      ['research', 'Research', 'Gather sourced facts and search intent.', { surface: 'research' }],
      ['strategy', 'Strategy', 'Angle, audience and outline.', { surface: 'strategy' }],
      ['creation', 'Creation', 'Write the article.', { surface: 'editor' }],
      ['review', 'Review', 'A person reviews and approves the draft.', { surface: 'review' }],
      PUBLISHING,
      MEASUREMENT,
    ]),
  },
  {
    // Version 2: the complete Blog workflow (Phase 4). Version 1 instances keep working unchanged.
    key: 'blog', type: 'BLOG', version: 2, label: 'Blog workflow',
    steps: linear([
      ['opportunity', 'Opportunity discovery', 'Choose the topic and the audience it is for.', { surface: 'research', criteria: ['opportunity'] }],
      ['research', 'Research', 'Gather sourced facts for this opportunity.', { surface: 'research', criteria: ['researchSessionIds'] }],
      ['strategy', 'Strategy', 'Angle, keywords, structure and call to action.', { surface: 'strategy', criteria: ['strategy'] }],
      ['creation', 'Blog creation', 'Write and refine the article.', { surface: 'editor', criteria: ['contentId'] }],
      ['seo', 'SEO optimization', 'Fix what search needs: metadata, structure, links.', { surface: 'editor', criteria: ['seoReviewed'] }],
      ['review', 'Review', 'A person reviews and approves the article. Approval never publishes it.', { surface: 'review', criteria: ['approval'] }],
      ['publishing', 'Publishing', 'Prepare, export or record publication. Nothing is published automatically.', { surface: 'publish', criteria: ['publication'] }],
      ['measurement', 'Measurement', 'Record how the article performed.', { required: false, surface: 'measure' }],
    ]),
  },
  {
    key: 'remotion-video', type: 'REMOTION_VIDEO', version: 1, label: 'Remotion video workflow',
    steps: linear([
      OPPORTUNITY,
      ['research', 'Research', 'Gather sourced facts.', { surface: 'research' }],
      ['strategy', 'Strategy', 'Concept, audience and message.', { surface: 'strategy' }],
      ['script', 'Script', 'Write the script.', { surface: 'editor' }],
      ['scene-planning', 'Scene planning', 'Plan each scene and its assets.', { surface: 'editor' }],
      ['production', 'Production', 'Render the video.', { surface: 'preview' }],
      ['review', 'Review', 'A person reviews and approves the video.', { surface: 'review' }],
      PUBLISHING,
      MEASUREMENT,
    ]),
  },
  {
    // Version 2: the complete Remotion video workflow (Phase 5). Version 1 instances keep working unchanged.
    key: 'remotion-video', type: 'REMOTION_VIDEO', version: 2, label: 'Remotion video workflow',
    steps: linear([
      ['opportunity', 'Opportunity discovery', 'Choose the video topic and the audience it is for.', { surface: 'research', criteria: ['opportunity'] }],
      ['research', 'Research', 'Gather sourced facts, competitor ad patterns and Ivyhuts data.', { surface: 'research', criteria: ['researchSessionIds'] }],
      ['strategy', 'Strategy', 'Message, hook, story, format and call to action.', { surface: 'strategy', criteria: ['strategy'] }],
      ['script', 'Script', 'Write the voice-over and on-screen text, with sources.', { surface: 'editor', criteria: ['script'] }],
      ['scene-planning', 'Scene planning', 'Turn the script into timed scenes and plan their assets.', { surface: 'editor', criteria: ['scenePlan'] }],
      ['production', 'Production', 'Render the video with Remotion and check the result.', { surface: 'preview', criteria: ['render'] }],
      ['review', 'Review', 'A person watches and approves the video. Approval never publishes it.', { surface: 'review', criteria: ['approval'] }],
      ['publishing', 'Publishing', 'Prepare, export or record publication. Nothing is published automatically.', { surface: 'publish', criteria: ['publication'] }],
      ['measurement', 'Measurement', 'Record how the video performed.', { required: false, surface: 'measure' }],
    ]),
  },
  {
    key: 'ugc-video', type: 'UGC_VIDEO', version: 1, label: 'UGC video workflow',
    steps: linear([
      OPPORTUNITY,
      ['research', 'Research', 'Gather sourced facts.', { surface: 'research' }],
      ['strategy', 'Strategy', 'Hook, angle and creator brief.', { surface: 'strategy' }],
      ['upload', 'Upload', 'Add creator footage.', { surface: 'upload' }],
      ['composition', 'Composition', 'Edit the footage together.', { surface: 'editor' }],
      ['review', 'Review', 'A person reviews and approves.', { surface: 'review' }],
      ['rendering', 'Rendering', 'Render the final video.', { surface: 'preview' }],
      PUBLISHING,
      MEASUREMENT,
    ]),
  },
  {
    // Version 2: the complete UGC workflow (Phase 6). Version 1 instances keep working unchanged.
    key: 'ugc-video', type: 'UGC_VIDEO', version: 2, label: 'UGC video workflow',
    steps: linear([
      ['opportunity', 'Opportunity discovery', 'Choose the UGC topic, creator type and audience.', { surface: 'research', criteria: ['opportunity'] }],
      ['research', 'Research', 'Gather sourced facts, competitor video ads and Ivyhuts data.', { surface: 'research', criteria: ['researchSessionIds'] }],
      ['strategy', 'Strategy', 'Message, creator style, hook, story and call to action.', { surface: 'strategy', criteria: ['strategy'] }],
      ['creator-brief', 'Creator brief', 'Tell the creator what to say, how to film it and what to avoid.', { surface: 'editor', criteria: ['brief'] }],
      ['footage', 'Footage upload', 'Upload the creator’s raw footage and choose the usable segments.', { surface: 'upload', criteria: ['footage'] }],
      ['composition', 'Composition', 'Compose the footage in a circular frame with text, graphics and a call to action.', { surface: 'editor', criteria: ['composition'] }],
      ['production', 'Production', 'Render the video with Remotion and check the result.', { surface: 'preview', criteria: ['render'] }],
      ['review', 'Review', 'A person watches and approves the video. Approval never publishes it.', { surface: 'review', criteria: ['approval'] }],
      ['publishing', 'Publishing', 'Prepare, export or record publication. Nothing is published automatically.', { surface: 'publish', criteria: ['publication'] }],
      ['measurement', 'Measurement', 'Record how the video performed.', { required: false, surface: 'measure' }],
    ]),
  },
  {
    key: 'linkedin-content', type: 'LINKEDIN_CONTENT', version: 1, label: 'LinkedIn content workflow',
    steps: linear([
      OPPORTUNITY,
      ['research', 'Research', 'Gather sourced facts and trends.', { surface: 'research' }],
      ['strategy', 'Strategy', 'Themes, cadence and audience.', { surface: 'strategy' }],
      ['creation', 'Creation', 'Write the posts.', { surface: 'editor' }],
      ['review', 'Review', 'A person reviews and approves.', { surface: 'review' }],
      PUBLISHING,
      MEASUREMENT,
    ]),
  },
  {
    // Version 2: the complete LinkedIn content workflow (Phase 7). Version 1 instances keep working unchanged.
    key: 'linkedin-content', type: 'LINKEDIN_CONTENT', version: 2, label: 'LinkedIn content workflow',
    steps: linear([
      ['opportunity', 'Opportunity discovery', 'Choose the topic, audience and format, or repurpose existing content.', { surface: 'research', criteria: ['opportunity'] }],
      ['research', 'Research', 'Gather sourced facts, competitor messaging and Ivyhuts data.', { surface: 'research', criteria: ['researchSessionIds'] }],
      ['strategy', 'Strategy', 'Audience, angle, key message, format, tone and call to action.', { surface: 'strategy', criteria: ['strategy'] }],
      ['creation', 'Content creation', 'Write the post or carousel and refine it.', { surface: 'editor', criteria: ['contentId'] }],
      ['design', 'Visual design', 'Design carousel pages or a supporting image. Skip for a text post.', { required: false, surface: 'editor' }],
      ['review', 'Review', 'A person reviews and approves the post. Approval never publishes it.', { surface: 'review', criteria: ['approval'] }],
      ['publishing', 'Publishing', 'Prepare, export or record publication. Nothing is published automatically.', { surface: 'publish', criteria: ['publication'] }],
      ['measurement', 'Measurement', 'Record how the post performed.', { required: false, surface: 'measure' }],
    ]),
  },
  {
    key: 'meta-campaign', type: 'META_CAMPAIGN', version: 1, label: 'Meta campaign workflow',
    steps: linear([
      OPPORTUNITY,
      ['research', 'Research', 'Market and competitor evidence.', { surface: 'research' }],
      ['country-selection', 'Country selection', 'Choose target countries.', { surface: 'selection' }],
      ['audience-planning', 'Audience planning', 'Define the audiences.', { surface: 'strategy' }],
      ['campaign-strategy', 'Campaign strategy', 'Objective, budget logic and creative direction.', { surface: 'strategy' }],
      ['builder', 'Builder', 'Assemble the campaign blueprint.', { surface: 'builder' }],
      ['review', 'Review', 'A person reviews and approves the blueprint.', { surface: 'review' }],
      LAUNCH,
      MEASUREMENT,
    ]),
  },
  {
    // Version 2: the complete Meta campaign planning workflow (Phase 8). Version 1 instances keep working unchanged.
    key: 'meta-campaign', type: 'META_CAMPAIGN', version: 2, label: 'Meta campaign workflow',
    steps: linear([
      ['opportunity', 'Opportunity discovery', 'Choose the campaign opportunity and why now.', { surface: 'research', criteria: ['opportunity'] }],
      ['research', 'Research', 'Market, audience, competitor and performance evidence.', { surface: 'research', criteria: ['researchSessionIds'] }],
      ['strategy', 'Campaign strategy', 'Objective, offer, message, destination and measurement.', { surface: 'strategy', criteria: ['strategy'] }],
      ['audience', 'Audience planning', 'Who should see the ads, within Meta’s rules.', { surface: 'strategy', criteria: ['audience'] }],
      ['budget', 'Budget & forecast', 'Amount, schedule, allocation and what can honestly be forecast.', { surface: 'strategy', criteria: ['budget'] }],
      ['creative', 'Creative planning', 'Concepts, copy and the approved assets they use.', { surface: 'editor', criteria: ['creatives'] }],
      ['builder', 'Campaign builder', 'Campaign, ad sets and ads as a local draft.', { surface: 'builder', criteria: ['configuration'] }],
      ['review', 'Review', 'A person reviews and approves the campaign draft. Nothing is launched.', { surface: 'review', criteria: ['approval'] }],
      ['budget-approval', 'Budget approval', 'An authorized person approves the money. This never spends it.', { surface: 'review', criteria: ['approval'] }],
      ['launch', 'Launch preparation', 'Readiness, exports and a record of preparation. Create the campaign in Meta Ads Manager yourself.', { surface: 'publish', criteria: ['preparation'] }],
      ['measurement', 'Measurement', 'Synchronized results of the linked Meta campaigns.', { required: false, surface: 'measure' }],
    ]),
  },
  {
    key: 'google-ads', type: 'GOOGLE_ADS', version: 1, label: 'Google Ads workflow',
    steps: linear([
      OPPORTUNITY,
      ['keyword-research', 'Keyword research', 'Find and group search demand.', { surface: 'research' }],
      ['market-selection', 'Market selection', 'Choose markets and languages.', { surface: 'selection' }],
      ['sem-strategy', 'SEM strategy', 'Structure and messaging.', { surface: 'strategy' }],
      ['budget', 'Budget', 'Set the budget plan.', { surface: 'strategy' }],
      ['campaign-builder', 'Campaign builder', 'Assemble the campaign blueprint.', { surface: 'builder' }],
      ['review', 'Review', 'A person reviews and approves the blueprint.', { surface: 'review' }],
      LAUNCH,
      MEASUREMENT,
    ]),
  },
  {
    // Version 2: the complete Google Ads / SEM planning workflow (Phase 9). Version 1 instances keep working unchanged.
    key: 'google-ads', type: 'GOOGLE_ADS', version: 2, label: 'Google Ads / SEM workflow',
    steps: linear([
      ['opportunity', 'Opportunity discovery', 'Choose the search opportunity and why it exists.', { surface: 'research', criteria: ['opportunity'] }],
      ['research', 'Research', 'Market, search intent, competitor and performance evidence.', { surface: 'research', criteria: ['researchSessionIds'] }],
      ['strategy', 'Search strategy', 'Goal, intent, offer, message, landing page and conversion.', { surface: 'strategy', criteria: ['strategy'] }],
      ['keywords', 'Keyword research', 'Keyword ideas and their sources. No volume or cost data is available.', { surface: 'research', criteria: ['keywords'] }],
      ['grouping', 'Groups & negatives', 'Ad groups, match types and negative keywords.', { surface: 'selection', criteria: ['grouping'] }],
      ['audience', 'Audience & geography', 'Locations, languages and audiences, within Google’s rules.', { surface: 'strategy', criteria: ['audience'] }],
      ['budget', 'Budget & forecast', 'Amount, schedule and what can honestly be forecast.', { surface: 'strategy', criteria: ['budget'] }],
      ['landing', 'Landing pages', 'Where each search lands and what the page must do.', { surface: 'editor', criteria: ['landing'] }],
      ['ads', 'Ad creation', 'Responsive search ads within the character limits.', { surface: 'editor', criteria: ['ads'] }],
      ['builder', 'Campaign builder', 'Campaign, ad groups, keywords and ads as a local draft.', { surface: 'builder', criteria: ['configuration'] }],
      ['review', 'Review', 'A person reviews and approves the campaign draft. Nothing is launched.', { surface: 'review', criteria: ['approval'] }],
      ['budget-approval', 'Budget approval', 'An authorized person approves the money. This never spends it.', { surface: 'review', criteria: ['approval'] }],
      ['launch', 'Launch preparation', 'Readiness, exports and a record of preparation. Create the campaign in Google Ads yourself.', { surface: 'publish', criteria: ['preparation'] }],
      ['measurement', 'Measurement', 'Synchronized results of the linked Google campaigns.', { required: false, surface: 'measure' }],
    ]),
  },
];

export const latestWorkflow = (type: ObjectiveType): WorkflowDefinition => WORKFLOW_DEFINITIONS.filter((d) => d.type === type).sort((a, b) => b.version - a.version)[0]!;
export const findWorkflow = (key: string, version: number) => WORKFLOW_DEFINITIONS.find((d) => d.key === key && d.version === version) ?? null;

/** Checks a definition is internally consistent: unique ids, known dependencies that come first. */
export function validateWorkflowDefinition(def: WorkflowDefinition): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const s of def.steps) {
    if (!/^[a-z0-9-]{1,40}$/.test(s.id)) problems.push(`Invalid step id "${s.id}"`);
    if (ids.has(s.id)) problems.push(`Duplicate step id "${s.id}"`);
    ids.add(s.id);
  }
  const seen = new Set<string>();
  for (const s of def.steps) {
    for (const d of s.dependsOn) {
      if (!ids.has(d)) problems.push(`Step "${s.id}" depends on unknown step "${d}"`);
      else if (!seen.has(d)) problems.push(`Step "${s.id}" depends on "${d}", which does not come before it`);
    }
    seen.add(s.id);
  }
  if (def.steps.length === 0) problems.push('A workflow needs at least one step');
  return problems;
}

// ── Statuses and transitions ─────────────────────────────────────────────────────────────────

export const OBJECTIVE_STATUSES = ['DRAFT', 'IN_PROGRESS', 'WAITING_REVIEW', 'APPROVED', 'EXECUTING', 'COMPLETED', 'PAUSED', 'FAILED', 'CANCELLED', 'ARCHIVED'] as const;
export type ObjectiveStatus = (typeof OBJECTIVE_STATUSES)[number];
export const OBJECTIVE_STATUS_LABELS: Record<ObjectiveStatus, string> = {
  DRAFT: 'Draft',
  IN_PROGRESS: 'In progress',
  WAITING_REVIEW: 'Waiting for review',
  APPROVED: 'Approved',
  EXECUTING: 'Executing',
  COMPLETED: 'Completed',
  PAUSED: 'Paused',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
  ARCHIVED: 'Archived',
};

// ── What "approved" means ────────────────────────────────────────────────────────────────────

export interface ApprovalRequirement {
  key: 'content' | 'campaign' | 'budget';
  label: string;
  /** The deliverable that carries this approval: by kind for content, by the plan step for advertising. */
  kind?: DeliverableKind;
  stepId?: string;
}
const ADS_REQUIREMENTS: readonly ApprovalRequirement[] = [{ key: 'campaign', label: 'Campaign', stepId: 'builder' }, { key: 'budget', label: 'Budget', stepId: 'budget' }];
/**
 * The approvals that must all hold before an objective reads as approved. Anything else a person approves (a strategy, a
 * script, a step) is recorded, but never makes the objective approved. Approval never publishes, launches or spends.
 */
export const OBJECTIVE_APPROVAL_REQUIREMENTS: Record<ObjectiveType, readonly ApprovalRequirement[]> = {
  BLOG: [{ key: 'content', label: 'Article', kind: 'BLOG_ARTICLE' }],
  LINKEDIN_CONTENT: [{ key: 'content', label: 'Post', kind: 'POST' }],
  REMOTION_VIDEO: [{ key: 'content', label: 'Video', kind: 'VIDEO_RENDER' }],
  UGC_VIDEO: [{ key: 'content', label: 'Video', kind: 'VIDEO_RENDER' }],
  META_CAMPAIGN: ADS_REQUIREMENTS,
  GOOGLE_ADS: ADS_REQUIREMENTS,
};
/** Workflows from this version on have the linked deliverables the requirements describe; older ones keep their own rules. */
export const REQUIREMENTS_FROM_VERSION = 2;
export const meetsRequirement = (r: ApprovalRequirement, d: { kind: string; stepId: string | null }) => (r.kind ? d.kind === r.kind : d.stepId === r.stepId);

export const APPROVAL_READINESS = ['NOT_APPROVED', 'PENDING', 'APPROVED', 'REJECTED', 'OUTDATED'] as const;
export type ApprovalReadiness = (typeof APPROVAL_READINESS)[number];
export const APPROVAL_READINESS_LABELS: Record<ApprovalReadiness, string> = { NOT_APPROVED: 'Not approved', PENDING: 'Waiting for review', APPROVED: 'Approved', REJECTED: 'Sent back', OUTDATED: 'Approval outdated' };

/** The status label for one objective type: "approved" always says what was approved. */
export function objectiveStatusLabel(status: ObjectiveStatus, type?: ObjectiveType): string {
  if (status !== 'APPROVED' || !type) return OBJECTIVE_STATUS_LABELS[status];
  return type === 'META_CAMPAIGN' || type === 'GOOGLE_ADS' ? 'Campaign and budget approved' : 'Content approved';
}

/** Every legal move between statuses (the engine rejects anything else). */
export const OBJECTIVE_TRANSITIONS: Record<ObjectiveStatus, readonly ObjectiveStatus[]> = {
  DRAFT: ['IN_PROGRESS', 'PAUSED', 'CANCELLED', 'ARCHIVED'],
  IN_PROGRESS: ['WAITING_REVIEW', 'PAUSED', 'FAILED', 'COMPLETED', 'CANCELLED', 'ARCHIVED'],
  WAITING_REVIEW: ['APPROVED', 'IN_PROGRESS', 'PAUSED', 'CANCELLED'],
  APPROVED: ['EXECUTING', 'IN_PROGRESS', 'WAITING_REVIEW', 'COMPLETED', 'PAUSED', 'CANCELLED', 'ARCHIVED'],
  EXECUTING: ['COMPLETED', 'FAILED', 'PAUSED'],
  COMPLETED: ['IN_PROGRESS', 'ARCHIVED'],
  PAUSED: ['IN_PROGRESS', 'WAITING_REVIEW', 'APPROVED', 'EXECUTING', 'DRAFT', 'CANCELLED', 'ARCHIVED'],
  FAILED: ['IN_PROGRESS', 'CANCELLED', 'ARCHIVED'],
  CANCELLED: ['ARCHIVED'],
  ARCHIVED: ['DRAFT', 'IN_PROGRESS', 'WAITING_REVIEW', 'APPROVED', 'COMPLETED', 'PAUSED', 'FAILED', 'CANCELLED'],
};
export const canTransition = (from: ObjectiveStatus, to: ObjectiveStatus) => OBJECTIVE_TRANSITIONS[from].includes(to);
/** Statuses where steps cannot be edited until the objective is restored or resumed. */
export const OBJECTIVE_LOCKED_STATUSES: readonly ObjectiveStatus[] = ['CANCELLED', 'ARCHIVED', 'PAUSED'];
/** Statuses shown in the "active" lane of the Objective Center. */
export const OBJECTIVE_ACTIVE_STATUSES: readonly ObjectiveStatus[] = ['DRAFT', 'IN_PROGRESS', 'WAITING_REVIEW', 'APPROVED', 'EXECUTING', 'PAUSED', 'FAILED'];

/** Statuses from which each user-requested action is possible (the engine adds its own rule checks, e.g. completion needs every required step). */
export const OBJECTIVE_ACTION_FROM: Record<'start' | 'pause' | 'resume' | 'complete' | 'cancel' | 'archive' | 'restore', readonly ObjectiveStatus[]> = {
  start: ['DRAFT'],
  pause: ['DRAFT', 'IN_PROGRESS', 'WAITING_REVIEW', 'APPROVED', 'EXECUTING'],
  resume: ['PAUSED', 'FAILED'],
  complete: ['IN_PROGRESS', 'APPROVED', 'EXECUTING'],
  cancel: ['DRAFT', 'IN_PROGRESS', 'WAITING_REVIEW', 'APPROVED', 'PAUSED', 'FAILED'],
  archive: ['DRAFT', 'IN_PROGRESS', 'APPROVED', 'COMPLETED', 'PAUSED', 'FAILED', 'CANCELLED'],
  restore: ['ARCHIVED'],
};

/** What a person can ask for (the API maps each to a transition; system moves are separate). */
export const OBJECTIVE_ACTIONS = ['start', 'pause', 'resume', 'complete', 'cancel', 'archive', 'restore'] as const;
export type ObjectiveAction = (typeof OBJECTIVE_ACTIONS)[number];

export const STEP_STATUSES = ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'SKIPPED', 'NEEDS_REVIEW', 'FAILED'] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];
export const STEP_STATUS_LABELS: Record<StepStatus, string> = { PENDING: 'Not started', IN_PROGRESS: 'In progress', COMPLETED: 'Done', SKIPPED: 'Skipped', NEEDS_REVIEW: 'Needs a second look', FAILED: 'Failed' };

// ── References, reviews, activity ────────────────────────────────────────────────────────────

/** Existing records an objective can point at (never copied). `NOTE` and `URL` carry no record. */
export const OBJECTIVE_REF_MODELS = ['ResearchReport', 'Strategy', 'AnalysisReport', 'Recommendation', 'ContentItem', 'ContentBrief', 'ContentAsset', 'VideoProject', 'Competitor', 'MarketTrend', 'ResearchSession', 'MetaCampaignPlan', 'GoogleCampaignPlan', 'NOTE', 'URL'] as const;
export type ObjectiveRefModel = (typeof OBJECTIVE_REF_MODELS)[number];

export const DELIVERABLE_KINDS = ['BLOG_ARTICLE', 'SCRIPT', 'VIDEO_RENDER', 'GRAPHIC', 'CAMPAIGN_BLUEPRINT', 'CAMPAIGN', 'KEYWORD_PLAN', 'RESEARCH_REPORT', 'POST', 'OTHER'] as const;
export type DeliverableKind = (typeof DELIVERABLE_KINDS)[number];

export const APPROVAL_STATES = ['NONE', 'PENDING', 'APPROVED', 'REJECTED'] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];
export const REVIEW_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
export const REVIEW_SUBJECT_KINDS = ['OBJECTIVE', 'STEP', 'DELIVERABLE'] as const;
export type ReviewSubjectKind = (typeof REVIEW_SUBJECT_KINDS)[number];

export const OBJECTIVE_ACTIVITY_TYPES = [
  'CREATED', 'UPDATED', 'STARTED', 'PAUSED', 'RESUMED', 'COMPLETED', 'CANCELLED', 'ARCHIVED', 'RESTORED', 'REOPENED', 'FAILED',
  'STEP_STARTED', 'STEP_SAVED', 'STEP_COMPLETED', 'STEP_SKIPPED', 'STEP_REOPENED', 'STEP_INVALIDATED', 'STEP_CONFIRMED', 'STEP_FAILED', 'STEP_RETRIED',
  'EVIDENCE_ATTACHED', 'EVIDENCE_REMOVED', 'RESEARCH_LINKED', 'RESEARCH_REFRESHED', 'DELIVERABLE_ADDED', 'DELIVERABLE_REMOVED',
  'REVIEW_REQUESTED', 'REVIEW_APPROVED', 'REVIEW_REJECTED', 'REVIEW_WITHDRAWN', 'APPROVAL_INVALIDATED',
] as const;
export type ObjectiveActivityType = (typeof OBJECTIVE_ACTIVITY_TYPES)[number];

export const OBJECTIVE_LIMITS = { title: 160, description: 2000, stepOutputBytes: 32_768, stepConfigBytes: 16_384, evidencePerStep: 50, deliverables: 100, stepHistory: 5, comment: 2000, note: 1000 } as const;
