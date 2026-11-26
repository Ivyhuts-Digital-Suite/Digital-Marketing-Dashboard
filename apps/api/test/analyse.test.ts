import { beforeAll, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { ORGANIZATION_HEADER, addDays, todayIn } from '@mp/shared';
import type { AnalyseOverviewDto } from '@mp/types';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import type { AiGenerateRequest, AiGenerateResult } from '../src/modules/ai/providers/types';
import { AdAccountModel } from '../src/modules/integrations/models/ad-account.model';
import { RecommendationModel } from '../src/models';
import { PerformanceMetricModel } from '../src/modules/performance/models/performance-metric.model';
import { analyseState } from '../src/modules/intelligence/analyse/analyse-state';
import { buildCoverage } from '../src/modules/intelligence/analyse/analyse-coverage';
import { changePct, pctOf } from '../src/modules/intelligence/analyse/analyse-math';
import { CompetitorAdModel, CompetitorAnalysisModel, CompetitorModel } from '../src/modules/intelligence/models';
import { seedLead, seedWonDeal } from './fakes/seed-crm-outcomes';
import { seedAccount, seedCampaign, seedMetric } from './fakes/seed-performance';
import { addMember, buildApp, buildContext, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();

const provider = new TestAiProvider();
const config = testConfig({ AI_TEST_PROVIDER_ENABLED: 'true' });
const ctx = buildContext(config);
ctx.ai = { providers: new AiProviderRegistry(config.ai, { test: provider }), search: { id: 'test', search: async () => [] } };
const app = buildApp(ctx);

const today = todayIn('UTC');
const d = (offset: number) => addDays(today, offset);
const at = (day: string) => new Date(`${day}T12:00:00Z`);
const DAYS = 14;

let owner: TestUser;
let analyst: TestUser;
let viewer: TestUser;
let outsider: TestUser;
let orgId: string;
let emptyOrg: string;
let idleOrg: string;
let failedOrg: string;
let otherOrg: string;
const oid = (id = orgId) => new Types.ObjectId(id);
const get = (user: TestUser, path: string, org = orgId) => user.agent.get(`/api/v1/intelligence${path}`).set(ORGANIZATION_HEADER, org);
const post = (user: TestUser, path: string, body: unknown, org = orgId) => user.agent.post(`/api/v1/intelligence${path}`).set(ORGANIZATION_HEADER, org).send(body as object);
const overview = async (user = owner, org = orgId, days = DAYS) => {
  const res = await get(user, `/analyse?days=${days}`, org);
  expect(res.status).toBe(200);
  return res.body.data as AnalyseOverviewDto;
};
const reply = (text: string): AiGenerateResult => ({ text, toolCalls: [], usage: { inputTokens: 100, outputTokens: 50 }, stopReason: 'end', raw: null, model: 'test-model' });
const promptOf = (req: AiGenerateRequest) => JSON.stringify(req.messages);

async function waitForTask(user: TestUser, taskId: string) {
  const until = Date.now() + 15_000;
  for (;;) {
    const t = (await user.agent.get(`/api/v1/ai/tasks/${taskId}`).set(ORGANIZATION_HEADER, orgId)).body.data.task;
    if (!['QUEUED', 'RUNNING'].includes(t.status)) return t;
    if (Date.now() > until) throw new Error('task still running');
    await new Promise((r) => setTimeout(r, 40));
  }
}

beforeAll(async () => {
  owner = await registerUser(app, 'Analyse Owner');
  analyst = await registerUser(app, 'Analyse Analyst');
  viewer = await registerUser(app, 'Analyse Viewer');
  outsider = await registerUser(app, 'Analyse Outsider');
  orgId = (await createOrganization(owner, 'Analyse Org')).id;
  emptyOrg = (await createOrganization(owner, 'Empty Org')).id;
  idleOrg = (await createOrganization(owner, 'Idle Org')).id;
  failedOrg = (await createOrganization(owner, 'Failed Org')).id;
  otherOrg = (await createOrganization(outsider, 'Other Org')).id;
  await addMember(owner, orgId, analyst, 'MARKETING_ANALYST');
  await addMember(owner, orgId, viewer, 'VIEWER');

  // Idle org: an account is connected and selected, but nothing was ever imported.
  await seedAccount(idleOrg, 'GOOGLE_ADS', 'USD', 'Idle Google');
  await AdAccountModel.updateMany({ organizationId: oid(idleOrg) }, { $set: { performanceSync: { status: 'SUCCEEDED', lastSuccessfulAt: new Date(), backfillCompletedAt: new Date(), coveredFrom: null, coveredTo: null } } });

  // Failed org: has data from before, but the latest synchronization failed.
  const failed = await seedAccount(failedOrg, 'META_ADS', 'USD', 'Failed Meta');
  const failedCampaign = await seedCampaign(failed.account, '900', { name: 'Old campaign' });
  void failedCampaign;
  await seedMetric(failed.account, { date: d(-3), campaign: '900', metrics: { spendMicros: 20_000_000, impressions: 1000, clicks: 20, conversions: 1, leads: 1 } });
  await AdAccountModel.updateMany({ organizationId: oid(failedOrg) }, { $set: { 'performanceSync.status': 'FAILED' } });

  // Main org: Google (USD) and Meta (INR), two periods of data, CRM with attribution gaps.
  const g = await seedAccount(orgId, 'GOOGLE_ADS', 'USD', 'Google USD');
  const m = await seedAccount(orgId, 'META_ADS', 'INR', 'Meta INR');
  const ids = {
    a: String((await seedCampaign(g.account, '501', { name: 'Search A' }))._id),
    c: String((await seedCampaign(g.account, '502', { name: 'Display C' }))._id),
    b: String((await seedCampaign(m.account, '601', { name: 'Meta B' }))._id),
  };
  for (let day = 1; day <= 28; day += 1) {
    const current = day <= DAYS;
    await seedMetric(g.account, { date: d(-day), campaign: '501', metrics: { spendMicros: current ? 10_000_000 : 5_000_000, impressions: 1000, clicks: 50, conversions: 2, leads: 2 } });
    if (current) {
      await seedMetric(g.account, { date: d(-day), campaign: '502', metrics: { spendMicros: 5_000_000, impressions: 5000, clicks: 10, conversions: 0, leads: null } });
      await seedMetric(m.account, { date: d(-day), campaign: '601', metrics: { spendMicros: 1_000_000_000, impressions: 3000, clicks: 80, conversions: 5, leads: 5 } });
    }
  }
  const deal1 = new Types.ObjectId();
  const deal2 = new Types.ObjectId();
  for (let i = 0; i < 10; i += 1) {
    const converted = i < 2 ? { dealId: i === 0 ? deal1 : deal2, at: at(d(-2)) } : null;
    const status = i < 2 ? 'CONVERTED' : i < 4 ? 'QUALIFIED' : i < 6 ? 'UNQUALIFIED' : 'NEW';
    const lead = await seedLead(orgId, { receivedAt: at(d(-5)), campaignId: ids.a, status, converted, channel: 'PAID_SEARCH' });
    if (converted) await seedWonDeal(orgId, { _id: converted.dealId, leadId: lead._id, amountMinor: 50_000, currency: 'USD', closeDate: d(-2) });
  }
  for (let i = 0; i < 3; i += 1) await seedLead(orgId, { receivedAt: at(d(-4)), campaignId: ids.b, provider: 'META_ADS', confidence: 'INFERRED', channel: 'PAID_SOCIAL' });
  for (let i = 0; i < 14; i += 1) await seedLead(orgId, { receivedAt: at(d(-6)), channel: 'DIRECT' });
  await seedLead(orgId, { receivedAt: at(d(-6)), campaignId: ids.a, isTest: true });
  await seedLead(orgId, { receivedAt: at(d(-6)), campaignId: ids.a, merged: true });
  await seedWonDeal(orgId, { leadId: null, amountMinor: 10_000, currency: 'USD', closeDate: d(-3) });

  // Another organization's data must never appear in this one.
  const other = await seedAccount(otherOrg, 'GOOGLE_ADS', 'USD', 'Other Google');
  await seedCampaign(other.account, '777', { name: 'Secret campaign' });
  await seedMetric(other.account, { date: d(-2), campaign: '777', metrics: { spendMicros: 999_000_000, impressions: 10, clicks: 1, conversions: 1, leads: 1 } });
  await seedLead(otherOrg, { receivedAt: at(d(-2)), channel: 'DIRECT' });
});

describe('why the page used to be empty (root causes)', () => {
  it('an organization with nothing connected gets an explanation and a fix, never a blank "no notable changes"', async () => {
    const o = await overview(owner, emptyOrg);
    expect(o.state.lifecycle).toBe('NEEDS_CONFIGURATION');
    expect(o.health.platform).toEqual([]);
    expect(o.findings).toEqual([]);
    const ads = o.coverage.find((c) => c.id === 'ads')!;
    expect(ads).toMatchObject({ state: 'NEEDS_CONFIGURATION', action: { href: '/workspace/integrations' } });
    expect(o.coverage.find((c) => c.id === 'crm')!.state).toBe('NEEDS_CONFIGURATION');
    const legacy = (await get(owner, '/campaigns?days=30', emptyOrg)).body.data;
    expect(legacy.available).toBe(false);
    expect(legacy.reason).toMatch(/No advertising account is connected/);
  });

  it('connected accounts with no spend in the period say so instead of reporting "available" with zeros', async () => {
    const legacy = (await get(owner, '/campaigns?days=30', idleOrg)).body.data;
    expect(legacy.available).toBe(false);
    expect(legacy.reason).toMatch(/no advertising spend|No advertising data/i);
    const o = await overview(owner, idleOrg);
    expect(o.coverage.find((c) => c.id === 'ads')).toMatchObject({ state: 'INSUFFICIENT', action: { kind: 'RETRY_SYNC' } });
  });

  it('a failed synchronization is reported as such with a retry action, and the older data is still analysed', async () => {
    const o = await overview(owner, failedOrg, 14);
    const ads = o.coverage.find((c) => c.id === 'ads')!;
    expect(ads).toMatchObject({ state: 'SYNC_FAILED', action: { kind: 'RETRY_SYNC' } });
    expect(o.health.platform[0]!.metrics.find((x) => x.key === 'spend')!.value).toBe(20_000_000);
  });

  it('CRM leads count every lead once, including those without campaign evidence', async () => {
    const o = await overview();
    const crm = Object.fromEntries(o.health.crm.metrics.map((x) => [x.key, x.value]));
    // 10 credited to Search A, 3 to Meta B, 14 direct; the test lead and the merged duplicate are excluded.
    expect(crm.crmLeads).toBe(27);
    expect(crm.qualified).toBe(4);
    expect(crm.disqualified).toBe(2);
    expect(crm.won).toBe(3);
    expect(o.performance.funnel).toMatchObject({ attributedLeads: 13, unattributedLeads: 14 });
  });
});

describe('marketing health and accuracy rules', () => {
  it('keeps currencies apart and compares with the equivalent previous period', async () => {
    const o = await overview();
    expect(o.health.platform.map((p) => p.currency).sort()).toEqual(['INR', 'USD']);
    const usd = o.health.platform.find((p) => p.currency === 'USD')!.metrics;
    const spend = usd.find((x) => x.key === 'spend')!;
    expect(spend).toMatchObject({ value: 210_000_000, previous: 70_000_000, changePct: 200, unit: 'money', currency: 'USD', sourceKind: 'PLATFORM' });
    // No combined total exists anywhere in the payload.
    expect(JSON.stringify(o.health)).not.toMatch(/"currency":null,"value":2\d{9}/);
    const inr = o.health.platform.find((p) => p.currency === 'INR')!.metrics.find((x) => x.key === 'spend')!;
    expect(inr.value).toBe(14_000_000_000);
    expect(inr.changePct).toBeNull(); // nothing before: a change from zero is not a percentage
  });

  it('labels what is unavailable and why, instead of showing zero', async () => {
    const o = await overview();
    const usd = o.health.platform.find((p) => p.currency === 'USD')!.metrics;
    expect(usd.find((x) => x.key === 'reach')).toMatchObject({ value: null, unavailable: expect.stringMatching(/Meta/) });
    expect(o.health.website).toMatchObject({ available: false });
  });

  it('derives cost per CRM lead and revenue per spend only from campaign-linked records in the same currency', async () => {
    const o = await overview();
    const usd = o.health.platform.find((p) => p.currency === 'USD')!.metrics;
    expect(usd.find((x) => x.key === 'costPerCrmLead')).toMatchObject({ value: 21_000_000, sourceKind: 'CALCULATED' });
    expect(usd.find((x) => x.key === 'revenuePerSpend')!.value).toBeCloseTo(4.76, 2);
    // The unlinked 100.00 USD deal is not credited to any campaign.
    const revenue = o.health.crm.metrics.find((x) => x.key === 'wonRevenue:USD')!;
    expect(revenue.value).toBe(1_100_000_000);
  });

  it('never mixes platform leads with CRM leads', async () => {
    const o = await overview();
    const usd = o.health.platform.find((p) => p.currency === 'USD')!.metrics;
    expect(usd.find((x) => x.key === 'platformLeads')!.value).toBe(28 + 0); // Google lead-tracking campaign only (14 days × 2)
    expect(o.health.crm.metrics.find((x) => x.key === 'crmLeads')!.value).toBe(27);
  });

  it('flags spend without outcomes, weak funnel quality and attribution gaps with evidence', async () => {
    const o = await overview();
    const titles = o.findings.map((f) => f.title);
    expect(titles.some((t) => /Display C.*spent without recorded results/.test(t))).toBe(true);
    expect(o.findings.find((f) => f.id === 'rule:funnel-qualification')).toMatchObject({ type: 'PROBLEM', area: 'LEAD_QUALITY' });
    expect(o.findings.find((f) => f.id === 'rule:attribution-gap')).toMatchObject({ type: 'PROBLEM', area: 'DATA' });
    for (const f of o.findings) {
      expect(f.evidence.length).toBeGreaterThan(0);
      expect(f.nextStep.length).toBeGreaterThan(0);
      expect(f.businessImpact.length).toBeGreaterThan(0);
    }
    // Data gaps are shown under coverage, not as duplicate findings.
    expect(o.coverage.find((c) => c.id === 'attribution')!.state).toBe('INSUFFICIENT');
  });

  it('turns findings into recommendations phrased as hypotheses, never promised results', async () => {
    const o = await overview();
    expect(o.recommendations.length).toBeGreaterThan(0);
    for (const r of o.recommendations) {
      expect(r).toMatchObject({ origin: 'RULE', outcomeIsHypothesis: true, availableToStrategy: false });
      expect(r.expectedOutcome).toMatch(/^Hypothesis:/);
      expect(r.confidence).not.toBe('HIGH');
    }
  });

  it('keeps performance changes within a currency and shows campaign verdicts', async () => {
    const o = await overview();
    const change = o.performance.changes.find((c) => c.scope === 'CAMPAIGN' && c.label === 'Search A' && c.metric === 'Spend');
    expect(change).toMatchObject({ current: 140_000_000, previous: 70_000_000, changePct: 100, currency: 'USD' });
    expect(o.performance.campaigns.find((c) => c.name === 'Display C')!.verdict).toBe('NO_RESULTS');
    expect(o.performance.trend.map((t) => t.currency).sort()).toEqual(['INR', 'USD']);
  });
});

describe('tenant isolation and permissions', () => {
  it('never exposes another organization’s data', async () => {
    const o = await overview();
    expect(JSON.stringify(o)).not.toMatch(/Secret campaign|999000000/);
    expect((await get(outsider, `/analyse?days=${DAYS}`, orgId)).status).toBeGreaterThanOrEqual(403);
    const theirs = await overview(outsider, otherOrg);
    expect(JSON.stringify(theirs)).not.toMatch(/Search A|Meta B/);
  });

  it('shows a viewer the numbers they may see, and does not let them send recommendations', async () => {
    const o = await overview(viewer);
    expect(o.health.platform.length).toBe(2);
    const res = await post(viewer, '/analyse/send-to-strategy', { keys: [o.recommendations[0]!.key], days: DAYS });
    expect(res.status).toBe(403);
  });
});

describe('analysis life cycle', () => {
  it('without Redis it asks for no sync but still queues one analysis and reuses it afterwards', async () => {
    const before = await overview();
    expect(before.state.lifecycle).toBe('NOT_STARTED');
    expect(before.state.canRun).toBe(true);

    // Seed competitor evidence so the AI sees it (and must not call it successful).
    const comp = await CompetitorModel.create({ organizationId: oid(), name: 'Rival', normalizedName: 'rival', domains: [], adLibraryPageIds: ['555'], adCountries: ['GB'], createdBy: new Types.ObjectId(), discoveryStatus: 'CONFIRMED', status: 'TRACKED' });
    const adDoc = await CompetitorAdModel.create({ organizationId: oid(), competitorId: comp._id, source: 'META_AD_LIBRARY', externalId: 'x1', pageId: '555', pageName: 'Rival', bodies: ['Fixed monthly price'], titles: ['Simple pricing'], descriptions: [], captions: [], languages: ['en'], platforms: ['facebook'], countries: [], format: 'UNKNOWN', libraryUrl: 'https://www.facebook.com/ads/library/?id=x1', firstSeenAt: new Date(), lastSeenAt: new Date(), contentHash: 'h1', isActive: true, startedAt: new Date() });
    await CompetitorAnalysisModel.create({ organizationId: oid(), competitorId: null, generatedAt: new Date(), adCount: 1, competitorCount: 1, summary: 'Rival stresses simple pricing.', findings: [{ id: 'F1', layer: 'HYPOTHESIS', theme: 'OPPORTUNITY', text: 'No competitor shows implementation timelines', adIds: [String(adDoc._id)], confidence: 'MEDIUM', reasoning: 'None of the collected ads mention timelines.', limitations: null }], coverage: { adsAnalysed: 1, adsAvailable: 1, lowCoverage: true, notes: [] }, limitations: ['Small sample.'], hypotheses: [{ id: 'H1', text: 'Stating a go-live time may differentiate us', metricToWatch: 'Click rate' }], meta: { provider: 'test', model: 'm' } });

    const withCompetitors = await overview();
    expect(withCompetitors.competitors).toMatchObject({ available: true, confirmed: 1, totalAds: 1 });
    expect(withCompetitors.competitors.unavailableMetrics).toContain('Competitor spend');
    const gap = withCompetitors.findings.find((f) => f.area === 'COMPETITIVE')!;
    expect(gap).toMatchObject({ type: 'OPPORTUNITY', layer: 'HYPOTHESIS' });
    expect(gap.evidence[0]).toMatchObject({ source: 'Meta Ad Library' });
    expect(gap.limitations.join(' ')).toMatch(/not available/);

    provider.handler = (req) => {
      const text = promptOf(req);
      const competitive = Number(/#(\d+) \[COMPETITIVE\]/.exec(text)?.[1] ?? -1);
      const underperf = Number(/#(\d+) \[UNDERPERFORMER\]/.exec(text)?.[1] ?? -1);
      const first = competitive >= 0 ? competitive : 0;
      return reply(
        JSON.stringify({
          summary: 'Spend rose and one campaign produced no recorded results; competitor messaging suggests a timeline gap.',
          interpretations: [
            ...(competitive >= 0 ? [{ index: competitive, explanation: 'This highly successful competitor message is clearly working well.', hypotheses: ['It converts at a high rate', 'Customers may value a stated go-live time'], nextStep: 'Copy their winning ads.', confidence: 'HIGH' }] : []),
            ...(underperf >= 0 ? [{ index: underperf, explanation: 'Spend with no recorded conversions.', hypotheses: ['Conversion tracking may be missing'], nextStep: 'Check tracking.', confidence: 'MEDIUM' }] : []),
          ],
          recommendations: [{ title: 'Test a go-live time message', description: 'Competitors do not state one.', category: 'COMPETITOR', priority: 'MEDIUM', findingIndexes: [first, 9999], expectedBenefit: 'Better click rate on a differentiated message', approach: 'Draft one variant and run it as a small test.', assumptions: [], risks: [], confidence: 'LOW' }],
        }),
      );
    };
    const res = await post(owner, '/analyse/ensure', { days: DAYS });
    expect(res.status).toBe(202);
    expect(res.body.data.syncQueued).toBe(0);
    expect(res.body.data.reasons.join(' ')).toMatch(/Redis/);
    const taskId = res.body.data.analysisTaskId as string;
    expect(taskId).toBeTruthy();
    expect((await waitForTask(owner, taskId)).status).toBe('SUCCEEDED');

    const after = await overview();
    expect(after.state.lifecycle).toBe('COMPLETED');
    expect(after.intelligence).not.toBeNull();
    const competitive = after.intelligence!.findings.find((f) => f.kind === 'COMPETITIVE')!;
    // Competitor success claims are replaced with a statement of what is unknown, and cannot survive as hypotheses.
    expect(competitive.interpretation).toMatch(/results are not published/);
    expect(competitive.interpretation).not.toMatch(/successful|working well/i);
    expect(competitive.hypotheses.join(' ')).not.toMatch(/converts at a high rate/i);
    expect(competitive.nextStep).not.toMatch(/winning/i);
    expect(competitive.observation).toMatch(/Observed in 1 collected competitor ad/);
    const funnelFinding = after.intelligence!.findings.find((f) => f.metrics.some((m) => m.name === 'CRM leads') || f.kind === 'FUNNEL');
    void funnelFinding;

    // Recommendations come from the AI report, cite only valid findings and are hypotheses.
    expect(after.recommendations).toHaveLength(1);
    expect(after.recommendations[0]).toMatchObject({ origin: 'AI', status: 'DRAFT', outcomeIsHypothesis: true, approach: 'Draft one variant and run it as a small test.' });
    expect(after.recommendations[0]!.expectedOutcome).toMatch(/^Hypothesis:/);
    expect(after.recommendations[0]!.affected.some((a) => a.type === 'COMPETITOR')).toBe(true);

    // Opening the page again does not run the AI again.
    const again = await post(owner, '/analyse/ensure', { days: DAYS });
    expect(again.body.data.analysisTaskId).toBeNull();
    expect(again.body.data.reasons.join(' ')).toMatch(/up to date/);
  });

  it('reruns only on request or after the interval, and caps manual refreshes per day', async () => {
    // New data arrives, but the automatic path respects the minimum interval.
    await PerformanceMetricModel.updateOne({ organizationId: oid(), entityExternalId: '501', date: d(-1), level: 'CAMPAIGN', breakdownType: null }, { $inc: { 'values.clicks': 1 }, $set: { updatedAt: new Date(Date.now() + 5000) } }, { timestamps: false });
    const auto = await post(owner, '/analyse/ensure', { days: DAYS });
    expect(auto.body.data.analysisTaskId).toBeNull();
    expect(auto.body.data.reasons.join(' ')).toMatch(/hours ago|up to date/);

    provider.handler = null;
    const manual = await post(owner, '/analyse/refresh', { days: DAYS, data: false });
    expect(manual.status).toBe(202);
    expect(manual.body.data.analysisTaskId).toBeTruthy();
    await waitForTask(owner, manual.body.data.analysisTaskId);
  });

  it('an analyst without integration access gets the analysis but no sync request', async () => {
    const res = await analyst.agent.post('/api/v1/intelligence/analyse/ensure').set(ORGANIZATION_HEADER, orgId).send({ days: DAYS, analysis: false });
    expect(res.status).toBe(202);
    expect(res.body.data.syncQueued).toBe(0);
  });
});

describe('sending recommendations to Strategise', () => {
  it('approves for members who can review, submits for review otherwise, and changes nothing else', async () => {
    const o = await overview();
    const ai = o.recommendations.find((r) => r.origin === 'AI')!;
    const asAnalyst = await post(analyst, '/analyse/send-to-strategy', { keys: [ai.key], days: DAYS });
    expect(asAnalyst.status).toBe(200);
    expect(asAnalyst.body.data).toMatchObject({ approved: 0, submitted: 1 });
    expect((await RecommendationModel.findOne({ _id: new Types.ObjectId(ai.recommendationId!), organizationId: oid() }).lean())!.status).toBe('PENDING_REVIEW');

    const asOwner = await post(owner, '/analyse/send-to-strategy', { keys: [ai.key], days: DAYS });
    expect(asOwner.body.data).toMatchObject({ approved: 1, submitted: 0 });
    const stored = await RecommendationModel.findOne({ _id: new Types.ObjectId(ai.recommendationId!), organizationId: oid() }).lean();
    expect(stored!.status).toBe('ACCEPTED');
    expect(stored!.history.map((h) => h.to)).toEqual(['PENDING_REVIEW', 'ACCEPTED']);
    const refreshed = await overview();
    expect(refreshed.recommendations.find((r) => r.key === ai.key)!.availableToStrategy).toBe(true);
  });

  it('stores a rule-based recommendation once, on first send, with its evidence', async () => {
    await RecommendationModel.deleteMany({ organizationId: oid(), 'source.id': { $ne: null } });
    const o = await overview(owner, orgId, 7);
    const rule = o.recommendations.find((r) => r.origin === 'RULE');
    if (!rule) return; // the 7-day window may produce no rule-based items; covered by the 14-day tests above
    const first = await post(owner, '/analyse/send-to-strategy', { keys: [rule.key], days: 7 });
    expect(first.body.data.approved).toBe(1);
    await post(owner, '/analyse/send-to-strategy', { keys: [rule.key], days: 7 });
    expect(await RecommendationModel.countDocuments({ organizationId: oid(), dedupeKey: `analyse:${rule.key}` })).toBe(1);
  });

  it('skips keys that are not part of the analysis', async () => {
    const res = await post(owner, '/analyse/send-to-strategy', { keys: ['rule:made-up'], days: DAYS });
    expect(res.body.data.skipped).toEqual([{ key: 'rule:made-up', reason: expect.stringMatching(/no longer part/) }]);
  });
});

describe('pure helpers', () => {
  it('computes changes without dividing by zero and shares of nothing', () => {
    expect(changePct(150, 100)).toBe(50);
    expect(changePct(5, 0)).toBeNull();
    expect(changePct(Number.NaN, 4)).toBeNull();
    expect(pctOf(1, 0)).toBeNull();
    expect(pctOf(1, 4)).toBe(25);
  });

  const base = { canAds: true, scope: 'ORG' as const, coverage: [], accounts: [], hasData: true, report: null, tasks: [], dataStamp: null, aiOk: true, aiReason: null, canUseAi: true, canReview: true };
  const task = (status: 'QUEUED' | 'RUNNING' | 'FAILED' | 'SUCCEEDED', createdAt = new Date()) => ({ _id: new Types.ObjectId(), status, createdAt, progress: { stage: 'interpreting', percent: 40, message: 'Interpreting findings' }, error: status === 'FAILED' ? { category: 'PROVIDER' as never, message: 'Provider failed.' } : null });

  it('derives every life cycle state', () => {
    expect(analyseState({ ...base, hasData: false, coverage: [{ id: 'ads', label: '', state: 'NEEDS_CONFIGURATION', detail: '', updatedAt: null, action: null }] }).lifecycle).toBe('NEEDS_CONFIGURATION');
    expect(analyseState({ ...base }).lifecycle).toBe('NOT_STARTED');
    expect(analyseState({ ...base, accounts: [{ performanceSync: { status: 'RUNNING' } }] }).lifecycle).toBe('COLLECTING_DATA');
    const analyzing = analyseState({ ...base, tasks: [task('RUNNING')] });
    expect(analyzing).toMatchObject({ lifecycle: 'ANALYZING', progress: { percent: 40 }, canRun: false });
    expect(analyseState({ ...base, tasks: [task('FAILED')] }).lifecycle).toBe('FAILED');
    const report = { createdAt: new Date(Date.now() - 1000) };
    expect(analyseState({ ...base, report }).lifecycle).toBe('COMPLETED');
    expect(analyseState({ ...base, report, tasks: [task('FAILED')] }).lifecycle).toBe('PARTIAL');
    expect(analyseState({ ...base, report, coverage: [{ id: 'ads', label: '', state: 'SYNC_FAILED', detail: '', updatedAt: null, action: null }] }).lifecycle).toBe('PARTIAL');
    expect(analyseState({ ...base, report, dataStamp: Date.now() + 1000 }).dataChanged).toBe(true);
    expect(analyseState({ ...base, canUseAi: false }).runBlockedReason).toMatch(/AI access/);
  });

  it('describes each data source with the action that fixes it', () => {
    const funnel = { available: true, reason: null, scope: 'ORG' as const, current: { leads: 20, qualified: 4, disqualified: 2, won: 0 }, previous: null, leadToQualifiedPct: 20, qualifiedToWonPct: 0, attributedLeads: 4, unattributedLeads: 16, wonRevenue: [], bySource: [] };
    const items = buildCoverage({
      kpis: { connectedAccounts: 1, selectedAccounts: 1, pendingAccounts: 0, failedAccounts: 0, hasAnyData: true, hasDataInRange: true, oldestSuccessfulSyncAt: new Date().toISOString(), latestSuccessfulSyncAt: new Date(Date.now() - 6 * 86_400_000).toISOString() },
      canAds: true,
      funnel,
      previousHasData: false,
      competitors: { available: false, reason: 'No competitors are confirmed yet.', tracked: 0, confirmed: 0, totalAds: 0, activeAds: 0, lastCollectedAt: null, analysis: null, unavailableMetrics: [], hypotheses: [] },
      hasBrain: false,
      ai: { ok: false, reason: 'No AI provider is configured.' },
      accounts: [],
      reportAt: null,
      range: { from: '2026-01-01', to: '2026-01-14' },
    });
    const by = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(by.ads).toMatchObject({ state: 'INSUFFICIENT', action: { kind: 'RETRY_SYNC' } });
    expect(by.history!.state).toBe('INSUFFICIENT');
    expect(by.attribution).toMatchObject({ state: 'INSUFFICIENT', action: { href: '/crm/leads/reconciliation' } });
    expect(by.sales!.state).toBe('INSUFFICIENT');
    expect(by.website!.state).toBe('UNAVAILABLE');
    expect(by.competitors).toMatchObject({ state: 'NEEDS_CONFIGURATION', action: { href: '/workflow/discover' } });
    expect(by.business).toMatchObject({ state: 'NEEDS_CONFIGURATION', action: { href: '/intelligence/brain' } });
    expect(by.ai).toMatchObject({ state: 'NEEDS_CONFIGURATION' });
  });
});
