import { Types } from 'mongoose';
import { beforeAll, describe, expect, it } from 'vitest';
import { ORGANIZATION_HEADER } from '@mp/shared';
import type { CampaignFindingDto } from '@mp/types';
import type { AppContext } from '../src/app-context';
import { createAiModule } from '../src/modules/ai/ai.routes';
import { RecommendationModel } from '../src/modules/ai/models/documents.models';
import { AutopilotRunModel } from '../src/modules/ai/models/runtime.models';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import { systemActor } from '../src/modules/ai/runtime/tenant';
import { AutopilotService } from '../src/modules/ai/runtime/autopilot.service';
import { AiToolRegistry } from '../src/modules/ai/tools/registry';
import { CompetitorModel, CompetitorSnapshotModel, MarketTrendModel } from '../src/modules/intelligence/models';
import { OpportunityService } from '../src/modules/intelligence/opportunities.service';
import { buildApp, buildContext, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();

let ctx: AppContext;
let owner: TestUser;
let autopilot: AutopilotService;
const oid = (id: string) => new Types.ObjectId(id);

const finding = (over: Partial<CampaignFindingDto> & Pick<CampaignFindingDto, 'id' | 'kind'>): CampaignFindingDto => ({
  severity: 'warning',
  title: 'Campaign “Search A” is spending without outcomes',
  campaign: { id: '64b000000000000000000001', name: 'Search A', provider: 'GOOGLE_ADS', currency: 'USD' },
  explanation: {
    what: 'Search A spent 900 USD in the last 30 days with no qualified leads.',
    why: 'Possibly an audience or landing-page mismatch.',
    whyItMatters: 'It is 40% of total spend.',
    evidence: [
      { label: 'Spend (30 days)', value: '900 USD', evidence: 'VERIFIED_FACT', sourceKind: 'CAMPAIGN_DATA', period: { from: '2026-10-01', to: '2026-10-30' } },
      { label: 'Qualified leads', value: '0', evidence: 'CALCULATION', sourceKind: 'CRM' },
    ],
    nextSteps: ['Review targeting and the landing page.'],
    dashboardHelp: [],
    limitations: ['Tracking gaps can hide results.'],
  },
  ...over,
});

/** A synthesizer whose campaign intelligence is fixed, so the behaviour under test is the recommendation logic. */
function synthesizerWith(findings: CampaignFindingDto[], available = true, dataFreshness: string | null = new Date().toISOString()) {
  const service = new OpportunityService(ctx);
  (service as unknown as { campaigns: { analyze: () => Promise<unknown> } }).campaigns = { analyze: async () => ({ available, crmScope: 'ORG', findings, dataFreshness }) };
  return service;
}

async function newOrg(name: string) {
  return oid((await createOrganization(owner, name)).id);
}

beforeAll(async () => {
  const config = testConfig({ AI_TEST_PROVIDER_ENABLED: 'true' });
  ctx = buildContext(config);
  ctx.ai = { providers: new AiProviderRegistry(config.ai, { test: new TestAiProvider() }), search: null };
  const app = buildApp(ctx);
  owner = await registerUser(app, 'Owner');
  autopilot = new AutopilotService(ctx, createAiModule(ctx).orchestrator);
});

describe('evidence → recommendations', () => {
  it('creates one evidence-backed recommendation per finding and never duplicates it', async () => {
    const org = await newOrg('Opp Org');
    const actor = await systemActor(org);
    const first = await synthesizerWith([finding({ id: 'SPEND_WITHOUT_OUTCOMES:111', kind: 'SPEND_WITHOUT_OUTCOMES' })]).synthesize(actor);
    expect(first).toMatchObject({ candidates: 1, created: 1, refreshed: 0 });

    const [rec] = await RecommendationModel.find({ organizationId: org }).lean();
    expect(rec).toMatchObject({ status: 'PENDING_REVIEW', category: 'BUDGET_ALLOCATION', priority: 'HIGH', findingClass: 'YOUR_DATA', dedupeKey: 'campaign:SPEND_WITHOUT_OUTCOMES:111', source: { type: 'INTELLIGENCE' } });
    expect(rec!.proposedAction).toMatch(/Search A/);
    expect(rec!.businessObjective).not.toBe('');
    expect(rec!.nextAction).toEqual({ label: 'Open campaign analysis', href: '/campaigns/64b000000000000000000001' });
    expect(rec!.related).toEqual([{ type: 'CAMPAIGN', id: '64b000000000000000000001', name: 'Search A' }]);
    // Evidence keeps its provenance; the "why" is labelled as a hypothesis, never a fact.
    expect(rec!.evidence).toHaveLength(2);
    expect(rec!.evidence[0]).toMatchObject({ evidenceType: 'VERIFIED_FACT', period: { from: '2026-10-01', to: '2026-10-30' } });
    expect(rec!.assumptions[0]).toMatch(/hypothesis/i);

    const again = await synthesizerWith([finding({ id: 'SPEND_WITHOUT_OUTCOMES:111', kind: 'SPEND_WITHOUT_OUTCOMES' })]).synthesize(actor);
    expect(again).toMatchObject({ created: 0, refreshed: 1 });
    expect(await RecommendationModel.countDocuments({ organizationId: org })).toBe(1);
  });

  it('expires unreviewed recommendations when the evidence disappears, but never touches approved work', async () => {
    const org = await newOrg('Expire Org');
    const actor = await systemActor(org);
    await synthesizerWith([finding({ id: 'DECLINING:1', kind: 'DECLINING' }), finding({ id: 'UNDERPERFORMER:2', kind: 'UNDERPERFORMER' })]).synthesize(actor);
    await RecommendationModel.updateOne({ organizationId: org, dedupeKey: 'campaign:UNDERPERFORMER:2' }, { $set: { status: 'ACCEPTED' } });

    const result = await synthesizerWith([]).synthesize(actor);
    expect(result.expired).toBe(1);
    const byKey = Object.fromEntries((await RecommendationModel.find({ organizationId: org }).lean()).map((r) => [r.dedupeKey, r]));
    expect(byKey['campaign:DECLINING:1']!.status).toBe('EXPIRED');
    expect(byKey['campaign:DECLINING:1']!.history.at(-1)).toMatchObject({ from: 'PENDING_REVIEW', to: 'EXPIRED' });
    expect(byKey['campaign:UNDERPERFORMER:2']!.status).toBe('ACCEPTED');
  });

  it('does not expire campaign recommendations when campaign data is unavailable (a sync gap is not a resolution)', async () => {
    const org = await newOrg('Gap Org');
    const actor = await systemActor(org);
    await synthesizerWith([finding({ id: 'DECLINING:9', kind: 'DECLINING' })]).synthesize(actor);
    expect((await synthesizerWith([], false).synthesize(actor)).expired).toBe(0);
    // Permitted but no data synced, or a stale sync: "no findings" is not a resolution either.
    expect((await synthesizerWith([], true, null).synthesize(actor)).expired).toBe(0);
    expect((await synthesizerWith([], true, new Date(Date.now() - 10 * 86_400_000).toISOString()).synthesize(actor)).expired).toBe(0);
    expect((await RecommendationModel.findOne({ organizationId: org }).lean())!.status).toBe('PENDING_REVIEW');
  });

  it('does not raise a rejected recommendation again within 30 days', async () => {
    const org = await newOrg('Reject Org');
    const actor = await systemActor(org);
    await synthesizerWith([finding({ id: 'DECLINING:5', kind: 'DECLINING' })]).synthesize(actor);
    await RecommendationModel.updateOne({ organizationId: org }, { $set: { status: 'REJECTED' } });
    const result = await synthesizerWith([finding({ id: 'DECLINING:5', kind: 'DECLINING' })]).synthesize(actor);
    expect(result.created).toBe(0);
    expect(await RecommendationModel.countDocuments({ organizationId: org })).toBe(1);
  });

  it('builds competitor and trend recommendations only from sourced observations', async () => {
    const org = await newOrg('Market Org');
    const actor = await systemActor(org);
    const comp = await CompetitorModel.create({ organizationId: org, name: 'Rival Co', normalizedName: 'rival co', status: 'TRACKED', createdBy: new Types.ObjectId(), domains: [], socialHandles: {}, adLibraryPageIds: [], adCountries: [], products: [], markets: [] });
    await CompetitorSnapshotModel.create({ organizationId: org, competitorId: comp._id, kind: 'WEB_SCAN', capturedAt: new Date(), summary: 'Rival launched a student-housing offer.', observations: [], opportunities: [{ text: 'Rival ignores affordability messaging; own it.', basis: 'No affordability claims on their site.', evidence: 'EXTERNAL_RESEARCH' }], ads: [], sources: [{ id: 'S1', title: 'Rival offers page', url: 'https://rival.example/offers', publishedAt: null, retrievedAt: new Date() }], limitations: [], changes: [] });
    const now = new Date();
    const prov = { evidence: 'EXTERNAL_RESEARCH' as const, sourceKind: 'WEB' as const, source: 'Housing report', url: 'https://example.org/report', retrievedAt: now, publishedAt: now, verification: 'UNVERIFIED' as const, confidence: 'MEDIUM' as const, period: null };
    const trend = { organizationId: org, description: 'Demand is up', direction: 'RISING' as const, status: 'ACTIVE' as const, markets: [], whyItMatters: 'Families compare costs', relevance: 'Your audience', opportunity: 'Own the topic', confidence: 'MEDIUM' as const, firstSeenAt: now, lastSeenAt: now, observations: [], version: 0 };
    await MarketTrendModel.create([
      { ...trend, key: 'affordable-housing', title: 'Affordable student housing', contentIdeas: ['Short video: cost of living breakdown'], evidence: [prov] },
      { ...trend, key: 'unsourced', title: 'Unsourced trend', contentIdeas: ['An idea'], evidence: [] },
    ]);

    const result = await synthesizerWith([]).synthesize(actor);
    expect(result.created).toBe(2);
    const recs = await RecommendationModel.find({ organizationId: org }).lean();
    const competitor = recs.find((r) => r.category === 'COMPETITOR')!;
    expect(competitor).toMatchObject({ findingClass: 'SOURCED', confidence: 'MEDIUM' });
    expect(competitor.evidence.some((e) => (e as { url?: string }).url === 'https://rival.example/offers')).toBe(true);
    const content = recs.find((r) => r.category === 'CONTENT')!;
    expect(content.title).toContain('Affordable student housing');
    expect(content.nextAction?.href).toBe('/content-studio/briefs');
    expect(recs.some((r) => r.title.includes('Unsourced'))).toBe(false);
  });
});

describe('recommendation lifecycle (API)', () => {
  it('moves approved work through in progress to completed, and records each step', async () => {
    const orgId = (await createOrganization(owner, 'Lifecycle Org')).id;
    const org = oid(orgId);
    await synthesizerWith([finding({ id: 'DECLINING:7', kind: 'DECLINING' })]).synthesize(await systemActor(org));
    const rec = (await RecommendationModel.findOne({ organizationId: org }).lean())!;
    const decide = (action: string, version: number) => owner.agent.post(`/api/v1/ai/recommendations/${rec._id}/decision`).set(ORGANIZATION_HEADER, orgId).send({ action, version });

    // Work cannot start before approval.
    expect((await decide('start', rec.version)).status).toBe(409);
    const approved = await decide('accept', rec.version);
    expect(approved.status).toBe(200);
    const started = await decide('start', approved.body.data.recommendation.version);
    expect(started.body.data.recommendation.status).toBe('IN_PROGRESS');
    const done = await decide('complete', started.body.data.recommendation.version);
    expect(done.body.data.recommendation.status).toBe('COMPLETED');
    expect(done.body.data.recommendation.history.map((h: { to: string }) => h.to)).toEqual(['ACCEPTED', 'IN_PROGRESS', 'COMPLETED']);
  });
});

describe('autopilot control', () => {
  it('records each cycle, reports status, and never runs two cycles for one organization at once', async () => {
    const org = await newOrg('Control Org');
    const [a, b] = await Promise.all([autopilot.run(org), autopilot.run(org)]);
    expect([a.status, b.status].sort()).toEqual(['locked', 'ok']);
    const status = await autopilot.status(org);
    expect(status).toMatchObject({ enabled: true, aiAvailable: true, running: false });
    expect(status.runs).toHaveLength(1);
    expect(status.runs[0]).toMatchObject({ trigger: 'SCHEDULE', status: 'SUCCEEDED' });
    expect(status.runs[0]!.durationMs).not.toBeNull();
    expect(status.lastSuccessAt).not.toBeNull();
    expect(status.nextRunAt).not.toBeNull();
  });

  it('closes a cycle left running by a crashed worker', async () => {
    const org = await newOrg('Crash Org');
    await AutopilotRunModel.create({ organizationId: org, trigger: 'SCHEDULE', status: 'RUNNING', startedAt: new Date(Date.now() - 3_600_000) });
    await autopilot.tick();
    const [run] = await AutopilotRunModel.find({ organizationId: org, error: { $ne: null } }).lean();
    expect(run).toMatchObject({ status: 'FAILED' });
    expect((await autopilot.status(org)).running).toBe(false);
  });

  it('lets an authorised member rerun on demand, and audits it', async () => {
    const orgId = (await createOrganization(owner, 'Rerun Org')).id;
    const res = await owner.agent.post('/api/v1/ai/autopilot/run').set(ORGANIZATION_HEADER, orgId).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data.autopilot.runs[0]).toMatchObject({ trigger: 'MANUAL' });
    const get = await owner.agent.get('/api/v1/ai/autopilot').set(ORGANIZATION_HEADER, orgId);
    expect(get.body.data.autopilot.enabled).toBe(true);
    const outsider = await registerUser(buildApp(ctx), 'Outsider');
    expect((await outsider.agent.get('/api/v1/ai/autopilot').set(ORGANIZATION_HEADER, orgId)).status).toBeGreaterThanOrEqual(400);
  });
});

describe('chat tools', () => {
  it('lets chat read pending recommendations and autopilot activity, scoped to the organization', async () => {
    const orgA = await newOrg('Chat Org A');
    const orgB = await newOrg('Chat Org B');
    await synthesizerWith([finding({ id: 'DECLINING:11', kind: 'DECLINING', severity: 'critical' })]).synthesize(await systemActor(orgA));
    await autopilot.run(orgA);
    const tools = new AiToolRegistry(ctx);
    const allowed = ['get_recommendations', 'get_autopilot_activity'] as const;

    const a = await tools.run(await systemActor(orgA), allowed, 'get_recommendations', { status: 'pending' });
    expect(a.ok).toBe(true);
    const payload = JSON.parse(a.content) as { count: number; items: Array<{ priority: string; basis: string; evidence: Array<{ label: string }> }> };
    expect(payload.count).toBe(1);
    expect(payload.items[0]).toMatchObject({ priority: 'CRITICAL', basis: 'YOUR_DATA' });
    expect(payload.items[0]!.evidence.length).toBeGreaterThan(0);

    expect((JSON.parse((await tools.run(await systemActor(orgB), allowed, 'get_recommendations', {})).content) as { count: number }).count).toBe(0);
    const activity = JSON.parse((await tools.run(await systemActor(orgA), allowed, 'get_autopilot_activity', {})).content) as Array<{ status: string }>;
    expect(activity.length).toBeGreaterThan(0);
    // Arguments the model invents are refused.
    expect((await tools.run(await systemActor(orgA), allowed, 'get_recommendations', { organizationId: String(orgB) })).error).toBe('INVALID_ARGUMENTS');
  });
});
