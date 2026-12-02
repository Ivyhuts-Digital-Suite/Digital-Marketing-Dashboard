/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are untyped JSON in these HTTP tests */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Readable } from 'node:stream';
import { Types } from 'mongoose';
import { findWorkflow, GOOGLE_LAUNCH_CONFIRMATIONS, ORGANIZATION_HEADER } from '@mp/shared';
import { createApp } from '../src/app';
import { createAppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import type { PageTransport } from '../src/modules/google-campaigns/page-transport';
import { initialSteps } from '../src/modules/objectives/engine';
import { ObjectiveInstanceModel } from '../src/modules/objectives/models';
import { createMailer } from '../src/lib/mailer';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import type { AiGenerateRequest, AiGenerateResult } from '../src/modules/ai/providers/types';
import type { SearchProvider, SearchResult } from '../src/modules/ai/search/search';
import { AdAccountModel, AuditLogModel, CampaignApprovalModel, CampaignModel, ContentItemModel, GoogleCampaignPlanModel, LeadModel, PerformanceMetricModel } from '../src/models';
import { failObjectiveWrite } from './fakes/hold-write';
import { FakeFetch, json } from './fakes/fake-fetch';
import { sourceArticle } from './fakes/source-objective';
import { TEST_TOKEN_KEY, addMember, buildApp, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';
import { sendToDrive } from './fakes/drive-eligibility';

/**
 * Phase 9: the Google Ads / SEM objective. All data is synthetic and the database is isolated. External services are mocked
 * (search, Ivyhuts HTTP, the landing site, the deterministic AI test provider). Nothing talks to Google.
 */
useTestDatabase();

const IVY = 'http://localhost:4321';
const SITE = 'http://localhost:4545';
const PAGE = `${SITE}/rooms`;
const SECURE = 'https://site.example/rooms';
const provider = new TestAiProvider();
const fake = new FakeFetch();
const config = testConfig({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_KEY, AI_TEST_PROVIDER_ENABLED: 'true', AI_MAX_RUNS_PER_HOUR_PER_ORG: '1000' });
const logger = createLogger({ level: 'silent' });
let outbound: string[] = [];
const serviceFetch = ((i: unknown, init?: RequestInit) => {
  outbound.push(String(i));
  return fake.fetch(String(i), init);
}) as typeof fetch;
/** The synthetic landing site: pages are requested through the context's transport, never through the network. */
const site: PageTransport = async (url) => {
  outbound.push(url.toString());
  const found = url.origin === SITE && url.pathname === '/rooms';
  const html = found ? '<html><head><title>Student rooms in Berlin</title><meta name="viewport" content="width=device-width"></head><body><h1>Rooms near campus</h1><p>Send an enquiry. SYNTHETIC page.</p><form></form></body></html>' : 'missing';
  return { status: found ? 200 : 404, headers: { 'content-type': 'text/html' }, body: Readable.from([Buffer.from(html)]) };
};
const ctx = createAppContext({ config, logger, mailer: createMailer(config, logger, undefined, null), serviceFetch, pageCheck: { transport: site, anyPort: (u) => u.origin === SITE }, aiProviders: new AiProviderRegistry(config.ai, { test: provider }) });
const app = buildApp(ctx);
const strictCtx = createAppContext({ config, logger, mailer: createMailer(config, logger, undefined, null), serviceFetch, aiProviders: new AiProviderRegistry(config.ai, { test: provider }) });
const strictApp = createApp(strictCtx);

let owner: TestUser;
let manager: TestUser;
let analyst: TestUser;
let viewer: TestUser;
let rep: TestUser;
let outsider: TestUser;
let orgId: string;
let otherOrg: string;
const oid = () => new Types.ObjectId(orgId);

const as = (u: TestUser, org = orgId) => ({
  get: (p: string) => u.agent.get(`/api/v1${p}`).set(ORGANIZATION_HEADER, org),
  post: (p: string, b?: unknown) => u.agent.post(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  patch: (p: string, b?: unknown) => u.agent.patch(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  put: (p: string, b?: unknown) => u.agent.put(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  delete: (p: string) => u.agent.delete(`/api/v1${p}`).set(ORGANIZATION_HEADER, org),
});

// ── Fakes ────────────────────────────────────────────────────────────────────
let searchResults: SearchResult[] = [];
const fakeSearch: SearchProvider = { id: 'test', async search() { return searchResults; } };
const useSearch = (on: boolean) => (ctx.ai.search = on ? fakeSearch : null);
const webResult = (n: number): SearchResult => ({ title: `Source ${n}`, url: `https://news${n}.example/article`, domain: `news${n}.example`, content: `Students search for rooms in Berlin months ahead, report ${n}.`, publishedAt: null, score: 0.9 } as SearchResult);
fake.on((r) => r.url.origin === IVY && r.url.pathname === '/api/search-data', () => json({ ok: true, data: { countries: [{ name: 'Germany', cityCount: 1, aliases: [] }], cities: [{ name: 'Berlin', country: 'Germany' }], universities: [] } }));
fake.on((r) => r.url.origin === IVY && r.url.pathname === '/api/country-listings', () => json({ ok: true, status: 'complete', residences: [{ propertyId: 'p1', propertyName: 'House 1', slug: 'house-1', city: 'Berlin', country: 'Germany', price: { amount: 210, currency: 'EUR' }, priceDuration: 'week' }] }));

const reply = (text: string): AiGenerateResult => ({ text, toolCalls: [], usage: { inputTokens: 200, outputTokens: 100 }, stopReason: 'end', raw: null, model: 'test-model' });
const aiStrategy = (over: Record<string, unknown> = {}) => ({
  campaignGoal: 'Collect enquiries', goal: 'LEADS', businessObjective: 'More enquiries', searchIntent: 'TRANSACTIONAL', funnelStage: 'CONVERSION', primaryService: 'Listings', offer: 'Browse rooms', valueProposition: 'One place', coreMessage: 'Start early', conversionAction: 'Enquiry', keywordThemes: ['student rooms'], brandStrategy: 'Own the brand', competitorConsiderations: 'Observe only',
  assumptions: ['Not proven'], risks: ['Housing rules'], missingInformation: [], evidenceRefs: ['E1', 'E99'], ...over,
});
let prompts: AiGenerateRequest[] = [];
let failAi = false;
let outputs: Record<string, unknown> = {};
const defaults: Record<string, () => unknown> = {
  google_strategy: () => aiStrategy(),
  google_keywords: () => ({ keywords: [{ text: 'student rooms for rent', intent: 'TRANSACTIONAL', funnel: 'CONVERSION', matchType: 'PHRASE', topic: 'Rooms', reason: 'Booking' }, { text: 'bad!keyword', intent: 'COMMERCIAL', funnel: 'CONVERSION', matchType: 'BROAD', topic: '', reason: '' }], notes: [] }),
  google_negatives: () => ({ negatives: [{ text: 'jobs', matchType: 'BROAD', reason: 'Irrelevant' }, { text: 'student rooms berlin', matchType: 'EXACT', reason: 'Already planned' }], notes: [] }),
  google_ad: () => ({ headlines: ['Compare Student Housing', 'This suggested headline is much too long to fit', 'Hurry up!'], descriptions: ['Browse student accommodation in one place.'], notes: [] }),
};
provider.handler = (req) => {
  prompts.push(req);
  if (failAi) throw new Error('provider down');
  const name = req.responseSchema?.name ?? '';
  return reply(JSON.stringify(outputs[name] ?? defaults[name]?.() ?? {}));
};

async function until(fn: () => Promise<boolean>) {
  for (let i = 0; i < 300; i += 1) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('did not settle');
}
const ok = async (p: PromiseLike<{ status: number; body: any }>, status = 200) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body.data;
};
const TARGET = { runLocations: ['India'], aboutLocations: ['Germany', 'Berlin'], intake: 'September' };
const obj = async (id: string, user = manager) => (await as(user).get(`/objectives/${id}`)).body.data.objective;
const step = (o: any, id: string) => o.steps.find((s: any) => s.id === id);
const plan = async (id: string, user = manager) => (await as(user).get(`/google-campaigns/${id}/plan`)).body.data;
async function newObjective(user = manager) {
  const gen = await ok(as(user).post('/google-campaigns/opportunities/generate', TARGET), 201);
  const opp = gen.items.find((i: any) => i.themeId === 'accommodation' && i.city === 'Berlin') ?? gen.items[0];
  const res = await ok(as(user).post(`/google-campaigns/opportunities/${opp.id}/objective`), 201);
  return { id: res.objective.id as string, opp };
}
const waitStrategy = async (id: string) => {
  let meta: any;
  await until(async () => ((meta = (await as(manager).get(`/google-campaigns/${id}/strategy/status`)).body.data.meta), meta?.status !== 'PENDING'));
  return meta;
};
const waitProposal = async (id: string, proposalId: string) => {
  let p: any;
  await until(async () => ((p = (await as(manager).get(`/google-campaigns/${id}/proposals`)).body.data.items.find((x: any) => x.id === proposalId)), p.status !== 'PENDING'));
  return p;
};

type Part = 'strategy' | 'keywords' | 'grouping' | 'audience' | 'budget' | 'landing' | 'ads' | 'configuration';
const bodyKey: Record<Part, string> = { strategy: 'strategy', keywords: 'keywords', grouping: 'grouping', audience: 'audience', budget: 'budget', landing: 'pages', ads: 'ads', configuration: 'configuration' };
const put = async (id: string, part: Part, value: unknown, user = manager) => {
  const current = (await plan(id, user))[part]?.version ?? 0;
  return as(user).put(`/google-campaigns/${id}/${part}`, { [bodyKey[part]]: value, version: current });
};
const strategyBody = (over: Record<string, unknown> = {}) => ({ campaignGoal: 'Collect enquiries', goal: 'LEADS', businessObjective: 'More enquiries', market: 'Berlin', audience: 'Students', geographicTarget: 'Berlin', searchIntent: 'TRANSACTIONAL', funnelStage: 'CONVERSION', primaryService: 'Listings', offer: 'Browse rooms', valueProposition: 'One place', coreMessage: 'Start early', landingPageUrl: SECURE, conversionAction: 'Enquiry form', keywordThemes: [], brandStrategy: '', competitorConsiderations: '', assumptions: [], risks: [], missingInformation: [], ...over });
const kw = (id: string, text: string, over: Record<string, unknown> = {}) => ({ id, text, intent: 'TRANSACTIONAL', topic: 'Rooms', funnel: 'CONVERSION', market: 'Berlin', language: 'English', matchType: 'PHRASE', destinationUrl: '', notes: '', evidence: '', source: 'MANUAL', ...over });
const groupingBody = (negatives: unknown[] = [{ id: 'n1', text: 'jobs', matchType: 'BROAD', level: 'CAMPAIGN', groupKey: '', reason: 'Irrelevant' }]) => ({ groups: [{ key: 'g1', name: 'Rooms', theme: 'Rooms', intent: 'TRANSACTIONAL', funnel: 'CONVERSION', geo: 'Berlin', keywordIds: ['k1', 'k2'] }], negatives });
const audienceBody = (over: Record<string, unknown> = {}) => ({ locations: [{ type: 'CITY', value: 'Berlin' }], presence: 'PRESENCE', languages: ['English'], segments: [], excludedAgeRanges: [], excludedGenders: [], funnelStage: 'CONVERSION', retargeting: '', notes: '', ...over });
const budgetBody = (over: Record<string, unknown> = {}) => ({ currency: 'EUR', budgetType: 'DAILY', amount: 20, startDate: '2030-03-01', endDate: '2030-03-14', allocations: [{ key: 'g1', name: 'Rooms', sharePct: 100 }], scenarios: [], rationale: 'Test the offer for two weeks before the intake.', assumptions: [], risks: ['Costs are unknown before launch.'], ...over });
const pageBody = (over: Record<string, unknown> = {}) => ({ key: 'p1', url: SECURE, title: 'Rooms', objective: 'Collect enquiries', conversionAction: 'Enquiry form', cta: 'Send enquiry', content: [], ...over });
const adBody = (over: Record<string, unknown> = {}) => ({ key: 'ad1', groupKey: 'g1', name: 'Ad one', headlines: ['Student Rooms Berlin', 'Rooms Near Campus', 'Send An Enquiry'].map((text) => ({ text, pin: null })), descriptions: ['Browse student rooms before you arrive.', 'Send an enquiry for the room you like.'].map((text) => ({ text, pin: null })), finalUrl: SECURE, path1: 'rooms', path2: 'berlin', claimsEvidence: '', ...over });
const configBody = (over: Record<string, unknown> = {}, group: Record<string, unknown> = {}) => ({
  campaign: { name: 'Berlin student rooms', type: 'SEARCH', goal: 'LEADS', networks: { searchPartners: false, display: false }, bidding: { strategy: 'MAXIMIZE_CLICKS', targetCpa: null, targetRoasPct: null, maxCpc: null }, restrictedCategory: 'HOUSING', categoryReason: '', schedule: { startDate: '2030-03-01', endDate: '2030-03-14', notes: '' }, conversion: { action: 'Enquiry form', tracking: 'PLANNED' }, tracking: { source: 'google', medium: 'cpc', campaign: 'berlin', content: '', term: '' }, notes: '', ...over },
  adGroups: [{ groupKey: 'g1', maxCpc: null, biddingNote: '', audienceNote: '', landingKey: 'p1', ...group }],
});

/** An objective with a complete, blocker-free draft. */
async function drafted(user = manager) {
  const o = await newObjective(user);
  await ok(put(o.id, 'strategy', strategyBody(), user));
  await ok(put(o.id, 'keywords', [kw('k1', 'student rooms berlin'), kw('k2', 'student accommodation berlin', { matchType: 'EXACT' })], user));
  await ok(put(o.id, 'grouping', groupingBody(), user));
  await ok(put(o.id, 'audience', audienceBody(), user));
  await ok(put(o.id, 'budget', budgetBody(), user));
  await ok(put(o.id, 'landing', [pageBody()], user));
  await ok(put(o.id, 'ads', [adBody()], user));
  await ok(put(o.id, 'configuration', configBody(), user));
  return o;
}
const pendingReview = async (id: string) => (await obj(id)).reviews.find((r: any) => r.status === 'PENDING');
const decide = async (id: string, user: TestUser, decision: 'APPROVE' | 'REJECT' = 'APPROVE', comment?: string) => as(user).post(`/objectives/${id}/reviews/${(await pendingReview(id)).id}/decision`, { decision, ...(comment && { comment }) });
async function reviewed() {
  const o = await drafted();
  await ok(as(manager).post(`/google-campaigns/${o.id}/review/request`, {}));
  await ok(decide(o.id, owner));
  return o;
}
async function budgetApproved() {
  const o = await reviewed();
  await ok(as(manager).post(`/google-campaigns/${o.id}/budget-approval/request`, {}));
  const version = (await plan(o.id)).budget.version;
  await ok(as(owner).post(`/google-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: version }));
  await ok(decide(o.id, owner, 'APPROVE', 'Within plan'));
  return o;
}

beforeAll(async () => {
  [owner, manager, analyst, viewer, rep, outsider] = (await Promise.all(['G Owner', 'G Manager', 'G Analyst', 'G Viewer', 'G Rep', 'G Outsider'].map((n) => registerUser(app, n)))) as [TestUser, TestUser, TestUser, TestUser, TestUser, TestUser];
  orgId = (await createOrganization(owner, 'Google Org')).id;
  otherOrg = (await createOrganization(outsider, 'Other Google Org')).id;
  await addMember(owner, orgId, manager, 'MARKETING_MANAGER');
  await addMember(owner, orgId, analyst, 'MARKETING_ANALYST');
  await addMember(owner, orgId, viewer, 'VIEWER');
  await addMember(owner, orgId, rep, 'SALES_REPRESENTATIVE');
  await ok(owner.agent.put('/api/v1/settings/services/ivyhutsInsight').set(ORGANIZATION_HEADER, orgId).send({ values: { baseUrl: IVY }, secrets: {} }));
  await ok(owner.agent.post('/api/v1/settings/services/ivyhutsInsight/test').set(ORGANIZATION_HEADER, orgId));
});
beforeEach(() => {
  prompts = [];
  failAi = false;
  outputs = {};
  outbound = [];
  searchResults = [webResult(1), webResult(2)];
  useSearch(true);
});

describe('workflow and opportunities', () => {
  it('creates objectives on version 2 with the fourteen steps', async () => {
    const o = await newObjective();
    const full = await obj(o.id);
    expect(full.steps).toHaveLength(14);
    expect(step(full, 'opportunity').output.opportunity.id).toBe(o.opp.id);
  });

  it('states what is unknown and never estimates demand, volume, cost or conversions', async () => {
    const res = await ok(as(manager).post('/google-campaigns/opportunities/generate', { runLocations: ['India'], aboutLocations: ['Ireland'] }), 201);
    expect(res.items.length).toBeGreaterThan(3);
    for (const o of res.items) {
      expect(o).toMatchObject({ status: 'NEW', campaignType: 'SEARCH', intent: expect.any(String), goal: expect.any(String), suggestion: expect.any(String), hasPerformanceEvidence: false });
      expect(o.limitations.join(' ')).toMatch(/No keyword data provider is connected/);
      expect(o.missing.join(' ')).toMatch(/No synchronized Google Ads performance/);
      expect(JSON.stringify(o)).not.toMatch(/search volume of|monthly searches|expected (leads|clicks|conversions)|avg\.? cpc/i);
    }
  });

  it('uses synchronized results, past search terms, permitted leads and approved content as evidence', async () => {
    const account = new Types.ObjectId();
    const campaign = new Types.ObjectId();
    await AdAccountModel.collection.insertOne({ _id: account, organizationId: oid(), integrationId: new Types.ObjectId(), provider: 'GOOGLE_ADS', externalId: '555', name: 'SYNTHETIC Google account', currency: 'EUR', selected: true, archivedAt: null, performanceSync: { lastSuccessfulAt: new Date() }, sync: {} });
    await CampaignModel.collection.insertOne({ _id: campaign, organizationId: oid(), integrationId: new Types.ObjectId(), adAccountId: account, provider: 'GOOGLE_ADS', externalId: '700', name: 'SYNTHETIC past search campaign', status: 'PAUSED', channelType: 'SEARCH', providerData: {}, lastSyncedAt: new Date(), removedAt: null });
    const days = Array.from({ length: 20 }, (_, i) => new Date(Date.now() - (i + 2) * 86_400_000).toISOString().slice(0, 10));
    const row = (date: string, level: string, entity: string, name: string | null) => ({ organizationId: oid(), integrationId: new Types.ObjectId(), adAccountId: account, provider: 'GOOGLE_ADS', level, date, currency: 'EUR', campaignId: campaign, campaignExternalId: '700', adGroupExternalId: level === 'CAMPAIGN' ? null : '701', adExternalId: null, entityExternalId: entity, entityName: name, breakdownType: null, breakdownValue: null, metrics: { spendMicros: 10_000_000, leadSpendMicros: 0, valueSpendMicros: 0, impressions: 1_000, clicks: 20, conversions: 2, conversionValueMicros: 50_000_000, leads: 2, reach: null }, source: { apiVersion: 'test', syncRunId: new Types.ObjectId(), fetchedAt: new Date() } });
    await PerformanceMetricModel.collection.insertMany(days.flatMap((d) => [row(d, 'CAMPAIGN', '700', null), row(d, 'KEYWORD', '701~1', 'student rooms berlin [phrase]'), row(d, 'SEARCH_TERM', '701~abc', 'rooms for students berlin')]));
    await LeadModel.collection.insertOne({ organizationId: oid(), receivedAt: new Date(), status: 'NEW', createdAt: new Date() });
    await ContentItemModel.create({ organizationId: oid(), type: 'BLOG', platform: 'BLOG', format: 'BLOG_ARTICLE', purpose: 'EDUCATIONAL', title: 'SYNTHETIC Berlin guide', searchText: 'berlin guide', status: 'PUBLISHED', body: {}, version: 1, language: 'en', createdBy: new Types.ObjectId(), ownerId: new Types.ObjectId() } as never);
    const berlin = (await ok(as(manager).post('/google-campaigns/opportunities/generate', TARGET), 201)).items.find((i: any) => i.city === 'Berlin' && i.themeId === 'accommodation');
    expect(berlin.evidence.map((e: any) => e.kind)).toEqual(expect.arrayContaining(['PERFORMANCE', 'SEARCH_TERMS', 'CRM', 'IVYHUTS', 'CONTENT']));
    expect(berlin.related.some((r: any) => r.kind === 'Blog')).toBe(true);
    expect(berlin.evidence.find((e: any) => e.kind === 'SEARCH_TERMS').note).toMatch(/not search volume/);
  });

  it('filters, sorts, dismisses, restores, attaches and keeps history', async () => {
    const gen = await ok(as(manager).post('/google-campaigns/opportunities/generate', TARGET), 201);
    const list = await ok(as(manager).get('/google-campaigns/opportunities?city=Berlin&intent=INFORMATIONAL&sort=title'));
    expect(list.items.length).toBeGreaterThan(0);
    expect(list.items.every((i: any) => i.city === 'Berlin' && i.intent === 'INFORMATIONAL')).toBe(true);
    const first = gen.items[0];
    await ok(as(manager).patch(`/google-campaigns/opportunities/${first.id}`, { status: 'DISMISSED' }));
    expect((await ok(as(manager).get('/google-campaigns/opportunities?limit=50'))).items.some((i: any) => i.id === first.id)).toBe(false);
    await ok(as(manager).patch(`/google-campaigns/opportunities/${first.id}`, { status: 'NEW' }));
    const blank = await ok(as(manager).post('/objectives', { type: 'GOOGLE_ADS', title: 'Blank' }), 201);
    await ok(as(manager).post(`/google-campaigns/opportunities/${first.id}/attach`, { objectiveId: blank.objective.id }));
    expect(step(await obj(blank.objective.id), 'opportunity').output.opportunityId).toBe(first.id);
    expect(list.batches.length).toBeGreaterThan(1);
  });
});

describe('version 1 objectives', () => {
  /** An objective as it was created before version 2 existed. */
  async function versionOne(user = manager) {
    const created = await ok(as(user).post('/objectives', { type: 'GOOGLE_ADS', title: 'An older campaign' }), 201);
    const def = findWorkflow('google-ads', 1)!;
    await ObjectiveInstanceModel.updateOne({ _id: created.objective.id, organizationId: oid() }, { $set: { workflow: { key: def.key, version: def.version, label: def.label }, steps: initialSteps(def), currentStepId: def.steps[0]!.id } });
    return created.objective.id as string;
  }

  it('accepts an attached opportunity without losing its notes or changing its workflow', async () => {
    const id = await versionOne();
    await ok(as(manager).patch(`/objectives/${id}/steps/opportunity`, { output: { notes: 'Written before attaching' } }));
    const opp = (await ok(as(manager).post('/google-campaigns/opportunities/generate', TARGET), 201)).items[0];
    await ok(as(manager).post(`/google-campaigns/opportunities/${opp.id}/attach`, { objectiveId: id }));
    await ok(as(manager).post(`/google-campaigns/opportunities/${opp.id}/attach`, { objectiveId: id }));
    const full = await obj(id);
    expect(full.workflow.version).toBe(1);
    expect(full.steps.map((s: any) => s.id)).toContain('keyword-research');
    expect(step(full, 'opportunity').output).toMatchObject({ notes: 'Written before attaching', opportunityId: opp.id, opportunity: { id: opp.id } });
    expect(step(full, 'opportunity').evidence.map((e: any) => e.label)).toEqual([`Search opportunity: ${opp.title}`.slice(0, 200)]);
    // The planning API still covers the current workflow only, and the old workflow completes as before.
    expect((await as(manager).get(`/google-campaigns/${id}/plan`)).status).toBe(404);
    await ok(as(manager).post(`/objectives/${id}/steps/opportunity/complete`, {}));
  });

  it('keeps permissions, tenancy and objective types on version 1 attachment', async () => {
    const id = await versionOne();
    const opp = (await ok(as(manager).post('/google-campaigns/opportunities/generate', TARGET), 201)).items[0];
    expect((await as(viewer).post(`/google-campaigns/opportunities/${opp.id}/attach`, { objectiveId: id })).status).toBe(403);
    expect((await as(rep).post(`/google-campaigns/opportunities/${opp.id}/attach`, { objectiveId: id })).status).toBe(403);
    expect((await as(outsider, otherOrg).post(`/google-campaigns/opportunities/${opp.id}/attach`, { objectiveId: id })).status).toBe(404);
    const meta = await ok(as(manager).post('/objectives', { type: 'META_CAMPAIGN', title: 'Not Google' }), 201);
    expect((await as(manager).post(`/google-campaigns/opportunities/${opp.id}/attach`, { objectiveId: meta.objective.id })).status).toBe(404);
  });
});

describe('research and strategy', () => {
  it('starts linked research once and explains that keyword metrics are unavailable', async () => {
    const o = await newObjective();
    const r = await ok(as(manager).post(`/google-campaigns/${o.id}/research`), 202);
    expect(r.started.map((s: any) => s.type)).toEqual(expect.arrayContaining(['CITY', 'KEYWORD', 'SEARCH_INTENT', 'COMPETITOR']));
    expect(r.skipped.find((s: any) => s.type === 'KEYWORD_METRICS').reason).toMatch(/not available/);
    expect(step(await obj(o.id), 'research').output.researchSessionIds.length).toBe(r.started.length);
    expect((await ok(as(manager).post(`/google-campaigns/${o.id}/research`), 202)).started).toEqual([]);
  });

  it('generates a strategy from evidence, keeps only real evidence ids and lists unknowns', async () => {
    const o = await newObjective();
    await ok(as(manager).post(`/google-campaigns/${o.id}/research`), 202);
    await ok(as(manager).post(`/google-campaigns/${o.id}/strategy/generate`), 202);
    expect(await waitStrategy(o.id)).toMatchObject({ status: 'DONE' });
    const p = await plan(o.id);
    expect(p.strategy.version).toBe(1);
    expect(p.strategy.value.missingInformation.join(' ')).toMatch(/search volume, cost per click and competition are unknown/);
    expect(p.strategy.value.landingPageUrl).toBe('');
    expect(p.strategy.evidence.every((e: any) => e.refId)).toBe(true);
    expect(JSON.stringify(prompts[0])).toMatch(/never state or estimate search volume/);
    expect((await obj(o.id)).deliverables.some((d: any) => d.stepId === 'strategy')).toBe(true);
  });

  it('edits, versions, restores, regenerates one part, attaches research and recovers from failure', async () => {
    const o = await newObjective();
    await ok(as(manager).post(`/google-campaigns/${o.id}/research`), 202);
    failAi = true;
    await ok(as(manager).post(`/google-campaigns/${o.id}/strategy/generate`), 202);
    expect(await waitStrategy(o.id)).toMatchObject({ status: 'FAILED' });
    failAi = false;
    await ok(put(o.id, 'strategy', strategyBody()));
    expect((await put(o.id, 'strategy', strategyBody())).status).toBe(200);
    expect((await as(manager).put(`/google-campaigns/${o.id}/strategy`, { strategy: strategyBody(), version: 1 })).status).toBe(409);
    outputs.google_strategy = aiStrategy({ offer: 'A regenerated offer', coreMessage: 'Ignored message' });
    await ok(as(manager).post(`/google-campaigns/${o.id}/strategy/generate`, { section: 'offer' }), 202);
    expect(await waitStrategy(o.id)).toMatchObject({ status: 'DONE' });
    let p = await plan(o.id);
    expect(p.strategy.value).toMatchObject({ offer: 'A regenerated offer', coreMessage: 'Start early', landingPageUrl: SECURE });
    p = await ok(as(manager).post(`/google-campaigns/${o.id}/restore`, { part: 'strategy', versionNumber: 1 }));
    expect(p.strategy.value.offer).toBe('Browse rooms');
    const session = p.research[0].id;
    p = await ok(as(manager).put(`/google-campaigns/${o.id}/strategy/evidence`, { sessionIds: [session] }));
    expect(p.strategy.evidence.some((e: any) => e.sessionId === session)).toBe(true);
    expect((await as(manager).put(`/google-campaigns/${o.id}/strategy/evidence`, { sessionIds: [String(new Types.ObjectId())] })).status).toBe(400);
  });
});

describe('strategy generation reports failed writes', () => {
  it('is failed, not done, when the deliverable cannot be registered, and a new attempt recovers', async () => {
    const o = await newObjective();
    const fault = failObjectiveWrite('addDeliverable', 'strategy');
    try {
      await ok(as(manager).post(`/google-campaigns/${o.id}/strategy/generate`), 202);
      expect((await waitStrategy(o.id)).status).toBe('FAILED');
      expect(fault.happened()).toBe(true);
      expect(step(await obj(o.id), 'strategy').output.strategy).toBeUndefined();
    } finally {
      fault.restore();
    }
    await ok(as(manager).post(`/google-campaigns/${o.id}/strategy/generate`), 202);
    expect((await waitStrategy(o.id)).status).toBe('DONE');
    expect((await obj(o.id)).deliverables.filter((d: any) => d.stepId === 'strategy')).toHaveLength(1);
  });
});

describe('keywords, groups and negatives', () => {
  it('saves keywords as versions, refuses invalid ones and shows no metrics', async () => {
    const o = await newObjective();
    const p = await ok(put(o.id, 'keywords', [kw('k1', 'student rooms berlin')]));
    expect(p.keywords.version).toBe(1);
    expect(p.keywordMetricsNote).toMatch(/not available/);
    expect(JSON.stringify(p.keywords)).not.toMatch(/volume|cpc|competition/i);
    expect((await put(o.id, 'keywords', [kw('k1', 'rooms!')])).status).toBe(400);
    expect((await put(o.id, 'keywords', [{ ...kw('k1', 'rooms'), searchVolume: 1000 }])).status).toBe(400);
  });

  it('imports CSV, reports rejected lines and ignores metric columns', async () => {
    const o = await newObjective();
    const csv = 'Keyword,Match type,Avg. monthly searches,CPC,Intent\n"[student flats berlin]",,5400,2.10,Transactional\nrooms!,Broad,1,1,\nstudent flats berlin,Exact,2,2,\n=HYPERLINK(1),Broad,,,\nstudent halls,Broad,10,1,Informational\n';
    const r = await ok(as(manager).post(`/google-campaigns/${o.id}/keywords/import`, { csv, version: 0 }), 201);
    expect(r.imported).toBe(2);
    expect(r.ignoredColumns).toEqual(['Avg. monthly searches', 'CPC']);
    expect(r.rejected.map((x: any) => x.line)).toEqual([3, 4, 5]);
    expect(r.workspace.keywords.value.map((k: any) => [k.text, k.matchType, k.intent, k.source])).toEqual([['student flats berlin', 'EXACT', 'TRANSACTIONAL', 'IMPORT'], ['student halls', 'BROAD', 'INFORMATIONAL', 'IMPORT']]);
    expect(JSON.stringify(r.workspace.keywords)).not.toContain('5400');
    expect((await as(manager).post(`/google-campaigns/${o.id}/keywords/import`, { csv: 'keyword\nrooms!', version: 1 })).status).toBe(400);
    expect((await as(manager).post(`/google-campaigns/${o.id}/keywords/import`, { csv: 'x'.repeat(250_000), version: 1 })).status).toBe(400);
  });

  it('proposes template and AI keywords that change nothing until applied', async () => {
    const o = await newObjective();
    const t = await ok(as(manager).post(`/google-campaigns/${o.id}/keywords/ideas`, { source: 'INTENT_THEME' }), 202);
    let proposal = await waitProposal(o.id, t.proposalId);
    expect(proposal).toMatchObject({ status: 'READY', source: 'INTENT_THEME' });
    expect((await plan(o.id)).keywords).toBeNull();
    let p = await ok(as(manager).post(`/google-campaigns/${o.id}/proposals/${t.proposalId}`, { decision: 'APPLY', items: [0, 1], version: 0 }));
    expect(p.keywords.value.map((k: any) => k.source)).toEqual(['INTENT_THEME', 'INTENT_THEME']);
    expect((await as(manager).post(`/google-campaigns/${o.id}/proposals/${t.proposalId}`, { decision: 'APPLY', items: [2], version: 1 })).status).toBe(409);
    const ai = await ok(as(manager).post(`/google-campaigns/${o.id}/keywords/ideas`, { source: 'CONTEXT' }), 202);
    proposal = await waitProposal(o.id, ai.proposalId);
    expect(proposal.items.map((i: any) => i.text)).toEqual(['student rooms for rent']);
    expect(proposal.notes.join(' ')).toMatch(/left out/);
    p = await ok(as(manager).post(`/google-campaigns/${o.id}/proposals/${ai.proposalId}`, { decision: 'REJECT' }));
    expect(p.keywords.value).toHaveLength(2);
    failAi = true;
    const bad = await ok(as(manager).post(`/google-campaigns/${o.id}/keywords/ideas`, { source: 'CONTEXT' }), 202);
    expect(await waitProposal(o.id, bad.proposalId)).toMatchObject({ status: 'FAILED' });
  });

  it('draws page and competitor ideas only from what was actually read', async () => {
    const o = await newObjective();
    expect((await as(manager).post(`/google-campaigns/${o.id}/keywords/ideas`, { source: 'LANDING_PAGE' })).status).toBe(409);
    expect((await as(manager).post(`/google-campaigns/${o.id}/keywords/ideas`, { source: 'COMPETITOR' })).status).toBe(409);
    await ok(put(o.id, 'landing', [pageBody({ url: PAGE })]));
    await ok(as(manager).post(`/google-campaigns/${o.id}/landing/check`, { url: PAGE }));
    prompts = [];
    const r = await ok(as(manager).post(`/google-campaigns/${o.id}/keywords/ideas`, { source: 'LANDING_PAGE' }), 202);
    expect(await waitProposal(o.id, r.proposalId)).toMatchObject({ status: 'READY' });
    expect(JSON.stringify(prompts)).toContain('Rooms near campus');
  });

  it('groups keywords, keeps negatives local, applies AI negatives only on request and flags conflicts', async () => {
    const o = await newObjective();
    await ok(put(o.id, 'keywords', [kw('k1', 'student rooms berlin'), kw('k2', 'student accommodation berlin')]));
    expect((await put(o.id, 'grouping', { ...groupingBody(), groups: [{ ...groupingBody().groups[0], keywordIds: ['nope'] }] })).status).toBe(400);
    let p = await ok(put(o.id, 'grouping', groupingBody([{ id: 'n1', text: 'rooms', matchType: 'BROAD', level: 'AD_GROUP', groupKey: 'g1', reason: '' }])));
    expect(p.conflicts.map((c: any) => c.keyword)).toEqual(['student rooms berlin']);
    expect(p.checks.find((c: any) => c.id === 'conflicts')).toMatchObject({ ok: false, severity: 'BLOCKER' });
    p = await ok(put(o.id, 'grouping', groupingBody()));
    expect(p.conflicts).toEqual([]);
    const ai = await ok(as(manager).post(`/google-campaigns/${o.id}/negatives/ideas`), 202);
    const proposal = await waitProposal(o.id, ai.proposalId);
    expect(proposal.items.map((i: any) => i.text)).toEqual([]);
    outputs.google_negatives = { negatives: [{ text: 'salary', matchType: 'BROAD', reason: 'Jobs' }], notes: [] };
    const again = await ok(as(manager).post(`/google-campaigns/${o.id}/negatives/ideas`), 202);
    await waitProposal(o.id, again.proposalId);
    expect((await plan(o.id)).grouping.value.negatives).toHaveLength(1);
    p = await ok(as(manager).post(`/google-campaigns/${o.id}/proposals/${again.proposalId}`, { decision: 'APPLY', items: [0], version: p.grouping.version }));
    expect(p.grouping.value.negatives.map((n: any) => [n.text, n.level, n.source])).toEqual([['jobs', 'CAMPAIGN', 'MANUAL'], ['salary', 'CAMPAIGN', 'AI']]);
  });

  it('shows past account keywords as past performance, not research', async () => {
    const o = await newObjective();
    const r = await ok(as(manager).get(`/google-campaigns/${o.id}/account-terms`));
    expect(r.keywords[0]).toMatchObject({ text: 'student rooms berlin', matchType: 'PHRASE', clicks: 400 });
    expect(r.searchTerms[0].text).toBe('rooms for students berlin');
    expect(r.note).toMatch(/not search volume/);
  });
});

describe('audience, budget, landing pages and ads', () => {
  it('refuses sensitive targeting and labels references as proposed', async () => {
    const o = await newObjective();
    expect((await put(o.id, 'audience', audienceBody({ retargeting: 'People with a disability' }))).status).toBe(400);
    const p = await ok(put(o.id, 'audience', audienceBody({ segments: [{ label: 'Past visitors', kind: 'REMARKETING' }] })));
    expect(p.audience.value.segments[0]).toMatchObject({ status: 'PROPOSED', mode: 'OBSERVATION' });
    expect(p.checks.find((c: any) => c.id === 'segments')).toMatchObject({ ok: false, severity: 'WARNING' });
  });

  it('calculates totals and scenarios and forecasts only from history or a labelled assumption', async () => {
    const o = await newObjective();
    let p = await ok(put(o.id, 'budget', budgetBody({ scenarios: [{ name: 'More', budgetType: 'DAILY', amount: 35, days: 14 }] })));
    expect(p.budgetSummary).toMatchObject({ totalMinor: 28_000, days: 14, scenarios: [{ totalMinor: 49_000 }] });
    expect(p.forecast.map((l: any) => l.source)).toEqual(['ACCOUNT_HISTORY', 'ACCOUNT_HISTORY', 'ACCOUNT_HISTORY']);
    p = await ok(put(o.id, 'budget', budgetBody({ currency: 'GBP' })));
    expect(p.forecast.every((l: any) => !l.available)).toBe(true);
    p = await ok(put(o.id, 'budget', budgetBody({ currency: 'GBP', assumedMetrics: { cpc: 2, ctrPct: 5, conversionRatePct: 10 } })));
    expect(p.forecast.map((l: any) => [l.value, l.source])).toEqual([[140, 'YOUR_ASSUMPTION'], [2800, 'YOUR_ASSUMPTION'], [14, 'YOUR_ASSUMPTION']]);
    expect((await put(o.id, 'budget', budgetBody({ endDate: '2029-01-01' }))).status).toBe(400);
  });

  it('checks only saved pages, records what was seen and never claims more', async () => {
    const o = await newObjective();
    let p = await ok(put(o.id, 'landing', [pageBody({ url: PAGE }), pageBody({ key: 'p2', url: `${SITE}/gone` })]));
    expect(p.pageChecks).toEqual([]);
    expect(p.checks.find((c: any) => c.id === 'checked:p1').detail).toMatch(/Not checked/);
    outbound = [];
    expect((await as(manager).post(`/google-campaigns/${o.id}/landing/check`, { url: 'http://localhost:4545/other' })).status).toBe(400);
    expect(outbound).toEqual([]);
    p = await ok(as(manager).post(`/google-campaigns/${o.id}/landing/check`, { url: PAGE }));
    expect(p.pageChecks[0]).toMatchObject({ ok: true, status: 200, title: 'Student rooms in Berlin', hasViewport: true });
    expect(p.pageChecks[0]).not.toHaveProperty('excerpt');
    p = await ok(as(manager).post(`/google-campaigns/${o.id}/landing/check`, { url: `${SITE}/gone` }));
    expect(p.checks.find((c: any) => c.id === 'checked:p2')).toMatchObject({ ok: false, severity: 'BLOCKER' });
    expect((await put(o.id, 'landing', [pageBody({ content: [{ kind: 'CONTENT_ITEM', refId: String(new Types.ObjectId()) }] })])).status).toBe(400);
  });

  it('saves ads, applies only chosen AI text and keeps versions', async () => {
    const o = await drafted();
    expect((await put(o.id, 'ads', [adBody({ groupKey: 'nope' })])).status).toBe(400);
    const r = await ok(as(manager).post(`/google-campaigns/${o.id}/ads/ideas`, { adKey: 'ad1' }), 202);
    const proposal = await waitProposal(o.id, r.proposalId);
    expect(proposal.items.map((i: any) => i.text)).toEqual(['Compare Student Housing', 'Browse student accommodation in one place.']);
    expect((await plan(o.id)).ads.version).toBe(1);
    const p = await ok(as(manager).post(`/google-campaigns/${o.id}/proposals/${r.proposalId}`, { decision: 'APPLY', items: [0], version: 1 }));
    expect(p.ads.value[0].headlines.map((h: any) => h.text)).toContain('Compare Student Housing');
    expect(p.ads.value[0].descriptions).toHaveLength(2);
    expect((await ok(as(manager).post(`/google-campaigns/${o.id}/restore`, { part: 'ads', versionNumber: 1 }))).ads.value[0].headlines).toHaveLength(3);
  });
});

describe('campaign review', () => {
  it('refuses a review while blockers remain, then approves a complete draft without launching anything', async () => {
    const o = await newObjective();
    expect((await as(manager).post(`/google-campaigns/${o.id}/review/request`, {})).status).toBe(409);
    const d = await drafted();
    await ok(put(d.id, 'ads', [adBody({ headlines: [{ text: 'Only one headline', pin: null }] })]));
    const refused = await as(manager).post(`/google-campaigns/${d.id}/review/request`, {});
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/headlines/);
    await ok(put(d.id, 'ads', [adBody()]));
    const blockers = (await plan(d.id)).checks.filter((c: any) => !c.ok && c.severity === 'BLOCKER');
    expect(blockers).toEqual([]);
    await ok(as(manager).post(`/google-campaigns/${d.id}/review/request`, { note: 'Please check' }));
    expect((await plan(d.id)).locked).toBe(true);
    expect((await put(d.id, 'budget', budgetBody({ amount: 99 }))).status).toBe(409);
    expect((await decide(d.id, analyst)).status).toBe(403);
    await ok(decide(d.id, owner));
    const p = await plan(d.id);
    expect(p.approvals).toMatchObject({ campaign: { status: 'APPROVED' }, budget: { status: 'NONE' } });
    expect(step(await obj(d.id), 'review').output.approval.approver).toBe('G Owner');
    expect(outbound.some((u) => /googleads|googleapis/i.test(u))).toBe(false);
  });

  it('outdates approvals on material changes: copy only the campaign, money and bidding both', async () => {
    const o = await budgetApproved();
    await ok(put(o.id, 'ads', [adBody({ path2: 'campus' })]));
    expect((await plan(o.id)).approvals).toMatchObject({ campaign: { status: 'STALE' }, budget: { status: 'APPROVED' } });
    for (const [part, value] of [['budget', budgetBody({ amount: 25 })], ['configuration', configBody({ bidding: { strategy: 'MANUAL_CPC', targetCpa: null, targetRoasPct: null, maxCpc: 1.5 } })], ['audience', audienceBody({ locations: [{ type: 'COUNTRY', value: 'Germany' }] })]] as const) {
      const fresh = await budgetApproved();
      await ok(put(fresh.id, part, value));
      expect((await plan(fresh.id)).approvals, part).toMatchObject({ campaign: { status: 'STALE' }, budget: { status: 'STALE' } });
      expect(step(await obj(fresh.id), 'budget-approval').output.approval ?? null, part).toBeNull();
    }
  });

  it('keeps the budget approval for scenarios and forecast assumptions', async () => {
    const o = await budgetApproved();
    await ok(put(o.id, 'budget', budgetBody({ scenarios: [{ name: 'Idea', budgetType: 'DAILY', amount: 50, days: 10 }], assumedMetrics: { cpc: 1, ctrPct: null, conversionRatePct: null } })));
    expect((await plan(o.id)).approvals.budget.status).toBe('APPROVED');
  });
});

describe('budget approval gate', () => {
  it('needs the campaign approved first and a built campaign', async () => {
    const o = await drafted();
    const r = await as(manager).post(`/google-campaigns/${o.id}/budget-approval/request`, {});
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/campaign review must approve/);
  });

  it('needs a different, authorized person who acknowledged the risks of that exact version', async () => {
    const o = await reviewed();
    await ok(as(manager).post(`/google-campaigns/${o.id}/budget-approval/request`, {}));
    expect((await decide(o.id, manager)).status).toBe(403);
    expect((await as(manager).post(`/google-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: 1 })).status).toBe(403);
    for (const u of [analyst, viewer, rep]) {
      expect((await as(u).post(`/google-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: 1 })).status).toBe(403);
      expect((await decide(o.id, u)).status).toBeGreaterThanOrEqual(403);
    }
    expect((await decide(o.id, owner)).body.error.message).toMatch(/Acknowledge the budget risks/);
    expect((await as(owner).post(`/google-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: 7 })).status).toBe(409);
    expect((await as(owner).post(`/google-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: false, budgetVersion: 1 })).status).toBe(400);
    await ok(as(owner).post(`/google-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: 1 }));
    await ok(decide(o.id, owner, 'APPROVE', 'Fine'));
    const record = (await plan(o.id)).approvals.budget.record;
    expect(record).toMatchObject({ version: 1, approverName: 'G Owner', comment: 'Fine', snapshot: { totalMinor: 28_000, currency: 'EUR', budgetType: 'DAILY', days: 14, budgetVersion: 1, configurationVersion: 1 } });
    expect(record.decidedAt).toBeTruthy();
    const actions = await AuditLogModel.find({ organizationId: oid(), action: 'google_campaign.budget_approval' }).lean<any[]>();
    expect(actions.map((a) => a.metadata.event)).toEqual(expect.arrayContaining(['requested', 'risks_acknowledged', 'approved']));
  });

  it('cannot be bypassed through the generic objective APIs', async () => {
    const o = await reviewed();
    for (const s of ['opportunity', 'research', 'strategy', 'keywords', 'grouping', 'audience', 'budget', 'landing', 'ads', 'builder', 'review']) {
      await as(manager).post(`/objectives/${o.id}/steps/${s}/complete`, s === 'research' ? { output: { researchSessionIds: ['x'] } } : {});
    }
    expect((await as(owner).post(`/objectives/${o.id}/steps/budget-approval/complete`, { output: { approval: { approvedAt: new Date().toISOString() } } })).status).toBe(409);
    await as(owner).patch(`/objectives/${o.id}/steps/budget-approval`, { output: { approval: { approvedAt: new Date().toISOString(), approver: 'Forged' } } });
    expect((await as(owner).post(`/objectives/${o.id}/steps/budget-approval/complete`, {})).status).toBe(409);
    expect((await as(owner).post(`/objectives/${o.id}/steps/budget-approval/confirm`, {})).status).toBe(409);
    expect((await plan(o.id)).approvals.budget.status).toBe('NONE');
    expect((await ok(as(manager).get(`/google-campaigns/${o.id}/launch`))).ready).toBe(false);
    // A review requested through the generic API has no ledger record, so it cannot be approved.
    const deliverable = (await obj(o.id)).deliverables.find((d: any) => d.stepId === 'budget');
    const requested = await as(manager).post(`/objectives/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId: deliverable.id });
    expect(requested.status).toBe(201);
    const forged = await decide(o.id, owner);
    expect(forged.status).toBe(409);
    expect(forged.body.error.message).toMatch(/Request approval from/);
    expect(await CampaignApprovalModel.countDocuments({ organizationId: oid(), objectiveId: new Types.ObjectId(o.id), scope: 'BUDGET' })).toBe(0);
    expect((await as(owner).post(`/objectives/${o.id}/actions`, { action: 'complete' })).status).toBe(409);
  });

  it('refuses a decision if the plan changed underneath a pending request', async () => {
    const o = await reviewed();
    await ok(as(manager).post(`/google-campaigns/${o.id}/budget-approval/request`, {}));
    await ok(as(owner).post(`/google-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: 1 }));
    await GoogleCampaignPlanModel.updateOne({ organizationId: oid(), objectiveId: new Types.ObjectId(o.id) }, { $set: { 'budget.value.amount': 500 } });
    const r = await decide(o.id, owner);
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/plan changed/);
  });

  it('withdraws the ledger request when closing the objective withdraws its review', async () => {
    const o = await reviewed();
    await ok(as(manager).post(`/google-campaigns/${o.id}/budget-approval/request`, {}));
    for (const action of ['pause', 'archive', 'restore', 'resume']) await ok(as(manager).post(`/objectives/${o.id}/actions`, { action }));
    expect((await obj(o.id)).reviews.some((r: any) => r.status === 'PENDING')).toBe(false);
    expect((await plan(o.id)).approvals.budget.status).toBe('NONE');
    expect((await as(owner).post(`/google-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: 1 })).status).toBe(409);
    // A review asked for through the generic route cannot ride on the closed request.
    const deliverable = (await obj(o.id)).deliverables.find((d: any) => d.stepId === 'budget');
    expect((await as(manager).post(`/objectives/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId: deliverable.id })).status).toBe(201);
    const generic = await decide(o.id, owner);
    expect(generic.status).toBe(409);
    expect(generic.body.error.message).toMatch(/Request approval from/);
    await ok(as(manager).post(`/objectives/${o.id}/reviews/${(await pendingReview(o.id)).id}/withdraw`));
    await ok(as(manager).post(`/google-campaigns/${o.id}/budget-approval/request`, {}));
    const rows = await CampaignApprovalModel.find({ organizationId: oid(), objectiveId: new Types.ObjectId(o.id), scope: 'BUDGET' }).sort({ createdAt: 1 }).lean<any[]>();
    expect(rows.map((r) => r.status)).toEqual(['WITHDRAWN', 'REQUESTED']);
  });

  it('keeps earlier decisions in the ledger when a later change outdates them', async () => {
    const o = await budgetApproved();
    const read = () => CampaignApprovalModel.find({ organizationId: oid(), objectiveId: new Types.ObjectId(o.id) }).sort({ createdAt: 1 }).lean<any[]>();
    const before = await read();
    await ok(put(o.id, 'budget', budgetBody({ amount: 33 })));
    expect((await plan(o.id)).approvals.budget.status).toBe('STALE');
    expect(await read()).toEqual(before);
  });

  it('is outdated by a change to an ad group bid limit or to either network', async () => {
    const changes: Array<[string, unknown]> = [
      ['bid limit', configBody({}, { maxCpc: 2.25 })],
      ['search partners', configBody({ networks: { searchPartners: true, display: false } })],
      ['display network', configBody({ networks: { searchPartners: false, display: true } })],
    ];
    for (const [name, configuration] of changes) {
      const o = await budgetApproved();
      await ok(put(o.id, 'configuration', configuration));
      expect((await plan(o.id)).approvals, name).toMatchObject({ campaign: { status: 'STALE' }, budget: { status: 'STALE' } });
      expect((await ok(as(manager).get(`/google-campaigns/${o.id}/launch`))).ready, name).toBe(false);
    }
  });

  it('keeps Google and Meta decisions apart in the shared ledger', async () => {
    const o = await budgetApproved();
    const rows = await CampaignApprovalModel.find({ organizationId: oid(), objectiveId: new Types.ObjectId(o.id) }).lean<any[]>();
    expect(rows.map((r) => r.scope).sort()).toEqual(['BUDGET', 'CAMPAIGN']);
    expect((await as(manager).get(`/meta-campaigns/${o.id}/plan`)).status).toBe(404);
  });
});

describe('launch preparation, export and content links', () => {
  it('records a manual preparation for the approved versions without claiming a launch', async () => {
    const o = await budgetApproved();
    let l = await ok(as(manager).get(`/google-campaigns/${o.id}/launch`));
    expect(l.ready).toBe(true);
    expect(l.notice).toMatch(/Create the campaign yourself in Google Ads/);
    expect((await as(manager).post(`/google-campaigns/${o.id}/launch/preparation`, { confirmations: ['manual-creation'] })).status).toBe(400);
    expect((await as(manager).post(`/objectives/${o.id}/steps/launch/complete`, {})).status).toBe(409);
    l = await ok(as(manager).post(`/google-campaigns/${o.id}/launch/preparation`, { confirmations: GOOGLE_LAUNCH_CONFIRMATIONS.map((c) => c.id) }), 201);
    expect(l.preparation).toMatchObject({ current: true, byName: 'G Manager', budgetVersion: 1, configurationVersion: 1 });
    expect(step(await obj(o.id), 'launch').output.preparation).toMatchObject({ createdInGoogleAds: false });
    for (const s of ['opportunity', 'research', 'strategy', 'keywords', 'grouping', 'audience', 'budget', 'landing', 'ads', 'builder', 'review', 'budget-approval', 'launch']) {
      const r = await as(manager).post(`/objectives/${o.id}/steps/${s}/complete`, s === 'research' ? { output: { researchSessionIds: ['x'] } } : {});
      expect(r.status, `${s}: ${JSON.stringify(r.body)}`).toBe(200);
    }
    const status = await ok(as(viewer).get(`/google-campaigns/status?ids=${o.id}`));
    expect(status.items[0]).toMatchObject({ campaign: 'APPROVED', budget: 'APPROVED', launch: 'PREPARED' });
    await ok(put(o.id, 'budget', budgetBody({ amount: 31 })));
    expect((await ok(as(manager).get(`/google-campaigns/${o.id}/launch`))).preparation.current).toBe(false);
    expect(outbound.some((u) => /googleads|googleapis/i.test(u))).toBe(false);
  });

  it('exports every file as a labelled draft with spreadsheet-safe cells', async () => {
    const o = await drafted();
    await ok(put(o.id, 'ads', [adBody({ claimsEvidence: '', headlines: ['=1+1 rooms', 'Rooms Near Campus', 'Send An Enquiry'].map((text) => ({ text, pin: null })) })]));
    const get = (kind: string) => as(manager).get(`/google-campaigns/${o.id}/export?kind=${kind}`);
    const cfg = await get('configuration');
    expect(cfg.headers['content-disposition']).toMatch(/attachment; filename="[\w.-]+-draft\.json"/);
    const body = JSON.parse(cfg.text);
    expect(body).toMatchObject({ createdInGoogleAds: false, approvals: { campaign: 'NONE', budget: 'NONE' }, campaign: { status: 'DRAFT' } });
    expect(body.notice).toMatch(/NOT been created in Google Ads/);
    expect(body.adGroups[0].keywords.map((k: any) => k.status)).toEqual(['PLANNED', 'PLANNED']);
    expect(body.adGroups[0].ads[0].trackedUrl).toContain('utm_source=google');
    expect((await get('keywords')).text).toContain('"[student accommodation berlin]"');
    expect((await get('negatives')).text).toContain('Proposed, not applied in Google Ads');
    expect((await get('ads')).text).toContain(`"'=1+1 rooms"`);
    expect((await get('research')).text).toMatch(/"not available","not available","not available"/);
    expect((await get('budget')).text).toContain('"Total planned spend","280.00"');
    expect((await get('landing')).text).toContain('Not checked');
    expect((await get('brief')).text).toMatch(/LOCAL DRAFT/);
    expect((await get('xml')).status).toBe(400);
    const empty = await newObjective();
    expect((await as(manager).get(`/google-campaigns/${empty.id}/export`)).status).toBe(409);
  });

  it('links existing content without copying it and outdates the review when it changes', async () => {
    const item = await ContentItemModel.create({ organizationId: oid(), type: 'BLOG', platform: 'BLOG', format: 'BLOG_ARTICLE', purpose: 'EDUCATIONAL', title: 'SYNTHETIC linked guide', searchText: 'guide', status: 'APPROVED', body: { caption: 'a' }, version: 1, language: 'en', createdBy: new Types.ObjectId(), ownerId: new Types.ObjectId() } as never);
    const o = await drafted();
    const count = await ContentItemModel.countDocuments({ organizationId: oid() });
    expect((await ok(as(manager).get(`/google-campaigns/${o.id}/content`))).content.some((c: any) => c.id === String(item._id))).toBe(true);
    await ok(put(o.id, 'landing', [pageBody({ content: [{ kind: 'CONTENT_ITEM', refId: String(item._id) }] })]));
    expect(await ContentItemModel.countDocuments({ organizationId: oid() })).toBe(count);
    await ok(as(manager).post(`/google-campaigns/${o.id}/review/request`, {}));
    await ok(decide(o.id, owner));
    await ContentItemModel.collection.updateOne({ _id: item._id }, { $set: { body: { caption: 'changed' } } });
    expect((await plan(o.id)).approvals.campaign.status).toBe('STALE');
  });
});

describe('content that belongs to a content objective', () => {
  const link = (itemId: string) => [pageBody({ content: [{ kind: 'CONTENT_ITEM', refId: itemId }] })];

  it('needs that objective’s approval, says why when it is missing, and outdates the review when it is withdrawn', async () => {
    const source = await sourceArticle(orgId);
    const o = await drafted();
    const offered = await ok(as(manager).get(`/google-campaigns/${o.id}/content`));
    expect(offered.content.some((c: any) => c.id === source.itemId)).toBe(false);
    expect(offered.blocked.find((b: any) => b.id === source.itemId)).toMatchObject({ reason: expect.stringContaining('has not been approved in that objective') });
    await ok(put(o.id, 'landing', link(source.itemId)));
    expect((await plan(o.id)).contentProblems.join(' ')).toMatch(/has not been approved in that objective/);

    await source.approve();
    expect((await ok(as(manager).get(`/google-campaigns/${o.id}/content`))).content.some((c: any) => c.id === source.itemId)).toBe(true);
    expect((await plan(o.id)).contentProblems).toEqual([]);
    await ok(as(manager).post(`/google-campaigns/${o.id}/review/request`, {}));
    await ok(decide(o.id, owner));
    expect(await obj(o.id)).toMatchObject({ status: 'IN_PROGRESS', readiness: { approved: false, requirements: [{ key: 'campaign', state: 'APPROVED' }, { key: 'budget', state: 'NOT_APPROVED' }] } });

    await source.withdraw();
    expect((await obj(o.id)).readiness.requirements[0]).toMatchObject({ state: 'OUTDATED' });
    expect((await plan(o.id)).approvals.campaign.status).toBe('STALE');
    expect((await as(manager).post(`/objectives/${o.id}/steps/review/complete`, {})).status).toBe(409);
  });

  it('never uses another organization’s objective content', async () => {
    const foreign = await sourceArticle(otherOrg);
    await foreign.approve();
    const o = await drafted();
    expect((await put(o.id, 'landing', link(foreign.itemId))).status).toBe(400);
    expect(JSON.stringify(await ok(as(manager).get(`/google-campaigns/${o.id}/content`)))).not.toContain(foreign.itemId);
  });
});

describe('measurement', () => {
  it('shows synchronized results with keywords, search terms, source and sync time, and labelled manual notes', async () => {
    const o = await budgetApproved();
    const mark = (u = manager, name = ' synthetic PAST  search campaign ') => as(u).post(`/google-campaigns/${o.id}/launch/created`, { campaignName: name });
    // Not before preparation is recorded.
    expect((await mark()).status).toBe(409);
    const before = await ok(as(manager).get(`/google-campaigns/${o.id}/measurement`));
    expect(before).toMatchObject({ created: null, results: [], matched: [] });
    const campaign = before.available.find((c: any) => c.name === 'SYNTHETIC past search campaign').id;
    // Linking alone shows nothing: the campaign must first be marked as created.
    expect((await ok(as(manager).put(`/google-campaigns/${o.id}/measurement/campaigns`, { campaignIds: [campaign] }))).results).toEqual([]);
    await ok(as(manager).put(`/google-campaigns/${o.id}/measurement/campaigns`, { campaignIds: [] }));
    await ok(as(manager).post(`/google-campaigns/${o.id}/launch/preparation`, { confirmations: GOOGLE_LAUNCH_CONFIRMATIONS.map((c) => c.id) }), 201);
    expect((await mark(viewer)).status).toBe(403);
    expect((await mark(manager, '   ')).status).toBe(400);
    expect((await ok(mark(manager, 'No such campaign'), 201)).created).toMatchObject({ campaignName: 'No such campaign' });
    expect(await ok(as(manager).get(`/google-campaigns/${o.id}/measurement`))).toMatchObject({ matched: [], results: [] });
    // The same name, in another letter case and spacing, is found without linking.
    await ok(mark(), 201);
    const m = await ok(as(manager).get(`/google-campaigns/${o.id}/measurement?preset=last_90_days&compare=true`));
    expect(m.matched).toEqual([campaign]);
    expect(m.results[0]).toMatchObject({ currency: 'EUR', current: { totals: { impressions: 20_000, clicks: 400, conversions: 40, spendMicros: 200_000_000 } }, keywords: [{ text: 'student rooms berlin', matchType: 'PHRASE' }], searchTerms: [{ text: 'rooms for students berlin' }] });
    expect(m.results[0].current.derived.cpcMicros).toBe(500_000);
    expect(m.results[0].lastSyncedAt).toBeTruthy();
    expect((await as(manager).put(`/google-campaigns/${o.id}/measurement/campaigns`, { campaignIds: [String(new Types.ObjectId())] })).status).toBe(400);
    const noted = await ok(as(manager).post(`/google-campaigns/${o.id}/measurement/notes`, { note: 'Read in Google Ads', metrics: { spend: 12.5, conversions: 1 } }), 201);
    expect(noted.notes[0]).toMatchObject({ by: 'G Manager', metrics: { spend: 12.5, conversions: 1 } });
    expect((await as(viewer).post(`/google-campaigns/${o.id}/measurement/notes`, { note: 'x' })).status).toBe(403);
    expect((await ok(as(manager).delete(`/google-campaigns/${o.id}/launch/created`))).created).toBeNull();
    expect((await ok(as(manager).get(`/google-campaigns/${o.id}/measurement`))).results).toEqual([]);
    expect((await as(outsider, otherOrg).post(`/google-campaigns/${o.id}/launch/created`, { campaignName: 'x' })).status).toBe(404);
  });
});

describe('resume, isolation and security', () => {
  it('keeps several objectives apart and persists their plans', async () => {
    const a = await drafted();
    const b = await newObjective();
    expect((await plan(a.id, owner)).configuration.value.campaign.name).toBe('Berlin student rooms');
    expect((await plan(b.id)).configuration).toBeNull();
  });

  const PARTS: Array<[Part, unknown]> = [['strategy', strategyBody()], ['keywords', []], ['grouping', { groups: [], negatives: [] }], ['audience', audienceBody()], ['budget', budgetBody()], ['landing', []], ['ads', []], ['configuration', configBody()]];
  const POSTS: Array<[string, unknown]> = [['research', {}], ['strategy/generate', {}], ['keywords/import', { csv: 'keyword\nrooms', version: 0 }], ['keywords/ideas', { source: 'INTENT_THEME' }], ['negatives/ideas', {}], ['landing/check', { url: SECURE }], ['ads/ideas', { adKey: 'ad1' }], ['proposals/p-000000000000', { decision: 'REJECT' }], ['restore', { part: 'budget', versionNumber: 1 }], ['review/request', {}], ['budget-approval/request', {}], ['budget-approval/acknowledge', { acknowledged: true, budgetVersion: 1 }], ['launch/preparation', { confirmations: [] }], ['measurement/notes', { note: 'x' }]];
  const GETS = ['plan', 'content', 'account-terms', 'proposals', 'launch', 'measurement', 'export', 'strategy/status'];

  it('enforces campaign permissions on every route', async () => {
    const o = await drafted();
    for (const u of [analyst, viewer]) {
      expect((await as(u).get(`/google-campaigns/${o.id}/plan`)).status).toBe(200);
      expect((await as(u).get('/google-campaigns/opportunities')).status).toBe(200);
      expect((await as(u).post('/google-campaigns/opportunities/generate', TARGET)).status).toBe(403);
      for (const [part, value] of PARTS) expect((await as(u).put(`/google-campaigns/${o.id}/${part}`, { [bodyKey[part]]: value, version: 1 })).status, part).toBe(403);
      expect((await as(u).put(`/google-campaigns/${o.id}/strategy/evidence`, { sessionIds: [] })).status).toBe(403);
      expect((await as(u).put(`/google-campaigns/${o.id}/measurement/campaigns`, { campaignIds: [] })).status).toBe(403);
      for (const [path, body] of POSTS) expect((await as(u).post(`/google-campaigns/${o.id}/${path}`, body)).status, path).toBe(403);
    }
    for (const path of GETS) expect((await as(rep).get(`/google-campaigns/${o.id}/${path}`)).status, path).toBe(403);
    expect((await as(rep).get('/google-campaigns/opportunities')).status).toBe(403);
    expect((await as(rep).get(`/google-campaigns/status?ids=${o.id}`)).status).toBe(403);
  });

  it('isolates organizations on every route', async () => {
    const o = await drafted();
    const f = as(outsider, otherOrg);
    for (const path of GETS) expect((await f.get(`/google-campaigns/${o.id}/${path}`)).status, path).toBe(404);
    for (const [part, value] of PARTS) expect((await f.put(`/google-campaigns/${o.id}/${part}`, { [bodyKey[part]]: value, version: 1 })).status, part).toBe(404);
    expect((await f.put(`/google-campaigns/${o.id}/strategy/evidence`, { sessionIds: [] })).status).toBe(404);
    expect((await f.put(`/google-campaigns/${o.id}/measurement/campaigns`, { campaignIds: [] })).status).toBe(404);
    for (const [path, body] of POSTS) expect((await f.post(`/google-campaigns/${o.id}/${path}`, body)).status, path).toBe(404);
    expect((await f.post(`/google-campaigns/opportunities/${o.opp.id}/objective`)).status).toBe(404);
    expect((await f.patch(`/google-campaigns/opportunities/${o.opp.id}`, { status: 'DISMISSED' })).status).toBe(404);
    expect((await f.post(`/google-campaigns/opportunities/${o.opp.id}/attach`, { objectiveId: o.id })).status).toBe(404);
    expect((await f.get('/google-campaigns/opportunities')).body.data.items).toEqual([]);
    expect((await f.get(`/google-campaigns/status?ids=${o.id}`)).body.data.items).toEqual([]);
    expect((await as(outsider, orgId).get('/google-campaigns/opportunities')).status).toBeGreaterThanOrEqual(403);
    const meta = await ok(as(manager).post('/objectives', { type: 'META_CAMPAIGN', title: 'A Meta campaign' }), 201);
    expect((await as(manager).get(`/google-campaigns/${meta.objective.id}/plan`)).status).toBe(404);
  });

  it('requires authentication, validates input, sends no-store and exposes no credentials', async () => {
    const o = await drafted();
    expect((await (await import('supertest')).default(app).get('/api/v1/google-campaigns/opportunities')).status).toBe(401);
    expect((await as(manager).get('/google-campaigns/nope/plan')).status).toBe(400);
    expect((await as(manager).post(`/google-campaigns/${o.id}/review/request`, { extra: 1 })).status).toBe(400);
    expect((await put(o.id, 'configuration', { ...configBody(), publish: true })).status).toBe(400);
    expect((await put(o.id, 'ads', [adBody({ finalUrl: 'javascript:alert(1)' })])).status).toBe(400);
    const res = await as(manager).get(`/google-campaigns/${o.id}/plan`);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(JSON.stringify(res.body)).not.toMatch(/accessToken|refreshToken|apiKey|developerToken|storageKey/i);
    for (const path of ['launch', 'publish', 'campaigns', 'mutate']) expect((await as(manager).post(`/google-campaigns/${o.id}/${path}`, {})).status, path).toBe(404);
  });

  it('audits planning without ad text', async () => {
    const rows = await AuditLogModel.find({ organizationId: oid(), action: /^google_campaign\./ }).lean<any[]>();
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ['opportunities', 'research', 'ai', 'plan', 'page_check', 'review', 'budget_approval', 'preparation', 'export', 'measurement']) expect(actions.has(`google_campaign.${a}`), a).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/Browse student rooms before you arrive/);
  });

  it('rate limits AI, research and page checks, and approval actions, per member', async () => {
    const u = await registerUser(strictApp, 'Google Limit');
    const org = (await createOrganization(u, 'Google Limit Org')).id;
    const statuses: number[] = [];
    for (let i = 0; i < 14; i += 1) statuses.push((await u.agent.post('/api/v1/google-campaigns/opportunities/generate').set(ORGANIZATION_HEADER, org).send({ runLocations: ['India'], aboutLocations: ['Germany'] })).status);
    expect(statuses.slice(0, 12).every((s) => s === 201)).toBe(true);
    expect(statuses.slice(12)).toContain(429);
    expect((await u.agent.post(`/api/v1/google-campaigns/${new Types.ObjectId()}/landing/check`).set(ORGANIZATION_HEADER, org).send({ url: SECURE })).status).toBe(429);
    const approvals: number[] = [];
    for (let i = 0; i < 22; i += 1) approvals.push((await u.agent.post(`/api/v1/google-campaigns/${new Types.ObjectId()}/review/request`).set(ORGANIZATION_HEADER, org).send({})).status);
    expect(approvals.slice(20)).toEqual([429, 429]);
  });
});

describe('Google Drive copies', () => {
  it('copies ad files only with both campaign and budget approval, and a copy authorizes nothing', async () => {
    const early = await reviewed();
    expect(await sendToDrive(ctx, orgId, early.id)).toMatchObject({ queued: 0, paths: [], approvalsUnchanged: true });
    const o = await budgetApproved();
    const sent = await sendToDrive(ctx, orgId, o.id);
    expect(sent).toMatchObject({ failedFirst: 1, statuses: ['UPLOADED'], approvalsUnchanged: true });
    expect(sent.paths.every((p) => p.startsWith('Pulse Grow/Advertising/Google Ads/'))).toBe(true);
    expect(sent.paths.map((p) => p.split('/').pop())).toContain('ads.csv');
  });
});

// Last in the file: it works on its own new objective.
describe('recommendations', () => {
  it('prepares every planning step in turn, and invents no budget without spend history', async () => {
    const { id } = await newObjective();
    const recommend = async () => ok(as(manager).get(`/google-campaigns/${id}/recommendations`));
    expect((await recommend()).grouping.value).toBeNull();
    await ok(put(id, 'strategy', strategyBody()));
    for (const part of ['keywords', 'grouping', 'audience'] as const) {
      const r = (await recommend())[part];
      expect(r.basis.length, part).toBeGreaterThan(0);
      await ok(put(id, part, r.value));
    }
    const budget = (await recommend()).budget;
    if (!budget.value.amount) expect(budget.needs.join(' ')).toMatch(/Enter the amount/);
    await ok(put(id, 'budget', { ...budget.value, amount: budget.value.amount || 20, rationale: budget.value.rationale || 'A two week test of the search demand.' }));
    for (const part of ['landing', 'ads', 'configuration'] as const) {
      const r = (await recommend())[part];
      expect(r.value, `${part}: ${r.needs.join(' ')}`).not.toBeNull();
      await ok(put(id, part, r.value));
    }
    // What is left blocking is only what a person must supply or decide.
    const checks = (await plan(id)).checks.filter((c: any) => !c.ok && c.severity === 'BLOCKER');
    // Whether conversion tracking works is something only a person can confirm.
    expect(checks.map((c: any) => c.id)).toEqual(['conversion-tracking']);
  });
});

describe('ideas about all listings', () => {
  it('treats an empty second location as all Ivyhuts listings, and keeps where the output runs separate', async () => {
    const gen = await as(manager).post('/google-campaigns/opportunities/generate', { runLocations: ['India'] });
    expect(gen.status, JSON.stringify(gen.body)).toBe(201);
    const items = gen.body.data.items as any[];
    expect(items.length).toBeGreaterThan(0);
    for (const o of items) expect(o).toMatchObject({ allListings: true, country: null, city: null, university: null, runIn: [{ type: 'COUNTRY', value: 'India' }] });
    expect(items.map((o) => o.title).join(' ')).not.toMatch(/\{place\}|undefined|null/);
    const idea = items.find((o) => !o.source || o.source.kind === 'THEME')!;
    const created = await as(manager).post(`/google-campaigns/opportunities/${idea.id}/objective`);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const research = await as(manager).post(`/google-campaigns/${created.body.data.objective.id}/research`);
    expect(research.status, JSON.stringify(research.body)).toBeLessThan(300);
    const types = (research.body.data.started as any[]).map((x) => x.type);
    expect(types.length).toBeGreaterThan(0);
    // There is no single place to research.
    expect(types.filter((t) => ['COUNTRY', 'CITY', 'UNIVERSITY_MARKET'].includes(t))).toEqual([]);
  });
});
