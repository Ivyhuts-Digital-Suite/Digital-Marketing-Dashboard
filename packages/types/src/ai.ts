import type { StrategyInitiativeDto, StrategyInsightDto } from './strategise';
import type {
  AiAgentId,
  AiErrorCategory,
  AiProviderId,
  AiExecutionStatus,
  AiProviderKey,
  AiTaskKind,
  AiTaskStatus,
  BrainItemKind,
  BrainProfileField,
  ClaimKind,
  ConfidenceLevel,
  CrmScope,
  DocumentStatus,
  FactOrigin,
  FindingKind,
  RecommendationCategory,
  RecommendationPriority,
  AutopilotJob,
  RecommendationStatus,
  FindingClass,
  ResearchMode,
  ResearchType,
  VerificationState,
} from '@mp/shared';
import type { IsoDate } from './domain';
import type { CrmUserRef, Paginated } from './crm';

export interface ProvenanceDto {
  origin: FactOrigin;
  verification: VerificationState;
  /** Human-readable origin detail, e.g. "Research: Competitor research (12 Nov)". */
  sourceLabel: string | null;
  sourceUrl: string | null;
  sourceId: string | null;
  updatedAt: IsoDate | null;
  updatedBy: CrmUserRef | null;
  verifiedBy: CrmUserRef | null;
  verifiedAt: IsoDate | null;
}

export interface BrainFieldDto extends ProvenanceDto {
  field: BrainProfileField;
  value: string | null;
}

export interface BrainItemDto extends ProvenanceDto {
  id: string;
  kind: BrainItemKind;
  title: string;
  description: string | null;
  attributes: Record<string, string>;
  version: number;
}

/** Money with its currency in micros (ad platforms) or minor units (CRM) — never combined. */
export interface AmountDto {
  currency: string;
  value: string;
}

export interface CurrencyPerformanceDto {
  currency: string;
  spend: AmountDto;
  impressions: number;
  clicks: number;
  ctr: number | null;
  cpc: AmountDto | null;
  cpm: AmountDto | null;
  /** Platform-reported conversions (not CRM leads). */
  platformConversions: number;
  /** Platform-reported leads; null when no row tracks leads (unavailable, not zero). */
  platformLeads: number | null;
  cpl: AmountDto | null;
  roas: number | null;
}

/** Derived intelligence built from the organization's own records (aggregates only). */
export interface ContextSummaryDto {
  version: number;
  builtAt: IsoDate;
  range: { from: string; to: string };
  scope: CrmScope;
  advertising: {
    available: boolean;
    reason: string | null;
    connectedAccounts: number;
    activeCampaigns: number;
    channels: string[];
    byCurrency: CurrencyPerformanceDto[];
    topCampaigns: Array<{ id: string; name: string; provider: string; currency: string; spend: AmountDto; platformLeads: number | null; platformConversions: number }>;
    dataThrough: string | null;
  } | null;
  leads: {
    available: boolean;
    total: number;
    bySource: Array<{ source: string; count: number }>;
    attributed: number;
    attributionRate: number | null;
    qualified: number | null;
    converted: number;
  } | null;
  sales: {
    available: boolean;
    openDeals: number;
    pipeline: Array<{ currency: string; open: AmountDto; weighted: AmountDto }>;
    wonDeals: number;
    lostDeals: number;
    winRate: number | null;
    wonRevenue: Array<{ currency: string; amount: AmountDto }>;
    attributedRevenue: Array<{ currency: string; amount: AmountDto; deals: number }>;
    leadToDealRate: number | null;
  } | null;
  notes: string[];
}

export interface BrainDto {
  profile: BrainFieldDto[];
  items: BrainItemDto[];
  version: number;
  context: ContextSummaryDto | null;
  refresh: { status: 'NEVER' | 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'; lastRefreshedAt: IsoDate | null; lastError: string | null; taskId: string | null; autoRefresh: boolean; stale: boolean };
  completeness: { filled: number; total: number; verified: number };
}

export interface AiProviderStatusDto {
  provider: AiProviderKey;
  label: string;
  configured: boolean;
  model: string | null;
  reason: string | null;
  isDefault: boolean;
}

export interface AiStatusDto {
  providers: AiProviderStatusDto[];
  available: boolean;
  testMode: boolean;
  search: { configured: boolean; provider: string | null };
  fallbackProviders: string[];
  /** The organization's single active provider and where its configuration comes from. */
  activeProvider: AiProviderId | null;
  activeSource: 'organization' | 'environment' | 'none';
  unavailableReason: string | null;
  agents: Array<{ id: AiAgentId; name: string; description: string; version: string; enabled: boolean; provider: string | null; model: string | null; available: boolean; reason: string | null }>;
}

export interface AiTaskDto {
  id: string;
  kind: AiTaskKind;
  status: AiTaskStatus;
  progress: { stage: string; percent: number; message: string | null };
  resultRef: { type: string; id: string } | null;
  error: { category: AiErrorCategory; message: string } | null;
  requestedBy: CrmUserRef | null;
  createdAt: IsoDate;
  startedAt: IsoDate | null;
  finishedAt: IsoDate | null;
  cancelRequested: boolean;
}

export interface GenerationMetaDto {
  /** "none" when the result was computed without a model call. */
  provider: AiProviderKey | 'none';
  model: string;
  executionId: string | null;
  contextVersion: number | null;
  generatedAt: IsoDate;
  fallbackFrom: string | null;
}

export interface ResearchSourceDto {
  id: string;
  title: string;
  url: string;
  domain: string;
  publishedAt: string | null;
  retrievedAt: IsoDate;
  excerpt: string;
  flagged: boolean;
}

export interface ResearchFindingDto {
  claim: string;
  kind: ClaimKind;
  sourceIds: string[];
  confidence: ConfidenceLevel;
  detail: string | null;
}

export interface ResearchReportDto {
  id: string;
  type: ResearchType;
  topic: string;
  objective: string | null;
  mode: ResearchMode;
  summary: string;
  findings: ResearchFindingDto[];
  sources: ResearchSourceDto[];
  limitations: string[];
  status: DocumentStatus;
  /** Research thread number (1 = first report on this type + topic). */
  version: number;
  /** Optimistic-concurrency version of this document. */
  docVersion: number;
  previousVersionId: string | null;
  createdBy: CrmUserRef | null;
  createdAt: IsoDate;
  meta: GenerationMetaDto;
}

export interface EvidenceDto {
  id: string;
  label: string;
  value: string;
  source: string;
  /** Provenance, present on evidence gathered by the intelligence engine (absent on older records). */
  evidenceType?: string;
  url?: string | null;
  /** When the observation was made or the source retrieved. */
  observedAt?: string | null;
  period?: { from: string; to: string } | null;
}

export interface StrategyContentDto {
  executiveSummary: string;
  businessObjective: string;
  currentSituation: string;
  evidence: EvidenceDto[];
  targetAudience: string;
  positioning: string;
  channelStrategy: Array<{ channel: string; role: string; rationale: string; evidenceIds: string[] }>;
  campaignObjectives: string[];
  campaignThemes: Array<{ theme: string; description: string }>;
  budgetAllocation: Array<{ channel: string; share: string; rationale: string }>;
  kpiTargets: Array<{ kpi: string; target: string; basis: string; isEstimate: true }>;
  timeline: Array<{ period: string; activities: string[] }>;
  risks: string[];
  assumptions: string[];
  measurementPlan: string;
  expectedOutcomes: Array<{ outcome: string; label: 'ESTIMATE' | 'HYPOTHESIS' }>;
  // M13 sections (absent on strategies generated before M13)
  historicalPerformance?: string;
  competitorAnalysis?: { summary: string; differentiation: string; evidenceIds: string[] };
  industryOpportunities?: Array<{ opportunity: string; whyItMatters: string; evidenceIds: string[] }>;
  paidCampaignPlans?: Array<{ name: string; channel: string; objective: string; audience: string; message: string; budgetShare: string; evidenceIds: string[] }>;
  organicPlan?: Array<{ channel: string; approach: string; cadence: string }>;
  contentPillars?: Array<{ pillar: string; description: string; audience: string; formats: string[]; topics: string[]; evidenceIds: string[] }>;
  videoRecommendations?: Array<{ concept: string; purpose: string; format: string }>;
  socialRecommendations?: Array<{ idea: string; platform: string; format: string }>;
  seoStrategy?: { focusTopics: string[]; keywordThemes: string[]; contentGaps: string[]; notes: string };
  reasoning?: string;
  // Strategise sections (absent on strategies generated earlier)
  priority?: 'HIGH' | 'MEDIUM' | 'LOW';
  initiatives?: StrategyInitiativeDto[];
  roadmap?: Array<{ phase: string; timeframe: string; focus: string; initiativeIds: string[] }>;
  keyInsights?: StrategyInsightDto[];
  confidence?: { level: ConfidenceLevel; rationale: string };
  limitations?: string[];
  changeSummary?: { changes: string[]; reasons: string[]; evidenceIds: string[] };
  assumptionChecks?: Array<{ assumption: string; status: 'VALIDATED' | 'INVALIDATED' | 'UNCERTAIN'; note: string; evidenceIds: string[] }>;
}

export interface ReviewEntryDto {
  from: RecommendationStatus;
  to: RecommendationStatus;
  by: CrmUserRef | null;
  at: IsoDate;
  note: string | null;
}

export interface StrategyDto {
  id: string;
  title: string;
  status: DocumentStatus;
  version: number;
  revision: number;
  rootId: string;
  previousId: string | null;
  supersededById?: string | null;
  origin?: 'AUTO' | 'MANUAL';
  inputs: { objective: string; audience: string | null; channels: string[]; horizonMonths: number; budgetNote: string | null; researchIds: string[]; revisionInstructions: string | null };
  content: StrategyContentDto;
  /** Set when intelligence it was built on changed since (M13). The strategy itself is unchanged. */
  outdated: { since: IsoDate; reasons: Array<{ type: string; summary: string; at: IsoDate }> } | null;
  crmScope: CrmScope;
  reviewHistory: ReviewEntryDto[];
  createdBy: CrmUserRef | null;
  createdAt: IsoDate;
  meta: GenerationMetaDto;
}

export interface FindingMetricDto {
  name: string;
  current: string | null;
  previous: string | null;
  change: number | null;
  currency: string | null;
}

export interface AnalysisFindingDto {
  index: number;
  kind: FindingKind;
  title: string;
  /** Factual observation computed from the data (never written by the model). */
  observation: string;
  explanation: string;
  hypotheses: string[];
  nextStep: string;
  confidence: ConfidenceLevel;
  dateRange: { from: string; to: string };
  comparisonRange: { from: string; to: string } | null;
  metrics: FindingMetricDto[];
  evidenceRefs: Array<{ type: string; id: string | null; label: string }>;
}

export interface AnalysisReportDto {
  id: string;
  range: { from: string; to: string };
  comparison: { from: string; to: string } | null;
  summary: string;
  findings: AnalysisFindingDto[];
  dataQuality: string[];
  crmScope: CrmScope;
  status: DocumentStatus;
  createdBy: CrmUserRef | null;
  createdAt: IsoDate;
  meta: GenerationMetaDto;
  recommendationIds: string[];
}

export interface RecommendationDto {
  id: string;
  agentId: AiAgentId;
  source: { type: 'ANALYSIS' | 'STRATEGY' | 'MANUAL' | 'INTELLIGENCE'; id: string | null; label: string | null };
  title: string;
  description: string;
  proposedAction: string;
  businessObjective: string;
  nextAction: { label: string; href: string } | null;
  related: Array<{ type: 'CAMPAIGN' | 'COMPETITOR' | 'TREND' | 'CONTENT' | 'AUDIENCE'; id: string | null; name: string }>;
  findingClass: FindingClass;
  evidenceCheckedAt: IsoDate | null;
  updatedAt: IsoDate;
  category: RecommendationCategory;
  priority: RecommendationPriority;
  evidence: EvidenceDto[];
  expectedBenefit: string;
  assumptions: string[];
  risks: string[];
  confidence: ConfidenceLevel;
  status: RecommendationStatus;
  reviewBy: IsoDate | null;
  history: ReviewEntryDto[];
  createdAt: IsoDate;
  version: number;
}

export interface AiExecutionDto {
  id: string;
  agentId: AiAgentId;
  agentVersion: string;
  operation: string;
  provider: string | null;
  model: string | null;
  fallbackFrom: string | null;
  status: AiExecutionStatus;
  actor: { type: 'user' | 'system'; user: CrmUserRef | null };
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  durationMs: number | null;
  attempts: number;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  cost: { usd: string | null; priced: boolean; priceAsOf: string | null };
  contextVersion: number | null;
  toolCalls: Array<{ name: string; ok: boolean; durationMs: number; error: string | null }>;
  error: { category: AiErrorCategory; message: string } | null;
  taskId: string | null;
  outputRef: { type: string; id: string } | null;
  hasTrace: boolean;
}

export interface AiExecutionTraceDto {
  executionId: string;
  redacted: true;
  prompt: string;
  response: string;
  createdAt: IsoDate;
}

export interface AiUsageDto {
  month: string;
  limits: { monthlyTokens: number | null; monthlyCostUsd: string | null; warnAtPercent: number };
  used: { tokens: number; costUsd: string; unpricedTokens: number; reservedTokens: number };
  percentUsed: number | null;
  warning: string | null;
  byProvider: Array<{ provider: string; model: string; tokens: number; costUsd: string | null; runs: number }>;
  byAgent: Array<{ agentId: AiAgentId; tokens: number; runs: number; failures: number; limit: number | null }>;
  pricing: Array<{ key: string; inputPerMTok: number; outputPerMTok: number; asOf: string }>;
}

export interface AiSettingsDto {
  budgets: { monthlyTokens: number | null; monthlyCostUsd: number | null; warnAtPercent: number };
  agents: Record<AiAgentId, { enabled: boolean; provider: string | null; model: string | null; monthlyTokens: number | null }>;
  brainAutoRefresh: boolean;
  autopilot: boolean;
  /** Effective repeat interval in hours for every Autopilot job. */
  autopilotCadenceHours: Record<AutopilotJob, number>;
  limits: { maxConcurrent: number; maxRunsPerHour: number; maxOutputTokens: number; maxContextChars: number };
  version: number;
}

export type AiPage<T> = Paginated<T>;

// ── Autopilot ────────────────────────────────────────────────────────────────

export interface AutopilotRunDto {
  id: string;
  trigger: 'SCHEDULE' | 'MANUAL';
  status: 'RUNNING' | 'SUCCEEDED' | 'PARTIAL' | 'FAILED';
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  durationMs: number | null;
  steps: Array<{ step: string; outcome: 'started' | 'skipped' | 'failed'; reason: string | null; taskId: string | null }>;
  opportunities: { candidates: number; created: number; refreshed: number; expired: number } | null;
  error: string | null;
}

export interface AutopilotStatusDto {
  enabled: boolean;
  /** False when no AI provider is usable: evidence-based recommendations still run, model-backed work is paused. */
  aiAvailable: boolean;
  running: boolean;
  lastRunAt: IsoDate | null;
  lastSuccessAt: IsoDate | null;
  nextRunAt: IsoDate | null;
  runs: AutopilotRunDto[];
}
