import type { CampaignCreatedMark } from '@mp/shared';
import { model, Schema, type Types } from 'mongoose';
import {
  CONFIDENCE,
  GOOGLE_OPPORTUNITY_STATUSES,
  type Confidence,
  type GoogleAd,
  type GoogleAudience,
  type GoogleBudget,
  type GoogleConfiguration,
  type GoogleGoal,
  type GoogleGrouping,
  type GoogleIntent,
  type GoogleKeyword,
  type GoogleLandingPage,
  type GoogleOpportunityStatus,
  type GooglePageCheck,
  type GoogleProposalKind,
  type GoogleStrategy,
} from '@mp/shared';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';
import type { OpportunityTarget } from '../blogs/models';
import type { RunLocation } from '@mp/shared';
import type { InsightProvenance } from '@mp/shared';

const M = Schema.Types.Mixed;
const org = { type: Schema.Types.ObjectId, ref: 'Organization', required: true } as const;

export interface GoogleEvidence {
  /** For figures from Ivyhuts Insight: where and when each was captured, and whether it was stale then. */
  provenance?: InsightProvenance[];
  label: string;
  kind: 'PERFORMANCE' | 'SEARCH_TERMS' | 'CRM' | 'INTAKE' | 'IVYHUTS' | 'COMPETITOR' | 'RESEARCH' | 'PREVIOUS' | 'CONTENT' | 'STRATEGY';
  note: string;
  refModel: string | null;
  refId: string | null;
  url: string | null;
}

/** One search opportunity: a template matched to a place and the recorded data that bears on it. Never a demand estimate. */
export interface GoogleOpportunity {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  batchId: string;
  themeId: string;
  title: string;
  topic: string;
  campaignType: 'SEARCH';
  goal: GoogleGoal;
  intent: GoogleIntent;
  funnel: string;
  country: string | null;
  city: string | null;
  university: string | null;
  /** Where the output runs. */
  runIn?: RunLocation[];
  /** No place was named for what it is about, so it is about every listing. */
  allListings?: boolean;
  audience: string;
  segment: string;
  intake: { name: string; kindLabel: string; estimated: boolean; window: string; sourceUrl: string | null } | null;
  suggestion: string;
  rationale: string;
  evidence: GoogleEvidence[];
  /** Existing pages and content that could serve the searches. */
  related: Array<{ label: string; kind: string; url: string | null; refModel: string | null; refId: string | null }>;
  hasPerformanceEvidence: boolean;
  missing: string[];
  limitations: string[];
  researchSessionIds: string[];
  support: Confidence;
  supportScore: number;
  target: OpportunityTarget;
  status: GoogleOpportunityStatus;
  objectiveId: Types.ObjectId | null;
  generatedAt: Date;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const opportunitySchema = createSchema<GoogleOpportunity>(
  {
    organizationId: org,
    batchId: { type: String, required: true },
    themeId: { type: String, required: true },
    title: { type: String, required: true, maxlength: 240 },
    topic: { type: String, required: true, maxlength: 200 },
    campaignType: { type: String, required: true },
    goal: { type: String, required: true },
    intent: { type: String, required: true },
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
    related: { type: M, default: [] },
    hasPerformanceEvidence: { type: Boolean, default: false },
    missing: { type: [String], default: [] },
    limitations: { type: [String], default: [] },
    researchSessionIds: { type: [String], default: [] },
    support: { type: String, enum: CONFIDENCE, required: true },
    supportScore: { type: Number, default: 0 },
    target: { type: M, required: true },
    status: { type: String, enum: GOOGLE_OPPORTUNITY_STATUSES, default: 'NEW' },
    objectiveId: { type: Schema.Types.ObjectId, default: null },
    generatedAt: { type: Date, required: true },
    createdBy: { type: Schema.Types.ObjectId, required: true },
  },
  { minimize: false },
);
opportunitySchema.plugin(tenantGuardPlugin);
opportunitySchema.index({ organizationId: 1, generatedAt: -1 });
opportunitySchema.index({ organizationId: 1, batchId: 1 });
export const GoogleOpportunityModel = model<GoogleOpportunity>('GoogleOpportunity', opportunitySchema);

export interface PlanPart<T> {
  version: number;
  value: T;
  updatedAt: string;
  versions: Array<{ number: number; at: string; reason: string; value: T }>;
}
/** An AI or template suggestion waiting for a person to apply parts of it. */
export interface GoogleProposal {
  id: string;
  kind: GoogleProposalKind;
  /** Where the ideas came from (an idea source, or the ad key for ad text). */
  source: string;
  status: 'PENDING' | 'READY' | 'APPLIED' | 'REJECTED' | 'FAILED';
  items: Array<Record<string, unknown>>;
  notes: string[];
  error: string | null;
  taskId: string | null;
  createdAt: string;
  createdBy: string;
}
export interface GooglePreparation {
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
 * The search campaign draft of one Google Ads objective: every part a person plans, versioned. It is written only through
 * the validated Google routes, so the generic step data cannot forge it. It is a LOCAL DRAFT: nothing exists in Google Ads.
 */
export interface GoogleCampaignPlan {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  objectiveId: Types.ObjectId;
  strategy: (PlanPart<GoogleStrategy> & { source: string; evidence: unknown[] }) | null;
  keywords: PlanPart<GoogleKeyword[]> | null;
  grouping: PlanPart<GoogleGrouping> | null;
  audience: PlanPart<GoogleAudience> | null;
  budget: PlanPart<GoogleBudget> | null;
  landing: PlanPart<GoogleLandingPage[]> | null;
  ads: PlanPart<GoogleAd[]> | null;
  configuration: PlanPart<GoogleConfiguration> | null;
  /** What the server observed on pages it actually requested. */
  pageChecks: GooglePageCheck[];
  proposals: GoogleProposal[];
  preparations: GooglePreparation[];
  linkedCampaignIds: Types.ObjectId[];
  /** Set by a person once they created the campaign in Google Ads. Results are shown only after it. */
  created?: CampaignCreatedMark | null;
  measurementNotes: Array<{ id: string; at: string; observedOn: string | null; by: string | null; note: string; metrics: Record<string, number> | null }>;
  rev: number;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const planSchema = createSchema<GoogleCampaignPlan>(
  {
    organizationId: org,
    objectiveId: { type: Schema.Types.ObjectId, required: true },
    strategy: { type: M, default: null },
    keywords: { type: M, default: null },
    grouping: { type: M, default: null },
    audience: { type: M, default: null },
    budget: { type: M, default: null },
    landing: { type: M, default: null },
    ads: { type: M, default: null },
    configuration: { type: M, default: null },
    pageChecks: { type: M, default: [] },
    proposals: { type: M, default: [] },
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
export const GoogleCampaignPlanModel = model<GoogleCampaignPlan>('GoogleCampaignPlan', planSchema);
