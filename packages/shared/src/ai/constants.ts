/** AI Marketing Intelligence vocabulary (M6). */

export const AI_PROVIDERS = ['anthropic', 'openai', 'gemini'] as const;
export type AiProviderId = (typeof AI_PROVIDERS)[number];
/** Deterministic adapter for automated tests and isolated reviews; never enabled in production. */
export const AI_TEST_PROVIDER = 'test' as const;
export type AiProviderKey = AiProviderId | typeof AI_TEST_PROVIDER;
export const AI_PROVIDER_LABELS: Record<AiProviderKey, string> = { anthropic: 'Anthropic Claude', openai: 'OpenAI', gemini: 'Google Gemini', test: 'Test provider (not real AI)' };

export const AI_AGENT_IDS = ['research', 'strategy', 'analytics', 'brain', 'optimization', 'chat', 'content'] as const;
export type AiAgentId = (typeof AI_AGENT_IDS)[number];
export const AI_AGENT_LABELS: Record<AiAgentId, string> = { research: 'Research Agent', strategy: 'Strategy Agent', analytics: 'Analytics Intelligence Agent', brain: 'Marketing Brain', optimization: 'Optimization Agent', chat: 'Marketing Chat', content: 'Content Studio' };

export const AI_TASK_KINDS = ['RESEARCH', 'STRATEGY', 'STRATEGY_REVISION', 'ANALYSIS', 'BRAIN_REFRESH', 'BRAIN_SUGGEST', 'OPTIMIZATION', 'OPTIMIZATION_EXPLAIN', 'CHAT', 'CONTENT_GENERATE', 'CONTENT_REGENERATE', 'CONTENT_VARIATIONS', 'COMPETITOR_SCAN', 'TREND_SCAN', 'VIDEO_PLAN', 'COMPETITOR_DISCOVERY', 'COMPETITOR_ANALYSIS', 'RESEARCH_SYNTHESIS', 'BLOG_STRATEGY', 'BLOG_EDIT', 'VIDEO_STRATEGY', 'VIDEO_SCRIPT', 'VIDEO_SCRIPT_EDIT', 'VIDEO_SCENE', 'UGC_STRATEGY', 'UGC_BRIEF', 'LINKEDIN_STRATEGY', 'LINKEDIN_EDIT', 'META_STRATEGY', 'GOOGLE_STRATEGY', 'GOOGLE_PROPOSAL'] as const;
export type AiTaskKind = (typeof AI_TASK_KINDS)[number];
export const AI_TASK_STATUSES = ['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED'] as const;
export type AiTaskStatus = (typeof AI_TASK_STATUSES)[number];

export const AI_EXECUTION_STATUSES = ['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'BLOCKED'] as const;
export type AiExecutionStatus = (typeof AI_EXECUTION_STATUSES)[number];

/** Normalized provider / execution error categories. */
export const AI_ERROR_CATEGORIES = ['AUTH', 'RATE_LIMIT', 'TIMEOUT', 'INVALID_REQUEST', 'REFUSAL', 'UNAVAILABLE', 'OUTPUT_INVALID', 'BUDGET_EXCEEDED', 'LIMIT_EXCEEDED', 'NOT_CONFIGURED', 'PERMISSION', 'CANCELLED', 'UNKNOWN'] as const;
export type AiErrorCategory = (typeof AI_ERROR_CATEGORIES)[number];
export const RETRYABLE_AI_ERRORS: readonly AiErrorCategory[] = ['RATE_LIMIT', 'TIMEOUT', 'UNAVAILABLE'];

// ── Marketing Brain ──────────────────────────────────────────────────────────

/** Where a fact came from. Only USER facts (or facts a member verified) count as verified business facts. */
export const FACT_ORIGINS = ['USER', 'IMPORTED', 'DERIVED', 'AI_HYPOTHESIS', 'RESEARCH'] as const;
export type FactOrigin = (typeof FACT_ORIGINS)[number];
export const FACT_ORIGIN_LABELS: Record<FactOrigin, string> = { USER: 'Provided by your team', IMPORTED: 'Imported platform data', DERIVED: 'Derived from your data', AI_HYPOTHESIS: 'AI hypothesis', RESEARCH: 'External research' };
export const VERIFICATION_STATES = ['VERIFIED', 'UNVERIFIED', 'REJECTED'] as const;
export type VerificationState = (typeof VERIFICATION_STATES)[number];

export const BRAIN_PROFILE_FIELDS = [
  'businessName',
  'website',
  'industry',
  'description',
  'businessModel',
  'revenueModel',
  'stage',
  'positioning',
  'valueProposition',
  'brandVoice',
  'purchaseJourney',
  'constraints',
] as const;
export type BrainProfileField = (typeof BRAIN_PROFILE_FIELDS)[number];
export const BRAIN_PROFILE_LABELS: Record<BrainProfileField, string> = {
  businessName: 'Business name',
  website: 'Website',
  industry: 'Industry',
  description: 'Business description',
  businessModel: 'Business model',
  revenueModel: 'Revenue model',
  stage: 'Business stage',
  positioning: 'Brand positioning',
  valueProposition: 'Value proposition',
  brandVoice: 'Brand voice',
  purchaseJourney: 'Purchase journey',
  constraints: 'Marketing constraints',
};

export const BRAIN_ITEM_KINDS = ['PRODUCT', 'MARKET', 'OBJECTIVE', 'SEGMENT', 'PERSONA', 'PAIN_POINT', 'MOTIVATION', 'EXCLUSION', 'DIFFERENTIATOR', 'CHANNEL', 'PRIORITY', 'COMPETITOR', 'BRAND_GUIDELINE'] as const;
export type BrainItemKind = (typeof BRAIN_ITEM_KINDS)[number];
export const BRAIN_ITEM_LABELS: Record<BrainItemKind, string> = {
  PRODUCT: 'Products & services',
  MARKET: 'Geographic markets',
  OBJECTIVE: 'Business & marketing objectives',
  SEGMENT: 'Customer segments',
  PERSONA: 'Buyer personas',
  PAIN_POINT: 'Customer needs & pain points',
  MOTIVATION: 'Buying motivations',
  EXCLUSION: 'Audience exclusions',
  DIFFERENTIATOR: 'Differentiators',
  CHANNEL: 'Marketing channels',
  PRIORITY: 'Current marketing priorities',
  COMPETITOR: 'Competitors',
  BRAND_GUIDELINE: 'Brand guidelines',
};

// ── Research ─────────────────────────────────────────────────────────────────

export const RESEARCH_TYPES = ['INDUSTRY', 'MARKET_TRENDS', 'COMPETITORS', 'POSITIONING', 'AUDIENCE', 'PAIN_POINTS', 'CHANNELS', 'CAMPAIGN_OPPORTUNITIES'] as const;
export type ResearchType = (typeof RESEARCH_TYPES)[number];
export const RESEARCH_TYPE_LABELS: Record<ResearchType, string> = {
  INDUSTRY: 'Industry research',
  MARKET_TRENDS: 'Market trends',
  COMPETITORS: 'Competitor research',
  POSITIONING: 'Positioning comparison',
  AUDIENCE: 'Audience research',
  PAIN_POINTS: 'Customer pain points',
  CHANNELS: 'Marketing channels',
  CAMPAIGN_OPPORTUNITIES: 'Campaign opportunities',
};
/** LIVE_SEARCH: findings may cite retrieved sources. MODEL_KNOWLEDGE: no live sources were available. */
export const RESEARCH_MODES = ['LIVE_SEARCH', 'MODEL_KNOWLEDGE'] as const;
export type ResearchMode = (typeof RESEARCH_MODES)[number];
/** Kind of statement — kept separate so interpretation never looks like a sourced fact. */
export const CLAIM_KINDS = ['SOURCED', 'INTERNAL_DATA', 'INTERPRETATION', 'HYPOTHESIS'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];
export const SEARCH_PROVIDERS = ['tavily', 'brave'] as const;
export type SearchProviderId = (typeof SEARCH_PROVIDERS)[number];

// ── Strategy, analysis, recommendations ──────────────────────────────────────

export const DOCUMENT_STATUSES = ['DRAFT', 'PENDING_REVIEW', 'ACCEPTED', 'REJECTED', 'ARCHIVED'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];
export const DOCUMENT_STATUS_LABELS: Record<DocumentStatus, string> = { DRAFT: 'Draft', PENDING_REVIEW: 'Pending review', ACCEPTED: 'Accepted', REJECTED: 'Rejected', ARCHIVED: 'Archived' };
/** Allowed review transitions. Acceptance approves a proposal; it never executes anything. */
export const DOCUMENT_TRANSITIONS: Record<DocumentStatus, readonly DocumentStatus[]> = {
  DRAFT: ['PENDING_REVIEW', 'ARCHIVED'],
  PENDING_REVIEW: ['ACCEPTED', 'REJECTED', 'ARCHIVED'],
  ACCEPTED: ['ARCHIVED'],
  REJECTED: ['ARCHIVED', 'PENDING_REVIEW'],
  ARCHIVED: [],
};
export const canTransitionDocument = (from: DocumentStatus, to: DocumentStatus) => DOCUMENT_TRANSITIONS[from].includes(to);

export const CONFIDENCE_LEVELS = ['HIGH', 'MEDIUM', 'LOW'] as const;
export type ConfidenceLevel = (typeof CONFIDENCE_LEVELS)[number];
export const PRIORITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
export type RecommendationPriority = (typeof PRIORITIES)[number];
/** Priorities a model may assign. CRITICAL is reserved for evidence-based findings computed in code. */
export const MODEL_PRIORITIES = ['HIGH', 'MEDIUM', 'LOW'] as const;

export const RECOMMENDATION_CATEGORIES = ['CAMPAIGN_INVESTIGATION', 'AUDIENCE', 'CHANNEL', 'BUDGET_ALLOCATION', 'LEAD_QUALITY', 'ATTRIBUTION', 'SALES_FUNNEL', 'STRATEGY', 'DATA_QUALITY', 'CONTENT', 'COMPETITOR', 'MARKET'] as const;
export type RecommendationCategory = (typeof RECOMMENDATION_CATEGORIES)[number];
export const RECOMMENDATION_CATEGORY_LABELS: Record<RecommendationCategory, string> = {
  CAMPAIGN_INVESTIGATION: 'Campaign investigation',
  AUDIENCE: 'Audience opportunity',
  CHANNEL: 'Channel opportunity',
  BUDGET_ALLOCATION: 'Budget allocation',
  LEAD_QUALITY: 'Lead quality',
  ATTRIBUTION: 'Attribution',
  SALES_FUNNEL: 'Sales funnel',
  STRATEGY: 'Strategy adjustment',
  DATA_QUALITY: 'Data quality',
  CONTENT: 'Content opportunity',
  COMPETITOR: 'Competitor activity',
  MARKET: 'Market development',
};

/**
 * Recommendation lifecycle. Reviewing a recommendation (accept / reject) never changes an ad
 * account; IN_PROGRESS and COMPLETED only record that a person is acting on it. EXPIRED is set by
 * the system when the evidence behind a not-yet-approved recommendation no longer holds.
 */
export const RECOMMENDATION_STATUSES = ['DRAFT', 'PENDING_REVIEW', 'ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'REJECTED', 'EXPIRED', 'ARCHIVED'] as const;
export type RecommendationStatus = (typeof RECOMMENDATION_STATUSES)[number];
export const RECOMMENDATION_STATUS_LABELS: Record<RecommendationStatus, string> = { DRAFT: 'New', PENDING_REVIEW: 'Pending review', ACCEPTED: 'Approved', IN_PROGRESS: 'In progress', COMPLETED: 'Completed', REJECTED: 'Rejected', EXPIRED: 'Expired', ARCHIVED: 'Archived' };
export const RECOMMENDATION_TRANSITIONS: Record<RecommendationStatus, readonly RecommendationStatus[]> = {
  DRAFT: ['PENDING_REVIEW', 'ARCHIVED'],
  PENDING_REVIEW: ['ACCEPTED', 'REJECTED', 'EXPIRED', 'ARCHIVED'],
  ACCEPTED: ['IN_PROGRESS', 'COMPLETED', 'EXPIRED', 'ARCHIVED'],
  IN_PROGRESS: ['COMPLETED', 'ARCHIVED'],
  COMPLETED: ['ARCHIVED'],
  REJECTED: ['ARCHIVED', 'PENDING_REVIEW'],
  EXPIRED: ['ARCHIVED', 'PENDING_REVIEW'],
  ARCHIVED: [],
};
export const canTransitionRecommendation = (from: RecommendationStatus, to: RecommendationStatus) => RECOMMENDATION_TRANSITIONS[from].includes(to);
/** Recommendations still open for a decision or for work (used for de-duplication and "pending" counts). */
export const ACTIVE_RECOMMENDATION_STATUSES: readonly RecommendationStatus[] = ['DRAFT', 'PENDING_REVIEW', 'ACCEPTED', 'IN_PROGRESS'];

/** Autopilot jobs whose repeat interval (hours) an organization can change. */
export const AUTOPILOT_JOBS = ['analysis', 'optimization', 'research', 'trendScan', 'competitorScan', 'strategy'] as const;
export type AutopilotJob = (typeof AUTOPILOT_JOBS)[number];
export const AUTOPILOT_JOB_LABELS: Record<AutopilotJob, string> = { analysis: 'Performance analysis', optimization: 'Optimization review', research: 'Market research', trendScan: 'Trend scan', competitorScan: 'Competitor scan', strategy: 'Strategy review' };
/** Defaults and allowed range (hours) per job. */
export const AUTOPILOT_CADENCE_DEFAULTS: Record<AutopilotJob, number> = { analysis: 24, optimization: 24, research: 12, trendScan: 168, competitorScan: 168, strategy: 720 };
export const AUTOPILOT_CADENCE_RANGE = { min: 1, max: 2160 } as const;

/** How a finding is supported, in the words shown to users. */
export const FINDING_CLASSES = ['YOUR_DATA', 'SOURCED', 'INTERPRETATION', 'HYPOTHESIS'] as const;
export type FindingClass = (typeof FINDING_CLASSES)[number];
export const FINDING_CLASS_LABELS: Record<FindingClass, string> = { YOUR_DATA: 'Your data', SOURCED: 'Sourced', INTERPRETATION: 'Interpretation', HYPOTHESIS: 'Hypothesis' };

export const FINDING_KINDS = ['PERFORMANCE_CHANGE', 'ANOMALY', 'UNDERPERFORMER', 'PROMISING', 'FUNNEL', 'REVENUE', 'CHANNEL_COMPARISON', 'DATA_QUALITY', 'COMPETITIVE', 'CAMPAIGN_SIGNAL'] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

/**
 * Who a stored AI document may be shown to. Documents built from organization-wide CRM data
 * are visible only to members with org-wide CRM access; documents built from one member's own
 * records only to that member (and org-wide members); NONE = no CRM records involved.
 */
export const CRM_SCOPES = ['NONE', 'OWN', 'ORG'] as const;
export type CrmScope = (typeof CRM_SCOPES)[number];

export const AI_LIMITS = {
  /** Maximum characters of compact context sent to a model in one request. */
  maxContextChars: 60_000,
  /** Hard cap on tool rounds per execution. */
  maxToolRounds: 4,
  /** Maximum characters a single tool result may contribute. */
  maxToolResultChars: 12_000,
  /** Longest date range a tool may query. */
  maxRangeDays: 400,
  /** Maximum characters of a single external source passed to a model. */
  maxSourceChars: 2_500,
  maxSources: 10,
  /** Maximum stored trace characters (redacted prompt / response excerpts). */
  maxTraceChars: 8_000,
};
