import type {
  ContentAssetKind,
  ContentAssetStatus,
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
  allowed: { edit: boolean; generate: boolean; submit: boolean; review: boolean; schedule: boolean; archive: boolean; restore: boolean; reopen: boolean };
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
  version: number;
  updatedAt: IsoDate | null;
}
