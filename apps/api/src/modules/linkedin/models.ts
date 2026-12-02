import { model, Schema, type Types } from 'mongoose';
import { CONFIDENCE, LINKEDIN_OPPORTUNITY_STATUSES, type Confidence, type LinkedInOpportunityStatus, type LinkedInPostFormat } from '@mp/shared';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';
import type { OpportunityTarget } from '../blogs/models';
import type { RunLocation } from '@mp/shared';
import type { InsightProvenance } from '@mp/shared';

export interface LinkedInEvidence {
  /** For figures from Ivyhuts Insight: where and when each was captured, and whether it was stale then. */
  provenance?: InsightProvenance[];
  label: string;
  kind: 'INTAKE' | 'IVYHUTS' | 'COMPETITOR' | 'LIBRARY' | 'RESEARCH' | 'PREVIOUS' | 'SOURCE';
  note: string;
  refModel: string | null;
  refId: string | null;
  url: string | null;
}

/** Existing content a post is repurposed from. The original stays untouched; only the relationship is kept. */
export interface LinkedInSource {
  kind: 'THEME' | 'BLOG' | 'VIDEO' | 'CONTENT';
  contentId: string | null;
  title: string | null;
  status: string | null;
}

/**
 * One LinkedIn opportunity: either a post template matched to a place and the real data that bears on it, or
 * existing content that could be repurposed. Nothing predicts demand, reach or engagement; where data is not
 * available the field says so.
 */
export interface LinkedInOpportunity {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  batchId: string;
  themeId: string;
  source: LinkedInSource;
  format: LinkedInPostFormat;
  purpose: string;
  topic: string;
  title: string;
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
  angle: string;
  rationale: string;
  competitorGap: { status: 'GAP' | 'COVERED' | 'UNKNOWN'; note: string; competitors: string[] };
  ivyhutsRelevance: { available: boolean; note: string; metrics: Array<{ label: string; value: string }> };
  evidence: LinkedInEvidence[];
  libraryOverlap: Array<{ contentId: string; title: string; status: string }>;
  previousObjectives: Array<{ id: string; title: string; status: string }>;
  researchSessionIds: string[];
  /** How much real data supports it (never a forecast of performance). */
  support: Confidence;
  supportScore: number;
  unavailable: string[];
  target: OpportunityTarget;
  status: LinkedInOpportunityStatus;
  objectiveId: Types.ObjectId | null;
  generatedAt: Date;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const M = Schema.Types.Mixed;
const opportunitySchema = createSchema<LinkedInOpportunity>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    batchId: { type: String, required: true },
    themeId: { type: String, required: true },
    source: { type: M, required: true },
    format: { type: String, enum: ['TEXT_POST', 'CAROUSEL'], required: true },
    purpose: { type: String, default: 'INFORMATIONAL' },
    topic: { type: String, required: true, maxlength: 200 },
    title: { type: String, required: true, maxlength: 240 },
    country: { type: String, default: null },
    city: { type: String, default: null },
    university: { type: String, default: null },
    runIn: { type: M, default: [] },
    allListings: { type: Boolean, default: false },
    audience: { type: String, default: '' },
    segment: { type: String, default: '' },
    intake: { type: M, default: null },
    angle: { type: String, default: '' },
    rationale: { type: String, default: '' },
    competitorGap: { type: M, required: true },
    ivyhutsRelevance: { type: M, required: true },
    evidence: { type: M, default: [] },
    libraryOverlap: { type: M, default: [] },
    previousObjectives: { type: M, default: [] },
    researchSessionIds: { type: [String], default: [] },
    support: { type: String, enum: CONFIDENCE, required: true },
    supportScore: { type: Number, default: 0 },
    unavailable: { type: [String], default: [] },
    target: { type: M, required: true },
    status: { type: String, enum: LINKEDIN_OPPORTUNITY_STATUSES, default: 'NEW' },
    objectiveId: { type: Schema.Types.ObjectId, default: null },
    generatedAt: { type: Date, required: true },
    createdBy: { type: Schema.Types.ObjectId, required: true },
  },
  { minimize: false },
);
opportunitySchema.plugin(tenantGuardPlugin);
opportunitySchema.index({ organizationId: 1, generatedAt: -1 });
opportunitySchema.index({ organizationId: 1, batchId: 1 });
export const LinkedInOpportunityModel = model<LinkedInOpportunity>('LinkedInOpportunity', opportunitySchema);
