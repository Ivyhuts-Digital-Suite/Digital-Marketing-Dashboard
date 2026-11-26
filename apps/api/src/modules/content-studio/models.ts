import { model, Schema, type Types } from 'mongoose';
import {
  CONTENT_ASSET_KINDS,
  CONTENT_ASSET_STATUSES,
  CONTENT_BRIEF_STATUSES,
  CONTENT_TONES,
  SEARCH_INTENTS,
  CONTENT_FORMATS,
  CONTENT_PLATFORMS,
  CONTENT_PURPOSES,
  CONTENT_REVIEW_EVENTS,
  CONTENT_STATUSES,
  type ContentAssetKind,
  type ContentAssetStatus,
  type ContentBriefStatus,
  type ContentTone,
  type SearchIntent,
  type ContentFormat,
  type ContentPlatform,
  type ContentPurpose,
  type ContentReviewEvent,
  type ContentSourceKind,
  type ContentStatus,
  type ContextEvidenceType,
} from '@mp/shared';
import { outdatedSchema, type OutdatedMarker } from '../ai/models/documents.models';
import { appendOnlyPlugin } from '../../lib/mongoose/append-only.plugin';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';

export interface StoredSource {
  id: string;
  kind: ContentSourceKind;
  evidence: ContextEvidenceType;
  label: string;
  detail: string | null;
  ref: string | null;
  url: string | null;
  asOf: Date | null;
}
export const sourceSchema = new Schema<StoredSource>(
  { id: String, kind: String, evidence: String, label: String, detail: { type: String, default: null }, ref: { type: String, default: null }, url: { type: String, default: null }, asOf: { type: Date, default: null } },
  { _id: false },
);

export interface ContentGeneration {
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  runId: Types.ObjectId | null;
  taskId: Types.ObjectId | null;
  error: string | null;
  provider: string | null;
  model: string | null;
  executionId: Types.ObjectId | null;
  generatedAt: Date | null;
  fallbackFrom: string | null;
  contextVersion: string | null;
  sources: StoredSource[];
  notes: string[];
}

/**
 * One piece of content (social post, carousel, reel script, story, blog article). Visible to
 * every member with content:read in the organization; edited by its owner or members with
 * content:manage. Body shape depends on `type` and is validated on every save.
 */
export interface ContentItem {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  type: 'SOCIAL' | 'BLOG';
  platform: ContentPlatform;
  format: ContentFormat;
  purpose: ContentPurpose;
  title: string;
  searchText: string;
  status: ContentStatus;
  language: string;
  tags: string[];
  campaignId: Types.ObjectId | null;
  ownerId: Types.ObjectId;
  createdBy: Types.ObjectId;
  body: Record<string, unknown>;
  inputs: Record<string, unknown> | null;
  generation: ContentGeneration | null;
  schedule: { date: string; time: string | null; timezone: string } | null;
  wordCount: number;
  archivedAt: Date | null;
  statusBeforeArchive: ContentStatus | null;
  /** Lineage: why the content exists, who it is for, and the plan it implements. */
  objective: string | null;
  audience: string | null;
  strategyId: Types.ObjectId | null;
  audienceSegmentId: Types.ObjectId | null;
  briefId: Types.ObjectId | null;
  collectionIds: Types.ObjectId[];
  /** Evidence snapshot for content drafted from a brief (generated content keeps its sources on `generation`). */
  evidence: StoredSource[];
  /** Recorded by a member after posting outside the platform (no publishing integration). */
  publication: ContentPublication | null;
  /** The objective step this content is the deliverable of (Blog objective). The content stays the single record. */
  objectiveLink?: { objectiveId: Types.ObjectId; stepId: string } | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ContentPublication {
  publishedAt: string;
  url: string | null;
  recordedAt: Date;
  recordedBy: Types.ObjectId | null;
  method: 'MANUAL_RECORD';
}

const generationSchema = new Schema<ContentGeneration>(
  {
    status: { type: String, enum: ['PENDING', 'SUCCEEDED', 'FAILED'] },
    runId: { type: Schema.Types.ObjectId, default: null },
    taskId: { type: Schema.Types.ObjectId, default: null },
    error: { type: String, default: null },
    provider: { type: String, default: null },
    model: { type: String, default: null },
    executionId: { type: Schema.Types.ObjectId, default: null },
    generatedAt: { type: Date, default: null },
    fallbackFrom: { type: String, default: null },
    contextVersion: { type: String, default: null },
    sources: { type: [sourceSchema], default: [] },
    notes: { type: [String], default: [] },
  },
  { _id: false },
);

const itemSchema = createSchema<ContentItem>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    type: { type: String, enum: ['SOCIAL', 'BLOG'], required: true },
    platform: { type: String, enum: CONTENT_PLATFORMS, required: true },
    format: { type: String, enum: CONTENT_FORMATS, required: true },
    purpose: { type: String, enum: CONTENT_PURPOSES, required: true },
    title: { type: String, required: true, maxlength: 200 },
    searchText: { type: String, default: '' },
    status: { type: String, enum: CONTENT_STATUSES, default: 'DRAFT' },
    language: { type: String, default: 'en' },
    tags: { type: [String], default: [] },
    campaignId: { type: Schema.Types.ObjectId, default: null },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    body: { type: Schema.Types.Mixed, default: () => ({}) },
    inputs: { type: Schema.Types.Mixed, default: null },
    generation: { type: generationSchema, default: null },
    schedule: { type: new Schema({ date: String, time: { type: String, default: null }, timezone: String }, { _id: false }), default: null },
    wordCount: { type: Number, default: 0 },
    archivedAt: { type: Date, default: null },
    statusBeforeArchive: { type: String, default: null },
    objective: { type: String, default: null, maxlength: 500 },
    audience: { type: String, default: null, maxlength: 500 },
    strategyId: { type: Schema.Types.ObjectId, default: null },
    audienceSegmentId: { type: Schema.Types.ObjectId, default: null },
    briefId: { type: Schema.Types.ObjectId, default: null },
    objectiveLink: { type: new Schema({ objectiveId: { type: Schema.Types.ObjectId, required: true }, stepId: { type: String, required: true } }, { _id: false }), default: null },
    collectionIds: { type: [Schema.Types.ObjectId], default: [] },
    evidence: { type: [sourceSchema], default: [] },
    publication: {
      type: new Schema<ContentPublication>({ publishedAt: String, url: { type: String, default: null }, recordedAt: Date, recordedBy: { type: Schema.Types.ObjectId, default: null }, method: { type: String, enum: ['MANUAL_RECORD'] } }, { _id: false }),
      default: null,
    },
    version: { type: Number, default: 0 },
  },
  { minimize: false },
);
itemSchema.plugin(tenantGuardPlugin);
itemSchema.index({ organizationId: 1, briefId: 1 });
itemSchema.index({ organizationId: 1, 'objectiveLink.objectiveId': 1 });
itemSchema.index({ organizationId: 1, collectionIds: 1 });
itemSchema.index({ organizationId: 1, strategyId: 1 });
itemSchema.index({ organizationId: 1, createdBy: 1, 'inputs.clientRequestId': 1 }, { partialFilterExpression: { 'inputs.clientRequestId': { $type: 'string' } } });
itemSchema.index({ organizationId: 1, archivedAt: 1, updatedAt: -1 });
itemSchema.index({ organizationId: 1, status: 1, updatedAt: -1 });
itemSchema.index({ organizationId: 1, platform: 1, format: 1 });
itemSchema.index({ organizationId: 1, ownerId: 1, updatedAt: -1 });
itemSchema.index({ organizationId: 1, campaignId: 1 });
itemSchema.index({ organizationId: 1, tags: 1 });
itemSchema.index({ organizationId: 1, 'schedule.date': 1 });
itemSchema.index({ organizationId: 1, searchText: 1 });
export const ContentItemModel = model<ContentItem>('ContentItem', itemSchema);

/** Immutable snapshot of a content item (manual saves, generations, section regenerations, restores). */
export interface ContentVersion {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  contentId: Types.ObjectId;
  version: number;
  reason: 'MANUAL_SAVE' | 'GENERATION' | 'SECTION_REGENERATED' | 'VARIATIONS' | 'RESTORE' | 'CREATED';
  title: string;
  body: Record<string, unknown>;
  createdBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}
const versionSchema = createSchema<ContentVersion>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    contentId: { type: Schema.Types.ObjectId, required: true },
    version: { type: Number, required: true },
    reason: { type: String, required: true },
    title: { type: String, required: true },
    body: { type: Schema.Types.Mixed, default: () => ({}) },
    createdBy: { type: Schema.Types.ObjectId, default: null },
  },
  { minimize: false },
);
versionSchema.plugin(tenantGuardPlugin);
versionSchema.plugin(appendOnlyPlugin);
versionSchema.index({ organizationId: 1, contentId: 1, createdAt: -1 });
export const ContentVersionModel = model<ContentVersion>('ContentVersion', versionSchema);

/** Append-only lifecycle and review history (who created, edited, reviewed, approved, scheduled). */
export interface ContentReview {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  contentId: Types.ObjectId;
  event: ContentReviewEvent;
  fromStatus: ContentStatus | null;
  toStatus: ContentStatus | null;
  note: string | null;
  actorId: Types.ObjectId | null;
  at: Date;
  createdAt: Date;
  updatedAt: Date;
}
const reviewSchema = createSchema<ContentReview>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  contentId: { type: Schema.Types.ObjectId, required: true },
  event: { type: String, enum: CONTENT_REVIEW_EVENTS, required: true },
  fromStatus: { type: String, default: null },
  toStatus: { type: String, default: null },
  note: { type: String, default: null },
  actorId: { type: Schema.Types.ObjectId, default: null },
  at: { type: Date, required: true },
});
reviewSchema.plugin(tenantGuardPlugin);
reviewSchema.plugin(appendOnlyPlugin);
reviewSchema.index({ organizationId: 1, contentId: 1, at: 1 });
export const ContentReviewModel = model<ContentReview>('ContentReview', reviewSchema);

/** One AI generation request (generate / regenerate a section / variations), linked to its M6 task. */
export interface ContentGenerationRun {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  contentId: Types.ObjectId;
  kind: 'GENERATE' | 'REGENERATE' | 'VARIATIONS';
  section: string | null;
  taskId: Types.ObjectId | null;
  requestedBy: Types.ObjectId;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  error: string | null;
  contextVersion: string | null;
  sourceKinds: string[];
  createdAt: Date;
  updatedAt: Date;
}
const runSchema = createSchema<ContentGenerationRun>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  contentId: { type: Schema.Types.ObjectId, required: true },
  kind: { type: String, enum: ['GENERATE', 'REGENERATE', 'VARIATIONS'], required: true },
  section: { type: String, default: null },
  taskId: { type: Schema.Types.ObjectId, default: null },
  requestedBy: { type: Schema.Types.ObjectId, required: true },
  status: { type: String, enum: ['PENDING', 'SUCCEEDED', 'FAILED'], default: 'PENDING' },
  error: { type: String, default: null },
  contextVersion: { type: String, default: null },
  sourceKinds: { type: [String], default: [] },
});
runSchema.plugin(tenantGuardPlugin);
runSchema.index({ organizationId: 1, createdAt: -1 });
runSchema.index({ organizationId: 1, contentId: 1, createdAt: -1 });
export const ContentGenerationRunModel = model<ContentGenerationRun>('ContentGenerationRun', runSchema);

/**
 * Internal calendar placement: a scheduled content item, or a planned slot without content yet.
 * Never represents scheduling on an external platform.
 */
export interface ContentCalendarEntry {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  contentId: Types.ObjectId | null;
  title: string;
  platform: ContentPlatform;
  format: ContentFormat;
  date: string;
  time: string | null;
  timezone: string;
  notes: string | null;
  campaignId: Types.ObjectId | null;
  createdBy: Types.ObjectId;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const calendarSchema = createSchema<ContentCalendarEntry>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  contentId: { type: Schema.Types.ObjectId, default: null },
  title: { type: String, required: true, maxlength: 200 },
  platform: { type: String, enum: CONTENT_PLATFORMS, required: true },
  format: { type: String, enum: CONTENT_FORMATS, required: true },
  date: { type: String, required: true },
  time: { type: String, default: null },
  timezone: { type: String, default: 'UTC' },
  notes: { type: String, default: null },
  campaignId: { type: Schema.Types.ObjectId, default: null },
  createdBy: { type: Schema.Types.ObjectId, required: true },
  version: { type: Number, default: 0 },
});
calendarSchema.plugin(tenantGuardPlugin);
calendarSchema.index({ organizationId: 1, date: 1 });
calendarSchema.index({ organizationId: 1, contentId: 1 }, { unique: true, partialFilterExpression: { contentId: { $type: 'objectId' } } });
export const ContentCalendarEntryModel = model<ContentCalendarEntry>('ContentCalendarEntry', calendarSchema);

/**
 * Creative asset metadata. PROMPT_ONLY means only a prompt/brief exists — no image or video was
 * generated (no media-generation provider is integrated).
 */
export interface ContentAsset {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  contentId: Types.ObjectId;
  kind: ContentAssetKind;
  status: ContentAssetStatus;
  prompt: string;
  purpose: string | null;
  provider: string | null;
  /** M13: generated file and lineage. */
  model: string | null;
  size: string;
  storageKey: string | null;
  mimeType: string | null;
  bytes: number | null;
  /** True for the labeled test placeholder (never real generated art). */
  placeholder: boolean;
  variantOf: Types.ObjectId | null;
  error: string | null;
  generatedAt: Date | null;
  generationStartedAt: Date | null;
  approvedBy: Types.ObjectId | null;
  approvedAt: Date | null;
  createdBy: Types.ObjectId;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
const assetSchema = createSchema<ContentAsset>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  contentId: { type: Schema.Types.ObjectId, required: true },
  kind: { type: String, enum: CONTENT_ASSET_KINDS, required: true },
  status: { type: String, enum: CONTENT_ASSET_STATUSES, default: 'PROMPT_ONLY' },
  prompt: { type: String, required: true, maxlength: 2000 },
  purpose: { type: String, default: null },
  provider: { type: String, default: null },
  model: { type: String, default: null },
  size: { type: String, default: '1024x1024' },
  storageKey: { type: String, default: null },
  mimeType: { type: String, default: null },
  bytes: { type: Number, default: null },
  placeholder: { type: Boolean, default: false },
  variantOf: { type: Schema.Types.ObjectId, default: null },
  error: { type: String, default: null },
  generatedAt: { type: Date, default: null },
  generationStartedAt: { type: Date, default: null },
  approvedBy: { type: Schema.Types.ObjectId, default: null },
  approvedAt: { type: Date, default: null },
  createdBy: { type: Schema.Types.ObjectId, required: true },
  archivedAt: { type: Date, default: null },
});
assetSchema.plugin(tenantGuardPlugin);
assetSchema.index({ organizationId: 1, status: 1, generatedAt: -1 });
assetSchema.index({ organizationId: 1, contentId: 1, archivedAt: 1 });
export const ContentAssetModel = model<ContentAsset>('ContentAsset', assetSchema);

export interface ContentSettings {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  brandVoice: string | null;
  messagingRules: string[];
  bannedPhrases: string[];
  requiredDisclaimer: string | null;
  defaultLanguage: string;
  defaultCta: string | null;
  alwaysHashtags: string[];
  cadence: Partial<Record<ContentPlatform, number>>;
  timezone: string;
  /** Visual identity used for image generation (M13). */
  brandColors: string[];
  typography: string | null;
  imageStyle: string | null;
  updatedBy: Types.ObjectId | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const settingsSchema = createSchema<ContentSettings>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    brandVoice: { type: String, default: null },
    messagingRules: { type: [String], default: [] },
    bannedPhrases: { type: [String], default: [] },
    requiredDisclaimer: { type: String, default: null },
    defaultLanguage: { type: String, default: 'en' },
    defaultCta: { type: String, default: null },
    alwaysHashtags: { type: [String], default: [] },
    cadence: { type: Schema.Types.Mixed, default: () => ({}) },
    timezone: { type: String, default: 'UTC' },
    brandColors: { type: [String], default: [] },
    typography: { type: String, default: null },
    imageStyle: { type: String, default: null },
    updatedBy: { type: Schema.Types.ObjectId, default: null },
    version: { type: Number, default: 0 },
  },
  { minimize: false },
);
settingsSchema.plugin(tenantGuardPlugin);
settingsSchema.index({ organizationId: 1 }, { unique: true });
export const ContentSettingsModel = model<ContentSettings>('ContentSettings', settingsSchema);

/**
 * Content brief: the planning record content is generated or drafted from. Holds the business
 * objective, audience, platform/format, campaign and strategy references, messaging, tone, CTA and
 * an evidence snapshot collected from the shared intelligence context (deterministic, no AI).
 */
export interface ContentBrief {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  title: string;
  status: ContentBriefStatus;
  objective: string;
  purpose: ContentPurpose;
  platform: ContentPlatform;
  format: ContentFormat;
  topic: string | null;
  audience: string | null;
  audienceSegmentId: Types.ObjectId | null;
  campaignId: Types.ObjectId | null;
  strategyId: Types.ObjectId | null;
  productItemId: Types.ObjectId | null;
  researchIds: Types.ObjectId[];
  keyMessages: string[];
  tone: ContentTone | null;
  toneNotes: string | null;
  cta: string | null;
  language: string;
  keywords: string[];
  searchIntent: SearchIntent | null;
  wordCount: number | null;
  length: 'SHORT' | 'MEDIUM' | 'LONG' | null;
  notes: string | null;
  searchText: string;
  evidence: StoredSource[];
  evidenceAvailability: Array<{ kind: ContentSourceKind; available: boolean; reason: string | null; lastUpdatedAt: string | null; items: number }>;
  evidenceCollectedAt: Date | null;
  contextVersion: string | null;
  /** Set when the strategy or intelligence it depends on changed (M13); cleared when evidence is refreshed. */
  outdated: OutdatedMarker | null;
  ownerId: Types.ObjectId;
  createdBy: Types.ObjectId;
  archivedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const briefSchema = createSchema<ContentBrief>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    title: { type: String, required: true, maxlength: 200 },
    status: { type: String, enum: CONTENT_BRIEF_STATUSES, default: 'DRAFT' },
    objective: { type: String, required: true, maxlength: 500 },
    purpose: { type: String, enum: CONTENT_PURPOSES, required: true },
    platform: { type: String, enum: CONTENT_PLATFORMS, required: true },
    format: { type: String, enum: CONTENT_FORMATS, required: true },
    topic: { type: String, default: null },
    audience: { type: String, default: null },
    audienceSegmentId: { type: Schema.Types.ObjectId, default: null },
    campaignId: { type: Schema.Types.ObjectId, default: null },
    strategyId: { type: Schema.Types.ObjectId, default: null },
    productItemId: { type: Schema.Types.ObjectId, default: null },
    researchIds: { type: [Schema.Types.ObjectId], default: [] },
    keyMessages: { type: [String], default: [] },
    tone: { type: String, enum: [...CONTENT_TONES, null], default: null },
    toneNotes: { type: String, default: null },
    cta: { type: String, default: null },
    language: { type: String, default: 'en' },
    keywords: { type: [String], default: [] },
    searchIntent: { type: String, enum: [...SEARCH_INTENTS, null], default: null },
    wordCount: { type: Number, default: null },
    length: { type: String, enum: ['SHORT', 'MEDIUM', 'LONG', null], default: null },
    notes: { type: String, default: null },
    searchText: { type: String, default: '' },
    evidence: { type: [sourceSchema], default: [] },
    evidenceAvailability: { type: Schema.Types.Mixed, default: () => [] },
    evidenceCollectedAt: { type: Date, default: null },
    contextVersion: { type: String, default: null },
    outdated: { type: outdatedSchema, default: null },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    archivedAt: { type: Date, default: null },
    version: { type: Number, default: 0 },
  },
  { minimize: false },
);
briefSchema.plugin(tenantGuardPlugin);
briefSchema.index({ organizationId: 1, archivedAt: 1, updatedAt: -1 });
briefSchema.index({ organizationId: 1, strategyId: 1 });
briefSchema.index({ organizationId: 1, status: 1, updatedAt: -1 });
export const ContentBriefModel = model<ContentBrief>('ContentBrief', briefSchema);

/** A named group of content items (campaign kits, series, themes). Items reference collections. */
export interface ContentCollection {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  name: string;
  description: string | null;
  createdBy: Types.ObjectId;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const collectionSchema = createSchema<ContentCollection>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  name: { type: String, required: true, maxlength: 80 },
  description: { type: String, default: null, maxlength: 500 },
  createdBy: { type: Schema.Types.ObjectId, required: true },
  version: { type: Number, default: 0 },
});
collectionSchema.plugin(tenantGuardPlugin);
collectionSchema.index({ organizationId: 1, name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
export const ContentCollectionModel = model<ContentCollection>('ContentCollection', collectionSchema);
