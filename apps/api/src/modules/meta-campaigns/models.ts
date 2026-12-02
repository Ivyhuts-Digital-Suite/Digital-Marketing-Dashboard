import type { CampaignCreatedMark } from '@mp/shared';
import { model, Schema, type Types } from 'mongoose';
import { CONFIDENCE, META_OPPORTUNITY_STATUSES, type MetaRunLocation, type Confidence, type MetaAudience, type MetaBudget, type MetaCampaignType, type MetaConfiguration, type MetaCreative, type MetaOpportunityStatus, type MetaStrategy } from '@mp/shared';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';
import type { OpportunityTarget } from '../blogs/models';
import type { InsightProvenance } from '@mp/shared';

const M = Schema.Types.Mixed;
const org = { type: Schema.Types.ObjectId, ref: 'Organization', required: true } as const;

export interface MetaEvidence {
  /** For figures from Ivyhuts Insight: where and when each was captured, and whether it was stale then. */
  provenance?: InsightProvenance[];
  label: string;
  /** PERFORMANCE, CRM, INTAKE, IVYHUTS and AD_LIBRARY are recorded data; the rest are stored observations. */
  kind: 'PERFORMANCE' | 'CRM' | 'INTAKE' | 'IVYHUTS' | 'COMPETITOR' | 'AD_LIBRARY' | 'RESEARCH' | 'PREVIOUS' | 'CONTENT';
  note: string;
  refModel: string | null;
  refId: string | null;
  url: string | null;
}

/** One campaign opportunity: a campaign template matched to a place and the recorded data that bears on it. Never a forecast. */
export interface MetaOpportunity {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  batchId: string;
  themeId: string;
  title: string;
  topic: string;
  campaignType: MetaCampaignType;
  objective: string;
  funnel: string;
  country: string | null;
  city: string | null;
  university: string | null;
  /** Where the ads are shown. Empty on opportunities created before this was asked. */
  runIn: MetaRunLocation[];
  /** No place was named for the ads to be about, so they cover every Ivyhuts listing. */
  allListings: boolean;
  audience: string;
  segment: string;
  intake: { name: string; kindLabel: string; estimated: boolean; window: string; sourceUrl: string | null } | null;
  /** A strategic suggestion, kept apart from the evidence. */
  suggestion: string;
  rationale: string;
  evidence: MetaEvidence[];
  hasPerformanceEvidence: boolean;
  missing: string[];
  limitations: string[];
  researchSessionIds: string[];
  support: Confidence;
  supportScore: number;
  /** What was asked, with the places the ads are about sorted into countries, cities and universities. */
  target: OpportunityTarget & { runLocations?: string[]; aboutLocations?: string[] };
  status: MetaOpportunityStatus;
  objectiveId: Types.ObjectId | null;
  generatedAt: Date;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const opportunitySchema = createSchema<MetaOpportunity>(
  {
    organizationId: org,
    batchId: { type: String, required: true },
    themeId: { type: String, required: true },
    title: { type: String, required: true, maxlength: 240 },
    topic: { type: String, required: true, maxlength: 200 },
    campaignType: { type: String, required: true },
    objective: { type: String, required: true },
    funnel: { type: String, required: true },
    country: { type: String, default: null },
    city: { type: String, default: null },
    university: { type: String, default: null },
    runIn: { type: M, default: [] },
    allListings: { type: Boolean, default: false },
    audience: { type: String, default: '' },
    segment: { type: String, default: '' },
    intake: { type: M, default: null },
    suggestion: { type: String, default: '' },
    rationale: { type: String, default: '' },
    evidence: { type: M, default: [] },
    hasPerformanceEvidence: { type: Boolean, default: false },
    missing: { type: [String], default: [] },
    limitations: { type: [String], default: [] },
    researchSessionIds: { type: [String], default: [] },
    support: { type: String, enum: CONFIDENCE, required: true },
    supportScore: { type: Number, default: 0 },
    target: { type: M, required: true },
    status: { type: String, enum: META_OPPORTUNITY_STATUSES, default: 'NEW' },
    objectiveId: { type: Schema.Types.ObjectId, default: null },
    generatedAt: { type: Date, required: true },
    createdBy: { type: Schema.Types.ObjectId, required: true },
  },
  { minimize: false },
);
opportunitySchema.plugin(tenantGuardPlugin);
opportunitySchema.index({ organizationId: 1, generatedAt: -1 });
opportunitySchema.index({ organizationId: 1, batchId: 1 });
export const MetaOpportunityModel = model<MetaOpportunity>('MetaOpportunity', opportunitySchema);

export interface PlanVersion<T> {
  number: number;
  at: string;
  reason: string;
  value: T;
}
export interface PlanPart<T> {
  version: number;
  value: T;
  updatedAt: string;
  versions: Array<PlanVersion<T>>;
}
export interface PreparationRecord {
  at: string;
  by: string;
  byName: string | null;
  note: string | null;
  confirmations: string[];
  configurationHash: string;
  budgetHash: string;
  configurationVersion: number;
  budgetVersion: number;
}

/**
 * The campaign draft of one Meta objective: everything a person plans, versioned. It is the single source of truth for the
 * objective and is written only through the validated Meta routes, so the generic step data cannot forge it. It is a LOCAL
 * DRAFT: nothing in it exists in Meta Ads Manager.
 */
export interface MetaCampaignPlan {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  objectiveId: Types.ObjectId;
  strategy: (PlanPart<MetaStrategy> & { source: string; evidence: unknown[] }) | null;
  audiences: PlanPart<MetaAudience[]> | null;
  budget: PlanPart<MetaBudget> | null;
  creatives: PlanPart<MetaCreative[]> | null;
  configuration: PlanPart<MetaConfiguration> | null;
  preparations: PreparationRecord[];
  linkedCampaignIds: Types.ObjectId[];
  /** Set by a person once they created the campaign in Meta Ads Manager. Results are shown only after it. */
  created?: CampaignCreatedMark | null;
  measurementNotes: Array<{ id: string; at: string; observedOn: string | null; by: string | null; note: string; metrics: Record<string, number> | null }>;
  /** Optimistic concurrency token for the whole record. */
  rev: number;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const planSchema = createSchema<MetaCampaignPlan>(
  {
    organizationId: org,
    objectiveId: { type: Schema.Types.ObjectId, required: true },
    strategy: { type: M, default: null },
    audiences: { type: M, default: null },
    budget: { type: M, default: null },
    creatives: { type: M, default: null },
    configuration: { type: M, default: null },
    preparations: { type: M, default: [] },
    linkedCampaignIds: { type: [Schema.Types.ObjectId], default: [] },
    created: { type: M, default: null },
    measurementNotes: { type: M, default: [] },
    rev: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, required: true },
  },
  { minimize: false },
);
planSchema.plugin(tenantGuardPlugin);
planSchema.index({ organizationId: 1, objectiveId: 1 }, { unique: true });
export const MetaCampaignPlanModel = model<MetaCampaignPlan>('MetaCampaignPlan', planSchema);

// The approval ledger is shared by every advertising objective (see modules/approvals).
export { CampaignApprovalModel as MetaApprovalModel, type ApprovalScope as MetaApprovalScope, type CampaignApproval as MetaApproval } from '../approvals/ledger';
