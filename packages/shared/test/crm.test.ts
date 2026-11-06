import { describe, expect, it } from 'vitest';
import {
  AmountError,
  DEFAULT_PIPELINE_TEMPLATE,
  canSeeMeeting,
  canSeeOwned,
  canSeeTask,
  companyDomainFromEmail,
  currencyExponent,
  daysBetween,
  evaluateTransition,
  formatMinor,
  isAnonymizable,
  isArchivable,
  normalizeCompanyName,
  normalizeDomain,
  parseAmountToMinor,
  periodOf,
  periodsBetween,
  personDisplayName,
  sumByCurrency,
  validateStages,
  weightedMinor,
  winRate,
  type StageDefinition,
  type TransitionDeal,
} from '../src';

describe('money', () => {
  it('uses each currency’s minor unit', () => {
    expect(currencyExponent('USD')).toBe(2);
    expect(currencyExponent('JPY')).toBe(0);
    expect(currencyExponent('BHD')).toBe(3);
    expect(() => currencyExponent('XYZ')).toThrow();
    expect(() => currencyExponent('usd1')).toThrow();
  });

  it('parses decimal strings exactly, never via floating point', () => {
    expect(parseAmountToMinor('1500', 'USD')).toBe(150_000);
    expect(parseAmountToMinor('0.1', 'USD')).toBe(10);
    expect(parseAmountToMinor('19.99', 'USD')).toBe(1999);
    expect(parseAmountToMinor('1,234.56', 'USD')).toBe(123_456);
    expect(parseAmountToMinor('1500', 'JPY')).toBe(1500);
    expect(parseAmountToMinor('1.234', 'BHD')).toBe(1234);
    expect(() => parseAmountToMinor('1.999', 'USD')).toThrow(AmountError);
    expect(() => parseAmountToMinor('10.5', 'JPY')).toThrow(AmountError);
    expect(() => parseAmountToMinor('-5', 'USD')).toThrow(AmountError);
    expect(() => parseAmountToMinor('1e5', 'USD')).toThrow(AmountError);
    expect(() => parseAmountToMinor('9999999999999999', 'USD')).toThrow(AmountError);
  });

  it('formats minor units back without drift', () => {
    expect(formatMinor(1999, 'USD')).toBe('19.99');
    expect(formatMinor(5, 'USD')).toBe('0.05');
    expect(formatMinor(1500, 'JPY')).toBe('1500');
    expect(formatMinor(1234, 'BHD')).toBe('1.234');
    // 0.1 + 0.2 in floating point is not 0.3; in minor units it is.
    expect(formatMinor(parseAmountToMinor('0.1', 'USD') + parseAmountToMinor('0.2', 'USD'), 'USD')).toBe('0.30');
  });

  it('computes weighted values with half-up integer rounding', () => {
    expect(weightedMinor(100_000, 25)).toBe(25_000);
    expect(weightedMinor(333, 50)).toBe(167);
    expect(weightedMinor(1, 49)).toBe(0);
    expect(weightedMinor(1, 50)).toBe(1);
    expect(weightedMinor(90_000_000_000_000, 100)).toBe(90_000_000_000_000);
    expect(() => weightedMinor(100, 101)).toThrow();
    expect(() => weightedMinor(100, 12.5)).toThrow();
  });

  it('never totals across currencies', () => {
    expect(sumByCurrency([{ currency: 'USD', amountMinor: 100 }, { currency: 'EUR', amountMinor: 50 }, { currency: 'USD', amountMinor: 1 }])).toEqual({ USD: 101, EUR: 50 });
  });
});

describe('company and contact normalization', () => {
  it('normalizes domains from URLs, hosts and emails', () => {
    expect(normalizeDomain('https://www.Example.co.uk/about?x=1')).toBe('example.co.uk');
    expect(normalizeDomain('EXAMPLE.com.')).toBe('example.com');
    expect(normalizeDomain('http://shop.example.com:8080')).toBe('shop.example.com');
    expect(normalizeDomain('not a domain')).toBeNull();
    expect(normalizeDomain('localhost')).toBeNull();
    expect(companyDomainFromEmail('jane@acme.io')).toBe('acme.io');
    expect(companyDomainFromEmail('jane@gmail.com')).toBeNull();
  });

  it('normalizes company names for duplicate hints only', () => {
    expect(normalizeCompanyName('Acme, Inc.')).toBe('acme');
    expect(normalizeCompanyName('ACME Inc')).toBe('acme');
    expect(normalizeCompanyName('Smith & Sons Ltd')).toBe('smith and sons');
    expect(normalizeCompanyName('Café Müller GmbH')).toBe('cafe muller');
    expect(normalizeCompanyName('  ')).toBeNull();
  });

  it('builds display names', () => {
    expect(personDisplayName({ firstName: 'Ada', lastName: 'Lovelace' })).toBe('Ada Lovelace');
    expect(personDisplayName({ email: 'a@b.co' })).toBe('a@b.co');
    expect(personDisplayName({})).toBe('Unnamed contact');
  });
});

const stages: StageDefinition[] = DEFAULT_PIPELINE_TEMPLATE.map((s, i) => ({ ...s, id: `s${i}`, archived: false }));
const [qualification, discovery, proposal, negotiation, won, lost] = stages as [StageDefinition, StageDefinition, StageDefinition, StageDefinition, StageDefinition, StageDefinition];
const deal = (over: Partial<TransitionDeal> = {}): TransitionDeal => ({ status: 'OPEN', stageId: 's0', amountMinor: 500_000, expectedCloseDate: '2026-12-01', primaryContactId: 'c1', probability: 10, probabilityOverridden: false, ...over });
const today = '2026-11-06';

describe('pipeline rules', () => {
  it('validates stage lists', () => {
    expect(validateStages(stages)).toEqual([]);
    expect(validateStages(stages.filter((s) => s.category !== 'WON'))).toContain('A pipeline needs a won stage');
    expect(validateStages([...stages, { ...qualification, id: 'x' }])).toContain('Stage names must be unique (“Qualification”)');
    expect(validateStages(stages.map((s) => (s.category === 'WON' ? { ...s, probability: 90 } : s)))).toContain('Won stage “Won” must have probability 100');
    expect(validateStages(stages.map((s) => (s.category === 'LOST' ? { ...s, archived: true } : s)))).toContain('A pipeline needs a lost stage');
  });

  it('moves between open stages with the stage probability unless overridden', () => {
    expect(evaluateTransition(deal(), qualification, discovery, { today })).toMatchObject({ ok: true, kind: 'MOVE', status: 'OPEN', probability: 25 });
    expect(evaluateTransition(deal({ probability: 40, probabilityOverridden: true }), qualification, discovery, { today })).toMatchObject({ ok: true, probability: 40 });
    // Moving backwards is allowed.
    expect(evaluateTransition(deal(), negotiation, discovery, { today })).toMatchObject({ ok: true, kind: 'MOVE' });
  });

  it('enforces stage requirements', () => {
    expect(evaluateTransition(deal({ amountMinor: null }), discovery, proposal, { today })).toMatchObject({ ok: false, code: 'REQUIREMENT_UNMET' });
    expect(evaluateTransition(deal({ expectedCloseDate: null }), proposal, negotiation, { today })).toMatchObject({ ok: false, code: 'REQUIREMENT_UNMET' });
  });

  it('requires a close date to close, and a reason to lose', () => {
    expect(evaluateTransition(deal(), negotiation, won, { today })).toMatchObject({ ok: false, code: 'CLOSE_DATE_REQUIRED' });
    expect(evaluateTransition(deal(), negotiation, won, { today, actualCloseDate: '2026-12-31' })).toMatchObject({ ok: false, code: 'CLOSE_DATE_INVALID' });
    expect(evaluateTransition(deal(), negotiation, won, { today, actualCloseDate: today })).toMatchObject({ ok: true, kind: 'WIN', status: 'WON', probability: 100, actualCloseDate: today });
    expect(evaluateTransition(deal(), negotiation, lost, { today, actualCloseDate: today })).toMatchObject({ ok: false, code: 'LOST_REASON_REQUIRED' });
    expect(evaluateTransition(deal(), negotiation, lost, { today, actualCloseDate: today, lostReason: '  Budget ' })).toMatchObject({ ok: true, kind: 'LOSE', status: 'LOST', probability: 0, lostReason: 'Budget' });
  });

  it('refuses invalid transitions and reopens traceably', () => {
    expect(evaluateTransition(deal(), discovery, discovery, { today })).toMatchObject({ ok: false, code: 'SAME_STAGE' });
    expect(evaluateTransition(deal({ status: 'WON' }), won, lost, { today, actualCloseDate: today, lostReason: 'x' })).toMatchObject({ ok: false, code: 'CLOSED_TO_CLOSED' });
    expect(evaluateTransition(deal(), discovery, { ...proposal, archived: true }, { today })).toMatchObject({ ok: false, code: 'STAGE_ARCHIVED' });
    expect(evaluateTransition(deal({ status: 'WON', probability: 100 }), won, negotiation, { today })).toMatchObject({ ok: true, kind: 'REOPEN', status: 'OPEN', probability: 75, actualCloseDate: null });
  });

  it('computes periods, cycles and win rates', () => {
    expect(periodOf('2026-11-06', 'month')).toBe('2026-11');
    expect(periodOf('2026-11-06', 'quarter')).toBe('2026-Q4');
    expect(periodsBetween('2026-11-15', '2027-02-01', 'month')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(periodsBetween('2026-11-15', '2027-02-01', 'quarter')).toEqual(['2026-Q4', '2027-Q1']);
    expect(daysBetween('2026-10-01', '2026-11-01')).toBe(31);
    expect(winRate(3, 1)).toBe(75);
    expect(winRate(0, 0)).toBeNull();
    expect(winRate(1, 2)).toBe(33.3);
  });
});

describe('record visibility and retention rules', () => {
  const rep = { userId: 'u1', all: false };
  const manager = { userId: 'm1', all: true };
  it('limits representatives to owned, shared, assigned or attended records', () => {
    expect(canSeeOwned(rep, { ownerId: 'u1' })).toBe(true);
    expect(canSeeOwned(rep, { ownerId: 'u2', sharedWith: ['u1'] })).toBe(true);
    expect(canSeeOwned(rep, { ownerId: 'u2' })).toBe(false);
    expect(canSeeOwned(rep, { ownerId: null })).toBe(false);
    expect(canSeeOwned(manager, { ownerId: 'u2' })).toBe(true);
    expect(canSeeTask(rep, { assignedTo: 'u1', createdBy: 'm1' })).toBe(true);
    expect(canSeeTask(rep, { assignedTo: 'u2', createdBy: 'u2' })).toBe(false);
    expect(canSeeMeeting(rep, { organizerId: 'u2', attendeeUserIds: ['u1'] })).toBe(true);
  });

  it('archives only inactive contacts without open deals, and anonymizes only archived ones', () => {
    const now = new Date('2026-11-06T00:00:00Z');
    expect(isArchivable({ status: 'ACTIVE', lastActivityAt: '2025-01-01T00:00:00Z', openDeals: 0 }, { inactiveMonths: 12 }, now)).toBe(true);
    expect(isArchivable({ status: 'ACTIVE', lastActivityAt: '2025-01-01T00:00:00Z', openDeals: 1 }, { inactiveMonths: 12 }, now)).toBe(false);
    expect(isArchivable({ status: 'ACTIVE', lastActivityAt: '2026-06-01T00:00:00Z', openDeals: 0 }, { inactiveMonths: 12 }, now)).toBe(false);
    expect(isArchivable({ status: 'ACTIVE', lastActivityAt: '2020-01-01T00:00:00Z', openDeals: 0 }, { inactiveMonths: null }, now)).toBe(false);
    expect(isAnonymizable({ status: 'ARCHIVED', archivedAt: '2025-01-01T00:00:00Z', openDeals: 0 }, { anonymizeAfterMonths: 6 }, now)).toBe(true);
    expect(isAnonymizable({ status: 'ACTIVE', archivedAt: null, openDeals: 0 }, { anonymizeAfterMonths: 6 }, now)).toBe(false);
  });
});
