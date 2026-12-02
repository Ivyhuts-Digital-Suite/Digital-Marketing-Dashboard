import { model, Schema, type Types } from 'mongoose';
import { CONFIDENCE, VIDEO_OPPORTUNITY_STATUSES, VIDEO_SCRIPT_ACTIONS, VIDEO_SUGGESTION_STATUSES, type Confidence, type VideoOpportunityStatus, type VideoScriptAction, type VideoSuggestionStatus } from '@mp/shared';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';
import type { RunLocation } from '@mp/shared';
import type { InsightProvenance } from '@mp/shared';

export interface VideoOpportunityTarget {
  runLocations?: string[];
  aboutLocations?: string[];
  countries: string[];
  cities: string[];
  universities: string[];
  intake: string | null;
  context: string | null;
}

export interface VideoOpportunityEvidence {
  /** For figures from Ivyhuts Insight: where and when each was captured, and whether it was stale then. */
  provenance?: InsightProvenance[];
  label: string;
  /** Where it came from: INTAKE, IVYHUTS, COMPETITOR_AD, LIBRARY, VIDEO, RESEARCH. */
  kind: 'INTAKE' | 'IVYHUTS' | 'COMPETITOR_AD' | 'LIBRARY' | 'VIDEO' | 'RESEARCH';
  note: string;
  refModel: string | null;
  refId: string | null;
  url: string | null;
}

/**
 * One video opportunity: a topic theme combined with real data (intake records, Ivyhuts data, stored
 * competitor ads, the content library, existing video projects, research). Anything not available is
 * listed in `unavailable`; competitor performance, search trends and demand are never inferred.
 */
export interface VideoOpportunity {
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
  format: string;
  hook: string;
  angle: string;
  cta: string;
  rationale: string;
  ivyhutsRelevance: { available: boolean; note: string; metrics: Array<{ label: string; value: string }> };
  competitorObservations: { status: 'OBSERVED' | 'NONE_FOUND' | 'UNKNOWN'; note: string; ads: Array<{ competitor: string; headline: string | null; cta: string | null; format: string | null; destination: string | null; adId: string }> };
  /** VIDEO (organic Remotion) or UGC (creator footage). */
  kind: 'VIDEO' | 'UGC';
  creatorType: string | null;
  message: string | null;
  evidence: VideoOpportunityEvidence[];
  libraryOverlap: Array<{ kind: 'CONTENT' | 'VIDEO'; id: string; title: string; status: string }>;
  researchSessionIds: string[];
  support: Confidence;
  supportScore: number;
  unavailable: string[];
  target: VideoOpportunityTarget;
  status: VideoOpportunityStatus;
  objectiveId: Types.ObjectId | null;
  generatedAt: Date;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const M = Schema.Types.Mixed;
const opportunitySchema = createSchema<VideoOpportunity>(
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
    format: { type: String, default: '' },
    hook: { type: String, default: '' },
    angle: { type: String, default: '' },
    cta: { type: String, default: '' },
    rationale: { type: String, default: '' },
    ivyhutsRelevance: { type: M, required: true },
    competitorObservations: { type: M, required: true },
    kind: { type: String, enum: ['VIDEO', 'UGC'], default: 'VIDEO' },
    creatorType: { type: String, default: null },
    message: { type: String, default: null },
    evidence: { type: M, default: [] },
    libraryOverlap: { type: M, default: [] },
    researchSessionIds: { type: [String], default: [] },
    support: { type: String, enum: CONFIDENCE, required: true },
    supportScore: { type: Number, default: 0 },
    unavailable: { type: [String], default: [] },
    target: { type: M, required: true },
    status: { type: String, enum: VIDEO_OPPORTUNITY_STATUSES, default: 'NEW' },
    objectiveId: { type: Schema.Types.ObjectId, default: null },
    generatedAt: { type: Date, required: true },
    createdBy: { type: Schema.Types.ObjectId, required: true },
  },
  { minimize: false },
);
opportunitySchema.plugin(tenantGuardPlugin);
opportunitySchema.index({ organizationId: 1, generatedAt: -1 });
opportunitySchema.index({ organizationId: 1, batchId: 1 });
opportunitySchema.index({ organizationId: 1, kind: 1, generatedAt: -1 });
export const VideoOpportunityModel = model<VideoOpportunity>('VideoOpportunity', opportunitySchema);

/**
 * A proposed AI change to the script (or one scene). Only a proposal: nothing in the script changes until
 * a person applies it. The original is kept so the two can be compared.
 */
export interface VideoAiSuggestion {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  objectiveId: Types.ObjectId;
  projectId: Types.ObjectId;
  action: VideoScriptAction | 'scene' | 'brief' | 'brief_section';
  /** script, hook, cta, section:<id> or scene:<id>. */
  target: string;
  instruction: string | null;
  tone: string | null;
  original: string;
  selection: string | null;
  /** The script version this proposal was made against. */
  basedOnVersion: number;
  status: VideoSuggestionStatus;
  taskId: Types.ObjectId | null;
  result: {
    text: string | null;
    onScreenText: string | null;
    alternatives: string[];
    /** A whole generated script. */
    sections: Array<{ section: string; voiceover: string; onScreenText: string; durationSec: number; sourceIds: string[]; note: string }> | null;
    caption: string | null;
    /** A regenerated scene's fields. */
    scene: Record<string, unknown> | null;
    /** A generated creator brief (whole, or the section named by the target). */
    brief: Record<string, unknown> | null;
    notes: string[];
    /** Figures or claims in the proposal that are not in the original or the research. */
    warnings: string[];
    provider: string | null;
    model: string | null;
  } | null;
  error: string | null;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
const suggestionSchema = createSchema<VideoAiSuggestion>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    objectiveId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    action: { type: String, enum: [...VIDEO_SCRIPT_ACTIONS, 'scene', 'brief', 'brief_section'], required: true },
    target: { type: String, required: true, maxlength: 80 },
    instruction: { type: String, default: null, maxlength: 600 },
    tone: { type: String, default: null, maxlength: 60 },
    original: { type: String, default: '', maxlength: 20_000 },
    selection: { type: String, default: null, maxlength: 1200 },
    basedOnVersion: { type: Number, default: 0 },
    status: { type: String, enum: VIDEO_SUGGESTION_STATUSES, default: 'PENDING' },
    taskId: { type: Schema.Types.ObjectId, default: null },
    result: { type: M, default: null },
    error: { type: String, default: null },
    createdBy: { type: Schema.Types.ObjectId, required: true },
  },
  { minimize: false },
);
suggestionSchema.plugin(tenantGuardPlugin);
suggestionSchema.index({ organizationId: 1, objectiveId: 1, createdAt: -1 });
export const VideoAiSuggestionModel = model<VideoAiSuggestion>('VideoAiSuggestion', suggestionSchema);

/**
 * Raw creator footage uploaded for UGC videos. The file lives in object storage (never in MongoDB); this record holds
 * its metadata, read by an isolated probe. Footage belongs to the organization and can be reused across its UGC videos.
 * Original files are never modified: clip selections live on the video project.
 */
export interface UgcFootage {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  storageKey: string;
  meta: { durationInSeconds: number; width: number; height: number; fps: number | null; codec: string | null; hasAudio: boolean; audioCodec: string | null };
  uploadedBy: Types.ObjectId;
  uploadedAt: Date;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
const footageSchema = createSchema<UgcFootage>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    fileName: { type: String, required: true, maxlength: 160 },
    contentType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    sha256: { type: String, required: true },
    storageKey: { type: String, required: true },
    meta: { type: M, required: true },
    uploadedBy: { type: Schema.Types.ObjectId, required: true },
    uploadedAt: { type: Date, required: true },
    archivedAt: { type: Date, default: null },
  },
  { minimize: false },
);
footageSchema.plugin(tenantGuardPlugin);
footageSchema.index({ organizationId: 1, uploadedAt: -1 });
footageSchema.index({ organizationId: 1, sha256: 1 }, { unique: true });
export const UgcFootageModel = model<UgcFootage>('UgcFootage', footageSchema);
