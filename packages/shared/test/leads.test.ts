import { describe, expect, it } from 'vitest';
import {
  EMPTY_CLICK_IDS,
  EMPTY_UTM,
  classifyTouch,
  extractClickIds,
  normalizeEmail,
  normalizePhone,
  parseUtm,
  selectTouch,
  splitName,
  stripUrlQuery,
  type Touchpoint,
} from '../src';

describe('normalizeEmail', () => {
  it('trims and lower-cases, keeps aliases, rejects malformed', () => {
    expect(normalizeEmail('  Jane.Doe+ads@Example.COM ')).toBe('jane.doe+ads@example.com');
    expect(normalizeEmail('not-an-email')).toBeNull();
    expect(normalizeEmail('a@b')).toBeNull();
    expect(normalizeEmail('')).toBeNull();
    expect(normalizeEmail(null)).toBeNull();
  });
});

describe('normalizePhone', () => {
  it('normalizes international numbers to an E.164 shape', () => {
    expect(normalizePhone('+44 20 7946 0958')).toEqual({ key: '+442079460958', e164: '+442079460958' });
    expect(normalizePhone('0044 (20) 7946-0958')).toEqual({ key: '+442079460958', e164: '+442079460958' });
    expect(normalizePhone('+1 415.555.0100 ext. 12')).toEqual({ key: '+14155550100', e164: '+14155550100' });
  });
  it('keeps national numbers distinct and never guesses a country', () => {
    expect(normalizePhone('(020) 7946-0958')).toEqual({ key: 'n:02079460958', e164: null });
    expect(normalizePhone('020 7946 0958')?.key).toBe(normalizePhone('(020) 7946-0958')?.key);
    expect(normalizePhone('020 7946 0958')?.key).not.toBe(normalizePhone('+44 20 7946 0958')?.key);
  });
  it('rejects junk', () => {
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('call me maybe')).toBeNull();
    expect(normalizePhone('+0123456789')).toBeNull();
    expect(normalizePhone('1234567890123456')).toBeNull();
  });
});

describe('UTM and click identifiers', () => {
  const url = 'https://example.com/landing?utm_source=google&utm_medium=cpc&utm_campaign=Spring%20Sale&gclid=Cj0KCQ-abc_123&email=jane@example.com';
  it('parses UTMs with explicit values taking precedence', () => {
    expect(parseUtm(url)).toMatchObject({ source: 'google', medium: 'cpc', campaign: 'Spring Sale', term: null });
    expect(parseUtm(url, { campaign: 'Override' }).campaign).toBe('Override');
    expect(parseUtm('javascript:alert(1)')).toEqual(EMPTY_UTM);
  });
  it('extracts click identifiers and rejects non-token values', () => {
    expect(extractClickIds(url).gclid).toBe('Cj0KCQ-abc_123');
    expect(extractClickIds(null, { wbraid: 'WB1', fbclid: '<script>' })).toMatchObject({ wbraid: 'WB1', fbclid: null });
  });
  it('strips the query (it can contain personal data) from stored URLs', () => {
    expect(stripUrlQuery(url)).toBe('https://example.com/landing');
  });
  it('splits names only as a best effort', () => {
    expect(splitName('Mary Ann Smith')).toEqual({ firstName: 'Mary Ann', lastName: 'Smith' });
    expect(splitName('Prince')).toEqual({ firstName: 'Prince', lastName: null });
  });
});

describe('classifyTouch', () => {
  const touch = (over: { utm?: Partial<typeof EMPTY_UTM>; clickIds?: Partial<typeof EMPTY_CLICK_IDS>; referrer?: string | null }) => ({
    utm: { ...EMPTY_UTM, ...over.utm },
    clickIds: { ...EMPTY_CLICK_IDS, ...over.clickIds },
    referrer: over.referrer ?? null,
    landingPageUrl: 'https://example.com/',
  });
  it('treats Google click IDs as paid search on Google Ads', () => {
    expect(classifyTouch(touch({ clickIds: { gbraid: 'x' } }))).toMatchObject({ channel: 'PAID_SEARCH', provider: 'GOOGLE_ADS' });
  });
  it('uses paid UTMs per platform', () => {
    expect(classifyTouch(touch({ utm: { source: 'facebook', medium: 'paid_social' } }))).toMatchObject({ channel: 'PAID_SOCIAL', provider: 'META_ADS' });
    expect(classifyTouch(touch({ utm: { source: 'linkedin', medium: 'cpc' } }))).toMatchObject({ channel: 'PAID_OTHER', provider: null });
  });
  it('does not call fbclid alone a paid ad', () => {
    expect(classifyTouch(touch({ clickIds: { fbclid: 'IwAR1' } }))).toMatchObject({ channel: 'ORGANIC_SOCIAL', provider: 'META_ADS' });
  });
  it('classifies referrers and direct visits', () => {
    expect(classifyTouch(touch({ referrer: 'https://www.google.com/' })).channel).toBe('ORGANIC_SEARCH');
    expect(classifyTouch(touch({ referrer: 'https://www.linkedin.com/feed' })).channel).toBe('ORGANIC_SOCIAL');
    expect(classifyTouch(touch({ referrer: 'https://partner.example.org/post' })).channel).toBe('REFERRAL');
    expect(classifyTouch(touch({ referrer: 'https://example.com/pricing' })).channel).toBe('DIRECT');
    expect(classifyTouch(touch({})).channel).toBe('DIRECT');
    expect(classifyTouch(touch({ utm: { medium: 'email', source: 'newsletter' } })).channel).toBe('EMAIL');
  });
});

describe('selectTouch', () => {
  const base: Omit<Touchpoint, 'occurredAt' | 'channel'> = {
    kind: 'WEBSITE_VISIT',
    sourceType: 'WEBSITE_FORM',
    provider: null,
    providerAccountId: null,
    campaignExternalId: null,
    adGroupExternalId: null,
    adExternalId: null,
    utm: EMPTY_UTM,
    clickIds: EMPTY_CLICK_IDS,
    landingPageUrl: null,
    referrer: null,
    reason: '',
  };
  const t = (occurredAt: string, channel: Touchpoint['channel'], kind: Touchpoint['kind'] = 'WEBSITE_VISIT'): Touchpoint => ({ ...base, occurredAt, channel, kind });
  const touches = [t('2026-09-01T10:00:00Z', 'PAID_SEARCH'), t('2026-10-20T10:00:00Z', 'PAID_SOCIAL'), t('2026-10-30T10:00:00Z', 'DIRECT')];
  const leadAt = '2026-10-30T10:05:00Z';

  it('last touch skips a later direct visit', () => {
    expect(selectTouch(touches, { model: 'LAST_TOUCH', lookbackDays: 30, leadAt }).touch?.channel).toBe('PAID_SOCIAL');
  });
  it('first touch uses the earliest touch inside the window', () => {
    const r = selectTouch(touches, { model: 'FIRST_TOUCH', lookbackDays: 30, leadAt });
    expect(r.touch?.channel).toBe('PAID_SOCIAL');
    expect(r.outsideWindow).toBe(1);
    expect(selectTouch(touches, { model: 'FIRST_TOUCH', lookbackDays: 90, leadAt }).touch?.channel).toBe('PAID_SEARCH');
  });
  it('a manual assignment always wins; no touches → no attribution', () => {
    expect(selectTouch([...touches, t('2026-10-31T00:00:00Z', 'UNKNOWN', 'MANUAL')], { model: 'LAST_TOUCH', lookbackDays: 30, leadAt }).touch?.kind).toBe('MANUAL');
    expect(selectTouch([], { model: 'LAST_TOUCH', lookbackDays: 30, leadAt }).touch).toBeNull();
    expect(selectTouch([t('2026-11-15T00:00:00Z', 'PAID_SEARCH')], { model: 'LAST_TOUCH', lookbackDays: 30, leadAt }).touch).toBeNull();
  });
});
