import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { ORGANIZATION_HEADER } from '@mp/shared';
import type { StrategiseOverviewDto, StrategyContextDto } from '@mp/types';
import { finalizeStrategy, strategyOutputSchema } from '../src/modules/ai/agents/strategy.agent';
import { IntelligenceContextService } from '../src/modules/ai/context/intelligence-context.service';
import { BrainItemModel } from '../src/modules/ai/models/brain.models';
import { AnalysisReportModel, RecommendationModel, StrategyModel } from '../src/modules/ai/models/documents.models';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import type { AiGenerateResult } from '../src/modules/ai/providers/types';
import { AiProviderError } from '../src/modules/ai/providers/types';
import { systemActor } from '../src/modules/ai/runtime/tenant';
import { CompetitorAdModel, CompetitorAnalysisModel, CompetitorModel } from '../src/modules/intelligence/models';
import { StrategyAssessmentModel } from '../src/modules/intelligence/strategise/assessment.model';
import { diffStrategies } from '../src/modules/intelligence/strategise/diff';
import { assessReadiness, fingerprintOf, type StrategySignals } from '../src/modules/intelligence/strategise/readiness';
import { addMember, buildApp, buildContext, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();

const provider = new TestAiProvider();
const config = testConfig({ AI_TEST_PROVIDER_ENABLED: 'true' });
const ctx = buildContext(config);
ctx.ai = { providers: new AiProviderRegistry(config.ai, { test: provider }), search: { id: 'test', search: async () => [] } };
const app = buildApp(ctx);

let owner: TestUser;
let analyst: TestUser;
let viewer: TestUser;
let outsider: TestUser;
let orgId: string; // research + competitors, no advertising history
let emptyOrg: string;
let otherOrg: string;
const oid = (id = orgId) => new Types.ObjectId(id);
const get = (u: TestUser, path: string, org = orgId) => u.agent.get(`/api/v1/intelligence${path}`).set(ORGANIZATION_HEADER, org);
const post = (u: TestUser, path: string, body: unknown = {}, org = orgId) => u.agent.post(`/api/v1/intelligence${path}`).set(ORGANIZATION_HEADER, org).send(body as object);
const overview = async (u = owner, org = orgId) => {
  const res = await get(u, '/strategise', org);
  expect(res.status).toBe(200);
  return res.body.data as StrategiseOverviewDto;
};
const reply = (text: string): AiGenerateResult => ({ text, toolCalls: [], usage: { inputTokens: 100, outputTokens: 50 }, stopReason: 'end', raw: null, model: 'test-model' });
const meta = { provider: 'test', model: 'm', executionId: null, contextVersion: null, generatedAt: new Date(), fallbackFrom: null };

async function waitForTask(user: TestUser, taskId: string, org = orgId) {
  const until = Date.now() + 15_000;
  for (;;) {
    const t = (await user.agent.get(`/api/v1/ai/tasks/${taskId}`).set(ORGANIZATION_HEADER, org)).body.data.task;
    if (!['QUEUED', 'RUNNING'].includes(t.status)) return t;
    if (Date.now() > until) throw new Error('task still running');
    await new Promise((r) => setTimeout(r, 40));
  }
}

/** A complete, schema-valid strategy as the model would write it. Evidence ids are filled in by the test. */
const strategyJson = (over: Record<string, unknown> = {}) => ({
  executiveSummary: 'Differentiate on implementation speed and simple pricing, led by search and content.',
  businessObjective: 'Increase qualified leads by 20% in 6 months.',
  currentSituation: 'Competitors stress price; none states a go-live time.',
  citedEvidenceIds: ['K1', 'N1', 'E999'],
  targetAudience: 'Operations managers at small agencies.',
  positioning: 'The CRM that is live in a week.',
  channelStrategy: [{ channel: 'Search', role: 'Capture intent', rationale: 'Buyers search by problem.', evidenceIds: ['K1', 'NOPE'] }],
  campaignObjectives: ['Generate qualified leads'],
  campaignThemes: [{ theme: 'Live in a week', description: 'Speed as the promise' }],
  budgetAllocation: [{ channel: 'Search', share: '60%', rationale: 'Highest intent' }],
  kpiTargets: [{ kpi: 'Qualified leads', target: '+20%', basis: 'Goal' }],
  timeline: [{ period: 'Month 1', activities: ['Launch search test'] }],
  risks: ['Small sample'],
  assumptions: ['Buyers value speed'],
  measurementPlan: 'Track qualified leads weekly.',
  expectedOutcomes: [{ outcome: 'More qualified leads', label: 'HYPOTHESIS' }],
  priority: 'HIGH',
  initiatives: [
    { id: 'I1', title: 'Speed-led search campaign', objective: 'Win high-intent search', priority: 'HIGH', rationale: 'Gap in competitor messaging', channels: ['Search'], kpis: ['Qualified leads'], dependencies: [], phase: 'Phase 1', evidenceIds: ['K1', 'ZZ'], recommendationRefIds: ['P1', 'P99'] },
    { id: 'I1', title: 'Pricing page rewrite', objective: 'Convert visitors', priority: 'MEDIUM', rationale: 'Simple pricing resonates', channels: ['Website'], kpis: [], dependencies: ['I1'], phase: 'Phase 2', evidenceIds: [], recommendationRefIds: [] },
  ],
  roadmap: [{ phase: 'Phase 1', timeframe: 'Weeks 1-4', focus: 'Launch', initiativeIds: ['I1', 'I404'] }],
  keyInsights: [
    { text: 'No competitor ad states a go-live time.', layer: 'VERIFIED', evidenceIds: ['K1'] },
    { text: 'Speed would win deals.', layer: 'VERIFIED', evidenceIds: [] },
  ],
  confidence: { level: 'HIGH', rationale: 'Consistent signals.' },
  limitations: ['Competitor spend is not published.'],
  changeSummary: { changes: [], reasons: [], evidenceIds: [] },
  assumptionChecks: [],
  ...over,
});

beforeAll(async () => {
  owner = await registerUser(app, 'Strategise Owner');
  analyst = await registerUser(app, 'Strategise Analyst');
  viewer = await registerUser(app, 'Strategise Viewer');
  outsider = await registerUser(app, 'Strategise Outsider');
  orgId = (await createOrganization(owner, 'Strategise Org')).id;
  emptyOrg = (await createOrganization(owner, 'Empty Strategise Org')).id;
  otherOrg = (await createOrganization(outsider, 'Other Strategise Org')).id;
  await addMember(owner, orgId, analyst, 'MARKETING_ANALYST');
  await addMember(owner, orgId, viewer, 'VIEWER');
});

beforeEach(() => {
  provider.handler = null;
});

async function seedEvidence(org: string) {
  const id = oid(org);
  await BrainItemModel.create({ organizationId: id, kind: 'OBJECTIVE', title: 'Increase qualified leads by 20% in 6 months', origin: 'USER', verification: 'VERIFIED' });
  const comp = await CompetitorModel.create({ organizationId: id, name: 'Rival', normalizedName: 'rival', domains: [], adLibraryPageIds: ['555'], adCountries: ['GB'], createdBy: new Types.ObjectId(), discoveryStatus: 'CONFIRMED', status: 'TRACKED' });
  const ad = await CompetitorAdModel.create({ organizationId: id, competitorId: comp._id, source: 'META_AD_LIBRARY', externalId: 'x1', pageId: '555', pageName: 'Rival', bodies: ['Fixed monthly price'], titles: ['Simple pricing'], descriptions: [], captions: [], languages: ['en'], platforms: ['facebook'], countries: [], format: 'UNKNOWN', libraryUrl: 'https://www.facebook.com/ads/library/?id=x1', firstSeenAt: new Date(), lastSeenAt: new Date(), contentHash: 'h1', isActive: true, startedAt: new Date() });
  await CompetitorAnalysisModel.create({ organizationId: id, competitorId: null, generatedAt: new Date(Date.now() - 3_600_000), adCount: 1, competitorCount: 1, summary: 'Rival stresses simple pricing.', findings: [{ id: 'F1', layer: 'OBSERVED', theme: 'POSITIONING', text: 'Rival leads with fixed pricing', adIds: [String(ad._id)], confidence: 'MEDIUM', reasoning: 'Seen in the collected ad.', limitations: null }], coverage: { adsAnalysed: 1, adsAvailable: 1, lowCoverage: true, notes: [] }, limitations: [], hypotheses: [], meta: { provider: 'test', model: 'm' } });
}

const seedAnalysis = (org: string, createdAt = new Date()) =>
  AnalysisReportModel.create({ organizationId: oid(org), status: 'PENDING_REVIEW', crmScope: 'NONE', createdBy: null, meta, range: { from: '2026-10-01', to: '2026-10-14' }, comparison: null, summary: 'Summary', findings: [{ index: 0, kind: 'PROMISING', title: 'Search converts well', observation: 'Search produced 12 leads at a lower cost per lead.', explanation: '', hypotheses: [], nextStep: '', confidence: 'MEDIUM', dateRange: { from: '2026-10-01', to: '2026-10-14' }, comparisonRange: null, metrics: [], evidenceRefs: [] }], dataQuality: [], createdAt } as never);

describe('evidence readiness (pure)', () => {
  const base = (): StrategySignals => ({ business: { objective: 'Grow leads', updatedAt: null }, research: { count: 0, latestId: null, latestAt: null }, competitors: { confirmed: 0, ads: 0, analysisId: null, analysisAt: null }, trends: { count: 0, latestAt: null }, analysis: { id: null, at: null }, performance: { present: false }, crm: { leads: 0 }, recommendations: { approved: 0, ids: [], latestAt: null } });

  it('refuses to write a strategy with no business context or no evidence, and says what unlocks it', () => {
    const none = assessReadiness({ ...base(), business: { objective: null, updatedAt: null } });
    expect(none).toMatchObject({ level: 'INSUFFICIENT', eligible: false });
    expect(none.missing[0]).toMatchObject({ id: 'BUSINESS', action: { href: '/intelligence/brain' } });
    const noEvidence = assessReadiness(base());
    expect(noEvidence).toMatchObject({ level: 'INSUFFICIENT', eligible: false });
    expect(noEvidence.missing.map((m) => m.id)).toEqual(expect.arrayContaining(['RESEARCH', 'COMPETITORS', 'ANALYSIS']));
    // Leads and approved recommendations alone are not market or performance evidence.
    expect(assessReadiness({ ...base(), crm: { leads: 5 }, recommendations: { approved: 2, ids: ['a'], latestAt: null } }).eligible).toBe(false);
  });

  it('allows a business with no paid advertising history, and discloses what it could not use', () => {
    const r = assessReadiness({ ...base(), research: { count: 2, latestId: 'r', latestAt: new Date() }, trends: { count: 3, latestAt: new Date() } });
    expect(r).toMatchObject({ level: 'FULL', eligible: true });
    expect(r.limitations.join(' ')).toMatch(/No paid advertising performance data/);
    expect(assessReadiness({ ...base(), research: { count: 1, latestId: 'r', latestAt: new Date() } }).level).toBe('LIMITED');
  });

  it('fingerprints only meaningful inputs', () => {
    const a = base();
    expect(fingerprintOf(a)).toBe(fingerprintOf(base()));
    expect(fingerprintOf({ ...a, research: { count: 1, latestId: 'r1', latestAt: new Date() } })).not.toBe(fingerprintOf(a));
    expect(fingerprintOf({ ...a, recommendations: { approved: 1, ids: ['x'], latestAt: null } })).not.toBe(fingerprintOf(a));
  });
});

describe('strategy validation (pure)', () => {
  const evidence = [
    { id: 'K1', label: 'Competitor ads', value: 'Fixed pricing', source: 'Meta Ad Library' },
    { id: 'N1', label: 'Analysis', value: 'Search converts', source: 'Analyse' },
    { id: 'P1', label: 'Approved recommendation', value: 'Test search', source: 'Recommendation' },
  ];

  it('drops citations to evidence that does not exist and links recommendations only to stored ones', () => {
    const out = finalizeStrategy(strategyOutputSchema.parse(strategyJson()), evidence, { recommendationRefs: { P1: '64b000000000000000000001' } });
    expect(out.evidence.map((e) => e.id).sort()).toEqual(['K1', 'N1']);
    expect(out.channelStrategy[0]!.evidenceIds).toEqual(['K1']);
    expect(out.initiatives[0]).toMatchObject({ evidenceIds: ['K1'], recommendationIds: ['64b000000000000000000001'] });
    expect(out.initiatives.map((i) => i.id)).toEqual(['I1', 'I2']); // duplicate ids are made unique
    expect(out.roadmap[0]!.initiativeIds).toEqual(['I1']); // I404 does not exist
  });

  it('never keeps a "verified" statement without evidence, and caps confidence by the evidence', () => {
    const out = finalizeStrategy(strategyOutputSchema.parse(strategyJson()), evidence, {});
    expect(out.keyInsights.map((k) => k.layer)).toEqual(['VERIFIED', 'HYPOTHESIS']);
    expect(out.confidence.level).not.toBe('HIGH'); // two citations only
    const limited = finalizeStrategy(strategyOutputSchema.parse(strategyJson()), evidence, { limitations: ['No advertising history.'], limited: true });
    expect(limited.limitations).toEqual(expect.arrayContaining(['No advertising history.', 'Competitor spend is not published.']));
  });

  it('keeps change summaries and assumption checks only on revisions, and unsupported checks stay uncertain', () => {
    const json = strategyJson({ changeSummary: { changes: ['Raised search priority'], reasons: ['New analysis'], evidenceIds: ['N1', 'X'] }, assumptionChecks: [{ assumption: 'Buyers value speed', status: 'VALIDATED', note: '', evidenceIds: [] }] });
    const first = finalizeStrategy(strategyOutputSchema.parse(json), evidence, {});
    expect(first.changeSummary.changes).toEqual([]);
    expect(first.assumptionChecks).toEqual([]);
    const revision = finalizeStrategy(strategyOutputSchema.parse(json), evidence, { revision: true });
    expect(revision.changeSummary).toMatchObject({ changes: ['Raised search priority'], evidenceIds: ['N1'] });
    expect(revision.assumptionChecks[0]!.status).toBe('UNCERTAIN');
  });

  it('describes real differences between two versions', () => {
    const prev = { businessObjective: 'Grow leads', positioning: 'Fast CRM', channelStrategy: [{ channel: 'Search', role: 'Intent' }], kpiTargets: [{ kpi: 'Leads', target: '+10%' }] };
    const next = { businessObjective: 'Grow qualified leads', positioning: 'Fast CRM', channelStrategy: [{ channel: 'Search', role: 'Intent' }, { channel: 'Meta', role: 'Awareness' }], kpiTargets: [{ kpi: 'Leads', target: '+20%' }] };
    const d = diffStrategies(prev, next);
    expect(d).toEqual(expect.arrayContaining([expect.objectContaining({ section: 'Business objective', change: 'CHANGED' }), expect.objectContaining({ section: 'Channel priorities', change: 'ADDED' }), expect.objectContaining({ section: 'KPI targets', change: 'CHANGED', after: expect.stringContaining('+20%') })]));
    expect(d.some((x) => x.section === 'Positioning')).toBe(false);
  });
});

describe('without evidence', () => {
  it('explains what is missing instead of creating a strategy or a "Create" button state', async () => {
    const o = await overview(owner, emptyOrg);
    expect(o.readiness).toMatchObject({ level: 'INSUFFICIENT', eligible: false });
    expect(o.generation.state).toBe('INSUFFICIENT');
    expect(o.strategies).toEqual([]);
    expect(o.readiness.missing.length).toBeGreaterThan(0);
    for (const m of o.readiness.missing) expect(m.action.href).toMatch(/^\//);
  });

  it('records one insufficient-evidence decision no matter how often the page is opened, and creates nothing', async () => {
    for (let i = 0; i < 3; i += 1) {
      const res = await post(owner, '/strategise/ensure', {}, emptyOrg);
      expect(res.status).toBe(202);
      expect(res.body.data.decision).toBe('INSUFFICIENT');
      expect(res.body.data.taskId).toBeNull();
    }
    const rows = await StrategyAssessmentModel.find({ organizationId: oid(emptyOrg) }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ decision: 'INSUFFICIENT', checks: 3 });
    expect(await StrategyModel.countDocuments({ organizationId: oid(emptyOrg) })).toBe(0);
  });
});

describe('automatic generation, review and revision', () => {
  let firstId = '';
  let revisionId = '';
  let recId = '';

  it('generates the first strategy automatically from research-like evidence without any ad data', async () => {
    await seedEvidence(orgId);
    await seedAnalysis(orgId);
    const rec = await RecommendationModel.create({ organizationId: oid(), agentId: 'analytics', source: { type: 'ANALYSIS', id: null, label: 'Analyse' }, crmScope: 'NONE', createdBy: null, title: 'Test a speed message', description: 'Competitors do not state a go-live time.', proposedAction: 'Test a go-live message', category: 'COMPETITOR', priority: 'MEDIUM', evidence: [], expectedBenefit: 'Hypothesis', confidence: 'LOW', status: 'ACCEPTED', findingClass: 'HYPOTHESIS' } as never);
    recId = String(rec._id);

    const before = await overview();
    expect(before.readiness.eligible).toBe(true);
    expect(before.generation.state).toBe('WAITING'); // there is evidence; the first strategy is being prepared

    let prompt = '';
    provider.handler = (req) => {
      prompt = JSON.stringify(req.messages);
      return reply(JSON.stringify(strategyJson()));
    };
    const res = await post(owner, '/strategise/ensure');
    expect(res.body.data).toMatchObject({ decision: 'GENERATED' });
    const task = await waitForTask(owner, res.body.data.taskId);
    expect(task.status).toBe('SUCCEEDED');

    // The prompt carried the readiness limits, analysis, and the approved recommendation as evidence.
    expect(prompt).toMatch(/No paid advertising performance data/);
    expect(prompt).toMatch(/P1:/);
    expect(prompt).toMatch(/N1:/);

    const docs = await StrategyModel.find({ organizationId: oid() }).lean();
    expect(docs).toHaveLength(1);
    const s = docs[0]!;
    firstId = String(s._id);
    expect(s.status).toBe('PENDING_REVIEW'); // generated, not approved; nothing executes
    expect((s.inputs as { origin?: string }).origin).toBe('AUTO');
    const c = s.content as { evidence: Array<{ id: string }>; initiatives: Array<{ id: string; evidenceIds: string[]; recommendationIds: string[] }>; limitations: string[]; confidence: { level: string } };
    expect(c.evidence.every((e) => ['K1', 'N1'].includes(e.id))).toBe(true); // E999 / NOPE were invented and dropped
    expect(c.initiatives[0]!.recommendationIds).toEqual([recId]); // P1 mapped to the stored recommendation; P99 dropped
    expect(c.limitations.join(' ')).toMatch(/No paid advertising performance data/);
    expect(c.confidence.level).not.toBe('HIGH');

    const o = await overview();
    expect(o.counts).toMatchObject({ awaitingReview: 1, active: 0 });
    expect(o.strategies[0]).toMatchObject({ id: firstId, group: 'AWAITING_REVIEW', origin: 'AUTO', priority: 'HIGH' });
    expect(o.recommendations).toMatchObject({ approved: 1, linkedToStrategy: 1, notLinked: 0 });
    const a = await StrategyAssessmentModel.findOne({ organizationId: oid(), decision: 'GENERATED' }).lean();
    expect(a).toMatchObject({ activeKey: null }); // lock released
    expect(String(a!.strategyId)).toBe(firstId);
  });

  it('does not generate again on repeated visits, concurrent calls, or while a strategy awaits review', async () => {
    const calls = await Promise.all([post(owner, '/strategise/ensure'), post(owner, '/strategise/ensure'), post(owner, '/strategise/ensure')]);
    expect(calls.every((c) => c.body.data.taskId === null)).toBe(true);
    expect(await StrategyModel.countDocuments({ organizationId: oid() })).toBe(1);
    expect(await StrategyAssessmentModel.countDocuments({ organizationId: oid(), decision: 'GENERATED' })).toBe(1);
  });

  it('allows only one in-flight generation when two requests race', async () => {
    // A second organization in the same state: two simultaneous starts must produce exactly one task.
    const race = (await createOrganization(owner, 'Race Org')).id;
    await seedEvidence(race);
    provider.handler = () => reply(JSON.stringify(strategyJson()));
    const results = await Promise.all([post(owner, '/strategise/ensure', {}, race), post(owner, '/strategise/ensure', {}, race)]);
    const started = results.filter((r) => r.body.data.decision === 'GENERATED');
    expect(started).toHaveLength(1);
    await waitForTask(owner, started[0]!.body.data.taskId, race);
    expect(await StrategyModel.countDocuments({ organizationId: oid(race) })).toBe(1);
  });

  it('enforces permissions: a viewer sees the workspace but cannot trigger generation, an analyst cannot approve', async () => {
    const o = await overview(viewer);
    expect(o.canManage).toBe(false);
    const res = await post(viewer, '/strategise/ensure');
    expect(res.body.data).toMatchObject({ decision: 'SKIPPED', taskId: null });
    const decide = (u: TestUser, action: string, note?: string) => u.agent.post(`/api/v1/ai/strategies/${firstId}/decision`).set(ORGANIZATION_HEADER, orgId).send({ action, version: 0, ...(note && { note }) });
    expect((await decide(analyst, 'accept')).status).toBe(403);
    expect((await decide(viewer, 'accept')).status).toBeGreaterThanOrEqual(403);
  });

  it('approval makes it the active direction without touching anything else', async () => {
    const s = (await StrategyModel.findOne({ _id: new Types.ObjectId(firstId), organizationId: oid() }).lean())!;
    const res = await owner.agent.post(`/api/v1/ai/strategies/${firstId}/decision`).set(ORGANIZATION_HEADER, orgId).send({ action: 'accept', version: s.version, note: 'Looks right' });
    expect(res.status).toBe(200);
    const o = await overview();
    expect(o.counts).toMatchObject({ active: 1, awaitingReview: 0 });
    expect(o.strategies[0]).toMatchObject({ group: 'ACTIVE' });
    expect(o.priorities[0]).toMatchObject({ title: 'Speed-led search campaign', priority: 'HIGH' });
    expect(o.freshness.stale).toBe(false);
  });

  it('does not reassess when nothing meaningful changed', async () => {
    // createdAt is immutable through mongoose; age the history through the raw collection.
    await StrategyAssessmentModel.collection.updateMany({ organizationId: oid() }, { $set: { createdAt: new Date(Date.now() - 3 * 86_400_000) } });
    const res = await post(owner, '/strategise/ensure');
    expect(res.body.data).toMatchObject({ decision: 'NO_CHANGE', taskId: null });
  });

  it('proposes a revision automatically when meaningful new evidence arrives, never replacing approved direction', async () => {
    await seedAnalysis(orgId, new Date(Date.now() + 120_000)); // a newer analysis than the approval
    const staleOverview = await overview();
    expect(staleOverview.freshness.stale).toBe(true);
    expect(staleOverview.freshness.reasons.join(' ')).toMatch(/newer analysis/);

    let prompt = '';
    provider.handler = (req) => {
      prompt = JSON.stringify(req.messages);
      return reply(JSON.stringify(strategyJson({ businessObjective: 'Increase qualified leads by 25% in 6 months.', changeSummary: { changes: ['Raised the lead goal'], reasons: ['The new analysis shows search converting well'], evidenceIds: ['N1'] }, assumptionChecks: [{ assumption: 'Buyers value speed', status: 'UNCERTAIN', note: 'No new evidence', evidenceIds: [] }] })));
    };
    const res = await post(owner, '/strategise/ensure');
    expect(res.body.data.decision, JSON.stringify(res.body.data)).toBe('REVISION_PROPOSED');
    const task = await waitForTask(owner, res.body.data.taskId);
    expect(task.status).toBe('SUCCEEDED');
    expect(prompt).toMatch(/new analysis/i);

    const all = await StrategyModel.find({ organizationId: oid() }).sort({ revision: 1 }).lean();
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({ status: 'ACCEPTED' }); // approved direction untouched
    const rev = all[1]!;
    revisionId = String(rev._id);
    expect(rev).toMatchObject({ status: 'PENDING_REVIEW', revision: 2 });
    expect(String(rev.previousId)).toBe(firstId);

    const o = await overview();
    expect(o.counts).toMatchObject({ active: 1, revisionProposed: 1, awaitingReview: 0 });
    const ctxRes = (await get(owner, `/strategise/strategies/${revisionId}/context`)).body.data as StrategyContextDto;
    expect(ctxRes.previous).toMatchObject({ id: firstId, revision: 1 });
    expect(ctxRes.changes).toEqual(expect.arrayContaining([expect.objectContaining({ section: 'Business objective', change: 'CHANGED' })]));
    expect(ctxRes.aiChangeSummary).toMatchObject({ changes: ['Raised the lead goal'] });
    expect(ctxRes.recommendations[0]).toMatchObject({ id: recId, initiatives: ['Speed-led search campaign'] });
  });

  it('does not propose another revision while one awaits review', async () => {
    const res = await post(owner, '/strategise/reassess');
    expect(res.body.data).toMatchObject({ decision: 'SKIPPED', taskId: null });
    expect(res.body.data.reason).toMatch(/already awaiting review/);
  });

  it('rejection keeps the approved strategy, records feedback, and the next proposal addresses it', async () => {
    const rev = (await StrategyModel.findOne({ _id: new Types.ObjectId(revisionId), organizationId: oid() }).lean())!;
    const rejected = await owner.agent.post(`/api/v1/ai/strategies/${revisionId}/decision`).set(ORGANIZATION_HEADER, orgId).send({ action: 'reject', version: rev.version, note: 'Goal is too aggressive' });
    expect(rejected.status).toBe(200);
    expect((await StrategyModel.findOne({ _id: new Types.ObjectId(firstId), organizationId: oid() }).lean())!.status).toBe('ACCEPTED');
    expect((await overview()).strategies.find((s) => s.id === revisionId)).toMatchObject({ group: 'DECLINED' });

    let prompt = '';
    provider.handler = (req) => {
      prompt = JSON.stringify(req.messages);
      return reply(JSON.stringify(strategyJson({ businessObjective: 'Increase qualified leads by 15% in 6 months.', changeSummary: { changes: ['Lowered the lead goal'], reasons: ['Reviewer feedback'], evidenceIds: [] } })));
    };
    const res = await post(owner, '/strategise/reassess');
    expect(res.body.data.decision).toBe('REVISION_PROPOSED');
    await waitForTask(owner, res.body.data.taskId);
    expect(prompt).toMatch(/Goal is too aggressive/);
  });

  it('approving a revision supersedes the earlier approval and keeps its record', async () => {
    const pending = (await StrategyModel.findOne({ organizationId: oid(), status: 'PENDING_REVIEW' }).lean())!;
    const res = await owner.agent.post(`/api/v1/ai/strategies/${pending._id}/decision`).set(ORGANIZATION_HEADER, orgId).send({ action: 'accept', version: pending.version });
    expect(res.status).toBe(200);
    const old = (await StrategyModel.findOne({ _id: new Types.ObjectId(firstId), organizationId: oid() }).lean())!;
    expect(old.status).toBe('ARCHIVED');
    expect(String(old.supersededById)).toBe(String(pending._id));
    expect(old.reviewHistory.map((h) => h.to)).toEqual(expect.arrayContaining(['ACCEPTED', 'ARCHIVED'])); // approval record preserved
    const o = await overview();
    expect(o.counts).toMatchObject({ active: 1, superseded: 1 });
    expect(o.strategies.find((s) => s.id === firstId)).toMatchObject({ group: 'SUPERSEDED', supersededById: String(pending._id) });
  });
});

describe('downstream stages and recommendations', () => {
  it('exposes only approved, current direction to Create and Execute', async () => {
    const d = (await get(owner, '/strategise/direction')).body.data;
    expect(d.strategies).toHaveLength(1);
    expect(d.strategies[0].initiatives[0]).toMatchObject({ title: 'Speed-led search campaign', priority: 'HIGH' });
    expect(d.strategies[0].channels[0]).toMatchObject({ channel: 'Search' });
    expect((await get(owner, '/strategise/direction', emptyOrg)).body.data.strategies).toEqual([]);
  });

  it('feeds objective and initiatives into the context Create uses', async () => {
    const actor = await systemActor(oid());
    const result = await new IntelligenceContextService(ctx).collect(actor, { topic: '', sources: ['STRATEGY'] });
    const text = result.items.map((i) => i.text).join('\n');
    expect(text).toMatch(/Objective: Increase qualified leads/);
    expect(text).toMatch(/Initiatives \(priority\): Speed-led search campaign \[high\]/);
  });

  it('keeps recommendations separate from strategies and still approvable on their own', async () => {
    const o = await overview();
    expect(o.recommendations.approved).toBe(1);
    expect(await RecommendationModel.countDocuments({ organizationId: oid() })).toBe(1); // no recommendation was turned into a strategy
    const rec = await get(owner, '/strategise/direction'); // unaffected
    expect(rec.status).toBe(200);
  });

  it('a member cannot claim system-only generation fields on the manual route', async () => {
    provider.handler = () => reply(JSON.stringify(strategyJson()));
    const res = await owner.agent.post('/api/v1/ai/strategies').set(ORGANIZATION_HEADER, orgId).send({ title: 'Manual plan', objective: 'Grow', origin: 'AUTO', assessmentId: String(new Types.ObjectId()), limitations: ['x'] });
    expect(res.status).toBe(202);
    await waitForTask(owner, res.body.data.task.id);
    const s = (await StrategyModel.findOne({ organizationId: oid(), title: 'Manual plan' }).lean())!;
    expect((s.inputs as { origin?: string }).origin).toBe('MANUAL');
    expect(s.status).toBe('DRAFT');
  });
});

describe('failure handling', () => {
  it('a provider failure releases the lock, is shown as failed, and is not retried in a loop', async () => {
    const failing = (await createOrganization(owner, 'Failing Org')).id;
    await seedEvidence(failing);
    provider.handler = () => {
      throw new AiProviderError('UNAVAILABLE', 'Provider is down');
    };
    const res = await post(owner, '/strategise/ensure', {}, failing);
    expect(res.body.data.decision).toBe('GENERATED');
    const task = await waitForTask(owner, res.body.data.taskId, failing);
    expect(task.status).toBe('FAILED');

    const o = await overview(owner, failing);
    expect(o.generation.state).toBe('FAILED');
    const row = await StrategyAssessmentModel.findOne({ organizationId: oid(failing) }).sort({ createdAt: -1 }).lean();
    expect(row).toMatchObject({ decision: 'FAILED', activeKey: null });
    expect(await StrategyModel.countDocuments({ organizationId: oid(failing) })).toBe(0);

    // An immediate automatic retry is held back; a member's explicit reassessment is allowed.
    const again = await post(owner, '/strategise/ensure', {}, failing);
    expect(again.body.data).toMatchObject({ decision: 'SKIPPED', taskId: null });
    provider.handler = () => reply(JSON.stringify(strategyJson()));
    const manual = await post(owner, '/strategise/reassess', {}, failing);
    expect(manual.body.data.decision).toBe('GENERATED');
    await waitForTask(owner, manual.body.data.taskId, failing);
    expect(await StrategyModel.countDocuments({ organizationId: oid(failing) })).toBe(1);
  });

  it('reports that AI is unavailable instead of silently doing nothing', async () => {
    const noAi = (await createOrganization(owner, 'No AI Org')).id;
    await seedEvidence(noAi);
    const registry = ctx.ai.providers;
    const original = registry.target.bind(registry);
    registry.target = async () => null;
    try {
      const res = await post(owner, '/strategise/ensure', {}, noAi);
      expect(res.body.data).toMatchObject({ decision: 'SKIPPED', taskId: null });
      const o = await overview(owner, noAi);
      expect(o.generation.state).toBe('UNAVAILABLE');
    } finally {
      registry.target = original;
    }
  });
});

describe('tenant isolation', () => {
  it('never shows or creates anything across organizations', async () => {
    const theirs = await overview(outsider, otherOrg);
    expect(theirs.strategies).toEqual([]);
    expect(JSON.stringify(theirs)).not.toMatch(/Speed-led search campaign/);
    expect((await get(outsider, '/strategise', orgId)).status).toBeGreaterThanOrEqual(403);
    const mine = await StrategyModel.findOne({ organizationId: oid() }).lean();
    expect((await get(outsider, `/strategise/strategies/${mine!._id}/context`, otherOrg)).status).toBe(404);
    expect(await StrategyAssessmentModel.countDocuments({ organizationId: oid(otherOrg) })).toBe(0);
  });
});
