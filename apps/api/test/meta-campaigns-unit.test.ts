import { describe, expect, it } from 'vitest';
import {
  allocationsMinor,
  audienceChecks,
  budgetChecks,
  campaignChecks,
  durationDays,
  findWorkflow,
  forecast,
  isHttpsUrl,
  latestWorkflow,
  META_OBJECTIVE_RULES,
  META_THEMES,
  scenarioTotalMinor,
  summarizeChecks,
  totalPlannedMinor,
  trackedUrl,
  validateWorkflowDefinition,
  type MetaAudience,
  type MetaBudget,
  type MetaConfiguration,
  type MetaCreative,
  type MetaHistory,
  type MetaStrategy,
} from '@mp/shared';
import { metaBudgetSchema, metaCreativeSchema, metaMeasurementQuerySchema, metaStrategySchema } from '@mp/validators';

const budget = (over: Partial<MetaBudget> = {}): MetaBudget => ({ currency: 'EUR', budgetType: 'DAILY', amount: 20, level: 'AD_SET', startDate: '2027-03-01', endDate: '2027-03-14', allocations: [{ key: 'a1', name: 'Main', sharePct: 100 }], scenarios: [], rationale: 'Test the offer before the intake.', assumptions: [], risks: [], assumedMetrics: { cpm: null, cpc: null, costPerLead: null }, ...over });
const audience = (over: Partial<MetaAudience> = {}): MetaAudience => ({ key: 'aud-1', name: 'Berlin students', funnelStage: 'CONVERSION', locations: [{ type: 'CITY', value: 'Berlin', radiusKm: 30 }], ageMin: 18, ageMax: 65, gender: 'ALL', languages: ['English'], interests: [], behaviors: [], customAudiences: [], lookalikes: [], exclusions: [], retargeting: '', overlapNotes: '', ...over });
const strategy: MetaStrategy = { campaignObjective: 'OUTCOME_LEADS', businessGoal: 'Enquiries', market: 'Berlin', audience: 'Students', segment: 'Admitted', funnelStage: 'CONVERSION', campaignType: 'LEAD_GENERATION', offer: 'Rooms', coreMessage: 'Start early', valueProposition: '', creativeAngle: '', cta: 'LEARN_MORE', destinationUrl: 'https://ivyhuts.example/berlin', conversionAction: '', measurementApproach: '', assumptions: [], risks: [], missingInformation: [] };
const creative: MetaCreative = { key: 'c1', name: 'Walkthrough', type: 'REMOTION_VIDEO', concept: '', hook: '', primaryText: '', headline: '', description: '', cta: 'LEARN_MORE', destinationUrl: '', placements: [], asset: { kind: 'VIDEO_PROJECT', refId: 'x' }, notes: '' };
const config = (over: Partial<MetaConfiguration['campaign']> = {}): MetaConfiguration => ({
  campaign: { name: 'Berlin leads', objective: 'OUTCOME_LEADS', buyingType: 'AUCTION', specialAdCategory: 'HOUSING', categoryReason: '', notes: '', ...over },
  adSets: [{ key: 's1', name: 'Berlin', audienceKey: 'aud-1', placements: ['ADVANTAGE_PLUS'], optimizationGoal: 'LEAD_GENERATION', conversionLocation: 'INSTANT_FORM', budgetKey: 'a1', startDate: '2027-03-01', endDate: '2027-03-14', destinationUrl: '' }],
  ads: [{ key: 'ad1', adSetKey: 's1', name: 'Ad', creativeKey: 'c1', primaryText: 'Find a room before you arrive.', headline: 'Student rooms in Berlin', description: '', cta: 'LEARN_MORE', destinationUrl: 'https://ivyhuts.example/berlin', utm: { source: 'meta', medium: 'paid_social', campaign: 'berlin', content: '', term: '' } }],
});
const run = (c: MetaConfiguration, extra: Partial<{ audiences: MetaAudience[]; budget: MetaBudget; creatives: MetaCreative[]; ready: boolean; banned: string[]; evidence: string }> = {}) =>
  campaignChecks({ strategy, audiences: extra.audiences ?? [audience()], budget: extra.budget ?? budget(), creatives: extra.creatives ?? [creative], configuration: c }, { today: '2027-01-01', readiness: [{ key: 'c1', ready: extra.ready ?? true, reason: 'r' }], bannedPhrases: extra.banned ?? [], evidenceText: extra.evidence ?? '' });
const blockers = (checks: ReturnType<typeof run>) => checks.filter((x) => !x.ok && x.severity === 'BLOCKER').map((x) => x.id);

describe('Meta campaign workflow', () => {
  it('adds version 2 with the eleven steps in order and keeps version 1', () => {
    const v2 = latestWorkflow('META_CAMPAIGN');
    expect(v2.version).toBe(2);
    expect(v2.steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'audience', 'budget', 'creative', 'builder', 'review', 'budget-approval', 'launch', 'measurement']);
    expect(v2.steps.filter((s) => !s.required).map((s) => s.id)).toEqual(['measurement']);
    expect(v2.steps.find((s) => s.id === 'launch')!.dependsOn).toEqual(['budget-approval']);
    expect(v2.steps.find((s) => s.id === 'budget-approval')!.dependsOn).toEqual(['review']);
    expect(validateWorkflowDefinition(v2)).toEqual([]);
    expect(findWorkflow('meta-campaign', 1)!.steps.map((s) => s.id)).toContain('country-selection');
  });
  it('offers campaign templates that claim no results, each with goals that fit its objective', () => {
    expect(META_THEMES.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(META_THEMES)).not.toMatch(/guarantee|\d+%|viral|expected leads|conversion rate/i);
    for (const t of META_THEMES) expect(META_OBJECTIVE_RULES[t.objective].goals.length).toBeGreaterThan(0);
  });
});

describe('budget arithmetic', () => {
  it('counts days inclusively and multiplies daily budgets in whole cents', () => {
    expect(durationDays('2027-03-01', '2027-03-14')).toBe(14);
    expect(durationDays('2027-03-01', '2027-03-01')).toBe(1);
    expect(durationDays('2027-03-02', '2027-03-01')).toBeNull();
    expect(durationDays('2027-02-30', '2027-03-01')).toBeNull();
    expect(totalPlannedMinor(budget())).toBe(28_000);
    expect(totalPlannedMinor(budget({ amount: 0.1, endDate: '2027-03-03' }))).toBe(30);
    expect(totalPlannedMinor(budget({ budgetType: 'LIFETIME', amount: 500 }))).toBe(50_000);
    expect(scenarioTotalMinor({ name: 's', budgetType: 'DAILY', amount: 15.5, days: 10 })).toBe(15_500);
    expect(scenarioTotalMinor({ name: 's', budgetType: 'LIFETIME', amount: 99, days: 10 })).toBe(9_900);
  });
  it('splits a total across ad sets so the parts always add up', () => {
    const parts = allocationsMinor(10_000, [{ key: 'a', name: 'A', sharePct: 33.33 }, { key: 'b', name: 'B', sharePct: 33.33 }, { key: 'c', name: 'C', sharePct: 33.34 }]);
    expect(parts.reduce((n, p) => n + p.amountMinor, 0)).toBe(10_000);
    const odd = allocationsMinor(1_001, [{ key: 'a', name: 'A', sharePct: 50 }, { key: 'b', name: 'B', sharePct: 50 }]);
    expect(odd.map((p) => p.amountMinor)).toEqual([501, 500]);
    expect(allocationsMinor(100, [{ key: 'a', name: 'A', sharePct: 60 }]).map((p) => p.amountMinor)).toEqual([60]);
  });
  it('reports dates, allocation, rationale and unverified platform minimums', () => {
    expect(budgetChecks(budget(), '2027-01-01').filter((c) => !c.ok && c.severity === 'BLOCKER')).toEqual([]);
    expect(budgetChecks(null, '2027-01-01')[0]!.ok).toBe(false);
    const bad = budgetChecks(budget({ allocations: [{ key: 'a', name: 'A', sharePct: 80 }], rationale: 'no', amount: 0 }), '2027-04-01');
    expect(bad.filter((c) => !c.ok).map((c) => c.id)).toEqual(expect.arrayContaining(['allocation', 'rationale', 'amount', 'start-future', 'platform-minimum']));
    expect(budgetChecks(budget({ allocations: [{ key: 'a', name: 'A', sharePct: 100 }, { key: 'b', name: 'B', sharePct: 0 }] }), '2027-01-01').find((c) => c.id === 'allocation-nonzero')!.ok).toBe(false);
  });
});

describe('forecast', () => {
  const history: MetaHistory = { currency: 'EUR', days: 30, spendMinor: 100_000, impressions: 200_000, clicks: 2_000, leads: 40, from: '2026-12-01', to: '2026-12-30' };
  const none = { cpm: null, cpc: null, costPerLead: null };
  it('projects only from sufficient real history in the same currency, and says what it used', () => {
    const f = forecast(50_000, 'EUR', history, none);
    expect(f.map((l) => [l.metric, l.available, l.value, l.source])).toEqual([['impressions', true, 100_000, 'ACCOUNT_HISTORY'], ['clicks', true, 1_000, 'ACCOUNT_HISTORY'], ['leads', true, 20, 'ACCOUNT_HISTORY']]);
    expect(f[2]!.basis).toMatch(/your own account history 2026-12-01 to 2026-12-30.*do not guarantee/i);
  });
  it('refuses to invent a figure when history is missing, thin or in another currency', () => {
    for (const l of forecast(50_000, 'EUR', null, none)) expect(l).toMatchObject({ available: false, value: null, source: 'UNAVAILABLE' });
    for (const l of forecast(50_000, 'GBP', history, none)) expect(l.basis).toMatch(/EUR, not GBP/);
    const thin = forecast(50_000, 'EUR', { ...history, leads: 3 }, none);
    expect(thin[2]).toMatchObject({ available: false, value: null });
    expect(thin[2]!.basis).toMatch(/Not enough history/);
    expect(forecast(50_000, 'EUR', { ...history, days: 3 }, none).every((l) => !l.available)).toBe(true);
    expect(forecast(null, 'EUR', history, none).every((l) => !l.available)).toBe(true);
  });
  it('labels a person’s own assumption as an assumption', () => {
    const f = forecast(50_000, 'GBP', null, { cpm: 5, cpc: 0.5, costPerLead: 10 });
    expect(f.map((l) => l.value)).toEqual([100_000, 1_000, 50]);
    expect(f.every((l) => l.source === 'YOUR_ASSUMPTION' && /not a measured figure/.test(l.basis))).toBe(true);
  });
});

describe('audience policy', () => {
  const failed = (a: Partial<MetaAudience>, category: 'HOUSING' | 'NONE' = 'HOUSING') => audienceChecks([audience(a)], category).filter((c) => !c.ok && c.severity === 'BLOCKER').map((c) => c.id.split(':')[0]);
  it('accepts a compliant housing audience', () => expect(failed({})).toEqual([]));
  it('enforces housing restrictions on age, gender, postal codes, radius, lookalikes and exclusions', () => {
    for (const a of [{ ageMin: 21 }, { ageMax: 30 }, { gender: 'WOMEN' as const }, { locations: [{ type: 'POSTAL_CODE' as const, value: '10115', radiusKm: null }] }, { locations: [{ type: 'CITY' as const, value: 'Berlin', radiusKm: 5 }] }, { lookalikes: [{ label: 'Like leads', note: '', status: 'PROPOSED' as const, sizePct: 1 }] }, { exclusions: ['Frequent travellers'] }]) expect(failed(a), JSON.stringify(a)).toContain('category');
    expect(failed({ ageMin: 21, ageMax: 30, gender: 'WOMEN' }, 'NONE')).toEqual([]);
  });
  it('blocks sensitive characteristics and under-18 targeting in any category, and an empty location', () => {
    for (const interests of [['Muslim students'], ['LGBT events'], ['Low-income families'], ['People with disabilities']]) expect(failed({ interests }, 'NONE'), interests[0]).toContain('sensitive');
    expect(failed({ ageMin: 16 }, 'NONE')).toContain('age');
    expect(failed({ locations: [] }, 'NONE')).toContain('location');
    expect(failed({ interests: ['Studying abroad', 'University life'] }, 'NONE')).toEqual([]);
  });
  it('never treats a proposed audience reference as existing', () => {
    const c = audienceChecks([audience({ customAudiences: [{ label: 'Site visitors', note: '', status: 'PROPOSED' }] })], 'NONE').find((x) => x.id.startsWith('refs'))!;
    expect(c).toMatchObject({ ok: false, severity: 'WARNING' });
    expect(c.detail).toMatch(/not verified to exist/);
  });
});

describe('campaign checks', () => {
  it('passes a complete draft and requires a decided special ad category', () => {
    expect(blockers(run(config()))).toEqual([]);
    expect(blockers(run(config({ specialAdCategory: 'UNDECLARED' })))).toContain('category-declared');
    expect(blockers(run(config({ specialAdCategory: 'NONE' })))).toContain('category-none');
    expect(blockers(run(config({ specialAdCategory: 'NONE', categoryReason: 'This ad is for a university open day, not housing.' })))).toEqual([]);
  });
  it('checks the hierarchy, relationships and objective fit', () => {
    const c = config();
    c.adSets[0] = { ...c.adSets[0]!, audienceKey: 'gone', budgetKey: 'gone', optimizationGoal: 'APP_INSTALLS', conversionLocation: 'APP', placements: [], startDate: '2027-02-01' };
    c.ads[0] = { ...c.ads[0]!, adSetKey: 'nope', creativeKey: 'nope' };
    expect(blockers(run(c)).map((x) => x.split(':')[0])).toEqual(expect.arrayContaining(['audience', 'budget', 'goal', 'location', 'placements', 'schedule', 'ads', 'adset', 'creative', 'allocations-used']));
    expect(blockers(run(config({ objective: 'OUTCOME_TRAFFIC' })))).toContain('objective-match');
  });
  it('requires a ready creative, a secure destination and tracking', () => {
    expect(blockers(run(config(), { ready: false }))).toContain('creative:ad1');
    const c = config();
    c.ads[0] = { ...c.ads[0]!, destinationUrl: 'http://ivyhuts.example/x', utm: { source: '', medium: '', campaign: '', content: '', term: '' }, primaryText: '' };
    expect(blockers(run(c))).toEqual(expect.arrayContaining(['url:ad1', 'utm:ad1', 'copy:ad1']));
  });
  it('blocks banned phrases, guarantees and personal attributes, and flags unsupported figures', () => {
    const c = config();
    c.ads[0] = { ...c.ads[0]!, primaryText: 'Guaranteed rooms. Are you in debt? Only 399 per month, best deal.' };
    const result = run(c, { banned: ['best deal'] });
    expect(blockers(result)).toEqual(expect.arrayContaining(['banned', 'guarantee', 'personal-attributes']));
    expect(result.find((x) => x.id === 'figures')).toMatchObject({ ok: false, severity: 'WARNING' });
    c.ads[0] = { ...c.ads[0]!, primaryText: 'Rooms from 399 per month.' };
    expect(run(c, { evidence: 'Listings start at 399' }).find((x) => x.id === 'figures')!.ok).toBe(true);
    expect(summarizeChecks(run(config())).blockers).toBe(0);
  });
});

describe('URLs and validation', () => {
  it('accepts only https destinations and appends tracking parameters', () => {
    expect(isHttpsUrl('https://ivyhuts.example/a')).toBe(true);
    for (const u of ['http://ivyhuts.example', 'javascript:alert(1)', 'https://user:pw@ivyhuts.example', 'https://localhost', 'not a url', '']) expect(isHttpsUrl(u), u).toBe(false);
    expect(trackedUrl('https://ivyhuts.example/a?x=1', { source: 'meta', medium: 'paid', campaign: 'c d', content: '', term: '' })).toBe('https://ivyhuts.example/a?x=1&utm_source=meta&utm_medium=paid&utm_campaign=c+d');
  });
  it('validates budgets, creatives, strategies and measurement ranges', () => {
    expect(metaBudgetSchema.safeParse(budget()).success).toBe(true);
    expect(metaBudgetSchema.safeParse(budget({ amount: 1.005 })).success).toBe(false);
    expect(metaBudgetSchema.safeParse(budget({ endDate: '2027-02-01' })).success).toBe(false);
    expect(metaBudgetSchema.safeParse(budget({ currency: 'euro' })).success).toBe(false);
    expect(metaCreativeSchema.safeParse({ ...creative, asset: { kind: 'NONE', refId: '0123456789abcdef01234567' } }).success).toBe(false);
    expect(metaCreativeSchema.safeParse({ ...creative, asset: { kind: 'VIDEO_PROJECT', refId: null } }).success).toBe(false);
    expect(metaCreativeSchema.safeParse({ ...creative, asset: { kind: 'NONE', refId: null }, destinationUrl: 'javascript:alert(1)' }).success).toBe(false);
    expect(metaStrategySchema.safeParse({ ...strategy, extra: 1 }).success).toBe(false);
    expect(metaMeasurementQuerySchema.safeParse({ preset: 'custom' }).success).toBe(false);
    expect(metaMeasurementQuerySchema.safeParse({ preset: 'custom', from: '2027-01-01', to: '2027-01-31' }).success).toBe(true);
  });
});
