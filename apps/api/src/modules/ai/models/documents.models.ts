import { model, Schema, type Types } from 'mongoose';
import {
  AI_AGENT_IDS,
  CONFIDENCE_LEVELS,
  CRM_SCOPES,
  DOCUMENT_STATUSES,
  PRIORITIES,
  RECOMMENDATION_CATEGORIES,
  RESEARCH_MODES,
  RESEARCH_TYPES,
  type AiAgentId,
  type ConfidenceLevel,
  type CrmScope,
  type DocumentStatus,
  type RecommendationCategory,
  type RecommendationPriority,
  type ResearchMode,
  type ResearchType,
} from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

export interface GenerationMeta {
  provider: string;
  model: string;
  executionId: Types.ObjectId | null;
  contextVersion: number | null;
  generatedAt: Date;
  fallbackFrom: string | null;
}
const metaSchema = new Schema<GenerationMeta>(
  { provider: String, model: String, executionId: { type: Schema.Types.ObjectId, default: null }, contextVersion: { type: Number, default: null }, generatedAt: Date, fallbackFrom: { type: String, default: null } },
  { _id: false },
);

export interface ReviewEntry {
  from: DocumentStatus;
  to: DocumentStatus;
  by: Types.ObjectId | null;
  at: Date;
  note: string | null;
}
const reviewSchema = new Schema<ReviewEntry>({ from: String, to: String, by: { type: Schema.Types.ObjectId, default: null }, at: Date, note: { type: String, default: null } }, { _id: false });

const docBase = {
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  status: { type: String, enum: DOCUMENT_STATUSES, default: 'DRAFT' as const },
  crmScope: { type: String, enum: CRM_SCOPES, default: 'NONE' as const },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  taskId: { type: Schema.Types.ObjectId, default: null },
  meta: { type: metaSchema, required: true },
  reviewHistory: { type: [reviewSchema], default: [] },
  version: { type: Number, default: 0 },
};

interface DocBase {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  status: DocumentStatus;
  crmScope: CrmScope;
  createdBy: Types.ObjectId | null;
  taskId: Types.ObjectId | null;
  meta: GenerationMeta;
  reviewHistory: ReviewEntry[];
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

// ── Research ─────────────────────────────────────────────────────────────────

export interface ResearchSource {
  id: string;
  title: string;
  url: string;
  domain: string;
  publishedAt: string | null;
  retrievedAt: Date;
  excerpt: string;
  flagged: boolean;
}

export interface ResearchReport extends DocBase {
  type: ResearchType;
  topic: string;
  objective: string | null;
  input: Record<string, unknown>;
  mode: ResearchMode;
  summary: string;
  findings: Array<{ claim: string; kind: string; sourceIds: string[]; confidence: ConfidenceLevel; detail: string | null }>;
  sources: ResearchSource[];
  limitations: string[];
  previousVersionId: Types.ObjectId | null;
  /** Number of the report in its research thread (same type + topic). */
  thread: number;
}

const researchSchema = createSchema<ResearchReport>({
  ...docBase,
  type: { type: String, enum: RESEARCH_TYPES, required: true },
  topic: { type: String, required: true, maxlength: 500 },
  objective: { type: String, default: null },
  input: { type: Schema.Types.Mixed, default: () => ({}) },
  mode: { type: String, enum: RESEARCH_MODES, required: true },
  summary: { type: String, required: true },
  findings: { type: Schema.Types.Mixed, default: () => [] },
  sources: { type: Schema.Types.Mixed, default: () => [] },
  limitations: { type: [String], default: [] },
  previousVersionId: { type: Schema.Types.ObjectId, default: null },
  thread: { type: Number, default: 1 },
});
researchSchema.plugin(tenantGuardPlugin);
researchSchema.index({ organizationId: 1, status: 1, createdAt: -1 });
researchSchema.index({ organizationId: 1, type: 1, topic: 1, createdAt: -1 });
export const ResearchReportModel = model<ResearchReport>('ResearchReport', researchSchema);

// ── Strategy ─────────────────────────────────────────────────────────────────

export interface Strategy extends DocBase {
  title: string;
  /** First strategy of a revision chain; revisions share it. */
  rootId: Types.ObjectId;
  previousId: Types.ObjectId | null;
  revision: number;
  inputs: Record<string, unknown>;
  content: Record<string, unknown>;
  /** Set when intelligence it was built on changed (M13). The strategy itself is never rewritten. */
  outdated: OutdatedMarker | null;
}

export interface OutdatedMarker {
  since: Date;
  reasons: Array<{ type: string; summary: string; at: Date }>;
}
export const outdatedSchema = new Schema<OutdatedMarker>({ since: Date, reasons: { type: [new Schema({ type: String, summary: String, at: Date }, { _id: false })], default: [] } }, { _id: false });

const strategySchema = createSchema<Strategy>({
  ...docBase,
  title: { type: String, required: true, maxlength: 200 },
  rootId: { type: Schema.Types.ObjectId, required: true },
  previousId: { type: Schema.Types.ObjectId, default: null },
  revision: { type: Number, default: 1 },
  inputs: { type: Schema.Types.Mixed, default: () => ({}) },
  content: { type: Schema.Types.Mixed, required: true },
  outdated: { type: outdatedSchema, default: null },
});
strategySchema.plugin(tenantGuardPlugin);
strategySchema.index({ organizationId: 1, status: 1, createdAt: -1 });
strategySchema.index({ organizationId: 1, rootId: 1, revision: -1 });
export const StrategyModel = model<Strategy>('Strategy', strategySchema);

// ── Analysis ─────────────────────────────────────────────────────────────────

export interface AnalysisReport extends DocBase {
  range: { from: string; to: string };
  comparison: { from: string; to: string } | null;
  summary: string;
  findings: Array<Record<string, unknown>>;
  dataQuality: string[];
}

const analysisSchema = createSchema<AnalysisReport>({
  ...docBase,
  range: { type: new Schema({ from: String, to: String }, { _id: false }), required: true },
  comparison: { type: new Schema({ from: String, to: String }, { _id: false }), default: null },
  summary: { type: String, required: true },
  findings: { type: Schema.Types.Mixed, default: () => [] },
  dataQuality: { type: [String], default: [] },
});
analysisSchema.plugin(tenantGuardPlugin);
analysisSchema.index({ organizationId: 1, createdAt: -1 });
export const AnalysisReportModel = model<AnalysisReport>('AnalysisReport', analysisSchema);

// ── Recommendations ──────────────────────────────────────────────────────────

export interface Recommendation {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  agentId: AiAgentId;
  source: { type: 'ANALYSIS' | 'STRATEGY' | 'MANUAL'; id: Types.ObjectId | null; label: string | null };
  crmScope: CrmScope;
  createdBy: Types.ObjectId | null;
  title: string;
  description: string;
  category: RecommendationCategory;
  priority: RecommendationPriority;
  evidence: Array<{ id: string; label: string; value: string; source: string }>;
  expectedBenefit: string;
  assumptions: string[];
  risks: string[];
  confidence: ConfidenceLevel;
  status: DocumentStatus;
  reviewBy: Date | null;
  history: ReviewEntry[];
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const recommendationSchema = createSchema<Recommendation>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  agentId: { type: String, enum: AI_AGENT_IDS, required: true },
  source: { type: new Schema({ type: { type: String, enum: ['ANALYSIS', 'STRATEGY', 'MANUAL'] }, id: { type: Schema.Types.ObjectId, default: null }, label: { type: String, default: null } }, { _id: false }), required: true },
  crmScope: { type: String, enum: CRM_SCOPES, default: 'NONE' as const },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  title: { type: String, required: true, maxlength: 200 },
  description: { type: String, required: true, maxlength: 4000 },
  category: { type: String, enum: RECOMMENDATION_CATEGORIES, required: true },
  priority: { type: String, enum: PRIORITIES, required: true },
  evidence: { type: Schema.Types.Mixed, default: () => [] },
  expectedBenefit: { type: String, default: '' },
  assumptions: { type: [String], default: [] },
  risks: { type: [String], default: [] },
  confidence: { type: String, enum: CONFIDENCE_LEVELS, required: true },
  status: { type: String, enum: DOCUMENT_STATUSES, default: 'DRAFT' as const },
  reviewBy: { type: Date, default: null },
  history: { type: [reviewSchema], default: [] },
  version: { type: Number, default: 0 },
});
recommendationSchema.plugin(tenantGuardPlugin);
recommendationSchema.index({ organizationId: 1, status: 1, createdAt: -1 });
recommendationSchema.index({ organizationId: 1, 'source.id': 1 });
export const RecommendationModel = model<Recommendation>('Recommendation', recommendationSchema);
