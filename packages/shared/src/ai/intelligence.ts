/**
 * Shared intelligence vocabulary used by every consumer of the organization's marketing
 * intelligence (Content Studio today; other agents as they move onto the shared context service).
 */

/** Intelligence sources the shared context service can collect, in prompt order. */
export const INTELLIGENCE_SOURCE_KINDS = ['BRAIN', 'RESEARCH', 'STRATEGY', 'ANALYTICS', 'RECOMMENDATIONS', 'CAMPAIGNS', 'AUDIENCE', 'CRM', 'OPTIMIZATION', 'WORKBOOK', 'COMPETITORS'] as const;
export type IntelligenceSourceKind = (typeof INTELLIGENCE_SOURCE_KINDS)[number];
export const INTELLIGENCE_SOURCE_LABELS: Record<IntelligenceSourceKind, string> = {
  BRAIN: 'Marketing Brain',
  RESEARCH: 'Research',
  STRATEGY: 'Strategy',
  ANALYTICS: 'Analytics Intelligence',
  RECOMMENDATIONS: 'Recommendations',
  CAMPAIGNS: 'Campaign performance',
  AUDIENCE: 'Audience Intelligence',
  CRM: 'CRM outcomes',
  OPTIMIZATION: 'Optimization',
  WORKBOOK: 'Brands to Ads workbook',
  COMPETITORS: 'Competitor intelligence',
};

/**
 * How a piece of context is supported. Only VERIFIED_FACT, CALCULATION and EXTERNAL_RESEARCH
 * (with a retrieved URL) may carry numbers into generated output.
 */
export const EVIDENCE_TYPES = ['VERIFIED_FACT', 'UNVERIFIED_FACT', 'CALCULATION', 'EXTERNAL_RESEARCH', 'APPROVED_PLAN', 'ESTIMATE', 'AI_HYPOTHESIS', 'MEMBER_INPUT'] as const;
export type EvidenceType = (typeof EVIDENCE_TYPES)[number];
export const EVIDENCE_TYPE_LABELS: Record<EvidenceType, string> = {
  VERIFIED_FACT: 'Verified fact',
  UNVERIFIED_FACT: 'Unverified fact',
  CALCULATION: 'Calculation from your data',
  EXTERNAL_RESEARCH: 'Sourced research',
  APPROVED_PLAN: 'Approved plan',
  ESTIMATE: 'Estimate',
  AI_HYPOTHESIS: 'AI hypothesis',
  MEMBER_INPUT: 'Member input',
};
/** Evidence types that may support a number or statistic in generated content. */
export const CITABLE_EVIDENCE_TYPES: readonly EvidenceType[] = ['VERIFIED_FACT', 'CALCULATION', 'EXTERNAL_RESEARCH'];

// ── M13: unified intelligence ────────────────────────────────────────────────

/**
 * Provenance of a material finding. Every stored finding (competitor observation, trend
 * evidence, campaign finding, generated claim) carries one of these.
 */
export interface ProvenanceShape {
  evidence: EvidenceType;
  /** What produced it: a system of record, an external source, or an AI run. */
  sourceKind: 'CAMPAIGN_DATA' | 'CRM' | 'BRAIN' | 'WEB' | 'AD_LIBRARY' | 'AI' | 'MEMBER';
  /** Human-readable source (page title, data set, model run). */
  source: string;
  url: string | null;
  /** When the platform retrieved or computed it. */
  retrievedAt: string;
  /** When the source was published/updated, if known. */
  publishedAt: string | null;
  verification: 'VERIFIED' | 'UNVERIFIED';
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  /** Period the finding describes (YYYY-MM-DD), if any. */
  period: { from: string; to: string } | null;
}

/** Change events: written when underlying data changes; consumers flag (never rewrite) dependents. */
export const INTELLIGENCE_EVENT_TYPES = ['performance.synced', 'brain.updated', 'research.updated', 'competitor.updated', 'trend.updated', 'workbook.updated', 'strategy.accepted', 'content.published'] as const;
export type IntelligenceEventType = (typeof INTELLIGENCE_EVENT_TYPES)[number];
export const INTELLIGENCE_EVENT_LABELS: Record<IntelligenceEventType, string> = {
  'performance.synced': 'New campaign performance data was synced',
  'brain.updated': 'The Marketing Brain changed',
  'research.updated': 'New research was saved',
  'competitor.updated': 'New competitor intelligence was collected',
  'trend.updated': 'Market trends changed',
  'workbook.updated': 'The market intelligence workbook was updated',
  'strategy.accepted': 'A newer strategy was accepted',
  'content.published': 'Content was published',
};

/** "Potentially outdated" marker on strategies and briefs. Cleared by review or regeneration. */
export interface OutdatedShape {
  since: string;
  reasons: Array<{ type: IntelligenceEventType; summary: string; at: string }>;
}

// Competitors
export const COMPETITOR_STATUSES = ['TRACKED', 'ARCHIVED'] as const;
export type CompetitorStatus = (typeof COMPETITOR_STATUSES)[number];
export const SOCIAL_NETWORKS = ['instagram', 'facebook', 'linkedin', 'x', 'youtube', 'tiktok'] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];
export const COMPETITOR_SNAPSHOT_KINDS = ['WEB_SCAN', 'AD_LIBRARY'] as const;
export type CompetitorSnapshotKind = (typeof COMPETITOR_SNAPSHOT_KINDS)[number];
export const COMPETITOR_ASPECTS = ['POSITIONING', 'OFFER', 'MESSAGING', 'CONTENT_THEME', 'CHANNEL', 'CTA', 'SEO_TOPIC', 'STRENGTH', 'WEAKNESS', 'CHANGE'] as const;
export type CompetitorAspect = (typeof COMPETITOR_ASPECTS)[number];
export const COMPETITOR_ASPECT_LABELS: Record<CompetitorAspect, string> = { POSITIONING: 'Positioning', OFFER: 'Offers', MESSAGING: 'Messaging', CONTENT_THEME: 'Content themes', CHANNEL: 'Channels', CTA: 'Calls to action', SEO_TOPIC: 'SEO topics', STRENGTH: 'Strengths', WEAKNESS: 'Weaknesses', CHANGE: 'Changes' };

// Market trends
export const TREND_DIRECTIONS = ['EMERGING', 'RISING', 'STEADY', 'DECLINING'] as const;
export type TrendDirection = (typeof TREND_DIRECTIONS)[number];
export const TREND_STATUSES = ['ACTIVE', 'WATCH', 'STALE', 'DISMISSED'] as const;
export type TrendStatus = (typeof TREND_STATUSES)[number];
/** A trend is kept only with this many dated, retrieved sources inside the scan window. */
export const TREND_MIN_SOURCES = 2;
export const TREND_STALE_DAYS = 60;

// Campaign intelligence (deterministic findings)
export const CAMPAIGN_FINDING_KINDS = ['TOP_PERFORMER', 'UNDERPERFORMER', 'SPEND_WITHOUT_OUTCOMES', 'DECLINING', 'IMPROVING', 'LEAD_QUALITY', 'BUDGET_CONCENTRATION', 'DATA_GAP'] as const;
export type CampaignFindingKind = (typeof CAMPAIGN_FINDING_KINDS)[number];

export const INTELLIGENCE_LIMITS = { maxCompetitors: 25, scansPerCompetitorPerDay: 3, trendScansPerDay: 5, scanCacheHours: 24, maxPendingSuggestions: 20, maxTrendsPerScan: 8, eventDedupeMinutes: 10 } as const;

// ── Competitor intelligence (Discover phase) ─────────────────────────────────

/** How a competitor relates to the business. Suggested by discovery, correctable by members. */
export const COMPETITOR_CLASSIFICATIONS = ['DIRECT', 'INDIRECT', 'ASPIRATIONAL'] as const;
export type CompetitorClassification = (typeof COMPETITOR_CLASSIFICATIONS)[number];
export const COMPETITOR_CLASSIFICATION_LABELS: Record<CompetitorClassification, string> = { DIRECT: 'Direct', INDIRECT: 'Indirect', ASPIRATIONAL: 'Aspirational' };

/** SUGGESTED = found by discovery, awaiting a member; CONFIRMED = a member accepted it; REJECTED = dismissed (kept so it is not suggested again). */
export const COMPETITOR_DISCOVERY_STATUSES = ['SUGGESTED', 'CONFIRMED', 'REJECTED'] as const;
export type CompetitorDiscoveryStatus = (typeof COMPETITOR_DISCOVERY_STATUSES)[number];
export const COMPETITOR_ORIGINS = ['MANUAL', 'AI_DISCOVERY', 'BRAIN'] as const;
export type CompetitorOrigin = (typeof COMPETITOR_ORIGINS)[number];

export const AD_SOURCES = ['META_AD_LIBRARY'] as const;
export type AdSource = (typeof AD_SOURCES)[number];
/** The Ad Library API does not expose creative format; UNKNOWN is shown as "not available", never guessed. */
export const AD_FORMATS = ['IMAGE', 'VIDEO', 'CAROUSEL', 'TEXT', 'UNKNOWN'] as const;
export type AdFormat = (typeof AD_FORMATS)[number];

export const AD_COLLECTION_STATUSES = ['QUEUED', 'RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'] as const;
export type AdCollectionStatus = (typeof AD_COLLECTION_STATUSES)[number];
export const AD_COLLECTION_ACTIVE_STATUSES: readonly AdCollectionStatus[] = ['QUEUED', 'RUNNING'];
export const AD_COLLECTION_TRIGGERS = ['MANUAL', 'CONFIRMATION', 'SCHEDULED', 'RESUME'] as const;
export type AdCollectionTrigger = (typeof AD_COLLECTION_TRIGGERS)[number];

/** Layers kept apart in every analysis so observed facts are never mixed with interpretation. */
export const ANALYSIS_LAYERS = ['OBSERVED', 'INTERPRETATION', 'HYPOTHESIS', 'RECOMMENDATION'] as const;
export type AnalysisLayer = (typeof ANALYSIS_LAYERS)[number];
export const ANALYSIS_LAYER_LABELS: Record<AnalysisLayer, string> = { OBSERVED: 'Observed in ads', INTERPRETATION: 'AI interpretation', HYPOTHESIS: 'Strategic hypothesis', RECOMMENDATION: 'Recommendation' };
export const ANALYSIS_THEMES = ['THEME', 'HOOK', 'PAIN_POINT', 'VALUE_PROPOSITION', 'OFFER', 'TRUST_SIGNAL', 'SOCIAL_PROOF', 'OBJECTION', 'CTA', 'POSITIONING', 'FUNNEL', 'OPPORTUNITY'] as const;
export type AnalysisTheme = (typeof ANALYSIS_THEMES)[number];
export const ANALYSIS_THEME_LABELS: Record<AnalysisTheme, string> = { THEME: 'Messaging theme', HOOK: 'Hook', PAIN_POINT: 'Pain point', VALUE_PROPOSITION: 'Value proposition', OFFER: 'Offer or incentive', TRUST_SIGNAL: 'Trust signal', SOCIAL_PROOF: 'Social proof', OBJECTION: 'Objection handling', CTA: 'Call to action', POSITIONING: 'Positioning', FUNNEL: 'Funnel approach', OPPORTUNITY: 'Opportunity' };

/** Metrics Meta does not publish for ordinary commercial ads. Shown as "unavailable" and never estimated. */
export const UNAVAILABLE_AD_METRICS = ['Ad spend', 'Impressions', 'Reach', 'CTR', 'Conversions', 'ROAS', 'Audience targeting', 'Revenue'] as const;

export const AD_INTEL_LIMITS = {
  /** Pages of results fetched per collection run (each up to `pageSize` ads). */
  maxPagesPerRun: 30,
  pageSize: 100,
  /** Pause between pages so a run never bursts against Meta. */
  pageDelayMs: 400,
  /** Collection runs per competitor per day (manual); scheduled refreshes are separate. */
  runsPerCompetitorPerDay: 6,
  /** A competitor refreshed within this window is skipped by the scheduler. */
  refreshIntervalHours: 168,
  /** Ads analysed per analysis run (most recent first). */
  maxAdsPerAnalysis: 120,
  /** Below this many ads, analysis confidence is capped at LOW. */
  lowCoverageAds: 8,
  /** Ads whose last sighting is older than this are dropped by retention. */
  retentionDays: 540,
  maxRevisionsPerAd: 10,
  analysesKeptPerScope: 5,
  discoverySuggestionsMax: 10,
} as const;
