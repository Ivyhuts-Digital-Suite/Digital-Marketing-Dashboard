import type {
  ActionEventType,
  CampaignChangeState,
  ConfidenceLevel,
  EntityStatus,
  ExecutionFailureCategory,
  IntegrationProvider,
  MarketingChannel,
  OpportunityKind,
  OptimizationActionStatus,
  OptimizationActionType,
  RecommendationPriority,
  SegmentField,
  SegmentFlag,
  SegmentOperator,
} from '@mp/shared';
import type { IsoDate } from './domain';
import type { MoneyDto } from './crm';
import type { GenerationMetaDto } from './ai';
import type { AnalyticsDataState } from './analytics';

// ── Optimization (M7) ────────────────────────────────────────────────────────

export interface CampaignRefDto {
  id: string;
  externalId: string;
  name: string;
  provider: IntegrationProvider;
  adAccountId: string;
  accountName: string;
  accountExternalId: string;
  currency: string;
  status: EntityStatus;
}

export interface MetricFactDto {
  name: string;
  current: string | null;
  previous: string | null;
  change: number | null;
}

export interface ProposedChangeDto {
  type: OptimizationActionType;
  before: CampaignChangeState;
  after: CampaignChangeState;
  /** e.g. "Daily budget 50.00 USD → 60.00 USD (+20%)". */
  summary: string;
  /** Whether the provider and connection support executing this change, and why not. */
  executable: boolean;
  notExecutableReason: string | null;
}

export interface OpportunityDto {
  id: string;
  kind: OpportunityKind;
  priority: RecommendationPriority;
  title: string;
  campaign: CampaignRefDto;
  /** Measured facts (computed from synced data — not AI output). */
  observation: string;
  metrics: MetricFactDto[];
  evidence: Array<{ id: string; label: string; value: string; source: string }>;
  /** Deterministic estimate with its basis. Always an estimate, never a promise. */
  estimate: { summary: string; basis: string } | null;
  assumptions: string[];
  risks: string[];
  confidence: ConfidenceLevel;
  proposedChange: ProposedChangeDto | null;
  /** Action created from this opportunity, if any. */
  actionId: string | null;
  /** AI explanation (hypotheses — not established facts), when an explanation was requested. */
  ai: { explanation: string; hypotheses: string[]; nextStep: string; confidence: ConfidenceLevel } | null;
}

export interface OptimizationRunDto {
  id: string;
  range: { from: string; to: string };
  comparison: { from: string; to: string } | null;
  createdAt: IsoDate;
  createdBy: { id: string; name: string } | null;
  crmOutcomesIncluded: boolean;
  notes: string[];
  dataQuality: string[];
  opportunities: OpportunityDto[];
  counts: { opportunities: number; withAction: number; byKind: Partial<Record<OpportunityKind, number>> };
  explanation: (GenerationMetaDto & { summary: string }) | null;
  dataFreshness: IsoDate | null;
}

export interface ActionEventDto {
  type: ActionEventType;
  at: IsoDate;
  actor: { type: 'user' | 'system'; id: string | null; name: string | null };
  message: string;
  data: Record<string, unknown>;
}

export interface OptimizationActionDto {
  id: string;
  type: OptimizationActionType;
  status: OptimizationActionStatus;
  campaign: CampaignRefDto;
  before: CampaignChangeState;
  after: CampaignChangeState;
  summary: string;
  changePercent: number | null;
  reason: string | null;
  source: { runId: string; opportunityId: string } | null;
  rollbackOf: string | null;
  rolledBackBy: string | null;
  proposedBy: { id: string; name: string } | null;
  proposedAt: IsoDate;
  expiresAt: IsoDate;
  approval: { by: { id: string; name: string } | null; at: IsoDate; note: string | null } | null;
  decision: { by: { id: string; name: string } | null; at: IsoDate; note: string | null; kind: 'REJECTED' | 'CANCELLED' } | null;
  execution: {
    attempts: number;
    startedAt: IsoDate | null;
    finishedAt: IsoDate | null;
    validated: boolean;
    verified: boolean;
    liveBefore: CampaignChangeState | null;
    liveAfter: CampaignChangeState | null;
    providerRequestId: string | null;
    reconcileAttempts: number;
  };
  failure: { category: ExecutionFailureCategory; message: string } | null;
  /** What a member must do when the outcome cannot be determined or reversed automatically. */
  manualRecovery: string | null;
  /** What the current member may do now. */
  allowed: { approve: boolean; reject: boolean; cancel: boolean; recheck: boolean; rollback: boolean };
  /** Why approval is not possible right now (shown next to a disabled approve button). */
  approveBlockedReason: string | null;
  rollback: { possible: boolean; reason: string | null };
  events: ActionEventDto[];
  version: number;
}

export interface OptimizationSettingsDto {
  executionEnabled: boolean;
  allowedActions: OptimizationActionType[];
  maxBudgetIncreasePercent: number;
  maxBudgetDecreasePercent: number;
  maxActionsPerDay: number;
  campaignCooldownHours: number;
  approvalTtlHours: number;
  requireSeparateApprover: boolean;
  version: number;
  updatedAt: IsoDate | null;
  /** Executions counted today against maxActionsPerDay. */
  actionsToday: number;
  providers: Array<{ provider: IntegrationProvider; available: boolean; reason: string | null; writeScopes: string }>;
}

export interface OptimizationOverviewDto {
  settings: OptimizationSettingsDto;
  latestRun: { id: string; createdAt: IsoDate; range: { from: string; to: string }; opportunities: number } | null;
  counts: { pendingApproval: number; inProgress: number; succeeded30d: number; failed30d: number; uncertain: number };
}

// ── Advanced analytics (M8) ──────────────────────────────────────────────────

export interface FunnelAdsDto {
  spendMicros: number;
  impressions: number;
  clicks: number;
  /** Platform-reported (may include view-through or modeled conversions). */
  platformConversions: number;
  /** Platform-reported lead conversions; null when the campaigns do not track leads. */
  platformLeads: number | null;
}

export interface FunnelCrmDto {
  leads: number;
  qualified: number;
  /** Leads marked unqualified (the CRM's "disqualified" status). */
  disqualified: number;
  converted: number;
  wonDeals: number;
  /** Won revenue by deal currency (never summed across currencies). */
  wonRevenue: MoneyDto[];
}

export interface FunnelRowDto {
  key: string;
  label: string;
  provider: IntegrationProvider | null;
  campaignId: string | null;
  /** Ad account currency of the spend on this row. */
  currency: string;
  ads: FunnelAdsDto;
  crm: FunnelCrmDto | null;
  derived: {
    ctr: number | null;
    costPerPlatformLeadMicros: number | null;
    costPerCrmLeadMicros: number | null;
    costPerWonDealMicros: number | null;
    /** Won revenue (same currency only) ÷ spend. Null when currencies differ or nothing was won. */
    crmRevenuePerSpend: number | null;
    /** CRM leads ÷ platform-reported leads (%), showing tracking differences. */
    crmToPlatformLeadRatio: number | null;
  };
}

export interface InsightsFunnelDto {
  range: { from: string; to: string };
  comparison: { from: string; to: string } | null;
  /** ORG: organization-wide CRM data. OWN: only the member's records (cost per CRM outcome is then unavailable). NONE: no CRM access. */
  crmScope: 'ORG' | 'OWN' | 'NONE';
  adsAvailable: boolean;
  byCurrency: Array<{ currency: string; current: FunnelRowDto; previous: FunnelRowDto | null }>;
  byProvider: FunnelRowDto[];
  byCampaign: FunnelRowDto[];
  /** CRM outcomes without campaign evidence — shown separately, never distributed across campaigns. */
  unattributed: FunnelCrmDto | null;
  byChannel: Array<{ channel: MarketingChannel; crm: FunnelCrmDto; qualifiedRate: number | null; conversionRate: number | null }>;
  notes: string[];
  dataFreshness: { adsSyncedAt: IsoDate | null; computedAt: IsoDate };
  /** Whether synced advertising data exists, and why not when it does not. Null without campaign access. */
  dataState: AnalyticsDataState | null;
}

export interface InsightsTrendsDto {
  range: { from: string; to: string };
  metric: string;
  unit: 'currency' | 'count' | 'percent';
  series: Array<{ currency: string | null; points: Array<{ day: string; value: number | null }> }>;
  anomalies: Array<{ currency: string | null; day: string; value: number; expected: number; score: number; direction: 'up' | 'down' }>;
  method: string;
  notes: string[];
}

// ── Audiences (M8) ───────────────────────────────────────────────────────────

export interface SegmentMetricsDto {
  /** Null when suppressed (fewer than the minimum segment size). */
  size: number | null;
  suppressed: boolean;
  shareOfLeads: number | null;
  qualifiedRate: number | null;
  unqualifiedRate: number | null;
  conversionRate: number | null;
  consentGrantedRate: number | null;
  possibleDuplicateRate: number | null;
  medianDaysToConvert: number | null;
  wonDeals: number | null;
  wonRevenue: MoneyDto[];
}

export interface SegmentRowDto {
  key: string;
  label: string;
  value: string | null;
  metrics: SegmentMetricsDto;
  qualifiedIndex: number | null;
  flag: SegmentFlag | null;
  significance: { z: number; pValue: number } | null;
  evidence: string | null;
}

export interface AudienceScopeDto {
  crmScope: 'ORG' | 'OWN';
  consentedOnly: boolean;
  range: { from: string; to: string };
  computedAt: IsoDate;
  latestLeadAt: IsoDate | null;
  definition: string;
  limitations: string[];
}

export interface AudienceExploreDto extends AudienceScopeDto {
  dimension: SegmentField;
  baseline: SegmentMetricsDto;
  segments: SegmentRowDto[];
}

export interface SegmentRuleDto {
  field: SegmentField;
  op: SegmentOperator;
  values: string[];
}

export interface SavedSegmentDto {
  id: string;
  name: string;
  description: string | null;
  rules: SegmentRuleDto[];
  definition: string;
  createdBy: { id: string; name: string } | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  version: number;
}

export interface AudienceCompareDto extends AudienceScopeDto {
  baseline: SegmentMetricsDto;
  segments: Array<SegmentRowDto & { ref: string }>;
}

export interface PlatformAudienceRowDto {
  provider: IntegrationProvider;
  breakdownType: string;
  value: string;
  currency: string;
  spendMicros: number;
  impressions: number;
  clicks: number;
  conversions: number;
  leads: number | null;
  shareOfSpend: number | null;
  shareOfConversions: number | null;
  ctr: number | null;
  cplMicros: number | null;
  /** Conversion share ÷ spend share (1 = proportional). */
  efficiencyIndex: number | null;
}

export interface PlatformAudienceDto {
  range: { from: string; to: string };
  rows: PlatformAudienceRowDto[];
  notes: string[];
  dataFreshness: IsoDate | null;
}
