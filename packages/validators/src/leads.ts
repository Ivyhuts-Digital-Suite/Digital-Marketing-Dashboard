import { z } from 'zod';
import {
  ATTRIBUTION_MODELS,
  ATTRIBUTION_STATUSES,
  CONSENT_STATES,
  CUSTOM_FIELD_TYPES,
  INGESTION_EVENT_STATUSES,
  INTEGRATION_PROVIDERS,
  LEAD_LIMITS as L,
  LEAD_SOURCE_STATUSES,
  LEAD_SOURCE_TYPES,
  LEAD_STATUSES,
  isValidDay,
} from '@mp/shared';
import { objectIdSchema } from './common';

const day = z.string().refine(isValidDay, 'Must be a date (YYYY-MM-DD)');
const csv = <T extends z.ZodType<unknown, string>>(item: T, max = 100) =>
  z
    .string()
    .transform((value) => value.split(',').map((v) => v.trim()).filter(Boolean))
    .pipe(z.array(item).max(max));

const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const optionalText = (max: number) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), text(max).optional());
const optionalEmail = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().toLowerCase().max(L.email).pipe(z.email('Must be a valid email address')).optional(),
);
const optionalPhone = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().max(L.phone).regex(/^[+\d\s().\-/#x]*(?:ext\.?\s*\d+)?$/i, 'Must be a phone number').optional(),
);
const optionalUrl = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().max(L.url).pipe(z.url({ protocol: /^https?$/, message: 'Must be an http(s) URL' })).optional(),
);
const clickId = optionalText(L.clickId);

/** Custom fields: flat key → scalar map; keys are snake_case identifiers. */
export const customFieldsSchema = z
  .record(
    z.string().regex(/^[a-z][a-z0-9_]{0,63}$/, 'Custom field keys must be lowercase identifiers'),
    z.union([z.string().max(L.customFieldValue), z.number().finite(), z.boolean(), z.null()]),
  )
  .refine((value) => Object.keys(value).length <= L.customFields, `At most ${L.customFields} custom fields`);

export const consentSchema = z
  .object({
    marketing: z.enum(CONSENT_STATES).default('UNKNOWN'),
    text: optionalText(2000),
    version: optionalText(100),
  })
  .strict();

export const communicationPreferencesSchema = z
  .object({ email: z.boolean().nullable().optional(), phone: z.boolean().nullable().optional(), sms: z.boolean().nullable().optional() })
  .strict();

export const utmSchema = z
  .object({ source: optionalText(L.utm), medium: optionalText(L.utm), campaign: optionalText(L.utm), term: optionalText(L.utm), content: optionalText(L.utm), id: optionalText(L.utm) })
  .strict();

export const clickIdsSchema = z
  .object({ gclid: clickId, gbraid: clickId, wbraid: clickId, fbclid: clickId, fbc: clickId, fbp: clickId, msclkid: clickId })
  .strict();

const contactShape = {
  fullName: optionalText(L.name),
  firstName: optionalText(L.name),
  lastName: optionalText(L.name),
  email: optionalEmail,
  phone: optionalPhone,
  company: optionalText(L.company),
  jobTitle: optionalText(L.jobTitle),
  city: optionalText(120),
  country: optionalText(120),
  postalCode: optionalText(32),
  message: optionalText(L.message),
};

const hasIdentity = (v: { fullName?: string | undefined; firstName?: string | undefined; lastName?: string | undefined; email?: string | undefined; phone?: string | undefined; company?: string | undefined }) =>
  Boolean(v.email || v.phone || v.fullName || v.firstName || v.lastName || v.company);

const manualAttributionSchema = z
  .object({
    campaignId: objectIdSchema,
    adGroupId: objectIdSchema.optional(),
    adId: objectIdSchema.optional(),
    note: optionalText(500),
  })
  .strict();

/** Manual lead entry by a member. */
export const createLeadSchema = z
  .object({
    ...contactShape,
    /** How the lead reached you (e.g. "Phone call", "Trade show"). */
    origin: optionalText(100),
    status: z.enum(LEAD_STATUSES).default('NEW'),
    ownerId: objectIdSchema.nullable().optional(),
    notes: optionalText(L.notes),
    attribution: manualAttributionSchema.optional(),
    consent: consentSchema.optional(),
    communicationPreferences: communicationPreferencesSchema.optional(),
    customFields: customFieldsSchema.optional(),
  })
  .strict()
  .refine(hasIdentity, { message: 'Provide at least a name, email, phone or company', path: ['email'] });

export const updateLeadSchema = z
  .object({
    ...contactShape,
    status: z.enum(LEAD_STATUSES).optional(),
    ownerId: objectIdSchema.nullable().optional(),
    notes: optionalText(L.notes),
    consent: consentSchema.optional(),
    communicationPreferences: communicationPreferencesSchema.optional(),
    customFields: customFieldsSchema.optional(),
    /** Optimistic concurrency: the version the client edited. */
    version: z.number().int().min(0).optional(),
  })
  .strict();

export const leadAttributionUpdateSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('assign'), campaignId: objectIdSchema, adGroupId: objectIdSchema.optional(), adId: objectIdSchema.optional(), note: optionalText(500) }).strict(),
  z.object({ action: z.literal('clear_manual') }).strict(),
  z.object({ action: z.literal('recalculate') }).strict(),
]);

export const LEAD_SORT_FIELDS = ['receivedAt', 'submittedAt', 'name', 'status', 'updatedAt'] as const;

const leadFilterShape = {
  search: z.string().trim().max(100).optional(),
  sourceTypes: csv(z.enum(LEAD_SOURCE_TYPES)).optional(),
  providers: csv(z.enum(INTEGRATION_PROVIDERS)).optional(),
  sourceIds: csv(objectIdSchema).optional(),
  campaignIds: csv(objectIdSchema).optional(),
  attributionStatuses: csv(z.enum(ATTRIBUTION_STATUSES)).optional(),
  statuses: csv(z.enum(LEAD_STATUSES)).optional(),
  /** Owner IDs, or `unassigned`. */
  owners: csv(z.union([objectIdSchema, z.literal('unassigned')])).optional(),
  duplicate: z.enum(['possible', 'merged']).optional(),
  from: day.optional(),
  to: day.optional(),
};

const rangeRule = (value: { from?: string | undefined; to?: string | undefined }, ctx: z.RefinementCtx) => {
  if (value.from && value.to && value.from > value.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to must not be before from' });
};

export const leadsQuerySchema = z
  .object({
    ...leadFilterShape,
    sort: z.enum(LEAD_SORT_FIELDS).default('receivedAt'),
    order: z.enum(['asc', 'desc']).default('desc'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict()
  .superRefine(rangeRule);

export const leadExportQuerySchema = z.object(leadFilterShape).strict().superRefine(rangeRule);

export const leadIdParamSchema = z.object({ leadId: objectIdSchema }).strict();

export const duplicateResolutionSchema = z.discriminatedUnion('action', [
  /** This (newer) lead is the same person as `targetLeadId`: merge it into the target. */
  z.object({ action: z.literal('merge'), targetLeadId: objectIdSchema }).strict(),
  z.object({ action: z.literal('not_duplicate') }).strict(),
]);

/** One record of an authenticated batch import (future CRM / internal integrations). */
export const leadImportRecordSchema = z
  .object({
    /** Stable ID in the sending system; repeated imports with the same ID are ignored. */
    externalId: z.string().trim().min(1).max(200),
    ...contactShape,
    submittedAt: z.iso.datetime({ offset: true }).optional(),
    landingPageUrl: optionalUrl,
    referrer: optionalUrl,
    utm: utmSchema.optional(),
    clickIds: clickIdsSchema.optional(),
    consent: consentSchema.optional(),
    customFields: customFieldsSchema.optional(),
  })
  .strict()
  .refine(hasIdentity, { message: 'Provide at least a name, email, phone or company', path: ['email'] });

export const leadImportSchema = z
  .object({
    /** Label of the sending system, e.g. "Legacy CRM". */
    system: text(100).min(1),
    leads: z.array(leadImportRecordSchema).min(1).max(100),
  })
  .strict();

// ── Public website submissions ───────────────────────────────────────────────

/**
 * Website form submission. Accepts flat UTM / click-ID fields (what a plain HTML form sends)
 * or nested objects. Unknown top-level keys are dropped; custom fields are validated against
 * the form's configuration on the server.
 */
export const websiteSubmissionSchema = z.object({
  name: optionalText(L.name),
  ...contactShape,
  landingPageUrl: optionalUrl,
  pageUrl: optionalUrl,
  referrer: optionalUrl,
  utm_source: optionalText(L.utm),
  utm_medium: optionalText(L.utm),
  utm_campaign: optionalText(L.utm),
  utm_term: optionalText(L.utm),
  utm_content: optionalText(L.utm),
  utm_id: optionalText(L.utm),
  utm: utmSchema.optional(),
  gclid: clickId,
  gbraid: clickId,
  wbraid: clickId,
  fbclid: clickId,
  fbc: clickId,
  fbp: clickId,
  msclkid: clickId,
  consent: z
    .union([z.boolean(), z.enum(['true', 'false', 'on', 'yes', 'no']), z.object({ marketing: z.boolean(), text: optionalText(2000), version: optionalText(100) }).strict()])
    .optional(),
  customFields: z.record(z.string().max(L.customFieldKey), z.union([z.string().max(L.customFieldValue), z.number(), z.boolean(), z.null()])).optional(),
  /** Client-generated ID so a retried submission is not stored twice. */
  submissionId: z.string().trim().regex(/^[\w-]{8,64}$/).optional(),
  /** Honeypot: real users never fill it. */
  _hp: z.string().max(500).optional(),
  /** Milliseconds between form render and submit (bots submit instantly). */
  _elapsedMs: z.coerce.number().int().min(0).max(86_400_000).optional(),
});

export const formKeyParamSchema = z.object({ formKey: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/) }).strict();

// ── Lead sources ─────────────────────────────────────────────────────────────

const originSchema = z
  .string()
  .trim()
  .max(200)
  .pipe(z.url({ protocol: /^https?$/ }))
  .transform((value) => new URL(value).origin);

export const customFieldDefinitionSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/, 'Keys must be lowercase identifiers'),
    label: text(100).min(1),
    type: z.enum(CUSTOM_FIELD_TYPES),
    required: z.boolean().default(false),
    maxLength: z.number().int().min(1).max(L.customFieldValue).optional(),
  })
  .strict();

const websiteConfig = {
  allowedOrigins: z.array(originSchema).max(20).default([]),
  customFields: z.array(customFieldDefinitionSchema).max(L.customFields).default([]),
  requireConsent: z.boolean().default(false),
  consentText: optionalText(2000),
};

export const createLeadSourceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('WEBSITE_FORM'), name: text(100).min(1), ...websiteConfig }).strict(),
  z
    .object({
      type: z.literal('GOOGLE_ADS_LEAD_FORM'),
      name: text(100).min(1),
      /** Selected Google Ads accounts to poll through the API (optional; webhooks work without). */
      adAccountIds: z.array(objectIdSchema).max(50).default([]),
    })
    .strict(),
  z.object({ type: z.literal('META_LEAD_AD'), name: text(100).min(1), integrationId: objectIdSchema, pageIds: z.array(z.string().regex(/^\d{1,32}$/)).max(50).default([]) }).strict(),
]);

export const updateLeadSourceSchema = z
  .object({
    name: text(100).min(1).optional(),
    status: z.enum(LEAD_SOURCE_STATUSES).optional(),
    allowedOrigins: websiteConfig.allowedOrigins.optional(),
    customFields: websiteConfig.customFields.optional(),
    requireConsent: z.boolean().optional(),
    consentText: optionalText(2000),
    adAccountIds: z.array(objectIdSchema).max(50).optional(),
    pageIds: z.array(z.string().regex(/^\d{1,32}$/)).max(50).optional(),
  })
  .strict();

export const leadSourceIdParamSchema = z.object({ sourceId: objectIdSchema }).strict();

export const ingestionEventsQuerySchema = z
  .object({
    statuses: csv(z.enum(INGESTION_EVENT_STATUSES)).optional(),
    sourceId: objectIdSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const ingestionEventIdParamSchema = z.object({ eventId: objectIdSchema }).strict();

export const leadAttributionSettingsSchema = z
  .object({ model: z.enum(ATTRIBUTION_MODELS), lookbackDays: z.number().int().min(1).max(90) })
  .strict();

export const reconciliationQuerySchema = z
  .object({
    from: day,
    to: day,
    providers: csv(z.enum(INTEGRATION_PROVIDERS)).optional(),
  })
  .strict()
  .superRefine(rangeRule);

export type CreateLeadInput = z.output<typeof createLeadSchema>;
export type UpdateLeadInput = z.output<typeof updateLeadSchema>;
export type LeadsQuery = z.output<typeof leadsQuerySchema>;
export type LeadExportQuery = z.output<typeof leadExportQuerySchema>;
export type WebsiteSubmission = z.output<typeof websiteSubmissionSchema>;
export type CreateLeadSourceInput = z.output<typeof createLeadSourceSchema>;
export type UpdateLeadSourceInput = z.output<typeof updateLeadSourceSchema>;
export type LeadImportInput = z.output<typeof leadImportSchema>;
export type CustomFieldDefinition = z.output<typeof customFieldDefinitionSchema>;
