import {
  LEAD_LIMITS as L,
  classifyTouch,
  cleanText,
  extractClickIds,
  normalizeEmail,
  normalizePhone,
  parseUtm,
  splitName,
  stripUrlQuery,
  type MarketingChannel,
  type Touchpoint,
} from '@mp/shared';
import type { LeadContact } from '../models/lead.model';
import type { LeadInput } from './types';

/** Lead-ready values derived from an input: cleaned contact, matching keys, the touchpoint. */
export interface NormalizedLead {
  contact: LeadContact;
  message: string | null;
  landingPageUrl: string | null;
  referrer: string | null;
  utm: Touchpoint['utm'];
  clickIds: Touchpoint['clickIds'];
  touchpoint: Touchpoint;
  /** Idempotency key for provider / imported leads. */
  providerLeadKey: string | null;
}

/**
 * Cleans and normalizes an adapter's output. Personal data is trimmed and bounded; matching
 * keys are derived deterministically (see @mp/shared normalizeEmail / normalizePhone).
 * Landing page and referrer URLs are stored WITHOUT their query string, because queries
 * often carry personal data; UTMs and click IDs are extracted from them first.
 */
export function normalizeLeadInput(input: LeadInput): NormalizedLead {
  const c = input.contact;
  let fullName = cleanText(c.fullName, L.name);
  let firstName = cleanText(c.firstName, L.name);
  let lastName = cleanText(c.lastName, L.name);
  if (!fullName && (firstName || lastName)) fullName = [firstName, lastName].filter(Boolean).join(' ');
  if (fullName && !firstName && !lastName) ({ firstName, lastName } = splitName(fullName));

  const email = cleanText(c.email, L.email);
  const phone = cleanText(c.phone, L.phone);
  const normalizedPhone = normalizePhone(phone);
  const contact: LeadContact = {
    fullName,
    firstName,
    lastName,
    email,
    emailNormalized: normalizeEmail(email),
    phone,
    phoneKey: normalizedPhone?.key ?? null,
    phoneE164: normalizedPhone?.e164 ?? null,
    company: cleanText(c.company, L.company),
    jobTitle: cleanText(c.jobTitle, L.jobTitle),
    city: cleanText(c.city, 120),
    country: cleanText(c.country, 120),
    postalCode: cleanText(c.postalCode, 32),
  };

  const utm = parseUtm(input.landingPageUrl, input.utm);
  const clickIds = extractClickIds(input.landingPageUrl, input.clickIds);
  const landingPageUrl = stripUrlQuery(input.landingPageUrl);
  const referrer = stripUrlQuery(input.referrer);

  let channel: MarketingChannel;
  let provider = input.provider;
  let reason: string;
  let kind: Touchpoint['kind'];
  if (input.sourceType === 'GOOGLE_ADS_LEAD_FORM') {
    kind = 'PROVIDER_FORM';
    channel = 'PAID_OTHER';
    reason = input.campaignExternalId ? 'Google Ads lead form submission with provider campaign ID' : 'Google Ads lead form submission';
  } else if (input.sourceType === 'META_LEAD_AD') {
    kind = 'PROVIDER_FORM';
    channel = input.isOrganic ? 'ORGANIC_SOCIAL' : 'PAID_SOCIAL';
    reason = input.isOrganic ? 'Organic Meta lead form (not from an ad)' : input.adExternalId ? 'Meta lead ad submission with provider ad ID' : 'Meta lead form submission';
  } else if (input.sourceType === 'MANUAL' && !input.landingPageUrl && !input.referrer && !Object.values(utm).some(Boolean) && !Object.values(clickIds).some(Boolean)) {
    kind = 'MANUAL';
    channel = 'UNKNOWN';
    reason = 'Entered manually without source evidence';
  } else {
    kind = input.sourceType === 'API_IMPORT' ? 'IMPORT' : 'WEBSITE_VISIT';
    const classified = classifyTouch({ utm, clickIds, referrer: input.referrer, landingPageUrl: input.landingPageUrl });
    channel = classified.channel;
    provider = provider ?? classified.provider;
    reason = classified.reason;
  }

  const touchpoint: Touchpoint = {
    occurredAt: input.submittedAt.toISOString(),
    kind,
    sourceType: input.sourceType,
    channel,
    provider,
    providerAccountId: input.providerAccountId,
    campaignExternalId: input.campaignExternalId,
    adGroupExternalId: input.adGroupExternalId,
    adExternalId: input.adExternalId,
    utm,
    clickIds,
    landingPageUrl,
    referrer,
    reason,
  };

  const keyPrefix = input.sourceType === 'API_IMPORT' ? `API_IMPORT:${(input.origin ?? 'import').toLowerCase()}` : (input.provider ?? input.sourceType);
  return {
    contact,
    // Messages keep their line breaks; only surrounding whitespace is trimmed.
    message: input.message?.trim() ? input.message.trim().slice(0, L.message) : null,
    landingPageUrl,
    referrer,
    utm,
    clickIds,
    touchpoint,
    providerLeadKey: input.providerLeadId ? `${keyPrefix}:${input.providerLeadId}` : null,
  };
}

/** True when the input carries any way to contact or identify the person. */
export function hasIdentity(n: NormalizedLead): boolean {
  const c = n.contact;
  return Boolean(c.emailNormalized || c.phoneKey || c.fullName || c.company);
}
