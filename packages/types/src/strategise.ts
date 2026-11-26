import type { AssessmentDecision, AssessmentTrigger, AssumptionState, ConfidenceLevel, StrategyInsightLayer, StrategyPriority } from '@mp/shared';
import type { IsoDate } from './domain';

export type ReadinessLevel = 'FULL' | 'LIMITED' | 'INSUFFICIENT';

export interface EvidenceSignalDto {
  id: 'BUSINESS' | 'RESEARCH' | 'COMPETITORS' | 'TRENDS' | 'ANALYSIS' | 'CRM' | 'RECOMMENDATIONS';
  label: string;
  present: boolean;
  detail: string;
  updatedAt: IsoDate | null;
}

/** Whether there is enough real evidence to write a strategy, and what to do when there is not. */
export interface StrategyReadinessDto {
  level: ReadinessLevel;
  eligible: boolean;
  signals: EvidenceSignalDto[];
  /** What is missing, why it matters, and the step that unlocks it. */
  missing: Array<{ id: EvidenceSignalDto['id']; what: string; why: string; action: { label: string; href: string } }>;
  /** Limits a strategy written now must disclose. */
  limitations: string[];
}

export interface StrategyInitiativeDto {
  id: string;
  title: string;
  objective: string;
  priority: StrategyPriority;
  rationale: string;
  channels: string[];
  kpis: string[];
  dependencies: string[];
  phase: string;
  evidenceIds: string[];
  /** Approved recommendations this initiative groups. Validated against stored records. */
  recommendationIds: string[];
}

export type StrategyGroup = 'AWAITING_REVIEW' | 'REVISION_PROPOSED' | 'ACTIVE' | 'SUPERSEDED' | 'DECLINED';

export interface StrategyCardDto {
  id: string;
  rootId: string;
  title: string;
  objective: string;
  summary: string;
  group: StrategyGroup;
  status: string;
  priority: StrategyPriority;
  origin: 'AUTO' | 'MANUAL';
  revision: number;
  previousId: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  evidenceCount: number;
  evidenceByKind: Record<string, number>;
  initiatives: Array<{ title: string; priority: StrategyPriority }>;
  initiativeCount: number;
  recommendationCount: number;
  confidence: ConfidenceLevel | null;
  limitationCount: number;
  outdated: boolean;
  supersededById: string | null;
  provider: string;
}

export interface AssessmentDto {
  id: string;
  trigger: AssessmentTrigger;
  decision: AssessmentDecision;
  reason: string;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  checks: number;
  strategyId: string | null;
  taskId: string | null;
}

export type GenerationStateKind = 'IDLE' | 'GENERATING' | 'WAITING' | 'FAILED' | 'UNAVAILABLE' | 'INSUFFICIENT';

export interface GenerationStateDto {
  state: GenerationStateKind;
  headline: string;
  detail: string;
  taskId: string | null;
  progress: { stage: string; percent: number; message: string | null } | null;
  lastAssessment: AssessmentDto | null;
  /** Earliest time automatic reassessment may act again. */
  nextEligibleAt: IsoDate | null;
  canReassess: boolean;
  reassessBlockedReason: string | null;
}

export interface StrategiseOverviewDto {
  generatedAt: IsoDate;
  readiness: StrategyReadinessDto;
  generation: GenerationStateDto;
  counts: { awaitingReview: number; revisionProposed: number; active: number; superseded: number };
  strategies: StrategyCardDto[];
  /** Highest-priority initiatives of active strategies. */
  priorities: Array<{ strategyId: string; strategyTitle: string; title: string; priority: StrategyPriority }>;
  freshness: { stale: boolean; basedOn: IsoDate | null; newestInputAt: IsoDate | null; reasons: string[] };
  history: AssessmentDto[];
  recommendations: { pendingReview: number; approved: number; linkedToStrategy: number; notLinked: number };
  canManage: boolean;
  canReview: boolean;
}

export interface StrategyChangeDto {
  section: string;
  change: 'ADDED' | 'REMOVED' | 'CHANGED';
  before: string | null;
  after: string | null;
}

/** What a revision changed against the strategy it revises, and the evidence behind it. */
export interface StrategyContextDto {
  strategyId: string;
  previous: { id: string; title: string; revision: number; status: string } | null;
  supersededBy: { id: string; revision: number } | null;
  changes: StrategyChangeDto[];
  aiChangeSummary: { changes: string[]; reasons: string[]; evidenceIds: string[] } | null;
  recommendations: Array<{ id: string; title: string; status: string; priority: string; initiatives: string[] }>;
  assumptionChecks: Array<{ assumption: string; status: AssumptionState; note: string; evidenceIds: string[] }>;
}

export interface StrategyInsightDto {
  text: string;
  layer: StrategyInsightLayer;
  evidenceIds: string[];
}

export interface StrategiseEnsureResultDto {
  decision: AssessmentDecision;
  reason: string;
  taskId: string | null;
  assessmentId: string | null;
}

/** The approved strategic direction later stages work within. Read only: approval never changes a campaign. */
export interface StrategicDirectionDto {
  strategies: Array<{
    id: string;
    title: string;
    objective: string;
    positioning: string;
    approvedAt: IsoDate;
    channels: Array<{ channel: string; role: string }>;
    budget: Array<{ channel: string; share: string }>;
    initiatives: Array<{ id: string; title: string; priority: StrategyPriority; channels: string[] }>;
    outdated: boolean;
  }>;
}
