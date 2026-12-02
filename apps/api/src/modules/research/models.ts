import { model, Schema, type Types } from 'mongoose';
import {
  CONFIDENCE,
  INTAKE_SOURCE_KINDS,
  REFRESH_STATES,
  RESEARCH_KINDS,
  SESSION_STATUSES,
  SYNTHESIS_STATUSES,
  type Confidence,
  type Freshness,
  type IntakeSourceKind,
  type QueryStatus,
  type RefreshState,
  type ReliabilityTier,
  type ResearchCapability,
  type ResearchKind,
  type ResearchSessionStatus,
  type SessionFindingKind,
  type SourceType,
  type SynthesisStatus,
} from '@mp/shared';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';
import type { InsightProvenance } from '@mp/shared';

/**
 * Shared intelligence (Phase 3). One document per research session; the queries, sources, findings
 * and run history are embedded and capped, so a refresh is one atomic, version-checked write.
 * Sources keep their provenance (URL, publisher, retrieval date, provider) and every finding points
 * at sources by id; nothing in here is a copy of a content or competitor record.
 */

export interface StoredSource {
  id: string;
  url: string | null;
  title: string;
  publisher: string | null;
  publishedAt: string | null;
  retrievedAt: Date;
  type: SourceType;
  providerId: string;
  excerpt: string | null;
  reliability: { tier: ReliabilityTier; note: string };
  flagged: boolean;
  /** For Ivyhuts Insight figures: dataset, capture and synchronization times, place and staleness when used. */
  provenance?: InsightProvenance[];
}

export interface StoredFinding {
  id: string;
  kind: SessionFindingKind;
  text: string;
  confidence: Confidence;
  sourceIds: string[];
  metric: { label: string; value: number; unit: string | null } | null;
  aiGenerated: boolean;
  verifiedBy: { userId: Types.ObjectId; at: Date } | null;
  basis: string | null;
}

export interface StoredRecommendation {
  id: string;
  text: string;
  rationale: string | null;
  findingIds: string[];
  kind: 'ACTION' | 'OPPORTUNITY';
  aiGenerated: true;
}

export interface StoredQuery {
  id: string;
  text: string;
  capability: ResearchCapability;
  status: QueryStatus;
  resultCount: number;
  providerId: string | null;
  attempts: Array<{ providerId: string; ok: boolean; error: string | null }>;
  reason: string | null;
}

export interface StoredRun {
  id: string;
  trigger: 'create' | 'refresh';
  status: ResearchSessionStatus;
  startedAt: Date;
  finishedAt: Date | null;
  providerIds: string[];
  queries: number;
  sources: number;
  findings: number;
  fingerprint: string | null;
  changed: boolean | null;
  error: string | null;
}

export interface ResearchSession {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  type: ResearchKind;
  title: string;
  context: { country: string | null; city: string | null; university: string | null; intake: string | null; topic: string | null; keywords: string[]; competitorIds: string[]; notes: string | null };
  status: ResearchSessionStatus;
  queries: StoredQuery[];
  sources: StoredSource[];
  findings: StoredFinding[];
  recommendations: StoredRecommendation[];
  summary: string | null;
  summarySource: 'deterministic' | 'ai';
  limitations: string[];
  followUpQuestions: string[];
  sourceComparison: Array<{ topic: string; agreement: 'agree' | 'conflict' | 'single_source'; note: string; sourceIds: string[] }>;
  runs: StoredRun[];
  /** When the data was last collected successfully. Freshness is computed from this, not stored. */
  dataAsOf: Date | null;
  refresh: { state: RefreshState; requestedAt: Date | null; error: string | null };
  synthesis: { status: SynthesisStatus; reason: string | null; taskId: Types.ObjectId | null; provider: string | null; model: string | null; at: Date | null };
  links: Array<{ objectiveId: Types.ObjectId; stepId: string; linkedAt: Date; linkedBy: Types.ObjectId | null }>;
  error: string | null;
  createdBy: Types.ObjectId;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const M = Schema.Types.Mixed;
const sessionSchema = createSchema<ResearchSession>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    type: { type: String, enum: RESEARCH_KINDS, required: true },
    title: { type: String, required: true, maxlength: 160 },
    context: { type: M, required: true },
    status: { type: String, enum: SESSION_STATUSES, default: 'DRAFT' },
    queries: { type: M, default: [] },
    sources: { type: M, default: [] },
    findings: { type: M, default: [] },
    recommendations: { type: M, default: [] },
    summary: { type: String, default: null },
    summarySource: { type: String, enum: ['deterministic', 'ai'], default: 'deterministic' },
    limitations: { type: [String], default: [] },
    followUpQuestions: { type: [String], default: [] },
    sourceComparison: { type: M, default: [] },
    runs: { type: M, default: [] },
    dataAsOf: { type: Date, default: null },
    refresh: { type: M, default: () => ({ state: 'NONE', requestedAt: null, error: null }) },
    synthesis: { type: M, default: () => ({ status: 'NONE', reason: null, taskId: null, provider: null, model: null, at: null }) },
    links: { type: M, default: [] },
    error: { type: String, default: null },
    createdBy: { type: Schema.Types.ObjectId, required: true },
    version: { type: Number, default: 0 },
  },
  { minimize: false },
);
sessionSchema.plugin(tenantGuardPlugin);
sessionSchema.index({ organizationId: 1, updatedAt: -1 });
sessionSchema.index({ organizationId: 1, type: 1, updatedAt: -1 });
sessionSchema.index({ organizationId: 1, 'links.objectiveId': 1 });
// Satisfies the schema's own enum check on the nested synthesis status.
void SYNTHESIS_STATUSES;
void REFRESH_STATES;
export const ResearchSessionModel = model<ResearchSession>('ResearchSession', sessionSchema);

/** Per-organization policy: freshness overrides, provider order and limits. One document per organization. */
export interface ResearchSettings {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  freshness: Partial<Record<ResearchKind, Freshness>>;
  providerOrder: string[];
  limits: { maxAttemptsPerQuery: number; providerCallsPerHour: number; maxQueriesPerRun: number };
  synthesisEnabled: boolean;
  updatedBy: Types.ObjectId | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const settingsSchema = createSchema<ResearchSettings>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    freshness: { type: M, default: {} },
    providerOrder: { type: [String], default: [] },
    limits: { type: M, default: () => ({ maxAttemptsPerQuery: 2, providerCallsPerHour: 120, maxQueriesPerRun: 8 }) },
    synthesisEnabled: { type: Boolean, default: true },
    updatedBy: { type: Schema.Types.ObjectId, default: null },
    version: { type: Number, default: 0 },
  },
  { minimize: false },
);
settingsSchema.plugin(tenantGuardPlugin);
settingsSchema.index({ organizationId: 1 }, { unique: true });
export const ResearchSettingsModel = model<ResearchSettings>('ResearchSettings', settingsSchema);

/**
 * A country or university intake window with its source class. Nothing is seeded: every record was
 * entered by a person (or promoted from research with its source), and unofficial ones are estimates.
 */
export interface IntakeRecord {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  country: string;
  countryKey: string;
  university: string | null;
  program: string | null;
  name: string;
  kind: IntakeSourceKind;
  monthFrom: number;
  monthTo: number;
  startDate: string | null;
  applicationDeadline: string | null;
  demandContext: string | null;
  geography: string | null;
  confidence: Confidence;
  sourceUrl: string | null;
  sourceTitle: string | null;
  researchSessionId: Types.ObjectId | null;
  lastVerifiedAt: Date | null;
  verifiedBy: Types.ObjectId | null;
  notes: string | null;
  history: Array<{ at: Date; by: Types.ObjectId | null; change: string }>;
  createdBy: Types.ObjectId;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const intakeSchema = createSchema<IntakeRecord>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    country: { type: String, required: true, maxlength: 80 },
    countryKey: { type: String, required: true },
    university: { type: String, default: null },
    program: { type: String, default: null },
    name: { type: String, required: true, maxlength: 80 },
    kind: { type: String, enum: INTAKE_SOURCE_KINDS, required: true },
    monthFrom: { type: Number, required: true, min: 1, max: 12 },
    monthTo: { type: Number, required: true, min: 1, max: 12 },
    startDate: { type: String, default: null },
    applicationDeadline: { type: String, default: null },
    demandContext: { type: String, default: null },
    geography: { type: String, default: null },
    confidence: { type: String, enum: CONFIDENCE, default: 'MEDIUM' },
    sourceUrl: { type: String, default: null },
    sourceTitle: { type: String, default: null },
    researchSessionId: { type: Schema.Types.ObjectId, default: null },
    lastVerifiedAt: { type: Date, default: null },
    verifiedBy: { type: Schema.Types.ObjectId, default: null },
    notes: { type: String, default: null },
    history: { type: M, default: [] },
    createdBy: { type: Schema.Types.ObjectId, required: true },
    version: { type: Number, default: 0 },
  },
  { minimize: false },
);
intakeSchema.plugin(tenantGuardPlugin);
intakeSchema.index({ organizationId: 1, countryKey: 1, monthFrom: 1 });
export const IntakeRecordModel = model<IntakeRecord>('IntakeRecord', intakeSchema);
