import type { ConfidenceLevel, IntegrationProvider, RecommendationPriority, RecommendationStatus } from '@mp/shared';
import type { IsoDate } from './domain';
import type { MoneyDto } from './crm';
import type { CompetitorAnalysisDto } from './intelligence';

/** Where the Analyse stage is in its life cycle. Derived from stored state, never guessed. */
export type AnalyseLifecycle = 'NOT_STARTED' | 'COLLECTING_DATA' | 'ANALYZING' | 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'NEEDS_CONFIGURATION';

export type CoverageState = 'AVAILABLE' | 'UNAVAILABLE' | 'SYNC_FAILED' | 'NEEDS_CONFIGURATION' | 'INSUFFICIENT';

export interface CoverageActionDto {
  label: string;
  /** In-app destination. Mutually exclusive with `kind`. */
  href?: string;
  /** An action the page performs itself. */
  kind?: 'RETRY_SYNC' | 'RUN_ANALYSIS';
}

export interface CoverageItemDto {
  id: string;
  label: string;
  state: CoverageState;
  detail: string;
  updatedAt: IsoDate | null;
  action: CoverageActionDto | null;
}

/**
 * One headline number. `value` is integer micros for `money`, a count for `count`, and a
 * plain number for `percent` (already ×100) and `ratio`. Null always means "not available"
 * and `unavailable` says why; it never means zero.
 */
export interface AnalyseMetricDto {
  key: string;
  label: string;
  /** One plain-language sentence for a non-technical reader. */
  explain: string;
  unit: 'money' | 'count' | 'percent' | 'ratio';
  currency: string | null;
  value: number | null;
  previous: number | null;
  changePct: number | null;
  /** Whether a rise is good, bad or neither, so the interface can colour a change correctly. */
  better: 'UP' | 'DOWN' | 'NEUTRAL';
  source: string;
  sourceKind: 'PLATFORM' | 'CRM' | 'CALCULATED';
  unavailable: string | null;
}

export interface AnalyseCrmCountsDto {
  leads: number;
  qualified: number;
  disqualified: number;
  won: number;
}

export interface AnalyseChannelDto {
  provider: IntegrationProvider;
  label: string;
  currency: string;
  spendMicros: number;
  spendSharePct: number | null;
  impressions: number;
  clicks: number;
  ctr: number | null;
  conversions: number;
  platformLeads: number | null;
  cplMicros: number | null;
  previousSpendMicros: number | null;
  spendChangePct: number | null;
  previousConversions: number | null;
}

export interface AnalyseCampaignDto {
  id: string | null;
  name: string;
  provider: IntegrationProvider | null;
  currency: string;
  spendMicros: number;
  spendSharePct: number | null;
  conversions: number;
  platformLeads: number | null;
  /** CRM leads credited to this campaign by stored attribution evidence only. */
  crmLeads: number | null;
  qualified: number | null;
  costPerCrmLeadMicros: number | null;
  costPerQualifiedMicros: number | null;
  previousSpendMicros: number | null;
  previousConversions: number | null;
  verdict: 'BEST' | 'WEAK' | 'NO_RESULTS' | 'NEUTRAL';
  href: string;
}

export interface AnalyseSourceRowDto {
  channel: string;
  label: string;
  leads: number;
  qualified: number;
  won: number;
}

export interface AnalyseFunnelDto {
  available: boolean;
  reason: string | null;
  scope: 'ORG' | 'OWN' | 'NONE';
  current: AnalyseCrmCountsDto | null;
  previous: AnalyseCrmCountsDto | null;
  leadToQualifiedPct: number | null;
  qualifiedToWonPct: number | null;
  attributedLeads: number | null;
  unattributedLeads: number | null;
  wonRevenue: MoneyDto[];
  bySource: AnalyseSourceRowDto[];
}

export interface AnalyseTrendDto {
  currency: string;
  points: Array<{ day: string; spendMicros: number; conversions: number }>;
}

export interface AnalyseChangeDto {
  scope: 'CHANNEL' | 'CAMPAIGN' | 'CRM' | 'ACCOUNT';
  label: string;
  metric: string;
  currency: string | null;
  current: number;
  previous: number;
  changePct: number;
  direction: 'UP' | 'DOWN';
  unit: 'money' | 'count';
}

export type FindingType = 'PROBLEM' | 'OPPORTUNITY' | 'POSITIVE';
export type FindingPriority = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type FindingLayer = 'OBSERVED' | 'INTERPRETATION' | 'HYPOTHESIS';

export interface AnalyseFindingDto {
  id: string;
  type: FindingType;
  area: 'SPEND' | 'CONVERSION' | 'LEAD_QUALITY' | 'CAMPAIGN' | 'COMPETITIVE' | 'DATA';
  title: string;
  description: string;
  evidence: Array<{ label: string; value: string; source: string }>;
  businessImpact: string;
  confidence: ConfidenceLevel;
  priority: FindingPriority;
  nextStep: string;
  /** The highest layer this statement reaches. Observations are computed; the rest is labelled. */
  layer: FindingLayer;
  possibleCauses: string[];
  /** The campaigns, channels or competitors the finding is about. */
  affected: Array<{ type: 'CAMPAIGN' | 'COMPETITOR' | 'CHANNEL' | 'AUDIENCE'; name: string; href: string | null }>;
  links: Array<{ label: string; href: string }>;
  limitations: string[];
}

export interface AnalyseRecommendationDto {
  /** Stable key. For stored recommendations it is the recommendation id. */
  key: string;
  recommendationId: string | null;
  origin: 'AI' | 'RULE';
  title: string;
  what: string;
  why: string;
  supportingFindings: string[];
  affected: Array<{ type: 'CAMPAIGN' | 'COMPETITOR' | 'CHANNEL' | 'AUDIENCE'; name: string; href: string | null }>;
  expectedOutcome: string;
  approach: string;
  priority: RecommendationPriority;
  confidence: ConfidenceLevel;
  status: RecommendationStatus | null;
  /** True once the recommendation is approved, which makes it available to Strategise. */
  availableToStrategy: boolean;
  /** Always a hypothesis: nothing here is a promised result. */
  outcomeIsHypothesis: true;
}

export interface AnalyseAiFindingDto {
  index: number;
  kind: string;
  group: 'WORKING' | 'NOT_WORKING' | 'CONTEXT';
  title: string;
  /** Computed from data. */
  observation: string;
  /** Written by the model. */
  interpretation: string;
  hypotheses: string[];
  nextStep: string;
  confidence: ConfidenceLevel;
  metrics: Array<{ name: string; current: string | null; previous: string | null; change: number | null }>;
  evidence: Array<{ type: string; label: string }>;
}

export interface AnalyseAiReportDto {
  id: string;
  createdAt: IsoDate;
  range: { from: string; to: string };
  summary: string;
  provider: string;
  model: string;
  findings: AnalyseAiFindingDto[];
  dataQuality: string[];
  /** Newer data has arrived since this report was written. */
  stale: boolean;
}

export interface AnalyseCompetitorDto {
  available: boolean;
  reason: string | null;
  tracked: number;
  confirmed: number;
  totalAds: number;
  activeAds: number;
  lastCollectedAt: IsoDate | null;
  analysis: CompetitorAnalysisDto | null;
  unavailableMetrics: string[];
  /** How the business's own results relate to the competitor picture, as labelled hypotheses. */
  hypotheses: string[];
}

export interface AnalyseStateDto {
  lifecycle: AnalyseLifecycle;
  headline: string;
  detail: string;
  /** Latest analysis task, when one is running or has failed. */
  taskId: string | null;
  progress: { stage: string; percent: number; message: string | null } | null;
  lastAnalysedAt: IsoDate | null;
  /** New data since the stored analysis, so a refresh would change something. */
  dataChanged: boolean;
  canRun: boolean;
  runBlockedReason: string | null;
  canSendToStrategy: boolean;
}

export interface AnalyseOverviewDto {
  range: { from: string; to: string };
  previous: { from: string; to: string };
  days: number;
  generatedAt: IsoDate;
  state: AnalyseStateDto;
  health: {
    platform: Array<{ currency: string; metrics: AnalyseMetricDto[] }>;
    crm: { scope: 'ORG' | 'OWN' | 'NONE'; metrics: AnalyseMetricDto[]; note: string | null };
    website: { available: false; reason: string };
  };
  performance: {
    channels: AnalyseChannelDto[];
    campaigns: AnalyseCampaignDto[];
    funnel: AnalyseFunnelDto;
    trend: AnalyseTrendDto[];
    changes: AnalyseChangeDto[];
  };
  intelligence: AnalyseAiReportDto | null;
  competitors: AnalyseCompetitorDto;
  findings: AnalyseFindingDto[];
  recommendations: AnalyseRecommendationDto[];
  coverage: CoverageItemDto[];
  limitations: string[];
}

export interface AnalyseEnsureResultDto {
  syncQueued: number;
  analysisTaskId: string | null;
  reasons: string[];
}

export interface AnalyseSendResultDto {
  approved: number;
  submitted: number;
  skipped: Array<{ key: string; reason: string }>;
}
