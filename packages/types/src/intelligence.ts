import type {
  AdCollectionStatus,
  AdCollectionTrigger,
  AdFormat,
  AnalysisLayer,
  AnalysisTheme,
  CompetitorClassification,
  CompetitorDiscoveryStatus,
  CompetitorOrigin,
  CampaignFindingKind,
  CompetitorAspect,
  CompetitorSnapshotKind,
  CompetitorStatus,
  EvidenceType,
  IntegrationProvider,
  IntelligenceEventType,
  SocialNetwork,
  TrendDirection,
  TrendStatus,
} from '@mp/shared';
import type { IsoDate } from './domain';

/** Provenance of a finding (see ProvenanceShape in @mp/shared). */
export interface FindingProvenanceDto {
  evidence: EvidenceType;
  sourceKind: 'CAMPAIGN_DATA' | 'CRM' | 'BRAIN' | 'WEB' | 'AD_LIBRARY' | 'AI' | 'MEMBER';
  source: string;
  url: string | null;
  retrievedAt: IsoDate;
  publishedAt: IsoDate | null;
  verification: 'VERIFIED' | 'UNVERIFIED';
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  period: { from: string; to: string } | null;
}

/**
 * The "Why am I seeing this?" contract. Every insight shown to a business owner answers these
 * questions in plain language, with the supporting data and its limits.
 */
export interface InsightExplanationDto {
  /** What happened / what was discovered. */
  what: string;
  /** Why it may have happened (hypotheses are labeled as such). */
  why: string;
  whyItMatters: string;
  evidence: Array<{ label: string; value: string; evidence: EvidenceType; sourceKind: FindingProvenanceDto['sourceKind']; period?: { from: string; to: string } | null; url?: string | null; asOf?: IsoDate | null }>;
  nextSteps: string[];
  /** Where in the dashboard the user can act on it. */
  dashboardHelp: Array<{ label: string; href: string }>;
  limitations: string[];
}

export interface OutdatedDto {
  since: IsoDate;
  reasons: Array<{ type: IntelligenceEventType; summary: string; at: IsoDate }>;
}

// ── Campaign intelligence ────────────────────────────────────────────────────

export interface CampaignFindingDto {
  id: string;
  kind: CampaignFindingKind;
  severity: 'critical' | 'warning' | 'positive' | 'info';
  title: string;
  campaign: { id: string | null; name: string; provider: IntegrationProvider | null; currency: string } | null;
  explanation: InsightExplanationDto;
}

export interface CampaignIntelligenceDto {
  range: { from: string; to: string };
  previous: { from: string; to: string };
  crmScope: 'ORG' | 'OWN' | 'NONE';
  available: boolean;
  reason: string | null;
  /** Per currency; platform and CRM figures kept separate. Null = not available (never zero-filled). */
  summary: Array<{ currency: string; spendMicros: number; platformConversions: number | null; platformLeads: number | null; crmLeads: number | null; qualified: number | null; wonDeals: number | null; previousSpendMicros: number | null }>;
  findings: CampaignFindingDto[];
  dataFreshness: IsoDate | null;
  limitations: string[];
}

// ── Competitors ──────────────────────────────────────────────────────────────

export interface CompetitorDto {
  id: string;
  name: string;
  website: string | null;
  domains: string[];
  socialHandles: Partial<Record<SocialNetwork, string>>;
  adLibraryPageIds: string[];
  adCountries: string[];
  products: string[];
  markets: string[];
  notes: string | null;
  status: CompetitorStatus;
  discoveryStatus: CompetitorDiscoveryStatus;
  classification: CompetitorClassification;
  origin: CompetitorOrigin;
  discoveryReason: string | null;
  discoveryEvidence: Array<{ title: string; url: string }>;
  positioning: string | null;
  adStats: { total: number; active: number; newLast7Days: number; lastCollectedAt: IsoDate | null };
  fromBrain: boolean;
  lastScannedAt: IsoDate | null;
  lastAdSyncAt: IsoDate | null;
  latest: { summary: string; capturedAt: IsoDate; observations: number; ads: number; changes: string[] } | null;
  version: number;
  createdAt: IsoDate;
}

export interface CompetitorSnapshotDto {
  id: string;
  kind: CompetitorSnapshotKind;
  capturedAt: IsoDate;
  summary: string;
  observations: Array<{ aspect: CompetitorAspect; text: string; provenance: FindingProvenanceDto }>;
  opportunities: Array<{ text: string; basis: string; evidence: EvidenceType }>;
  ads: Array<{ externalId: string; pageName: string | null; bodies: string[]; titles: string[]; descriptions: string[]; platforms: string[]; startedAt: string | null; stoppedAt: string | null; snapshotUrl: string | null }>;
  sources: Array<{ id: string; title: string; url: string; publishedAt: string | null }>;
  limitations: string[];
  changes: string[];
  meta: { provider: string | null; model: string | null };
}

export interface CompetitorDetailDto {
  competitor: CompetitorDto;
  snapshots: CompetitorSnapshotDto[];
  capabilities: { webScan: { available: boolean; reason: string | null }; adLibrary: { available: boolean; reason: string | null } };
}

// ── Market trends ────────────────────────────────────────────────────────────

export interface MarketTrendDto {
  id: string;
  title: string;
  description: string;
  direction: TrendDirection;
  status: TrendStatus;
  industry: string | null;
  markets: string[];
  audience: string | null;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  firstSeenAt: IsoDate;
  lastSeenAt: IsoDate;
  observations: Array<{ at: IsoDate; direction: TrendDirection; sources: number }>;
  explanation: InsightExplanationDto & { relevance: string; opportunity: string; contentIdeas: string[] };
  evidence: FindingProvenanceDto[];
  version: number;
}

export interface TrendScanDto {
  id: string;
  topic: string;
  industry: string | null;
  markets: string[];
  windowDays: number;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  error: string | null;
  sources: number;
  kept: number;
  rejected: Array<{ title: string; reason: string }>;
  taskId: string | null;
  createdAt: IsoDate;
}

export interface IntelligenceEventDto {
  id: string;
  type: IntelligenceEventType;
  summary: string;
  affected: { strategies: number; briefs: number };
  createdAt: IsoDate;
}

export interface IntelligenceStatusDto {
  search: { available: boolean; reason: string | null };
  adLibrary: { available: boolean; reason: string | null };
  scans: { available: boolean; reason: string | null };
}

// ── Command Center ───────────────────────────────────────────────────────────

export interface AttentionItemDto {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  href: string;
  explanation: InsightExplanationDto;
}

type Section<T> = ({ available: true; reason: null } & T) | { available: false; reason: string };

/** One open recommendation as the Command Center shows it (full detail is on the Recommendations page). */
export interface PriorityRecommendationDto {
  id: string;
  title: string;
  category: string;
  priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  status: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  /** How the finding is supported: YOUR_DATA, SOURCED, INTERPRETATION or HYPOTHESIS. */
  findingClass: string;
  proposedAction: string;
  businessObjective: string;
  whyItMatters: string;
  expectedImpact: string;
  evidence: Array<{ label: string; value: string; evidenceType: string | null; url: string | null; observedAt: IsoDate | null }>;
  related: Array<{ type: string; id: string | null; name: string }>;
  nextAction: { label: string; href: string } | null;
  createdAt: IsoDate;
  version: number;
}

export interface CommandCenterDto {
  generatedAt: IsoDate;
  business: Section<{ name: string; description: string | null; objectives: string[]; products: number; profileCompleteness: { filled: number; total: number } }>;
  campaigns: Section<{ intelligence: CampaignIntelligenceDto }>;
  competitors: Section<{ tracked: number; recent: Array<{ id: string; name: string; capturedAt: IsoDate; kind: CompetitorSnapshotKind; summary: string; changes: string[] }>; scansAvailable: boolean; scanReason: string | null; workbook?: { version: number; fileName: string; records: number; brands: number; importedAt: IsoDate | null } | null }>;
  trends: Section<{ items: MarketTrendDto[] }>;
  strategy: Section<{
    active: { id: string; title: string; summary: string; acceptedAt: IsoDate; outdated: OutdatedDto | null; pillars: string[] } | null;
    recommendations: { pendingReview: number; accepted: number; top: Array<{ id: string; title: string; priority: string; status: string; confidence: string }> };
  }>;
  content: Section<{
    byStatus: Record<string, number>;
    pendingReview: Array<{ id: string; title: string; platform: string }>;
    upcoming: Array<{ id: string; title: string; date: string; platform: string; contentId: string | null }>;
    briefs: { draft: number; ready: number; outdated: number };
    images: { generated: number; awaitingApproval: number; recent: Array<{ id: string; fileUrl: string; contentId: string; placeholder: boolean }> };
    videos: { byStatus: Record<string, number>; recent: Array<{ id: string; title: string; status: string; hasVideo: boolean }> };
  }>;
  measurement: Section<{
    published: { count: number; last30Days: number };
    contentPerformance: { available: false; reason: string };
    crm: { leads: number | null; qualified: number | null; wonDeals: number | null; scope: 'ORG' | 'OWN' | 'NONE' };
    strategyEffectiveness: string;
  }>;
  /** Open recommendations, highest priority first. `total` counts all open ones, `items` is the (filtered) top of the list. */
  priorities: Section<{ total: number; byPriority: Record<'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW', number>; items: PriorityRecommendationDto[] }>;
  /** Work the system does on its own (research, analysis, recommendations) and what waits for a decision. */
  autopilot: Section<{
    enabled: boolean;
    /** Null when an AI provider is usable; otherwise why automatic work is paused. */
    pausedReason: string | null;
    awaitingApproval: { research: number; analyses: number; strategies: number; recommendations: number; optimizationActions: number };
    activity: Array<{ kind: string; status: string; at: IsoDate }>;
  }>;
  attention: AttentionItemDto[];
  recentChanges: IntelligenceEventDto[];
}

// ── Competitor intelligence (Discover phase) ─────────────────────────────────

/** A public ad as exposed by the source. `unavailable` lists what the source did not provide (never guessed). */
export interface CompetitorAdDto {
  id: string;
  competitorId: string;
  competitorName: string;
  source: 'META_AD_LIBRARY';
  externalId: string;
  pageName: string | null;
  bodies: string[];
  titles: string[];
  descriptions: string[];
  captions: string[];
  languages: string[];
  platforms: string[];
  bylines: string | null;
  format: AdFormat;
  callToAction: string | null;
  landingUrl: string | null;
  snapshotUrl: string | null;
  libraryUrl: string;
  startedAt: IsoDate | null;
  stoppedAt: IsoDate | null;
  isActive: boolean | null;
  firstSeenAt: IsoDate;
  lastSeenAt: IsoDate;
  revisions: Array<{ at: IsoDate; changed: string[] }>;
  unavailable: string[];
}

export interface AdCollectionRunDto {
  id: string;
  competitorId: string;
  trigger: AdCollectionTrigger;
  status: AdCollectionStatus;
  pagesFetched: number;
  adsFetched: number;
  adsNew: number;
  adsChanged: number;
  adsStopped: number;
  resumable: boolean;
  error: string | null;
  notes: string[];
  startedAt: IsoDate | null;
  finishedAt: IsoDate | null;
  createdAt: IsoDate;
}

export interface AdStatsDto {
  total: number;
  active: number;
  inactive: number;
  unknownStatus: number;
  byPlatform: Array<{ key: string; count: number }>;
  byFormat: Array<{ key: string; count: number }>;
  byLanguage: Array<{ key: string; count: number }>;
  /** Domains shown as link captions on ads (what the ad displays; not a verified landing page). */
  captionDomains: Array<{ key: string; count: number }>;
  /** Most repeated headlines/copy openings (exact repetition across ads). */
  repeatedHeadlines: Array<{ key: string; count: number }>;
  byMonth: Array<{ month: string; started: number }>;
  oldestStart: IsoDate | null;
  newestStart: IsoDate | null;
}

export interface AnalysisEvidenceAdDto {
  id: string;
  competitorName: string;
  excerpt: string;
  libraryUrl: string;
  startedAt: IsoDate | null;
}
export interface CompetitorFindingDto {
  id: string;
  layer: AnalysisLayer;
  theme: AnalysisTheme;
  text: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  reasoning: string;
  limitations: string | null;
  evidence: AnalysisEvidenceAdDto[];
}
export interface CompetitorAnalysisDto {
  id: string;
  competitorId: string | null;
  scopeLabel: string;
  generatedAt: IsoDate;
  adCount: number;
  competitorCount: number;
  summary: string;
  findings: CompetitorFindingDto[];
  stats: AdStatsDto | null;
  coverage: { adsAnalysed: number; adsAvailable: number; lowCoverage: boolean; notes: string[] };
  limitations: string[];
  hypotheses: Array<{ id: string; text: string; metricToWatch: string }>;
  meta: { provider: string | null; model: string | null };
  /** True when ads were collected after this analysis was generated. */
  stale: boolean;
}

export interface CompetitorIntelOverviewDto {
  capabilities: {
    discovery: { available: boolean; reason: string | null };
    adLibrary: { available: boolean; reason: string | null };
    analysis: { available: boolean; reason: string | null };
  };
  counts: { identified: number; suggested: number; confirmed: number; rejected: number; withAds: number; totalAds: number; newAdsLast7Days: number; activeAds: number };
  freshness: { lastCollectedAt: IsoDate | null; lastAnalysisAt: IsoDate | null; stale: boolean };
  competitors: CompetitorDto[];
  activeRuns: AdCollectionRunDto[];
  recentRuns: Array<AdCollectionRunDto & { competitorName: string }>;
  analysis: CompetitorAnalysisDto | null;
  unavailableMetrics: string[];
  /** Discover completion: what is done and what remains. */
  completion: { state: 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETE'; steps: Array<{ key: string; label: string; done: boolean; hint: string | null }> };
}

export interface CompetitorCompareDto {
  competitors: Array<{
    id: string;
    name: string;
    classification: CompetitorClassification;
    positioning: string | null;
    adStats: AdStatsDto;
    themes: Array<{ theme: AnalysisTheme; text: string; confidence: 'HIGH' | 'MEDIUM' | 'LOW' }>;
    topCaptionDomains: string[];
    ctas: string[];
  }>;
  notes: string[];
}

export interface PageCandidateDto {
  pageId: string;
  pageName: string;
  adsSeen: number;
}
