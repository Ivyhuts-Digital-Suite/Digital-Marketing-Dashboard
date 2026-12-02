/**
 * Shared intelligence (Phase 3): the vocabulary of objective-independent research. Nothing here
 * knows about blogs, videos or campaigns; objective workflows only reference research sessions.
 */

// ── Categories and capabilities ──────────────────────────────────────────────────────────────

export const RESEARCH_KINDS = [
  'MARKET', 'COUNTRY', 'CITY', 'UNIVERSITY_MARKET', 'INTAKE', 'COMPETITOR', 'COMPETITOR_CONTENT', 'COMPETITOR_ADS',
  'KEYWORD', 'SEARCH_INTENT', 'AUDIENCE', 'CAMPAIGN', 'CONTENT_OPPORTUNITY', 'TRENDS',
] as const;
export type ResearchKind = (typeof RESEARCH_KINDS)[number];

/** What a provider can do. A research query asks for a capability, never for a named provider. */
export const RESEARCH_CAPABILITIES = ['web_search', 'insight_locations', 'insight_inventory', 'insight_market', 'competitor_profiles', 'competitor_ads', 'competitor_content', 'keyword_metrics'] as const;
export type ResearchCapability = (typeof RESEARCH_CAPABILITIES)[number];
export const CAPABILITY_LABELS: Record<ResearchCapability, string> = {
  web_search: 'Web search',
  insight_locations: 'Ivyhuts locations and universities',
  insight_inventory: 'Ivyhuts housing inventory',
  insight_market: 'Ivyhuts Insight market data',
  competitor_profiles: 'Competitor profiles',
  competitor_ads: 'Competitor advertising',
  competitor_content: 'Competitor content',
  keyword_metrics: 'Keyword volume and difficulty',
};

export interface Freshness {
  /** Hours the research is considered fresh. */
  freshHours: number;
  /** Hours after which it is stale (between fresh and stale it is aging). */
  staleHours: number;
}

export interface ResearchTypeDef {
  type: ResearchKind;
  label: string;
  description: string;
  /** Context the research needs. `any` = at least one of these. */
  context: { required: Array<'country' | 'city' | 'university' | 'intake' | 'topic' | 'keywords' | 'competitors'>; any?: Array<'country' | 'city' | 'university' | 'topic' | 'keywords' | 'competitors'> };
  /** Capabilities a run asks for. Missing providers make a query "unavailable", never silently skipped. */
  capabilities: ResearchCapability[];
  /** Default freshness: how quickly this kind of knowledge goes out of date (organizations may override). */
  freshness: Freshness;
}

const H = 24;
export const RESEARCH_TYPE_DEFS: Record<ResearchKind, ResearchTypeDef> = {
  MARKET: { type: 'MARKET', label: 'Market research', description: 'Market size, demand and conditions for a topic.', context: { required: ['topic'] }, capabilities: ['web_search'], freshness: { freshHours: 30 * H, staleHours: 90 * H } },
  COUNTRY: { type: 'COUNTRY', label: 'Country research', description: 'Student demand, rules and context for a destination country.', context: { required: ['country'] }, capabilities: ['web_search', 'insight_locations', 'insight_inventory'], freshness: { freshHours: 45 * H, staleHours: 120 * H } },
  CITY: { type: 'CITY', label: 'City research', description: 'Housing, cost of living and student life in a city.', context: { required: ['city'] }, capabilities: ['web_search', 'insight_locations', 'insight_inventory'], freshness: { freshHours: 30 * H, staleHours: 90 * H } },
  UNIVERSITY_MARKET: { type: 'UNIVERSITY_MARKET', label: 'University and student market', description: 'A university, its students and the housing around it.', context: { required: ['university'] }, capabilities: ['web_search', 'insight_locations', 'insight_inventory'], freshness: { freshHours: 45 * H, staleHours: 120 * H } },
  INTAKE: { type: 'INTAKE', label: 'Intake research', description: 'Intake periods and application windows for a country or university.', context: { required: [], any: ['country', 'university'] }, capabilities: ['web_search', 'insight_locations'], freshness: { freshHours: 60 * H, staleHours: 180 * H } },
  COMPETITOR: { type: 'COMPETITOR', label: 'Competitor research', description: 'Who competes, how they position themselves and what they offer.', context: { required: [], any: ['competitors', 'topic'] }, capabilities: ['competitor_profiles', 'web_search'], freshness: { freshHours: 14 * H, staleHours: 45 * H } },
  COMPETITOR_CONTENT: { type: 'COMPETITOR_CONTENT', label: 'Competitor content analysis', description: 'Competitor blogs, social and LinkedIn content and its themes.', context: { required: [], any: ['competitors', 'topic'] }, capabilities: ['competitor_content', 'web_search'], freshness: { freshHours: 14 * H, staleHours: 45 * H } },
  COMPETITOR_ADS: { type: 'COMPETITOR_ADS', label: 'Competitor advertising analysis', description: 'Competitor Meta ads, formats, calls to action and offers.', context: { required: [], any: ['competitors', 'topic'] }, capabilities: ['competitor_ads', 'competitor_profiles'], freshness: { freshHours: 7 * H, staleHours: 21 * H } },
  KEYWORD: { type: 'KEYWORD', label: 'Keyword research', description: 'Search demand and phrasing around a topic.', context: { required: [], any: ['keywords', 'topic'] }, capabilities: ['keyword_metrics', 'web_search'], freshness: { freshHours: 30 * H, staleHours: 90 * H } },
  SEARCH_INTENT: { type: 'SEARCH_INTENT', label: 'Search intent', description: 'What people searching a phrase are trying to do.', context: { required: [], any: ['keywords', 'topic'] }, capabilities: ['web_search'], freshness: { freshHours: 60 * H, staleHours: 180 * H } },
  AUDIENCE: { type: 'AUDIENCE', label: 'Audience intelligence', description: 'Who the audience is, what they need and where they are.', context: { required: ['topic'] }, capabilities: ['web_search', 'insight_locations'], freshness: { freshHours: 45 * H, staleHours: 120 * H } },
  CAMPAIGN: { type: 'CAMPAIGN', label: 'Campaign intelligence', description: 'What similar campaigns do and what the market suggests.', context: { required: ['topic'] }, capabilities: ['competitor_ads', 'web_search'], freshness: { freshHours: 14 * H, staleHours: 45 * H } },
  CONTENT_OPPORTUNITY: { type: 'CONTENT_OPPORTUNITY', label: 'Content opportunities', description: 'Topics and angles worth publishing about.', context: { required: ['topic'] }, capabilities: ['web_search', 'competitor_content'], freshness: { freshHours: 21 * H, staleHours: 60 * H } },
  TRENDS: { type: 'TRENDS', label: 'Trends and insights', description: 'What is changing in the market right now.', context: { required: ['topic'] }, capabilities: ['web_search'], freshness: { freshHours: 7 * H, staleHours: 30 * H } },
};

export const SESSION_STATUSES = ['DRAFT', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED'] as const;
export type ResearchSessionStatus = (typeof SESSION_STATUSES)[number];
export const REFRESH_STATES = ['NONE', 'REQUESTED', 'REFRESHING', 'FAILED'] as const;
export type RefreshState = (typeof REFRESH_STATES)[number];
export const QUERY_STATUSES = ['PENDING', 'OK', 'FAILED', 'UNAVAILABLE'] as const;
export type QueryStatus = (typeof QUERY_STATUSES)[number];
export const SYNTHESIS_STATUSES = ['NONE', 'PENDING', 'DONE', 'FAILED', 'UNAVAILABLE'] as const;
export type SynthesisStatus = (typeof SYNTHESIS_STATUSES)[number];

// ── Findings and sources ─────────────────────────────────────────────────────────────────────

/**
 * How a statement is supported. They are never blended:
 *  VERIFIED_FACT  a person confirmed it against a cited, non-AI source
 *  PROVIDER_METRIC a number or count reported by a provider (not independently verified)
 *  OBSERVATION    what a source or record says or shows, attributed to it
 *  INFERENCE      a conclusion drawn from the material (often AI-generated)
 *  RECOMMENDATION what to do about it (always an opinion, never a fact)
 */
export const SESSION_FINDING_KINDS = ['VERIFIED_FACT', 'PROVIDER_METRIC', 'OBSERVATION', 'INFERENCE', 'RECOMMENDATION'] as const;
export type SessionFindingKind = (typeof SESSION_FINDING_KINDS)[number];
export const SESSION_FINDING_KIND_LABELS: Record<SessionFindingKind, string> = { VERIFIED_FACT: 'Verified fact', PROVIDER_METRIC: 'Provider-reported', OBSERVATION: 'Observation', INFERENCE: 'Inference', RECOMMENDATION: 'Recommendation' };
/** Kinds an AI model may produce. It can never produce a verified fact or a provider metric. */
export const AI_SESSION_FINDING_KINDS = ['OBSERVATION', 'INFERENCE'] as const;

export const SOURCE_TYPES = ['WEB', 'FIRST_PARTY', 'AD_LIBRARY', 'COMPETITOR_RECORD', 'USER_ENTERED'] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];
export const SOURCE_TYPE_LABELS: Record<SourceType, string> = { WEB: 'Web page', FIRST_PARTY: 'Your own data (Ivyhuts)', AD_LIBRARY: 'Meta Ad Library', COMPETITOR_RECORD: 'Competitor record', USER_ENTERED: 'Entered by a person' };
export const RELIABILITY_TIERS = ['first_party', 'public_record', 'reported', 'unrated'] as const;
export type ReliabilityTier = (typeof RELIABILITY_TIERS)[number];
export const CONFIDENCE = ['HIGH', 'MEDIUM', 'LOW'] as const;
export type Confidence = (typeof CONFIDENCE)[number];

export const RESEARCH_LIMITS = {
  title: 160, topic: 300, queriesPerRun: 12, resultsPerQuery: 8, sources: 80, findings: 60, recommendations: 20, runsKept: 20, linkedObjectives: 20,
  contextList: 10, notes: 1000, excerpt: 500, aiSourcesInPrompt: 25,
} as const;

// ── Freshness ────────────────────────────────────────────────────────────────────────────────

export const FRESHNESS_STATES = ['FRESH', 'AGING', 'STALE', 'REFRESH_REQUESTED', 'REFRESHING', 'REFRESH_FAILED', 'NEVER'] as const;
export type FreshnessState = (typeof FRESHNESS_STATES)[number];
export const FRESHNESS_LABELS: Record<FreshnessState, string> = { FRESH: 'Fresh', AGING: 'Aging', STALE: 'Stale', REFRESH_REQUESTED: 'Refresh requested', REFRESHING: 'Refreshing', REFRESH_FAILED: 'Refresh failed', NEVER: 'No data yet' };

export type FreshnessOverrides = Partial<Record<ResearchKind, Freshness>>;

/** The policy in force for a kind: the organization's override, else the category default. */
export function freshnessPolicy(type: ResearchKind, overrides?: FreshnessOverrides | null): Freshness {
  return overrides?.[type] ?? RESEARCH_TYPE_DEFS[type].freshness;
}

/** Age-based state of data collected at `dataAsOf`, modified by an in-flight or failed refresh. */
export function computeFreshness(input: { type: ResearchKind; dataAsOf: Date | string | null; refresh: RefreshState; now?: Date; overrides?: FreshnessOverrides | null }): { state: FreshnessState; ageHours: number | null; policy: Freshness } {
  const policy = freshnessPolicy(input.type, input.overrides);
  if (input.refresh === 'REQUESTED') return { state: 'REFRESH_REQUESTED', ageHours: ageOf(input.dataAsOf, input.now), policy };
  if (input.refresh === 'REFRESHING') return { state: 'REFRESHING', ageHours: ageOf(input.dataAsOf, input.now), policy };
  if (input.refresh === 'FAILED') return { state: 'REFRESH_FAILED', ageHours: ageOf(input.dataAsOf, input.now), policy };
  const age = ageOf(input.dataAsOf, input.now);
  if (age === null) return { state: 'NEVER', ageHours: null, policy };
  return { state: age <= policy.freshHours ? 'FRESH' : age <= policy.staleHours ? 'AGING' : 'STALE', ageHours: age, policy };
}
function ageOf(at: Date | string | null, now: Date = new Date()): number | null {
  if (!at) return null;
  return Math.max(0, (now.getTime() - new Date(at).getTime()) / 3_600_000);
}
/** A policy is valid when fresh is positive and stale is longer than fresh (hours, at most 5 years). */
export const isValidFreshness = (f: Freshness) => Number.isFinite(f.freshHours) && Number.isFinite(f.staleHours) && f.freshHours >= 1 && f.staleHours > f.freshHours && f.staleHours <= 24 * 365 * 5;

// ── Intake intelligence ──────────────────────────────────────────────────────────────────────

/** Where an intake date came from. Only the first two are official; the others are always shown as estimates. */
export const INTAKE_SOURCE_KINDS = ['OFFICIAL_UNIVERSITY', 'OFFICIAL_EDUCATION_AUTHORITY', 'INDUSTRY_ESTIMATE', 'INFERRED_SEASONAL'] as const;
export type IntakeSourceKind = (typeof INTAKE_SOURCE_KINDS)[number];
export const INTAKE_SOURCE_LABELS: Record<IntakeSourceKind, string> = { OFFICIAL_UNIVERSITY: 'Official university date', OFFICIAL_EDUCATION_AUTHORITY: 'Official education authority', INDUSTRY_ESTIMATE: 'Industry estimate', INFERRED_SEASONAL: 'Inferred seasonal pattern' };
export const isOfficialIntake = (k: IntakeSourceKind) => k === 'OFFICIAL_UNIVERSITY' || k === 'OFFICIAL_EDUCATION_AUTHORITY';

// ── Integration registry ─────────────────────────────────────────────────────────────────────

export const INTEGRATION_GROUPS = ['AI', 'Research', 'Advertising', 'Analytics', 'Social and publishing', 'Media'] as const;
export type IntegrationGroup = (typeof INTEGRATION_GROUPS)[number];

export interface IntegrationRegistryEntry {
  id: string;
  label: string;
  group: IntegrationGroup;
  /** `service` = dashboard credentials (the vault); `oauth` = an account connection; `planned` = not built yet. */
  kind: 'service' | 'oauth' | 'planned';
  /** The service key (kind `service`) or provider (kind `oauth`). */
  ref: string | null;
  /** What it lets the platform do. Research providers are selected by these. */
  capabilities: string[];
  description: string;
}

/** Every external connection the platform knows about, planned ones included. Setup always lives under Integrations. */
export const INTEGRATION_REGISTRY: IntegrationRegistryEntry[] = [
  { id: 'ai.anthropic', label: 'Anthropic Claude', group: 'AI', kind: 'service', ref: 'ai.anthropic', capabilities: ['ai_text', 'structured_output'], description: 'Claude models for research synthesis and agents.' },
  { id: 'ai.openai', label: 'OpenAI', group: 'AI', kind: 'service', ref: 'ai.openai', capabilities: ['ai_text', 'structured_output'], description: 'GPT models for research synthesis and agents.' },
  { id: 'ai.gemini', label: 'Google Gemini', group: 'AI', kind: 'service', ref: 'ai.gemini', capabilities: ['ai_text', 'structured_output', 'web_search'], description: 'Gemini models; can also ground research in Google Search.' },
  { id: 'search', label: 'Web search (Tavily or Brave)', group: 'Research', kind: 'service', ref: 'search', capabilities: ['web_search'], description: 'Live web research with sources.' },
  { id: 'adLibrary', label: 'Meta Ad Library', group: 'Research', kind: 'service', ref: 'adLibrary', capabilities: ['competitor_ads'], description: 'Public ads of competitors.' },
  { id: 'insightApi', label: 'Ivyhuts Insight', group: 'Research', kind: 'service', ref: 'insightApi', capabilities: ['insight_market'], description: 'Synchronized inventory, market, postcode and sold-out data from the private Ivyhuts Insight API.' },
  { id: 'ivyhutsInsight', label: 'Ivyhuts website data', group: 'Research', kind: 'service', ref: 'ivyhutsInsight', capabilities: ['insight_locations', 'insight_inventory'], description: 'Countries, cities, universities and housing inventory from the Ivyhuts website.' },
  { id: 'meta_ads', label: 'Meta Ads accounts', group: 'Advertising', kind: 'oauth', ref: 'META_ADS', capabilities: ['ad_performance', 'lead_forms'], description: 'Connected Meta ad accounts.' },
  { id: 'google_ads', label: 'Google Ads accounts', group: 'Advertising', kind: 'oauth', ref: 'GOOGLE_ADS', capabilities: ['ad_performance', 'lead_forms'], description: 'Connected Google Ads accounts.' },
  { id: 'image', label: 'Image generation', group: 'Media', kind: 'service', ref: 'image', capabilities: ['image_generation'], description: 'Images for content.' },
  { id: 'storage', label: 'Object storage', group: 'Media', kind: 'service', ref: 'storage', capabilities: ['file_storage'], description: 'Where generated media is stored.' },
  { id: 'google_analytics', label: 'Google Analytics', group: 'Analytics', kind: 'planned', ref: null, capabilities: ['web_analytics'], description: 'Website traffic and conversion data. Not built yet.' },
  { id: 'keyword_provider', label: 'Keyword data provider', group: 'Research', kind: 'planned', ref: null, capabilities: ['keyword_metrics'], description: 'Search volume and difficulty. Not built yet; keyword research uses web search until one is connected.' },
  { id: 'linkedin', label: 'LinkedIn', group: 'Social and publishing', kind: 'planned', ref: null, capabilities: ['social_publishing', 'social_analytics'], description: 'LinkedIn publishing and analytics. Not built yet.' },
  { id: 'rendering', label: 'Video rendering infrastructure', group: 'Media', kind: 'planned', ref: null, capabilities: ['video_rendering'], description: 'A managed renderer. Rendering currently runs on the server when enabled.' },
  { id: 'publishing', label: 'Publishing platforms', group: 'Social and publishing', kind: 'planned', ref: null, capabilities: ['content_publishing'], description: 'CMS and social publishing. Not built yet; nothing is published automatically.' },
];
