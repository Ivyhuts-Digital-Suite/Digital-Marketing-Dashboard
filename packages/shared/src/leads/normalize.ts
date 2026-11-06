import type { MarketingChannel } from './constants';

/**
 * Deterministic normalization used for storage, matching and de-duplication. These rules
 * are deliberately conservative: two leads are only treated as the same person when their
 * normalized identifiers are identical, never because they look similar.
 */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Trims and lower-cases an email address. Provider-specific aliasing (Gmail dots, `+tags`)
 * is NOT removed: those can be different mailboxes elsewhere, and a wrong merge is worse
 * than a missed one. Returns null for empty or malformed values.
 */
export function normalizeEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  if (!value || value.length > 254 || !EMAIL.test(value)) return null;
  return value;
}

export interface NormalizedPhone {
  /** Matching key: `+<digits>` (international) or `n:<digits>` (no country code given). */
  key: string;
  /** E.164-style display value when the country code is known. */
  e164: string | null;
}

/**
 * Normalizes a phone number without guessing a country:
 * - `+44 20 7946 0958`, `0044 20 7946 0958` → `+442079460958` (international, E.164 shape).
 * - `(020) 7946-0958` → `n:02079460958` (national; matches only the identical national form).
 * Extensions (`x123`, `ext. 123`) are dropped. Fewer than 6 or more than 15 digits → null.
 */
export function normalizePhone(raw: string | null | undefined): NormalizedPhone | null {
  if (!raw) return null;
  let value = raw.trim().replace(/\s*(?:ext\.?|x|#)\s*\d+$/i, '');
  if (!value) return null;
  let international = false;
  if (value.startsWith('+')) {
    international = true;
    value = value.slice(1);
  } else if (value.startsWith('00')) {
    international = true;
    value = value.slice(2);
  }
  if (/[^\d\s().\-/]/.test(value)) return null;
  const digits = value.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 15) return null;
  if (international) {
    if (digits.startsWith('0')) return null;
    return { key: `+${digits}`, e164: `+${digits}` };
  }
  return { key: `n:${digits}`, e164: null };
}

/** Collapses whitespace and trims; empty → null. */
export function cleanText(raw: unknown, max = 1000): string | null {
  if (raw === null || raw === undefined) return null;
  const value = String(raw).replace(/\s+/g, ' ').trim();
  return value ? value.slice(0, max) : null;
}

/** Splits a full name into first / last (best effort, only when parts are missing). */
export function splitName(fullName: string | null): { firstName: string | null; lastName: string | null } {
  if (!fullName) return { firstName: null, lastName: null };
  const parts = fullName.split(' ').filter(Boolean);
  if (parts.length === 1) return { firstName: parts[0]!, lastName: null };
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts.at(-1)! };
}

// ── UTM parameters and click identifiers ─────────────────────────────────────

export interface UtmParams {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  term: string | null;
  content: string | null;
  /** utm_id (Google Analytics campaign ID). */
  id: string | null;
}

export interface ClickIds {
  gclid: string | null;
  gbraid: string | null;
  wbraid: string | null;
  fbclid: string | null;
  /** Meta browser cookies (`_fbc`, `_fbp`) when the site forwards them. */
  fbc: string | null;
  fbp: string | null;
  msclkid: string | null;
}

export const EMPTY_UTM: UtmParams = { source: null, medium: null, campaign: null, term: null, content: null, id: null };
export const EMPTY_CLICK_IDS: ClickIds = { gclid: null, gbraid: null, wbraid: null, fbclid: null, fbc: null, fbp: null, msclkid: null };

function safeUrl(raw: string | null | undefined): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

const param = (url: URL | null, key: string, max = 256) => cleanText(url?.searchParams.get(key) ?? null, max);
const token = (raw: string | null | undefined, max = 512) => {
  const value = cleanText(raw, max);
  // Click identifiers are opaque tokens: no whitespace or markup.
  return value && /^[\w.\-~:]+$/.test(value) ? value : null;
};

/** UTM parameters: explicit values win over those parsed from the landing page URL. */
export function parseUtm(landingPageUrl: string | null | undefined, explicit: Partial<UtmParams> = {}): UtmParams {
  const url = safeUrl(landingPageUrl);
  const pick = (key: keyof UtmParams) => cleanText(explicit[key], 256) ?? param(url, `utm_${key}`);
  return { source: pick('source'), medium: pick('medium'), campaign: pick('campaign'), term: pick('term'), content: pick('content'), id: pick('id') };
}

/** Advertising click identifiers: explicit values win over the landing page URL. */
export function extractClickIds(landingPageUrl: string | null | undefined, explicit: Partial<ClickIds> = {}): ClickIds {
  const url = safeUrl(landingPageUrl);
  const pick = (key: keyof ClickIds) => token(explicit[key]) ?? token(url?.searchParams.get(key) ?? null);
  return { gclid: pick('gclid'), gbraid: pick('gbraid'), wbraid: pick('wbraid'), fbclid: pick('fbclid'), fbc: token(explicit.fbc), fbp: token(explicit.fbp), msclkid: pick('msclkid') };
}

/** Removes query and fragment (they can carry personal data) but keeps origin + path. */
export function stripUrlQuery(raw: string | null | undefined): string | null {
  const url = safeUrl(raw);
  if (!url) return null;
  return `${url.origin}${url.pathname}`;
}

export function hostnameOf(raw: string | null | undefined): string | null {
  return safeUrl(raw)?.hostname.replace(/^www\./, '').toLowerCase() ?? null;
}

// ── Channel classification ───────────────────────────────────────────────────

const PAID_MEDIUMS = /^(cpc|ppc|paid|paid[-_ ]?search|paidsearch|paid[-_ ]?social|paidsocial|cpm|cpv|display|banner|retargeting|remarketing|sem|ads?)$/i;
const SEARCH_ENGINES = /(^|\.)(google|bing|yahoo|duckduckgo|baidu|yandex|ecosia|search\.brave)\./i;
const SOCIAL_SITES = /(^|\.)(facebook|fb|instagram|linkedin|lnkd|t|twitter|x|tiktok|pinterest|youtube|reddit|threads)\.(com|in|me|co|net|it)$/i;
const GOOGLE_SOURCES = /^(google|adwords|google[-_ ]?ads|youtube)$/i;
const META_SOURCES = /^(facebook|fb|instagram|ig|meta|messenger|audience[-_ ]?network)$/i;

export interface TouchClassification {
  channel: MarketingChannel;
  /** The ad platform the touch is attributable to, when known. */
  provider: 'GOOGLE_ADS' | 'META_ADS' | null;
  /** Why this classification was chosen (shown as attribution evidence). */
  reason: string;
}

/**
 * Classifies a website touch from click identifiers, UTM parameters and the referrer.
 * Order: Google click IDs → paid UTMs → fbclid → email → referrer → direct.
 *
 * Note: Meta appends `fbclid` to outbound links from organic posts too, so `fbclid` alone
 * identifies Meta as the origin but not a paid ad.
 */
export function classifyTouch(input: { utm: UtmParams; clickIds: ClickIds; referrer: string | null; landingPageUrl: string | null }): TouchClassification {
  const { utm, clickIds } = input;
  if (clickIds.gclid || clickIds.gbraid || clickIds.wbraid) {
    const id = clickIds.gclid ? 'gclid' : clickIds.gbraid ? 'gbraid' : 'wbraid';
    return { channel: 'PAID_SEARCH', provider: 'GOOGLE_ADS', reason: `Google Ads click identifier (${id}) present` };
  }
  const source = utm.source ?? '';
  const medium = utm.medium ?? '';
  if (medium && PAID_MEDIUMS.test(medium)) {
    if (GOOGLE_SOURCES.test(source)) return { channel: 'PAID_SEARCH', provider: 'GOOGLE_ADS', reason: `utm_source=${source}, utm_medium=${medium}` };
    if (META_SOURCES.test(source)) return { channel: 'PAID_SOCIAL', provider: 'META_ADS', reason: `utm_source=${source}, utm_medium=${medium}` };
    return { channel: 'PAID_OTHER', provider: null, reason: `utm_medium=${medium}${source ? `, utm_source=${source}` : ''}` };
  }
  if (clickIds.fbclid || clickIds.fbc) {
    return { channel: META_SOURCES.test(source) && medium ? 'PAID_SOCIAL' : 'ORGANIC_SOCIAL', provider: 'META_ADS', reason: 'Meta click identifier (fbclid) present; it is also added to organic links' };
  }
  if (clickIds.msclkid) return { channel: 'PAID_SEARCH', provider: null, reason: 'Microsoft Advertising click identifier (msclkid) present' };
  if (/^e-?mail$|^newsletter$/i.test(medium)) return { channel: 'EMAIL', provider: null, reason: `utm_medium=${medium}` };
  if (source && !input.referrer) return { channel: 'REFERRAL', provider: null, reason: `utm_source=${source} without a paid medium` };

  const referrerHost = hostnameOf(input.referrer);
  const landingHost = hostnameOf(input.landingPageUrl);
  if (referrerHost && referrerHost !== landingHost) {
    if (SEARCH_ENGINES.test(`${referrerHost}.`) || SEARCH_ENGINES.test(referrerHost)) return { channel: 'ORGANIC_SEARCH', provider: null, reason: `Referrer ${referrerHost}` };
    if (SOCIAL_SITES.test(referrerHost)) return { channel: 'ORGANIC_SOCIAL', provider: null, reason: `Referrer ${referrerHost}` };
    return { channel: 'REFERRAL', provider: null, reason: `Referrer ${referrerHost}` };
  }
  return { channel: 'DIRECT', provider: null, reason: 'No click identifier, campaign parameters or external referrer' };
}
