import { model, Schema, type Types } from 'mongoose';
import { BLOG_AI_ACTIONS, LINKEDIN_AI_ACTIONS, BLOG_AI_SUGGESTION_STATUSES, BLOG_OPPORTUNITY_STATUSES, CONFIDENCE, type BlogAiAction, type LinkedInAiAction, type BlogAiSuggestionStatus, type BlogOpportunityStatus, type Confidence } from '@mp/shared';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';
import type { RunLocation } from '@mp/shared';
import type { InsightProvenance } from '@mp/shared';

/** The market a batch of opportunities was generated for. */
export interface OpportunityTarget {
  runLocations?: string[];
  aboutLocations?: string[];
  countries: string[];
  cities: string[];
  universities: string[];
  intake: string | null;
  context: string | null;
}

export interface OpportunityEvidence {
  /** For figures from Ivyhuts Insight: where and when each was captured, and whether it was stale then. */
  provenance?: InsightProvenance[];
  label: string;
  /** Where it came from: INTAKE, IVYHUTS, COMPETITOR, LIBRARY, RESEARCH. */
  kind: 'INTAKE' | 'IVYHUTS' | 'COMPETITOR' | 'LIBRARY' | 'RESEARCH';
  note: string;
  refModel: string | null;
  refId: string | null;
  url: string | null;
}

/**
 * One blog opportunity. Everything here comes from the theme catalog (topic templates) combined with
 * real data (intake records, Ivyhuts data, stored competitor content, the content library, research
 * sessions). Where a source of data is unavailable the field says so; keyword volume and search trends
 * are always reported as unavailable (no provider supplies them).
 */
export interface BlogOpportunity {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  batchId: string;
  themeId: string;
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
  searchIntent: string;
  angle: string;
  rationale: string;
  competitorGap: { status: 'GAP' | 'COVERED' | 'UNKNOWN'; note: string; competitors: string[] };
  ivyhutsRelevance: { available: boolean; note: string; metrics: Array<{ label: string; value: string }> };
  keywords: Array<{ term: string; basis: string }>;
  keywordMetrics: { available: false; reason: string };
  evidence: OpportunityEvidence[];
  libraryOverlap: Array<{ contentId: string; title: string; status: string }>;
  researchSessionIds: string[];
  /** How much real data supports this opportunity (never a forecast of performance). */
  support: Confidence;
  supportScore: number;
  /** Data that was not available when this was generated. */
  unavailable: string[];
  target: OpportunityTarget;
  status: BlogOpportunityStatus;
  objectiveId: Types.ObjectId | null;
  generatedAt: Date;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const M = Schema.Types.Mixed;
const opportunitySchema = createSchema<BlogOpportunity>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    batchId: { type: String, required: true },
    themeId: { type: String, required: true },
    topic: { type: String, required: true, maxlength: 200 },
    title: { type: String, required: true, maxlength: 200 },
    country: { type: String, default: null },
    city: { type: String, default: null },
    university: { type: String, default: null },
    runIn: { type: M, default: [] },
    allListings: { type: Boolean, default: false },
    audience: { type: String, default: '' },
    segment: { type: String, default: '' },
    intake: { type: M, default: null },
    searchIntent: { type: String, default: 'INFORMATIONAL' },
    angle: { type: String, default: '' },
    rationale: { type: String, default: '' },
    competitorGap: { type: M, required: true },
    ivyhutsRelevance: { type: M, required: true },
    keywords: { type: M, default: [] },
    keywordMetrics: { type: M, required: true },
    evidence: { type: M, default: [] },
    libraryOverlap: { type: M, default: [] },
    researchSessionIds: { type: [String], default: [] },
    support: { type: String, enum: CONFIDENCE, required: true },
    supportScore: { type: Number, default: 0 },
    unavailable: { type: [String], default: [] },
    target: { type: M, required: true },
    status: { type: String, enum: BLOG_OPPORTUNITY_STATUSES, default: 'NEW' },
    objectiveId: { type: Schema.Types.ObjectId, default: null },
    generatedAt: { type: Date, required: true },
    createdBy: { type: Schema.Types.ObjectId, required: true },
  },
  { minimize: false },
);
opportunitySchema.plugin(tenantGuardPlugin);
opportunitySchema.index({ organizationId: 1, generatedAt: -1 });
opportunitySchema.index({ organizationId: 1, batchId: 1 });
export const BlogOpportunityModel = model<BlogOpportunity>('BlogOpportunity', opportunitySchema);

/**
 * A proposed AI edit of part of a blog. It is only a proposal: nothing changes in the article until a
 * person accepts it in the editor. The original text is kept so the proposal can be compared.
 */
export interface BlogAiSuggestion {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  objectiveId: Types.ObjectId;
  contentId: Types.ObjectId;
  action: BlogAiAction | LinkedInAiAction;
  /** title, introduction, conclusion, cta, faqs, seo, section:<id> or selection:<sectionId|introduction|conclusion>. */
  target: string;
  instruction: string | null;
  tone: string | null;
  original: string;
  /** For a selection edit: the part of the target that was selected. */
  selection: string | null;
  status: BlogAiSuggestionStatus;
  taskId: Types.ObjectId | null;
  result: {
    text: string | null;
    heading: string | null;
    alternatives: string[];
    faqs: Array<{ question: string; answer: string }>;
    seo: { seoTitle: string; metaDescription: string } | null;
    notes: string[];
    /** Numbers or names in the proposal that are not in the original or the research. */
    warnings: string[];
    provider: string | null;
    model: string | null;
  } | null;
  error: string | null;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const suggestionSchema = createSchema<BlogAiSuggestion>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    objectiveId: { type: Schema.Types.ObjectId, required: true },
    contentId: { type: Schema.Types.ObjectId, required: true },
    action: { type: String, enum: [...BLOG_AI_ACTIONS, ...LINKEDIN_AI_ACTIONS], required: true },
    target: { type: String, required: true, maxlength: 80 },
    instruction: { type: String, default: null, maxlength: 600 },
    tone: { type: String, default: null, maxlength: 60 },
    original: { type: String, default: '', maxlength: 70_000 },
    selection: { type: String, default: null, maxlength: 6000 },
    status: { type: String, enum: BLOG_AI_SUGGESTION_STATUSES, default: 'PENDING' },
    taskId: { type: Schema.Types.ObjectId, default: null },
    result: { type: M, default: null },
    error: { type: String, default: null },
    createdBy: { type: Schema.Types.ObjectId, required: true },
  },
  { minimize: false },
);
suggestionSchema.plugin(tenantGuardPlugin);
suggestionSchema.index({ organizationId: 1, objectiveId: 1, createdAt: -1 });
export const BlogAiSuggestionModel = model<BlogAiSuggestion>('BlogAiSuggestion', suggestionSchema);
