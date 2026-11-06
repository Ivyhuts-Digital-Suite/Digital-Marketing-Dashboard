import { createHash, timingSafeEqual } from 'node:crypto';
import type { Types } from 'mongoose';
import { z } from 'zod';
import type { SecretValue } from '../../../lib/vault/secret';
import type { GoogleAdsClient } from '../../integrations/providers/google/google-ads.client';
import { emptyLeadInput, type LeadInput } from '../ingestion/types';

/**
 * Google Ads lead form assets deliver individual leads in two supported ways:
 *
 * 1. Webhook (Google Ads UI → lead form → "Webhook integration"): Google POSTs JSON with
 *    `lead_id`, `user_column_data`, `form_id`, `campaign_id`, `adgroup_id`, `creative_id`,
 *    `gcl_id`, `is_test` and the advertiser-chosen `google_key`, which we verify.
 *    https://developers.google.com/google-ads/webhook/docs/implementation
 * 2. Google Ads API resource `lead_form_submission_data` (read-only), polled with the
 *    account's existing OAuth connection as a safety net for missed webhook deliveries.
 *    https://developers.google.com/google-ads/api/reference/rpc/latest/LeadFormSubmissionData
 *
 * Ordinary conversion reporting never exposes individuals; those numbers stay in M3.
 */

/** Webhook payload. Unknown fields are ignored (Google may add optional fields). */
export const googleWebhookSchema = z
  .object({
    lead_id: z.string().min(1).max(200),
    api_version: z.string().max(20).optional(),
    form_id: z.union([z.string(), z.number()]).transform(String).optional(),
    campaign_id: z.union([z.string(), z.number()]).transform(String).optional(),
    adgroup_id: z.union([z.string(), z.number()]).transform(String).optional(),
    creative_id: z.union([z.string(), z.number()]).transform(String).optional(),
    gcl_id: z.string().max(512).optional(),
    google_key: z.string().max(500).optional(),
    is_test: z.boolean().optional(),
    lead_submit_time: z.string().max(64).optional(),
    user_column_data: z
      .array(z.object({ column_id: z.string().max(100).optional(), column_name: z.string().max(200).optional(), string_value: z.string().max(5000).optional() }).loose())
      .max(100)
      .default([]),
  })
  .loose();

export type GoogleWebhookPayload = z.output<typeof googleWebhookSchema>;

export function hashWebhookKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

/** Constant-time comparison of the delivered `google_key` with the stored hash. */
export function verifyWebhookKey(delivered: string | undefined, storedHash: string): boolean {
  if (!delivered) return false;
  const a = Buffer.from(hashWebhookKey(delivered), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Lead form question types → contact fields. Everything else becomes a custom field. */
const CONTACT_FIELDS: Record<string, keyof LeadInput['contact']> = {
  FULL_NAME: 'fullName',
  FIRST_NAME: 'firstName',
  LAST_NAME: 'lastName',
  EMAIL: 'email',
  WORK_EMAIL: 'email',
  PHONE_NUMBER: 'phone',
  WORK_PHONE: 'phone',
  COMPANY_NAME: 'company',
  JOB_TITLE: 'jobTitle',
  CITY: 'city',
  COUNTRY: 'country',
  POSTAL_CODE: 'postalCode',
};

const customKey = (raw: string) =>
  raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, 'q_$1')
    .slice(0, 64) || 'field';

function applyFields(input: LeadInput, fields: Array<{ id: string | null; label: string | null; value: string | null }>) {
  for (const field of fields) {
    if (!field.value) continue;
    const contactKey = field.id ? CONTACT_FIELDS[field.id] : undefined;
    if (contactKey && !input.contact[contactKey]) input.contact[contactKey] = field.value;
    else if (Object.keys(input.customFields).length < 30) input.customFields[customKey(field.id ?? field.label ?? 'field')] = field.value.slice(0, 1000);
  }
}

/** Parses Google's `yyyy-mm-dd hh:mm:ss±hh:mm` timestamps; falls back when absent/invalid. */
export function parseGoogleTime(value: string | undefined | null, fallback: Date): Date {
  if (!value) return fallback;
  const parsed = new Date(value.trim().replace(' ', 'T'));
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

export function googleWebhookToInput(payload: GoogleWebhookPayload, sourceId: Types.ObjectId, receivedAt: Date): LeadInput {
  const input = emptyLeadInput('GOOGLE_ADS_LEAD_FORM', parseGoogleTime(payload.lead_submit_time, receivedAt));
  Object.assign(input, {
    provider: 'GOOGLE_ADS',
    sourceId,
    providerLeadId: payload.lead_id,
    formId: payload.form_id ?? null,
    isTest: Boolean(payload.is_test),
    campaignExternalId: payload.campaign_id ?? null,
    adGroupExternalId: payload.adgroup_id ?? null,
    adExternalId: payload.creative_id ?? null,
    clickIds: { gclid: payload.gcl_id ?? null },
    consent: { marketing: 'UNKNOWN', text: null, version: null, method: 'provider_form' },
  } satisfies Partial<LeadInput>);
  applyFields(
    input,
    payload.user_column_data.map((c) => ({ id: c.column_id ?? null, label: c.column_name ?? null, value: c.string_value?.trim() || null })),
  );
  return input;
}

// ── API polling (lead_form_submission_data) ─────────────────────────────────

export interface GoogleSubmissionRow {
  leadFormSubmissionData?: {
    id?: string;
    asset?: string;
    campaign?: string;
    adGroup?: string;
    adGroupAd?: string;
    gclid?: string;
    submissionDateTime?: string;
    leadFormSubmissionFields?: Array<{ fieldType?: string; fieldValue?: string }>;
    customLeadFormSubmissionFields?: Array<{ questionText?: string; fieldValue?: string }>;
  };
}

const lastSegment = (resource: string | undefined) => resource?.split('/').pop() ?? null;

export function googleSubmissionToInput(row: GoogleSubmissionRow, context: { sourceId: Types.ObjectId; customerId: string; receivedAt: Date }): LeadInput | null {
  const data = row.leadFormSubmissionData;
  if (!data?.id) return null;
  const input = emptyLeadInput('GOOGLE_ADS_LEAD_FORM', parseGoogleTime(data.submissionDateTime, context.receivedAt));
  // adGroupAd resource: customers/{customer}/adGroupAds/{adGroupId}~{adId}
  const adGroupAd = lastSegment(data.adGroupAd)?.split('~') ?? [];
  Object.assign(input, {
    provider: 'GOOGLE_ADS',
    sourceId: context.sourceId,
    providerAccountId: context.customerId,
    providerLeadId: data.id,
    formId: lastSegment(data.asset),
    campaignExternalId: lastSegment(data.campaign),
    adGroupExternalId: lastSegment(data.adGroup) ?? adGroupAd[0] ?? null,
    adExternalId: adGroupAd[1] ?? null,
    clickIds: { gclid: data.gclid ?? null },
    consent: { marketing: 'UNKNOWN', text: null, version: null, method: 'provider_form' },
  } satisfies Partial<LeadInput>);
  applyFields(input, [
    ...(data.leadFormSubmissionFields ?? []).map((f) => ({ id: f.fieldType ?? null, label: null, value: f.fieldValue?.trim() || null })),
    ...(data.customLeadFormSubmissionFields ?? []).map((f) => ({ id: null, label: f.questionText ?? null, value: f.fieldValue?.trim() || null })),
  ]);
  return input;
}

const SUBMISSION_FIELDS = [
  'lead_form_submission_data.id',
  'lead_form_submission_data.asset',
  'lead_form_submission_data.campaign',
  'lead_form_submission_data.ad_group',
  'lead_form_submission_data.ad_group_ad',
  'lead_form_submission_data.gclid',
  'lead_form_submission_data.submission_date_time',
  'lead_form_submission_data.lead_form_submission_fields',
  'lead_form_submission_data.custom_lead_form_submission_fields',
].join(', ');

/** Formats a date as Google's `yyyy-MM-dd HH:mm:ss` (UTC) for GAQL filters. */
const gaqlTime = (date: Date) => date.toISOString().slice(0, 19).replace('T', ' ');

/**
 * Reads submissions newer than `since`. If the server rejects the date filter (the resource's
 * filterable fields can differ between API versions), it retries without it; duplicates are
 * harmless because ingestion is idempotent on the submission ID.
 */
export async function fetchGoogleSubmissions(ads: GoogleAdsClient, account: { externalId: string; loginCustomerId: string | null }, accessToken: SecretValue, since: Date): Promise<GoogleSubmissionRow[]> {
  const options = { accessToken, loginCustomerId: account.loginCustomerId };
  const filtered = `SELECT ${SUBMISSION_FIELDS} FROM lead_form_submission_data WHERE lead_form_submission_data.submission_date_time >= '${gaqlTime(since)}'`;
  try {
    return await ads.search<GoogleSubmissionRow>(account.externalId, filtered, options);
  } catch (error) {
    if ((error as { kind?: string }).kind !== 'INVALID') throw error;
    return ads.search<GoogleSubmissionRow>(account.externalId, `SELECT ${SUBMISSION_FIELDS} FROM lead_form_submission_data`, options);
  }
}
