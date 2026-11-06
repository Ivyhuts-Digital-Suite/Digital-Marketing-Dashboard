import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { SecretValue } from '../../../lib/vault/secret';
import type { MetaGraphClient } from '../../integrations/providers/meta/meta.client';
import { ProviderError } from '../../integrations/providers/provider-error';
import { emptyLeadInput, type LeadInput } from '../ingestion/types';

/**
 * Meta Lead Ads (Facebook and Instagram lead forms).
 *
 * - Webhooks: the app subscribes each Page (`POST /{page-id}/subscribed_apps`,
 *   `subscribed_fields=leadgen`). Meta sends `leadgen` changes containing only identifiers
 *   (`leadgen_id`, `page_id`, `form_id`, `ad_id`, `adgroup_id`, `created_time`); the lead itself
 *   is retrieved with `GET /{leadgen_id}` using a Page access token.
 * - Every POST is signed: `X-Hub-Signature-256: sha256=HMAC_SHA256(app_secret, raw body)`.
 * - Subscription verification: GET with `hub.mode=subscribe`, `hub.verify_token`, `hub.challenge`.
 * - Polling safety net: `GET /{form-id}/leads` filtered by `time_created`.
 *
 * Required permissions: leads_retrieval, pages_show_list, pages_read_engagement,
 * pages_manage_metadata (and pages_manage_ads where Meta requires it for the Page), granted by
 * a person who can perform the ADVERTISE task on the Page. See docs/META_LEAD_ADS_INGESTION.md.
 */
export const META_LEAD_SCOPES = ['leads_retrieval', 'pages_show_list', 'pages_read_engagement', 'pages_manage_metadata', 'pages_manage_ads'] as const;

export function verifyMetaSignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string): boolean {
  if (!rawBody || !header?.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const received = Buffer.from(header.slice(7), 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export const metaWebhookSchema = z
  .object({
    object: z.string(),
    entry: z
      .array(
        z
          .object({
            id: z.string().optional(),
            time: z.number().optional(),
            changes: z
              .array(
                z
                  .object({
                    field: z.string(),
                    value: z
                      .object({
                        leadgen_id: z.union([z.string(), z.number()]).transform(String).optional(),
                        page_id: z.union([z.string(), z.number()]).transform(String).optional(),
                        form_id: z.union([z.string(), z.number()]).transform(String).optional(),
                        ad_id: z.union([z.string(), z.number()]).transform(String).optional(),
                        adgroup_id: z.union([z.string(), z.number()]).transform(String).optional(),
                        created_time: z.number().optional(),
                      })
                      .loose(),
                  })
                  .loose(),
              )
              .default([]),
          })
          .loose(),
      )
      .max(1000),
  })
  .loose();

export interface MetaLeadgenChange {
  leadgenId: string;
  pageId: string;
  formId: string | null;
  adId: string | null;
  adSetId: string | null;
  createdTime: number | null;
}

/** Extracts leadgen changes from a webhook body (other fields are ignored). */
export function leadgenChanges(body: z.output<typeof metaWebhookSchema>): MetaLeadgenChange[] {
  if (body.object !== 'page') return [];
  const out: MetaLeadgenChange[] = [];
  for (const entry of body.entry) {
    for (const change of entry.changes) {
      const v = change.value;
      if (change.field !== 'leadgen' || !v.leadgen_id) continue;
      const pageId = v.page_id ?? entry.id;
      if (!pageId) continue;
      out.push({ leadgenId: v.leadgen_id, pageId, formId: v.form_id ?? null, adId: v.ad_id ?? null, adSetId: v.adgroup_id ?? null, createdTime: v.created_time ?? null });
    }
  }
  return out;
}

/** Lead object fields requested from the Graph API. */
export const META_LEAD_FIELDS = 'id,created_time,field_data,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,is_organic,platform,custom_disclaimer_responses';

export interface MetaLead {
  id: string;
  created_time?: string;
  field_data?: Array<{ name?: string; values?: string[] }>;
  ad_id?: string;
  adset_id?: string;
  campaign_id?: string;
  form_id?: string;
  is_organic?: boolean;
  platform?: string;
  custom_disclaimer_responses?: Array<{ checkbox_key?: string; is_checked?: string | boolean }>;
}

const CONTACT_FIELDS: Record<string, keyof LeadInput['contact']> = {
  full_name: 'fullName',
  first_name: 'firstName',
  last_name: 'lastName',
  email: 'email',
  work_email: 'email',
  phone_number: 'phone',
  work_phone_number: 'phone',
  company_name: 'company',
  job_title: 'jobTitle',
  city: 'city',
  country: 'country',
  zip_code: 'postalCode',
  post_code: 'postalCode',
};

const PLATFORMS: Record<string, string> = { fb: 'facebook', ig: 'instagram', facebook: 'facebook', instagram: 'instagram' };

export function metaLeadToInput(lead: MetaLead, context: { sourceId: Types.ObjectId; pageId: string; receivedAt: Date }): LeadInput {
  const created = lead.created_time ? new Date(lead.created_time) : context.receivedAt;
  const input = emptyLeadInput('META_LEAD_AD', Number.isNaN(created.getTime()) ? context.receivedAt : created);
  Object.assign(input, {
    provider: 'META_ADS',
    sourceId: context.sourceId,
    providerLeadId: lead.id,
    formId: lead.form_id ?? null,
    pageId: context.pageId,
    platform: lead.platform ? (PLATFORMS[lead.platform.toLowerCase()] ?? lead.platform.toLowerCase()) : null,
    isOrganic: lead.is_organic ?? null,
    campaignExternalId: lead.campaign_id ?? null,
    adGroupExternalId: lead.adset_id ?? null,
    adExternalId: lead.ad_id ?? null,
    consent: { marketing: 'UNKNOWN', text: null, version: null, method: 'provider_form' },
  } satisfies Partial<LeadInput>);
  for (const field of lead.field_data ?? []) {
    const name = (field.name ?? '').toLowerCase();
    const value = field.values?.filter(Boolean).join(', ').trim();
    if (!name || !value) continue;
    const key = CONTACT_FIELDS[name];
    if (key && !input.contact[key]) input.contact[key] = value;
    else if (Object.keys(input.customFields).length < 30) input.customFields[name.replace(/[^a-z0-9_]/g, '_').replace(/^(\d)/, 'q_$1').slice(0, 64)] = value.slice(0, 1000);
  }
  // Custom disclaimer checkboxes are recorded verbatim; their meaning is form-specific, so
  // they are not interpreted as marketing consent.
  for (const response of lead.custom_disclaimer_responses ?? []) {
    if (!response.checkbox_key || Object.keys(input.customFields).length >= 30) continue;
    input.customFields[`disclaimer_${response.checkbox_key.replace(/[^a-z0-9_]/gi, '_').toLowerCase()}`.slice(0, 64)] = response.is_checked === true || response.is_checked === '1' || response.is_checked === 'true';
  }
  return input;
}

/** A Page access token for a Page the connected user manages (never stored). */
export async function pageAccessToken(graph: MetaGraphClient, userToken: SecretValue, pageId: string): Promise<SecretValue> {
  const page = await graph.get<{ access_token?: string }>(`/${encodeURIComponent(pageId)}`, userToken, { fields: 'access_token' });
  if (!page.access_token) {
    throw new ProviderError({ provider: 'META_ADS', kind: 'PERMISSION', providerCode: 'no_page_token', message: 'No Page access token: the connected user does not manage this Page or lacks the Lead Ads permissions.' });
  }
  return new SecretValue(page.access_token);
}

export async function fetchMetaLead(graph: MetaGraphClient, pageToken: SecretValue, leadgenId: string): Promise<MetaLead> {
  return graph.get<MetaLead>(`/${encodeURIComponent(leadgenId)}`, pageToken, { fields: META_LEAD_FIELDS });
}

export interface MetaPageSummary {
  id: string;
  name: string;
  /** Whether the user's Page tasks allow lead retrieval (ADVERTISE or MANAGE). */
  canRetrieveLeads: boolean;
}

export async function listMetaPages(graph: MetaGraphClient, userToken: SecretValue): Promise<MetaPageSummary[]> {
  const pages = await graph.paginate<{ id: string; name?: string; tasks?: string[] }>('/me/accounts', userToken, { fields: 'id,name,tasks', limit: '100' });
  return pages.map((p) => ({ id: p.id, name: p.name ?? p.id, canRetrieveLeads: !p.tasks || p.tasks.includes('ADVERTISE') || p.tasks.includes('MANAGE') }));
}

/** Subscribes the app to the Page's `leadgen` webhook field. */
export async function subscribePage(graph: MetaGraphClient, pageToken: SecretValue, pageId: string): Promise<void> {
  await graph.post(`/${encodeURIComponent(pageId)}/subscribed_apps`, pageToken, { subscribed_fields: 'leadgen' });
}

/** Leads created after `since` for every form of a Page (polling safety net). */
export async function pollMetaPageLeads(graph: MetaGraphClient, pageToken: SecretValue, pageId: string, since: Date): Promise<MetaLead[]> {
  const forms = await graph.paginate<{ id: string; status?: string }>(`/${encodeURIComponent(pageId)}/leadgen_forms`, pageToken, { fields: 'id,status', limit: '100' });
  const leads: MetaLead[] = [];
  for (const form of forms) {
    const filtering = JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: Math.floor(since.getTime() / 1000) }]);
    leads.push(...(await graph.paginate<MetaLead>(`/${encodeURIComponent(form.id)}/leads`, pageToken, { fields: META_LEAD_FIELDS, filtering, limit: '100' })));
  }
  return leads;
}
