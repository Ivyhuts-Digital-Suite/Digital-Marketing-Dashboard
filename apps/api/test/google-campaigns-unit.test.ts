import { describe, expect, it } from 'vitest';
import {
  adTextLength,
  findWorkflow,
  googleAudienceChecks,
  googleBudgetChecks,
  googleChecks,
  googleForecast,
  intentThemeKeywords,
  keywordProblem,
  latestWorkflow,
  negativeConflicts,
  parseCsv,
  type GoogleAudience,
  type GoogleBudget,
  type GoogleGrouping,
  type GoogleHistory,
} from '@mp/shared';
import { googleAdsSaveSchema, googleGroupingSchema, googleKeywordSchema, googleLandingSaveSchema } from '@mp/validators';
import { observeHtml } from '../src/modules/google-campaigns/page-check';

const HTML = '<html><head><title>Rooms &amp; flats</title><meta name="description" content="Find a room"><meta name="viewport" content="width=device-width"></head><body><script>var x="<h1>fake</h1>"</script><h1>Student rooms</h1><form></form><p>Words here now</p></body></html>';
const budget = (over: Partial<GoogleBudget> = {}): GoogleBudget => ({ currency: 'EUR', budgetType: 'DAILY', amount: 20, startDate: '2030-03-01', endDate: '2030-03-14', allocations: [{ key: 'a', name: 'Main', sharePct: 100 }], scenarios: [], rationale: 'A two week test of the offer.', assumptions: [], risks: [], assumedMetrics: { cpc: null, ctrPct: null, conversionRatePct: null }, ...over });
const audience = (over: Partial<GoogleAudience> = {}): GoogleAudience => ({ locations: [{ type: 'CITY', value: 'Berlin', radiusKm: null, excluded: false, status: 'PROPOSED' }], presence: 'PRESENCE', languages: ['English'], segments: [], excludedAgeRanges: [], excludedGenders: [], funnelStage: 'CONVERSION', retargeting: '', notes: '', ...over });
const history: GoogleHistory = { currency: 'EUR', days: 30, spendMinor: 60_000, impressions: 20_000, clicks: 600, leads: 30, from: '2029-12-01', to: '2029-12-30' };
const failed = (checks: Array<{ id: string; ok: boolean; severity: string }>) => checks.filter((c) => !c.ok && c.severity === 'BLOCKER').map((c) => c.id);

describe('workflow definition', () => {
  it('has the fourteen steps with separate review and budget approval, and keeps version 1', () => {
    const v2 = latestWorkflow('GOOGLE_ADS');
    expect(v2.version).toBe(2);
    expect(v2.steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'keywords', 'grouping', 'audience', 'budget', 'landing', 'ads', 'builder', 'review', 'budget-approval', 'launch', 'measurement']);
    expect(v2.steps.filter((s) => !s.required).map((s) => s.id)).toEqual(['measurement']);
    expect(findWorkflow('google-ads', 1)!.steps.some((s) => s.id === 'keyword-research')).toBe(true);
  });
});

describe('platform limits', () => {
  it('counts double-width characters twice', () => {
    expect(adTextLength('Rooms')).toBe(5);
    expect(adTextLength('学生')).toBe(4);
    expect(adTextLength('ａ')).toBe(2);
  });

  it('refuses keywords Google would not accept', () => {
    expect(keywordProblem('student rooms berlin')).toBeNull();
    expect(keywordProblem('x'.repeat(81))).toMatch(/80/);
    expect(keywordProblem('a b c d e f g h i j k')).toMatch(/10 words/);
    for (const bad of ['rooms!', '"rooms"', '[rooms]', 'rooms?', 'rooms 🎓']) expect(keywordProblem(bad), bad).toMatch(/symbol|emoji/);
    expect(keywordProblem('rooms *')).toMatch(/negative/);
    expect(keywordProblem('rooms *', true)).toBeNull();
    expect(googleKeywordSchema.safeParse({ id: 'k1', text: 'rooms!', intent: 'COMMERCIAL', funnel: 'AWARENESS', matchType: 'EXACT' }).success).toBe(false);
  });

  it('makes intent-theme ideas without any metric', () => {
    const ideas = intentThemeKeywords({ city: 'Berlin', university: null, country: 'Germany' });
    expect(ideas.map((i) => i.text)).toContain('student accommodation berlin');
    expect(ideas.every((i) => !('volume' in i) && !('cpc' in i))).toBe(true);
  });

  it('reads CSV with quotes, doubled quotes and several separators', () => {
    expect(parseCsv('keyword,notes\r\n"rooms, berlin","say ""hi"""\nflats\tx', 10)).toEqual([['keyword', 'notes'], ['rooms, berlin', 'say "hi"'], ['flats', 'x']]);
    expect(parseCsv(Array.from({ length: 50 }, (_, i) => `k${i}`).join('\n'), 5)).toHaveLength(6);
  });
});

describe('negative keyword conflicts', () => {
  const keywords = [{ id: 'k1', text: 'cheap student rooms berlin' }, { id: 'k2', text: 'student rooms' }];
  const grouping = (negatives: GoogleGrouping['negatives']): GoogleGrouping => ({ groups: [{ key: 'g1', name: 'Rooms', theme: '', intent: 'TRANSACTIONAL', funnel: 'CONVERSION', geo: '', keywordIds: ['k1'] }, { key: 'g2', name: 'Other', theme: '', intent: 'TRANSACTIONAL', funnel: 'CONVERSION', geo: '', keywordIds: ['k2'] }], negatives });
  const neg = (text: string, matchType: 'BROAD' | 'PHRASE' | 'EXACT', level: 'CAMPAIGN' | 'AD_GROUP' = 'CAMPAIGN', groupKey = '') => ({ id: text, text, matchType, level, groupKey, reason: '', source: 'MANUAL' as const });

  it('applies each match type the way a negative matches', () => {
    expect(negativeConflicts(keywords, grouping([neg('berlin cheap', 'BROAD')])).map((c) => c.keywordId)).toEqual(['k1']);
    expect(negativeConflicts(keywords, grouping([neg('berlin cheap', 'PHRASE')]))).toEqual([]);
    expect(negativeConflicts(keywords, grouping([neg('student rooms', 'PHRASE')])).map((c) => c.keywordId)).toEqual(['k1', 'k2']);
    expect(negativeConflicts(keywords, grouping([neg('student rooms', 'EXACT')])).map((c) => c.keywordId)).toEqual(['k2']);
    expect(negativeConflicts(keywords, grouping([neg('room', 'BROAD')]))).toEqual([]);
  });

  it('limits an ad-group negative to its group', () => {
    expect(negativeConflicts(keywords, grouping([neg('student', 'BROAD', 'AD_GROUP', 'g2')])).map((c) => c.keywordId)).toEqual(['k2']);
  });

  it('is validated: one group per keyword, and group negatives need a group', () => {
    const g = grouping([neg('jobs', 'BROAD', 'AD_GROUP', 'nope')]);
    const body = { groups: g.groups.map((x) => ({ ...x, keywordIds: ['k1'] })), negatives: [{ id: 'n1', text: 'jobs', matchType: 'BROAD', level: 'AD_GROUP', groupKey: 'nope' }] };
    const r = googleGroupingSchema.safeParse(body);
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/only one ad group/);
    expect(JSON.stringify(r.error?.issues)).toMatch(/Choose the ad group/);
  });
});

describe('budget and forecast', () => {
  it('checks totals, split and rationale, and states the daily overdelivery limit', () => {
    expect(failed(googleBudgetChecks(budget(), '2029-01-01'))).toEqual([]);
    expect(googleBudgetChecks(budget(), '2029-01-01').find((c) => c.id === 'overdelivery')!.detail).toMatch(/608\.00 EUR/);
    expect(failed(googleBudgetChecks(budget({ allocations: [{ key: 'a', name: 'A', sharePct: 60 }], rationale: 'no', amount: 0 }), '2029-01-01'))).toEqual(expect.arrayContaining(['amount', 'allocation', 'rationale']));
  });

  it('projects from history only in the same currency with enough data', () => {
    const f = googleForecast(30_000, 'EUR', history, budget().assumedMetrics);
    expect(f.map((l) => [l.metric, l.value, l.source])).toEqual([['clicks', 300, 'ACCOUNT_HISTORY'], ['impressions', 10_000, 'ACCOUNT_HISTORY'], ['conversions', 15, 'ACCOUNT_HISTORY']]);
    for (const h of [null, { ...history, currency: 'USD' }, { ...history, days: 3 }]) expect(googleForecast(30_000, 'EUR', h, budget().assumedMetrics).every((l) => !l.available && l.value === null && /Cannot be calculated/.test(l.basis))).toBe(true);
  });

  it('uses assumptions only as labelled assumptions, and refuses to mix in unstated rates', () => {
    const only = googleForecast(30_000, 'EUR', history, { cpc: 1.5, ctrPct: null, conversionRatePct: null });
    expect(only[0]).toMatchObject({ value: 200, source: 'YOUR_ASSUMPTION' });
    expect(only[1]).toMatchObject({ available: false });
    expect(only[2]).toMatchObject({ available: false });
    const all = googleForecast(30_000, 'EUR', null, { cpc: 1.5, ctrPct: 4, conversionRatePct: 10 });
    expect(all.map((l) => l.value)).toEqual([200, 5000, 20]);
    expect(all.every((l) => l.source === 'YOUR_ASSUMPTION')).toBe(true);
  });
});

describe('audience restrictions', () => {
  it('blocks sensitive targeting', () => {
    expect(failed(googleAudienceChecks(audience({ segments: [{ label: 'Muslim students', kind: 'CUSTOM', mode: 'OBSERVATION', excluded: false, status: 'PROPOSED', note: '' }] }), 'HOUSING'))).toContain('sensitive');
  });

  it('blocks demographic and postcode targeting for housing in the United States and Canada, and warns elsewhere', () => {
    const us = audience({ locations: [{ type: 'COUNTRY', value: 'United States', radiusKm: null, excluded: false, status: 'PROPOSED' }], excludedGenders: ['MALE'] });
    expect(failed(googleAudienceChecks(us, 'HOUSING'))).toContain('category');
    expect(failed(googleAudienceChecks(us, 'NONE'))).not.toContain('category');
    const de = googleAudienceChecks(audience({ excludedAgeRanges: ['65+'] }), 'HOUSING');
    expect(failed(de)).toEqual([]);
    expect(de.find((c) => c.id === 'category-demographics')).toMatchObject({ ok: false, severity: 'WARNING' });
  });

  it('requires locations, languages and radius distances', () => {
    expect(failed(googleAudienceChecks(audience({ locations: [{ type: 'RADIUS', value: 'Berlin', radiusKm: null, excluded: false, status: 'PROPOSED' }], languages: [] }), null))).toEqual(expect.arrayContaining(['languages', 'radius']));
  });
});

describe('ads and campaign checks', () => {
  const heads = (n: number) => Array.from({ length: n }, (_, i) => ({ text: `Student rooms ${i}`, pin: null }));
  const plan = (over: Record<string, unknown> = {}) => ({
    strategy: null, keywords: [{ id: 'k1', text: 'student rooms', intent: 'TRANSACTIONAL' as const, topic: '', funnel: 'CONVERSION' as const, market: '', language: '', matchType: 'PHRASE' as const, destinationUrl: '', notes: '', evidence: '', source: 'MANUAL' as const }],
    grouping: { groups: [{ key: 'g1', name: 'Rooms', theme: '', intent: 'TRANSACTIONAL' as const, funnel: 'CONVERSION' as const, geo: '', keywordIds: ['k1'] }], negatives: [] }, audience: null, budget: null, landing: [], configuration: null,
    ads: [{ key: 'a1', groupKey: 'g1', name: 'One', headlines: heads(3), descriptions: [{ text: 'First description of the rooms.', pin: null }, { text: 'Second description.', pin: null }], finalUrl: 'https://site.example/rooms', path1: 'rooms', path2: '', claimsEvidence: '', ...over }],
  });
  const run = (p: ReturnType<typeof plan>) => googleChecks(p, { today: '2029-01-01', pageChecks: [], bannedPhrases: ['cheapest'], evidenceText: 'rents from 400', assetProblems: [] });

  it('accepts a valid responsive search ad', () => {
    expect(failed(run(plan())).filter((id) => id.endsWith(':a1'))).toEqual([]);
  });

  it('blocks counts, lengths, repeats, paths, addresses and unprovable claims', () => {
    const bad = run(plan({ headlines: [{ text: 'This headline is far too long to be accepted', pin: null }, { text: 'Cheapest rooms guaranteed', pin: 3 }], descriptions: [{ text: 'Rooms from 999 a month', pin: 3 }], finalUrl: 'http://site.example', path1: '', path2: 'x' }));
    expect(failed(bad)).toEqual(expect.arrayContaining(['headlines:a1', 'descriptions:a1', 'length:a1', 'pins:a1', 'paths:a1', 'url:a1', 'banned', 'guarantee']));
    expect(bad.find((c) => c.id === 'figures')).toMatchObject({ ok: false, severity: 'WARNING' });
    expect(failed(run(plan({ headlines: [...heads(2), { text: 'Student rooms 0', pin: null }] })))).toContain('unique:a1');
  });

  it('keeps over-length text so it can be fixed, but bounds the number of assets', () => {
    const ad = plan().ads[0]!;
    expect(googleAdsSaveSchema.safeParse({ ads: [{ ...ad, headlines: [{ text: 'x'.repeat(60), pin: null }] }], version: 0 }).success).toBe(true);
    expect(googleAdsSaveSchema.safeParse({ ads: [{ ...ad, headlines: heads(16) }], version: 0 }).success).toBe(false);
  });
});

describe('forecast assumptions in review', () => {
  it('flags figures that rest on a person’s assumptions', () => {
    const run = (b: GoogleBudget) => googleChecks({ strategy: null, keywords: [], grouping: null, audience: null, budget: b, landing: [], ads: [], configuration: null }, { today: '2029-01-01', pageChecks: [], bannedPhrases: [], evidenceText: '', assetProblems: [] }).find((c) => c.id === 'forecast-assumptions');
    expect(run(budget())).toMatchObject({ ok: true });
    expect(run(budget({ assumedMetrics: { cpc: 1.2, ctrPct: null, conversionRatePct: 8 } }))).toMatchObject({ ok: false, severity: 'WARNING', detail: expect.stringMatching(/cost per click 1\.2 EUR, conversion rate 8%/) });
  });
});

describe('landing page checking', () => {
  it('reads only what the page source shows', () => {
    expect(observeHtml(HTML)).toMatchObject({ title: 'Rooms & flats', metaDescription: 'Find a room', headings: ['Student rooms'], hasViewport: true, hasForm: true, noindex: false });
  });

  it('validates page addresses', () => {
    const p = { key: 'p1', url: 'javascript:alert(1)' };
    expect(googleLandingSaveSchema.safeParse({ pages: [p], version: 0 }).success).toBe(false);
    expect(googleLandingSaveSchema.safeParse({ pages: [{ ...p, url: 'https://a.example' }, { key: 'p2', url: 'https://a.example' }], version: 0 }).success).toBe(false);
  });
});
