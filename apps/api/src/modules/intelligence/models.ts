import { model, Schema, type Types } from 'mongoose';
import {
  AD_COLLECTION_STATUSES,
  AD_COLLECTION_TRIGGERS,
  AD_FORMATS,
  AD_SOURCES,
  COMPETITOR_CLASSIFICATIONS,
  COMPETITOR_DISCOVERY_STATUSES,
  COMPETITOR_ORIGINS,
  type AdCollectionStatus,
  type AdCollectionTrigger,
  type AdFormat,
  type AdSource,
  type AnalysisLayer,
  type AnalysisTheme,
  type CompetitorClassification,
  type CompetitorDiscoveryStatus,
  type CompetitorOrigin,
  COMPETITOR_ASPECTS,
  COMPETITOR_SNAPSHOT_KINDS,
  COMPETITOR_STATUSES,
  EVIDENCE_TYPES,
  INTELLIGENCE_EVENT_TYPES,
  TREND_DIRECTIONS,
  TREND_STATUSES,
  type CompetitorAspect,
  type CompetitorSnapshotKind,
  type CompetitorStatus,
  type EvidenceType,
  type IntelligenceEventType,
  type SocialNetwork,
  type TrendDirection,
  type TrendStatus,
} from '@mp/shared';
import { appendOnlyPlugin } from '../../lib/mongoose/append-only.plugin';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';

/** Provenance stored with every material finding (see ProvenanceShape in @mp/shared). */
export interface Provenance {
  evidence: EvidenceType;
  sourceKind: 'CAMPAIGN_DATA' | 'CRM' | 'BRAIN' | 'WEB' | 'AD_LIBRARY' | 'AI' | 'MEMBER';
  source: string;
  url: string | null;
  retrievedAt: Date;
  publishedAt: Date | null;
  verification: 'VERIFIED' | 'UNVERIFIED';
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  period: { from: string; to: string } | null;
}
export const provenanceSchema = new Schema<Provenance>(
  {
    evidence: { type: String, enum: EVIDENCE_TYPES, required: true },
    sourceKind: { type: String, required: true },
    source: { type: String, required: true, maxlength: 400 },
    url: { type: String, default: null, maxlength: 2048 },
    retrievedAt: { type: Date, required: true },
    publishedAt: { type: Date, default: null },
    verification: { type: String, enum: ['VERIFIED', 'UNVERIFIED'], default: 'UNVERIFIED' },
    confidence: { type: String, enum: ['HIGH', 'MEDIUM', 'LOW'], default: 'MEDIUM' },
    period: { type: new Schema({ from: String, to: String }, { _id: false }), default: null },
  },
  { _id: false },
);

// ── Change events ────────────────────────────────────────────────────────────

/** Append-only change log; consumers flag dependents as potentially outdated (never rewrite them). */
export interface IntelligenceEvent {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  type: IntelligenceEventType;
  summary: string;
  ref: { type: string; id: string | null } | null;
  affected: { strategies: number; briefs: number };
  createdAt: Date;
  updatedAt: Date;
}
const eventSchema = createSchema<IntelligenceEvent>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  type: { type: String, enum: INTELLIGENCE_EVENT_TYPES, required: true },
  summary: { type: String, required: true, maxlength: 500 },
  ref: { type: new Schema({ type: String, id: { type: String, default: null } }, { _id: false }), default: null },
  affected: { type: new Schema({ strategies: Number, briefs: Number }, { _id: false }), default: () => ({ strategies: 0, briefs: 0 }) },
});
eventSchema.plugin(tenantGuardPlugin);
eventSchema.index({ organizationId: 1, createdAt: -1 });
eventSchema.index({ organizationId: 1, type: 1, createdAt: -1 });
eventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 86_400 });
export const IntelligenceEventModel = model<IntelligenceEvent>('IntelligenceEvent', eventSchema);

// ── Competitors ──────────────────────────────────────────────────────────────

export interface Competitor {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  name: string;
  normalizedName: string;
  website: string | null;
  domains: string[];
  socialHandles: Partial<Record<SocialNetwork, string>>;
  /** Facebook page ids for the Meta Ad Library (public). */
  adLibraryPageIds: string[];
  /** ISO country codes the Ad Library search covers. */
  adCountries: string[];
  products: string[];
  markets: string[];
  notes: string | null;
  /** The Marketing Brain competitor item this profile was imported from, if any. */
  brainItemId: Types.ObjectId | null;
  status: CompetitorStatus;
  /** Discovery workflow state. Only CONFIRMED competitors are researched (ads, analysis). */
  discoveryStatus: CompetitorDiscoveryStatus;
  classification: CompetitorClassification;
  origin: CompetitorOrigin;
  /** Why discovery suggested this competitor, and the retrieved public sources that support it. */
  discoveryReason: string | null;
  discoveryEvidence: Array<{ title: string; url: string }>;
  /** Positioning summary (from evidence only). */
  positioning: string | null;
  confirmedAt: Date | null;
  lastScannedAt: Date | null;
  lastAdSyncAt: Date | null;
  createdBy: Types.ObjectId;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const competitorSchema = createSchema<Competitor>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  name: { type: String, required: true, maxlength: 120 },
  normalizedName: { type: String, required: true },
  website: { type: String, default: null, maxlength: 500 },
  domains: { type: [String], default: [] },
  socialHandles: { type: Schema.Types.Mixed, default: () => ({}) },
  adLibraryPageIds: { type: [String], default: [] },
  adCountries: { type: [String], default: [] },
  products: { type: [String], default: [] },
  markets: { type: [String], default: [] },
  notes: { type: String, default: null, maxlength: 2000 },
  brainItemId: { type: Schema.Types.ObjectId, default: null },
  status: { type: String, enum: COMPETITOR_STATUSES, default: 'TRACKED' },
  // Existing competitors were added by members, so they default to CONFIRMED.
  discoveryStatus: { type: String, enum: COMPETITOR_DISCOVERY_STATUSES, default: 'CONFIRMED' },
  classification: { type: String, enum: COMPETITOR_CLASSIFICATIONS, default: 'DIRECT' },
  origin: { type: String, enum: COMPETITOR_ORIGINS, default: 'MANUAL' },
  discoveryReason: { type: String, default: null, maxlength: 1000 },
  discoveryEvidence: { type: Schema.Types.Mixed, default: () => [] },
  positioning: { type: String, default: null, maxlength: 1000 },
  confirmedAt: { type: Date, default: null },
  lastScannedAt: { type: Date, default: null },
  lastAdSyncAt: { type: Date, default: null },
  createdBy: { type: Schema.Types.ObjectId, required: true },
  version: { type: Number, default: 0 },
});
competitorSchema.plugin(tenantGuardPlugin);
competitorSchema.index({ organizationId: 1, normalizedName: 1 }, { unique: true });
competitorSchema.index({ organizationId: 1, status: 1, updatedAt: -1 });
competitorSchema.index({ organizationId: 1, discoveryStatus: 1, status: 1 });
competitorSchema.index({ organizationId: 1, domains: 1 });
export const CompetitorModel = model<Competitor>('Competitor', competitorSchema);

export interface CompetitorObservation {
  aspect: CompetitorAspect;
  text: string;
  provenance: Provenance;
}
export interface ObservedAd {
  externalId: string;
  pageId?: string | null;
  pageName: string | null;
  bodies: string[];
  titles: string[];
  descriptions: string[];
  captions?: string[];
  languages?: string[];
  bylines?: string | null;
  platforms: string[];
  startedAt: string | null;
  stoppedAt: string | null;
  snapshotUrl: string | null;
}

/**
 * Point-in-time competitor intelligence (append-only history). WEB_SCAN snapshots come from the
 * research agent over retrieved public pages; AD_LIBRARY snapshots from the Meta Ad Library API.
 */
export interface CompetitorSnapshot {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  competitorId: Types.ObjectId;
  kind: CompetitorSnapshotKind;
  capturedAt: Date;
  summary: string;
  observations: CompetitorObservation[];
  /** Gaps and opportunities relative to the organization (AI interpretation, labeled). */
  opportunities: Array<{ text: string; basis: string; evidence: EvidenceType }>;
  ads: ObservedAd[];
  sources: Array<{ id: string; title: string; url: string; publishedAt: string | null; retrievedAt: Date }>;
  limitations: string[];
  /** Differences from the previous snapshot of the same kind (deterministic). */
  changes: string[];
  taskId: Types.ObjectId | null;
  meta: { provider: string | null; model: string | null; executionId: Types.ObjectId | null };
  createdBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}
const snapshotSchema = createSchema<CompetitorSnapshot>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    competitorId: { type: Schema.Types.ObjectId, required: true },
    kind: { type: String, enum: COMPETITOR_SNAPSHOT_KINDS, required: true },
    capturedAt: { type: Date, required: true },
    summary: { type: String, default: '' },
    observations: { type: [new Schema({ aspect: { type: String, enum: COMPETITOR_ASPECTS }, text: String, provenance: provenanceSchema }, { _id: false })], default: [] },
    opportunities: { type: [new Schema({ text: String, basis: String, evidence: { type: String, enum: EVIDENCE_TYPES } }, { _id: false })], default: [] },
    ads: { type: Schema.Types.Mixed, default: () => [] },
    sources: { type: Schema.Types.Mixed, default: () => [] },
    limitations: { type: [String], default: [] },
    changes: { type: [String], default: [] },
    taskId: { type: Schema.Types.ObjectId, default: null },
    meta: { type: new Schema({ provider: { type: String, default: null }, model: { type: String, default: null }, executionId: { type: Schema.Types.ObjectId, default: null } }, { _id: false }), default: () => ({ provider: null, model: null, executionId: null }) },
    createdBy: { type: Schema.Types.ObjectId, default: null },
  },
  { minimize: false },
);
snapshotSchema.plugin(tenantGuardPlugin);
snapshotSchema.plugin(appendOnlyPlugin);
snapshotSchema.index({ organizationId: 1, competitorId: 1, kind: 1, capturedAt: -1 });
snapshotSchema.index({ organizationId: 1, capturedAt: -1 });
export const CompetitorSnapshotModel = model<CompetitorSnapshot>('CompetitorSnapshot', snapshotSchema);

// ── Market trends ────────────────────────────────────────────────────────────

/** A trend tracked over time; scans add observations instead of creating isolated reports. */
export interface MarketTrend {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  key: string;
  title: string;
  description: string;
  direction: TrendDirection;
  status: TrendStatus;
  industry: string | null;
  markets: string[];
  audience: string | null;
  whyItMatters: string;
  relevance: string;
  opportunity: string;
  contentIdeas: string[];
  evidence: Provenance[];
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  firstSeenAt: Date;
  lastSeenAt: Date;
  observations: Array<{ scanId: Types.ObjectId; at: Date; direction: TrendDirection; sources: number }>;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const trendSchema = createSchema<MarketTrend>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    key: { type: String, required: true },
    title: { type: String, required: true, maxlength: 200 },
    description: { type: String, default: '' },
    direction: { type: String, enum: TREND_DIRECTIONS, required: true },
    status: { type: String, enum: TREND_STATUSES, default: 'ACTIVE' },
    industry: { type: String, default: null },
    markets: { type: [String], default: [] },
    audience: { type: String, default: null },
    whyItMatters: { type: String, default: '' },
    relevance: { type: String, default: '' },
    opportunity: { type: String, default: '' },
    contentIdeas: { type: [String], default: [] },
    evidence: { type: [provenanceSchema], default: [] },
    confidence: { type: String, enum: ['HIGH', 'MEDIUM', 'LOW'], default: 'MEDIUM' },
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    observations: { type: [new Schema({ scanId: Schema.Types.ObjectId, at: Date, direction: String, sources: Number }, { _id: false })], default: [] },
    version: { type: Number, default: 0 },
  },
  { minimize: false },
);
trendSchema.plugin(tenantGuardPlugin);
trendSchema.index({ organizationId: 1, key: 1 }, { unique: true });
trendSchema.index({ organizationId: 1, status: 1, lastSeenAt: -1 });
export const MarketTrendModel = model<MarketTrend>('MarketTrend', trendSchema);

/** One trend scan run (audit of queries, sources and what was kept or rejected). */
export interface TrendScan {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  topic: string;
  industry: string | null;
  markets: string[];
  windowDays: number;
  queries: string[];
  sources: Array<{ id: string; title: string; url: string; publishedAt: string | null }>;
  kept: Types.ObjectId[];
  rejected: Array<{ title: string; reason: string }>;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  error: string | null;
  taskId: Types.ObjectId | null;
  requestedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}
const scanSchema = createSchema<TrendScan>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  topic: { type: String, required: true },
  industry: { type: String, default: null },
  markets: { type: [String], default: [] },
  windowDays: { type: Number, default: 90 },
  queries: { type: [String], default: [] },
  sources: { type: Schema.Types.Mixed, default: () => [] },
  kept: { type: [Schema.Types.ObjectId], default: [] },
  rejected: { type: Schema.Types.Mixed, default: () => [] },
  status: { type: String, enum: ['RUNNING', 'SUCCEEDED', 'FAILED'], default: 'RUNNING' },
  error: { type: String, default: null },
  taskId: { type: Schema.Types.ObjectId, default: null },
  requestedBy: { type: Schema.Types.ObjectId, default: null },
});
scanSchema.plugin(tenantGuardPlugin);
scanSchema.index({ organizationId: 1, createdAt: -1 });
export const TrendScanModel = model<TrendScan>('TrendScan', scanSchema);

// ── Competitor ads (Meta Ad Library) ─────────────────────────────────────────

/** One observed change to an ad's public metadata. Bounded per ad. */
export interface AdRevision {
  at: Date;
  changed: string[];
  stoppedAt: string | null;
  bodies: string[];
}

/**
 * One public ad as exposed by the source. Deduplicated on (organization, source, externalId). Only
 * fields the source actually returned are stored; everything else stays null/empty so the UI can
 * label it "not available". No performance data exists for commercial ads and none is stored.
 */
export interface CompetitorAd {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  competitorId: Types.ObjectId;
  source: AdSource;
  externalId: string;
  pageId: string | null;
  pageName: string | null;
  bodies: string[];
  titles: string[];
  descriptions: string[];
  captions: string[];
  languages: string[];
  platforms: string[];
  /** Countries the ad reached, when the source exposes them (EU/UK ads and political ads). */
  countries: string[];
  bylines: string | null;
  disclaimers: string | null;
  format: AdFormat;
  /** Not exposed by the Ad Library API; set only if a source returns it. */
  callToAction: string | null;
  landingUrl: string | null;
  /** Meta-hosted HTML preview (not a media file). */
  snapshotUrl: string | null;
  libraryUrl: string;
  startedAt: Date | null;
  stoppedAt: Date | null;
  isActive: boolean | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  /** Hash of the comparable content; a change creates a revision. */
  contentHash: string;
  revisions: AdRevision[];
  lastRunId: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}
const adSchema = createSchema<CompetitorAd>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    competitorId: { type: Schema.Types.ObjectId, required: true },
    source: { type: String, enum: AD_SOURCES, required: true },
    externalId: { type: String, required: true, maxlength: 100 },
    pageId: { type: String, default: null },
    pageName: { type: String, default: null, maxlength: 300 },
    bodies: { type: [String], default: [] },
    titles: { type: [String], default: [] },
    descriptions: { type: [String], default: [] },
    captions: { type: [String], default: [] },
    languages: { type: [String], default: [] },
    platforms: { type: [String], default: [] },
    countries: { type: [String], default: [] },
    bylines: { type: String, default: null, maxlength: 500 },
    disclaimers: { type: String, default: null, maxlength: 500 },
    format: { type: String, enum: AD_FORMATS, default: 'UNKNOWN' },
    callToAction: { type: String, default: null, maxlength: 100 },
    landingUrl: { type: String, default: null, maxlength: 2048 },
    snapshotUrl: { type: String, default: null, maxlength: 2048 },
    libraryUrl: { type: String, required: true, maxlength: 500 },
    startedAt: { type: Date, default: null },
    stoppedAt: { type: Date, default: null },
    isActive: { type: Boolean, default: null },
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    contentHash: { type: String, required: true },
    revisions: { type: Schema.Types.Mixed, default: () => [] },
    lastRunId: { type: Schema.Types.ObjectId, default: null },
  },
  { minimize: false },
);
adSchema.plugin(tenantGuardPlugin);
adSchema.index({ organizationId: 1, source: 1, externalId: 1 }, { unique: true });
adSchema.index({ organizationId: 1, competitorId: 1, startedAt: -1 });
adSchema.index({ organizationId: 1, competitorId: 1, isActive: 1 });
adSchema.index({ organizationId: 1, firstSeenAt: -1 });
adSchema.index({ organizationId: 1, platforms: 1 });
adSchema.index({ lastSeenAt: 1 });
export const CompetitorAdModel = model<CompetitorAd>('CompetitorAd', adSchema);

// ── Collection runs ──────────────────────────────────────────────────────────

/** One ad-collection run for one competitor: progress, resumable cursor and a bounded refresh history. */
export interface AdCollectionRun {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  competitorId: Types.ObjectId;
  source: AdSource;
  trigger: AdCollectionTrigger;
  status: AdCollectionStatus;
  /** Set only while a run is queued or running; the partial unique index below prevents overlap. */
  activeKey: string | null;
  pagesFetched: number;
  adsFetched: number;
  adsNew: number;
  adsChanged: number;
  adsStopped: number;
  /** Cursor to resume from after a partial run. */
  cursor: string | null;
  attempts: number;
  error: string | null;
  notes: string[];
  startedAt: Date | null;
  finishedAt: Date | null;
  requestedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}
const runSchema = createSchema<AdCollectionRun>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  competitorId: { type: Schema.Types.ObjectId, required: true },
  source: { type: String, enum: AD_SOURCES, required: true },
  trigger: { type: String, enum: AD_COLLECTION_TRIGGERS, required: true },
  status: { type: String, enum: AD_COLLECTION_STATUSES, default: 'QUEUED' },
  activeKey: { type: String, default: null },
  pagesFetched: { type: Number, default: 0 },
  adsFetched: { type: Number, default: 0 },
  adsNew: { type: Number, default: 0 },
  adsChanged: { type: Number, default: 0 },
  adsStopped: { type: Number, default: 0 },
  cursor: { type: String, default: null },
  attempts: { type: Number, default: 0 },
  error: { type: String, default: null, maxlength: 500 },
  notes: { type: [String], default: [] },
  startedAt: { type: Date, default: null },
  finishedAt: { type: Date, default: null },
  requestedBy: { type: Schema.Types.ObjectId, default: null },
});
runSchema.plugin(tenantGuardPlugin);
runSchema.index({ organizationId: 1, competitorId: 1, createdAt: -1 });
runSchema.index({ organizationId: 1, status: 1, updatedAt: -1 });
// At most one queued/running run per competitor.
runSchema.index({ organizationId: 1, competitorId: 1, activeKey: 1 }, { unique: true, partialFilterExpression: { activeKey: { $type: 'string' } } });
runSchema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 86_400 });
export const AdCollectionRunModel = model<AdCollectionRun>('AdCollectionRun', runSchema);

// ── Competitor analyses ──────────────────────────────────────────────────────

export interface AnalysisFinding {
  id: string;
  layer: AnalysisLayer;
  theme: AnalysisTheme;
  text: string;
  /** Ad ids (CompetitorAd _id) that support the finding. Required for OBSERVED and INTERPRETATION. */
  adIds: string[];
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  reasoning: string;
  limitations: string | null;
}
/** Grounded AI analysis of collected ads. Scope is one competitor or the whole market (competitorId null). */
export interface CompetitorAnalysis {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  competitorId: Types.ObjectId | null;
  generatedAt: Date;
  adCount: number;
  competitorCount: number;
  /** Deterministic statistics computed from stored ads (no AI). */
  stats: Record<string, unknown>;
  summary: string;
  findings: AnalysisFinding[];
  coverage: { adsAnalysed: number; adsAvailable: number; lowCoverage: boolean; notes: string[] };
  limitations: string[];
  /** Hypotheses a later Measure/Learn pass can compare against this organization's own results. */
  hypotheses: Array<{ id: string; text: string; metricToWatch: string }>;
  taskId: Types.ObjectId | null;
  meta: { provider: string | null; model: string | null };
  createdBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}
const analysisSchema = createSchema<CompetitorAnalysis>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    competitorId: { type: Schema.Types.ObjectId, default: null },
    generatedAt: { type: Date, required: true },
    adCount: { type: Number, default: 0 },
    competitorCount: { type: Number, default: 0 },
    stats: { type: Schema.Types.Mixed, default: () => ({}) },
    summary: { type: String, default: '' },
    findings: { type: Schema.Types.Mixed, default: () => [] },
    coverage: { type: Schema.Types.Mixed, default: () => ({}) },
    limitations: { type: [String], default: [] },
    hypotheses: { type: Schema.Types.Mixed, default: () => [] },
    taskId: { type: Schema.Types.ObjectId, default: null },
    meta: { type: new Schema({ provider: { type: String, default: null }, model: { type: String, default: null } }, { _id: false }), default: () => ({ provider: null, model: null }) },
    createdBy: { type: Schema.Types.ObjectId, default: null },
  },
  { minimize: false },
);
analysisSchema.plugin(tenantGuardPlugin);
analysisSchema.index({ organizationId: 1, competitorId: 1, generatedAt: -1 });
export const CompetitorAnalysisModel = model<CompetitorAnalysis>('CompetitorAnalysis', analysisSchema);
