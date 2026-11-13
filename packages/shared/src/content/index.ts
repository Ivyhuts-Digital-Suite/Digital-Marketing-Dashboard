import { EVIDENCE_TYPES, INTELLIGENCE_SOURCE_KINDS, INTELLIGENCE_SOURCE_LABELS, type EvidenceType } from '../ai/intelligence';
/**
 * Content Studio (M11) vocabulary: platforms, formats and their constraints, lifecycle, and the
 * intelligence sources content generation may use. Platform rules are data, so adding a platform
 * means adding an entry here — never a free-form string elsewhere.
 */

export const CONTENT_PLATFORMS = ['INSTAGRAM', 'FACEBOOK', 'LINKEDIN', 'X', 'BLOG'] as const;
export type ContentPlatform = (typeof CONTENT_PLATFORMS)[number];
export const CONTENT_PLATFORM_LABELS: Record<ContentPlatform, string> = { INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook', LINKEDIN: 'LinkedIn', X: 'X', BLOG: 'Blog' };

export const CONTENT_FORMATS = ['FEED_POST', 'CAROUSEL', 'REEL_SCRIPT', 'STORY', 'TEXT_POST', 'BLOG_ARTICLE'] as const;
export type ContentFormat = (typeof CONTENT_FORMATS)[number];
export const CONTENT_FORMAT_LABELS: Record<ContentFormat, string> = {
  FEED_POST: 'Single-image post',
  CAROUSEL: 'Carousel',
  REEL_SCRIPT: 'Reel / short video script',
  STORY: 'Story',
  TEXT_POST: 'Text post',
  BLOG_ARTICLE: 'Blog article',
};

export interface PlatformRules {
  formats: readonly ContentFormat[];
  /** Maximum caption / post characters accepted by the platform. */
  maxCaptionChars: number;
  maxHashtags: number;
  maxCarouselSlides: number;
  /** Aspect ratios for previews and creative direction. */
  aspect: Partial<Record<ContentFormat, string>>;
}

export const PLATFORM_RULES: Record<ContentPlatform, PlatformRules> = {
  INSTAGRAM: { formats: ['FEED_POST', 'CAROUSEL', 'REEL_SCRIPT', 'STORY'], maxCaptionChars: 2200, maxHashtags: 30, maxCarouselSlides: 20, aspect: { FEED_POST: '4:5', CAROUSEL: '4:5', REEL_SCRIPT: '9:16', STORY: '9:16' } },
  FACEBOOK: { formats: ['FEED_POST', 'CAROUSEL', 'REEL_SCRIPT', 'STORY', 'TEXT_POST'], maxCaptionChars: 63_206, maxHashtags: 10, maxCarouselSlides: 10, aspect: { FEED_POST: '1:1', CAROUSEL: '1:1', REEL_SCRIPT: '9:16', STORY: '9:16' } },
  LINKEDIN: { formats: ['FEED_POST', 'CAROUSEL', 'TEXT_POST'], maxCaptionChars: 3000, maxHashtags: 5, maxCarouselSlides: 20, aspect: { FEED_POST: '1.91:1', CAROUSEL: '1:1' } },
  X: { formats: ['FEED_POST', 'TEXT_POST'], maxCaptionChars: 280, maxHashtags: 3, maxCarouselSlides: 4, aspect: { FEED_POST: '16:9' } },
  BLOG: { formats: ['BLOG_ARTICLE'], maxCaptionChars: 0, maxHashtags: 0, maxCarouselSlides: 0, aspect: {} },
};

export const CONTENT_PURPOSES = ['EDUCATIONAL', 'PROMOTIONAL', 'THOUGHT_LEADERSHIP', 'CASE_STUDY', 'INFORMATIONAL', 'BRAND_AWARENESS', 'ENGAGEMENT', 'LEAD_GENERATION'] as const;
export type ContentPurpose = (typeof CONTENT_PURPOSES)[number];
export const CONTENT_PURPOSE_LABELS: Record<ContentPurpose, string> = {
  EDUCATIONAL: 'Educational',
  PROMOTIONAL: 'Promotional',
  THOUGHT_LEADERSHIP: 'Thought leadership',
  CASE_STUDY: 'Case study',
  INFORMATIONAL: 'Informational',
  BRAND_AWARENESS: 'Brand awareness',
  ENGAGEMENT: 'Engagement',
  LEAD_GENERATION: 'Lead generation',
};

export const SEARCH_INTENTS = ['INFORMATIONAL', 'COMMERCIAL', 'TRANSACTIONAL', 'NAVIGATIONAL'] as const;
export type SearchIntent = (typeof SEARCH_INTENTS)[number];

/**
 * Lifecycle. PUBLISHED is reachable only when an external publishing integration confirms
 * publication — none exists yet, so no transition leads there from the app.
 */
export const CONTENT_STATUSES = ['DRAFT', 'PENDING_REVIEW', 'CHANGES_REQUESTED', 'APPROVED', 'SCHEDULED', 'PUBLISHED', 'ARCHIVED'] as const;
export type ContentStatus = (typeof CONTENT_STATUSES)[number];
export const CONTENT_STATUS_LABELS: Record<ContentStatus, string> = {
  DRAFT: 'Draft',
  PENDING_REVIEW: 'Pending review',
  CHANGES_REQUESTED: 'Changes requested',
  APPROVED: 'Approved',
  SCHEDULED: 'Scheduled (internal calendar)',
  PUBLISHED: 'Published',
  ARCHIVED: 'Archived',
};

export const CONTENT_ACTIONS = ['submit', 'approve', 'reject', 'request_changes', 'reopen', 'record_publication'] as const;
export type ContentAction = (typeof CONTENT_ACTIONS)[number];
/** Review transitions (scheduling and archiving have their own endpoints). */
export const CONTENT_TRANSITIONS: Record<ContentAction, { from: readonly ContentStatus[]; to: ContentStatus }> = {
  submit: { from: ['DRAFT', 'CHANGES_REQUESTED'], to: 'PENDING_REVIEW' },
  approve: { from: ['PENDING_REVIEW'], to: 'APPROVED' },
  reject: { from: ['PENDING_REVIEW'], to: 'DRAFT' },
  request_changes: { from: ['PENDING_REVIEW'], to: 'CHANGES_REQUESTED' },
  reopen: { from: ['APPROVED', 'SCHEDULED'], to: 'DRAFT' },
  // The member confirms the content was posted outside the platform (no publishing integration).
  record_publication: { from: ['APPROVED', 'SCHEDULED'], to: 'PUBLISHED' },
};
export const CONTENT_ACTION_LABELS: Record<ContentAction, string> = { submit: 'Submit for review', approve: 'Approve', reject: 'Reject', request_changes: 'Request changes', reopen: 'Reopen as draft', record_publication: 'Record publication' };
/** Statuses in which content may be edited (edits after approval require reopening). */
export const EDITABLE_CONTENT_STATUSES: readonly ContentStatus[] = ['DRAFT', 'CHANGES_REQUESTED'];

export const CONTENT_REVIEW_EVENTS = ['CREATED', 'GENERATED', 'EDITED', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CHANGES_REQUESTED', 'REOPENED', 'COMMENT', 'SCHEDULED', 'UNSCHEDULED', 'ARCHIVED', 'RESTORED', 'VERSION_RESTORED', 'DUPLICATED', 'PUBLISHED', 'BRIEF_LINKED'] as const;
export type ContentReviewEvent = (typeof CONTENT_REVIEW_EVENTS)[number];

/** Context sources for content: the shared intelligence sources plus content-specific ones. */
export const CONTENT_SOURCE_KINDS = [...INTELLIGENCE_SOURCE_KINDS, 'BRIEF', 'CONTENT_HISTORY', 'CONTENT_PERFORMANCE', 'SETTINGS', 'REFERENCE'] as const;
export type ContentSourceKind = (typeof CONTENT_SOURCE_KINDS)[number];
export const CONTENT_SOURCE_LABELS: Record<ContentSourceKind, string> = {
  ...INTELLIGENCE_SOURCE_LABELS,
  BRIEF: 'Content brief',
  CONTENT_HISTORY: 'Previous content',
  CONTENT_PERFORMANCE: 'Content performance',
  SETTINGS: 'Brand guidelines',
  REFERENCE: 'Reference material (member-provided)',
};

/** How a context item is supported (alias of the shared evidence vocabulary). */
export const CONTEXT_EVIDENCE_TYPES = EVIDENCE_TYPES;
export type ContextEvidenceType = EvidenceType;

/** Content briefs: the planning record content is generated or drafted from. */
export const CONTENT_BRIEF_STATUSES = ['DRAFT', 'READY', 'ARCHIVED'] as const;
export type ContentBriefStatus = (typeof CONTENT_BRIEF_STATUSES)[number];
export const CONTENT_BRIEF_STATUS_LABELS: Record<ContentBriefStatus, string> = { DRAFT: 'Draft', READY: 'Ready', ARCHIVED: 'Archived' };
export const CONTENT_TONES = ['PROFESSIONAL', 'FRIENDLY', 'CONVERSATIONAL', 'AUTHORITATIVE', 'PLAYFUL', 'INSPIRATIONAL', 'EMPATHETIC'] as const;
export type ContentTone = (typeof CONTENT_TONES)[number];
export const CONTENT_TONE_LABELS: Record<ContentTone, string> = { PROFESSIONAL: 'Professional', FRIENDLY: 'Friendly', CONVERSATIONAL: 'Conversational', AUTHORITATIVE: 'Authoritative', PLAYFUL: 'Playful', INSPIRATIONAL: 'Inspirational', EMPATHETIC: 'Empathetic' };

/** Sections a social item can regenerate individually. */
export const SOCIAL_SECTIONS = ['hook', 'caption', 'cta', 'hashtags', 'slides', 'scenes', 'frames', 'creativeDirection', 'imagePrompt'] as const;
export type SocialSection = (typeof SOCIAL_SECTIONS)[number];
/** Blog sections: fixed parts plus `section:<id>` for one body section. */
export const BLOG_FIXED_SECTIONS = ['seoTitle', 'metaDescription', 'introduction', 'faqs', 'conclusion', 'cta', 'imageSuggestions'] as const;

export const CONTENT_ASSET_KINDS = ['IMAGE', 'VIDEO'] as const;
export type ContentAssetKind = (typeof CONTENT_ASSET_KINDS)[number];
/** PROMPT_ONLY: a prompt/brief exists, no media was generated. */
export const CONTENT_ASSET_STATUSES = ['PROMPT_ONLY', 'PENDING', 'GENERATED', 'FAILED'] as const;
export type ContentAssetStatus = (typeof CONTENT_ASSET_STATUSES)[number];

export const CONTENT_LIMITS = { maxTags: 15, maxTitleChars: 200, maxBlogWords: 4000, minBlogWords: 300, maxReferenceChars: 8000, maxReferenceUrls: 5, maxVersions: 100, maxKeyMessages: 8, maxCollections: 100, maxCollectionsPerItem: 10, maxBriefEvidence: 25, maxGenerationsPerMemberPerDay: 60, idempotencyWindowMinutes: 60 } as const;

/** Allowed blog HTML (sanitized on the server and again before rendering). */
export const CONTENT_HTML_TAGS = ['h2', 'h3', 'p', 'ul', 'ol', 'li', 'strong', 'em', 'a', 'br', 'blockquote'] as const;

/** Word count of text or HTML. */
export function wordCount(text: string): number {
  return text.replace(/<[^>]*>/g, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** URL slug from a title. */
export function slugify(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}
export * from './video';
