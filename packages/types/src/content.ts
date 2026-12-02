import type {
  ContentAssetKind,
  ContentAssetStatus,
  ContentBriefStatus,
  ContentTone,
  SearchIntent,
  ContentFormat,
  ContentPlatform,
  ContentPurpose,
  ContentReviewEvent,
  ContentSourceKind,
  ContentStatus,
  ContextEvidenceType,
} from '@mp/shared';
import type { IsoDate } from './domain';
import type { GenerationMetaDto } from './ai';

export interface ContextSourceDto {
  id: string;
  kind: ContentSourceKind;
  evidence: ContextEvidenceType;
  label: string;
  detail: string | null;
  /** Link inside the app (or an external source URL for research). */
  ref: string | null;
  url: string | null;
  asOf: IsoDate | null;
}

export interface ContextAvailabilityDto {
  kind: ContentSourceKind;
  available: boolean;
  reason: string | null;
  lastUpdatedAt: IsoDate | null;
  items: number;
}

export interface ContentGenerationDto {
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  taskId: string | null;
  error: string | null;
  meta: GenerationMetaDto | null;
  contextVersion: string | null;
  sources: ContextSourceDto[];
  /** Claims in the output that could not be tied to a source and were labeled as AI analysis. */
  notes: string[];
}

export interface ContentItemDto {
  id: string;
  type: 'SOCIAL' | 'BLOG';
  platform: ContentPlatform;
  format: ContentFormat;
  purpose: ContentPurpose;
  title: string;
  status: ContentStatus;
  language: string;
  tags: string[];
  campaign: { id: string; name: string } | null;
  owner: { id: string; name: string } | null;
  createdBy: { id: string; name: string } | null;
  body: Record<string, unknown>;
  inputs: Record<string, unknown> | null;
  generation: ContentGenerationDto | null;
  schedule: { date: string; time: string | null; timezone: string } | null;
  wordCount: number;
  version: number;
  archivedAt: IsoDate | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  /** Lineage retained on every item: why it exists and who it is for. */
  objective: string | null;
  audience: string | null;
  strategy: { id: string; title: string } | null;
  audienceSegment: { id: string; name: string } | null;
  brief: { id: string; title: string } | null;
  /** The objective step this is the deliverable of, when it belongs to one. */
  objectiveLink: { objectiveId: string; stepId: string } | null;
  collections: Array<{ id: string; name: string }>;
  /** Provenance of the content: generation sources, or the brief's evidence snapshot for manual drafts. */
  evidence: ContextSourceDto[];
  publication: { publishedAt: string; url: string | null; recordedAt: IsoDate; recordedBy: { id: string; name: string } | null; method: 'MANUAL_RECORD' } | null;
  /** Set when an objective made this content: whether that objective approves it now. Studio approval alone does not. */
  sourceApproval: { eligible: boolean; reason: string | null; objective: { id: string; type: string; title: string } | null } | null;
  allowed: { edit: boolean; generate: boolean; submit: boolean; review: boolean; schedule: boolean; archive: boolean; restore: boolean; reopen: boolean; recordPublication: boolean };
}

export interface ContentListItemDto {
  id: string;
  type: 'SOCIAL' | 'BLOG';
  platform: ContentPlatform;
  format: ContentFormat;
  title: string;
  status: ContentStatus;
  tags: string[];
  owner: { id: string; name: string } | null;
  campaign: { id: string; name: string } | null;
  generationStatus: 'PENDING' | 'SUCCEEDED' | 'FAILED' | null;
  scheduleDate: string | null;
  objective: string | null;
  briefId: string | null;
  /** The objective this belongs to, when it is an objective deliverable. */
  objectiveId: string | null;
  collectionIds: string[];
  archivedAt: IsoDate | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface ContentVersionDto {
  id: string;
  version: number;
  reason: 'MANUAL_SAVE' | 'GENERATION' | 'SECTION_REGENERATED' | 'VARIATIONS' | 'RESTORE' | 'CREATED';
  title: string;
  body: Record<string, unknown>;
  createdBy: { id: string; name: string } | null;
  createdAt: IsoDate;
}

export interface ContentReviewEventDto {
  event: ContentReviewEvent;
  fromStatus: ContentStatus | null;
  toStatus: ContentStatus | null;
  note: string | null;
  actor: { id: string; name: string } | null;
  at: IsoDate;
}

export interface CalendarEntryDto {
  id: string;
  title: string;
  platform: ContentPlatform;
  format: ContentFormat;
  date: string;
  time: string | null;
  timezone: string;
  notes: string | null;
  content: { id: string; status: ContentStatus; title: string } | null;
  campaign: { id: string; name: string } | null;
  kind: 'CONTENT' | 'PLAN';
  version: number;
}

export interface CalendarPlanDto {
  basis: string[];
  suggestions: Array<{ date: string; platform: ContentPlatform; format: ContentFormat; title: string; contentId: string | null; reason: string }>;
}

export interface ContentAssetDto {
  id: string;
  contentId: string;
  kind: ContentAssetKind;
  status: ContentAssetStatus;
  prompt: string;
  purpose: string | null;
  provider: string | null;
  model: string | null;
  size: string;
  /** API path of the stored file (authenticated), when generated. */
  fileUrl: string | null;
  mimeType: string | null;
  placeholder: boolean;
  variantOf: string | null;
  error: string | null;
  generatedAt: IsoDate | null;
  approved: { by: { id: string; name: string } | null; at: IsoDate } | null;
  createdBy: { id: string; name: string } | null;
  createdAt: IsoDate;
}

export interface ContentSuggestionDto {
  id: string;
  title: string;
  reason: string;
  kind: ContentSourceKind;
  platform: ContentPlatform | null;
  format: ContentFormat | null;
  purpose: ContentPurpose | null;
  topic: string;
  ref: string | null;
}

export interface ContentSuggestionsDto {
  products: Array<{ id: string; title: string; verified: boolean }>;
  audiences: Array<{ id: string; label: string; detail: string | null; source: 'SEGMENT' | 'PERSONA' | 'STRATEGY' }>;
  strategies: Array<{ id: string; title: string }>;
  research: Array<{ id: string; topic: string; mode: string }>;
  campaigns: Array<{ id: string; name: string; provider: string }>;
  defaults: { brandVoice: string | null; cta: string | null; language: string; objective: string | null };
  opportunities: ContentSuggestionDto[];
}

export interface ContentOverviewDto {
  totals: { all: number; byStatus: Partial<Record<ContentStatus, number>>; byPlatform: Partial<Record<ContentPlatform, number>>; byFormat: Partial<Record<ContentFormat, number>> };
  upcoming: CalendarEntryDto[];
  recent: ContentListItemDto[];
  /** Items waiting for review (newest first) and brief counts, for the production pipeline. */
  pendingReview: ContentListItemDto[];
  briefs: { draft: number; ready: number };
  activity: Array<{ day: string; generations: number; failed: number }>;
  intelligence: ContextAvailabilityDto[];
  opportunities: ContentSuggestionDto[];
  generator: { available: boolean; reason: string | null; testMode: boolean };
  publishing: { supported: false; reason: string };
}

export interface ContentPerformanceDto {
  supported: boolean;
  reason: string;
  dataSources: Array<{ name: string; status: 'NOT_INTEGRATED' | 'AVAILABLE'; detail: string }>;
  linkedCampaigns: Array<{ content: { id: string; title: string }; campaign: { id: string; name: string; provider: string }; currency: string; spendMicros: number; clicks: number; platformLeads: number | null; ctr: number | null; range: { from: string; to: string } }>;
  notes: string[];
}

export interface ContentSettingsDto {
  brandVoice: string | null;
  messagingRules: string[];
  bannedPhrases: string[];
  requiredDisclaimer: string | null;
  defaultLanguage: string;
  defaultCta: string | null;
  alwaysHashtags: string[];
  cadence: Partial<Record<ContentPlatform, number>>;
  timezone: string;
  brandColors: string[];
  typography: string | null;
  imageStyle: string | null;
  version: number;
  updatedAt: IsoDate | null;
}

export interface ContentBriefDto {
  id: string;
  title: string;
  status: ContentBriefStatus;
  objective: string;
  purpose: ContentPurpose;
  platform: ContentPlatform;
  format: ContentFormat;
  topic: string | null;
  audience: string | null;
  audienceSegment: { id: string; name: string } | null;
  campaign: { id: string; name: string } | null;
  strategy: { id: string; title: string } | null;
  productItem: { id: string; title: string } | null;
  researchIds: string[];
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
  /** Evidence snapshot collected from the organization's intelligence (deterministic, no AI). */
  evidence: ContextSourceDto[];
  evidenceAvailability: ContextAvailabilityDto[];
  evidenceCollectedAt: IsoDate | null;
  contextVersion: string | null;
  contentCount: number;
  owner: { id: string; name: string } | null;
  version: number;
  archivedAt: IsoDate | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  /** Set when the strategy or intelligence it depends on changed (M13). */
  outdated: { since: IsoDate; reasons: Array<{ type: string; summary: string; at: IsoDate }> } | null;
  allowed: { edit: boolean; generate: boolean; draft: boolean; archive: boolean };
}

export interface ContentBriefListItemDto {
  id: string;
  title: string;
  status: ContentBriefStatus;
  objective: string;
  platform: ContentPlatform;
  format: ContentFormat;
  strategy: { id: string; title: string } | null;
  evidenceCount: number;
  contentCount: number;
  owner: { id: string; name: string } | null;
  updatedAt: IsoDate;
}

export interface ContentCollectionDto {
  id: string;
  name: string;
  description: string | null;
  itemCount: number;
  version: number;
  createdAt: IsoDate;
}
