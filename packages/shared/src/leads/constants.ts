/**
 * Lead ingestion vocabulary. Every lead — whatever its origin — uses these values, so the
 * pipeline, the API and the UI agree on what a source, status or attribution state means.
 */

/** Where a lead record came from. */
export const LEAD_SOURCE_TYPES = ['GOOGLE_ADS_LEAD_FORM', 'META_LEAD_AD', 'WEBSITE_FORM', 'MANUAL', 'API_IMPORT'] as const;
export type LeadSourceType = (typeof LEAD_SOURCE_TYPES)[number];

export const LEAD_SOURCE_TYPE_LABELS: Record<LeadSourceType, string> = {
  GOOGLE_ADS_LEAD_FORM: 'Google Ads lead form',
  META_LEAD_AD: 'Meta lead ad',
  WEBSITE_FORM: 'Website form',
  MANUAL: 'Manual entry',
  API_IMPORT: 'API import',
};

/** Configurable lead sources (manual entry needs no configuration). */
export const CONFIGURABLE_LEAD_SOURCE_TYPES = ['GOOGLE_ADS_LEAD_FORM', 'META_LEAD_AD', 'WEBSITE_FORM'] as const;
export type ConfigurableLeadSourceType = (typeof CONFIGURABLE_LEAD_SOURCE_TYPES)[number];

export const LEAD_STATUSES = ['NEW', 'CONTACTED', 'QUALIFIED', 'UNQUALIFIED', 'CONVERTED', 'ARCHIVED'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/**
 * - ATTRIBUTED:   a campaign in the synced hierarchy was identified.
 * - PARTIAL:      the channel/provider is known (e.g. a GCLID or utm_source), the campaign is not.
 * - ORGANIC / REFERRAL / DIRECT: non-paid origins identified from the referrer.
 * - MANUAL:       a member assigned the attribution by hand.
 * - UNATTRIBUTED: no evidence at all. Nothing is guessed.
 */
export const ATTRIBUTION_STATUSES = ['ATTRIBUTED', 'PARTIAL', 'ORGANIC', 'REFERRAL', 'DIRECT', 'MANUAL', 'UNATTRIBUTED'] as const;
export type AttributionStatus = (typeof ATTRIBUTION_STATUSES)[number];

/** How strong the evidence is. */
export const ATTRIBUTION_CONFIDENCE = ['VERIFIED', 'INFERRED', 'MANUAL', 'NONE'] as const;
export type AttributionConfidence = (typeof ATTRIBUTION_CONFIDENCE)[number];

export const ATTRIBUTION_MODELS = ['LAST_TOUCH', 'FIRST_TOUCH'] as const;
export type AttributionModel = (typeof ATTRIBUTION_MODELS)[number];

export const MARKETING_CHANNELS = [
  'PAID_SEARCH',
  'PAID_SOCIAL',
  'PAID_OTHER',
  'ORGANIC_SEARCH',
  'ORGANIC_SOCIAL',
  'EMAIL',
  'REFERRAL',
  'DIRECT',
  'UNKNOWN',
] as const;
export type MarketingChannel = (typeof MARKETING_CHANNELS)[number];

export const CONSENT_STATES = ['GRANTED', 'DENIED', 'UNKNOWN'] as const;
export type ConsentState = (typeof CONSENT_STATES)[number];

export const DUPLICATE_STATUSES = ['NONE', 'POSSIBLE', 'NOT_DUPLICATE', 'MERGED'] as const;
export type DuplicateStatus = (typeof DUPLICATE_STATUSES)[number];

export const INGESTION_EVENT_STATUSES = ['RECEIVED', 'PROCESSING', 'SUCCEEDED', 'DUPLICATE', 'SKIPPED', 'FAILED'] as const;
export type IngestionEventStatus = (typeof INGESTION_EVENT_STATUSES)[number];

export const LEAD_SOURCE_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export type LeadSourceStatus = (typeof LEAD_SOURCE_STATUSES)[number];

/** Custom field types allowed on website forms. */
export const CUSTOM_FIELD_TYPES = ['text', 'number', 'boolean', 'email', 'url'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const DEFAULT_LEAD_ATTRIBUTION = { model: 'LAST_TOUCH' as AttributionModel, lookbackDays: 30 };

export const LEAD_LIMITS = {
  name: 200,
  email: 254,
  phone: 40,
  company: 200,
  jobTitle: 200,
  message: 5000,
  url: 2048,
  utm: 256,
  clickId: 512,
  customFieldKey: 64,
  customFieldValue: 1000,
  customFields: 30,
  notes: 5000,
} as const;
