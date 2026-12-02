/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are untyped JSON in these HTTP tests */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { META_LAUNCH_CONFIRMATIONS, ORGANIZATION_HEADER } from '@mp/shared';
import { createApp } from '../src/app';
import { createAppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { createMailer } from '../src/lib/mailer';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import { createAiModule } from '../src/modules/ai/ai.routes';
import { AiTaskModel } from '../src/modules/ai/models/runtime.models';
import { AiOrchestrator } from '../src/modules/ai/runtime/orchestrator';
import type { AiGenerateRequest, AiGenerateResult } from '../src/modules/ai/providers/types';
import type { SearchProvider, SearchResult } from '../src/modules/ai/search/search';
import { AdAccountModel, AuditLogModel, CampaignModel, CompetitorAdModel, CompetitorModel, ContentAssetModel, ContentItemModel, IntakeRecordModel, LeadModel, MetaApprovalModel, MetaCampaignPlanModel, PerformanceMetricModel, ResearchSessionModel, VideoProjectModel } from '../src/models';
import { failObjectiveWrite, holdObjectiveWrite } from './fakes/hold-write';
import { FakeFetch, json } from './fakes/fake-fetch';
import { sourceArticle } from './fakes/source-objective';
import { describeVersionOneAttach } from './fakes/version-one-attach';
import { TEST_TOKEN_KEY, addMember, buildApp, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';
import { queuedByApproval, sendToDrive } from './fakes/drive-eligibility';

/**
 * Phase 8: the Meta campaign planning objective. External services are mocked (fake search, fake Ivyhuts HTTP, the
 * deterministic AI test provider) and synchronized campaign data is inserted directly as fixtures. Nothing contacts Meta.
 * These tests prove planning, validation, the two approval gates (including bypass attempts), isolation and permissions.
 */
useTestDatabase();

const IVY = 'http://localhost:4321';
const provider = new TestAiProvider();
const fake = new FakeFetch();
const config = testConfig({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_KEY, AI_TEST_PROVIDER_ENABLED: 'true', AI_MAX_RUNS_PER_HOUR_PER_ORG: '1000' });
const logger = createLogger({ level: 'silent' });
const serviceFetch = ((i: unknown, init?: RequestInit) => fake.fetch(String(i), init)) as typeof fetch;
const ctx = createAppContext({ config, logger, mailer: createMailer(config, logger, undefined, null), serviceFetch, aiProviders: new AiProviderRegistry(config.ai, { test: provider }) });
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

// ── Fakes and fixtures ───────────────────────────────────────────────────────
let searchResults: SearchResult[] = [];
const fakeSearch: SearchProvider = { id: 'test', async search() { return searchResults; } };
const useSearch = (on: boolean) => (ctx.ai.search = on ? fakeSearch : null);
const webResult = (n: number): SearchResult => ({ title: `Source ${n}`, url: `https://news${n}.example/article`, domain: `news${n}.example`, content: `Students search for rooms in Berlin months ahead (${n}).`, publishedAt: '2026-01-01', score: 0.9 } as SearchResult);
fake.on((r) => r.url.origin === IVY && r.url.pathname === '/api/search-data', () => json({ ok: true, data: { countries: [{ name: 'Germany', cityCount: 1, aliases: [] }], cities: [{ name: 'Berlin', country: 'Germany' }], universities: [] } }));
fake.on((r) => r.url.origin === IVY && r.url.pathname === '/api/country-listings', () => json({ ok: true, status: 'complete', residences: [{ propertyId: 'p1', propertyName: 'House', slug: 'house', city: 'Berlin', country: 'Germany', price: { amount: 300, currency: 'EUR' }, priceDuration: 'month' }] }));

const reply = (text: string): AiGenerateResult => ({ text, toolCalls: [], usage: { inputTokens: 200, outputTokens: 100 }, stopReason: 'end', raw: null, model: 'test-model' });
let prompts: AiGenerateRequest[] = [];
let failAi = false;
let strategyOut: Record<string, unknown> | null = null;
const aiStrategy = (over: Record<string, unknown> = {}) => ({
  campaignObjective: 'OUTCOME_LEADS', businessGoal: 'Collect enquiries before the intake', funnelStage: 'CONVERSION', campaignType: 'LEAD_GENERATION', offer: 'Browse rooms', coreMessage: 'Start your search early', valueProposition: 'Listings in one place', creativeAngle: 'A checklist', cta: 'LEARN_MORE', conversionAction: 'Enquiry', measurementApproach: 'Leads from the account', assumptions: ['Students search early'], risks: ['Housing restrictions'], missingInformation: [], evidenceRefs: ['E1', 'E77'], ...over,
});
provider.handler = (req) => {
  prompts.push(req);
  if (failAi) throw new Error('provider down');
  return reply(req.responseSchema?.name === 'meta_strategy' ? JSON.stringify(strategyOut ?? aiStrategy()) : '{}');
};

async function until(fn: () => Promise<boolean>) {
  for (let i = 0; i < 300; i += 1) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('did not settle');
}
const waitStrategy = async (id: string) => {
  let meta: any;
  await until(async () => {
    meta = (await as(manager).get(`/meta-campaigns/${id}/strategy/status`)).body.data.meta;
    return meta?.status !== 'PENDING';
  });
  return meta;
};

const TARGET = { runLocations: ['India'], aboutLocations: ['Germany', 'Berlin'], intake: 'September' };
const obj = async (id: string, user = manager) => (await as(user).get(`/objectives/${id}`)).body.data.objective;
const step = (o: any, id: string) => o.steps.find((s: any) => s.id === id);
const plan = async (id: string, user = manager) => (await as(user).get(`/meta-campaigns/${id}/plan`)).body.data;

async function newObjective(user = manager) {
  const gen = await as(user).post('/meta-campaigns/opportunities/generate', TARGET);
  expect(gen.status, JSON.stringify(gen.body)).toBe(201);
  const opp = gen.body.data.items.find((i: any) => i.campaignType === 'LEAD_GENERATION') ?? gen.body.data.items[0];
  const res = await as(user).post(`/meta-campaigns/opportunities/${opp.id}/objective`);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.objective.id as string, opp };
}

/** A synthetic approved, rendered video project (no real video exists; only the records the readiness check reads). */
async function videoProject(over: Record<string, unknown> = {}, org = orgId) {
  const _id = new Types.ObjectId();
  await VideoProjectModel.collection.insertOne({ _id, organizationId: new Types.ObjectId(org), title: 'SYNTHETIC room walkthrough', status: 'APPROVED', renders: [{ status: 'SUCCEEDED' }], ugc: null, createdBy: new Types.ObjectId(), createdAt: new Date(), updatedAt: new Date(), ...over });
  return String(_id);
}
async function contentItem(status: string, images: number, over: Record<string, unknown> = {}, org = orgId) {
  const organizationId = new Types.ObjectId(org);
  const item = await ContentItemModel.create({ organizationId, type: 'SOCIAL', platform: 'INSTAGRAM', format: 'FEED_POST', purpose: 'PROMOTIONAL', title: `SYNTHETIC ${status} post ${Math.random().toString(36).slice(2, 7)}`, searchText: 'berlin post', status, body: {}, version: 1, language: 'en', createdBy: new Types.ObjectId(), ownerId: new Types.ObjectId() } as never);
  for (let i = 0; i < images; i += 1) await ContentAssetModel.collection.insertOne({ organizationId, contentId: item._id, kind: 'IMAGE', status: 'GENERATED', placeholder: false, archivedAt: null, prompt: 'synthetic', storageKey: `x/${i}`, createdAt: new Date(), updatedAt: new Date(), ...over });
  return String(item._id);
}

const strategyBody = (over: Record<string, unknown> = {}) => ({ campaignObjective: 'OUTCOME_LEADS', businessGoal: 'Collect enquiries', market: 'Berlin', audience: 'Students', segment: 'Admitted students', funnelStage: 'CONVERSION', campaignType: 'LEAD_GENERATION', offer: 'Browse rooms', coreMessage: 'Start early', valueProposition: 'Listings in one place', creativeAngle: 'Checklist', cta: 'LEARN_MORE', destinationUrl: 'https://ivyhuts.example/berlin', conversionAction: 'Enquiry', measurementApproach: 'Leads', assumptions: [], risks: [], missingInformation: [], ...over });
const audienceBody = (over: Record<string, unknown> = {}) => ({ key: 'aud-1', name: 'Berlin students', funnelStage: 'CONVERSION', locations: [{ type: 'CITY', value: 'Berlin', radiusKm: 30 }], ageMin: 18, ageMax: 65, gender: 'ALL', languages: ['English'], interests: [], behaviors: [], customAudiences: [], lookalikes: [], exclusions: [], retargeting: '', overlapNotes: '', ...over });
const budgetBody = (over: Record<string, unknown> = {}) => ({ currency: 'EUR', budgetType: 'DAILY', amount: 20, level: 'AD_SET', startDate: '2030-03-01', endDate: '2030-03-14', allocations: [{ key: 'a1', name: 'Main', sharePct: 100 }], scenarios: [], rationale: 'Test the offer for two weeks before the intake.', assumptions: [], risks: ['Costs are unknown before launch.'], ...over });
const creativeBody = (refId: string | null, over: Record<string, unknown> = {}) => ({ key: 'c1', name: 'Walkthrough', type: 'REMOTION_VIDEO', concept: 'Room tour', hook: 'See the room', primaryText: '', headline: '', description: '', cta: 'LEARN_MORE', destinationUrl: '', placements: [], asset: refId ? { kind: 'VIDEO_PROJECT', refId } : { kind: 'NONE', refId: null }, notes: '', ...over });
const configBody = (over: { campaign?: Record<string, unknown>; ad?: Record<string, unknown>; adSet?: Record<string, unknown> } = {}) => ({
  campaign: { name: 'Berlin enquiries', objective: 'OUTCOME_LEADS', buyingType: 'AUCTION', specialAdCategory: 'HOUSING', categoryReason: '', notes: '', ...over.campaign },
  adSets: [{ key: 's1', name: 'Berlin', audienceKey: 'aud-1', placements: ['ADVANTAGE_PLUS'], optimizationGoal: 'LEAD_GENERATION', conversionLocation: 'INSTANT_FORM', budgetKey: 'a1', startDate: '2030-03-01', endDate: '2030-03-14', destinationUrl: '', ...over.adSet }],
  ads: [{ key: 'ad1', adSetKey: 's1', name: 'Ad one', creativeKey: 'c1', primaryText: 'Find a room before you arrive.', headline: 'Student rooms in Berlin', description: '', cta: 'LEARN_MORE', destinationUrl: 'https://ivyhuts.example/berlin', utm: { source: 'meta', medium: 'paid_social', campaign: 'berlin', content: '', term: '' }, ...over.ad }],
});
const put = async (id: string, part: 'strategy' | 'audiences' | 'budget' | 'creatives' | 'configuration', value: unknown, user = manager) => {
  const current = (await plan(id, user))[part]?.version ?? 0;
  return as(user).put(`/meta-campaigns/${id}/${part}`, { [part]: value, version: current });
};
const ok = async (p: PromiseLike<{ status: number; body: any }>, status = 200) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body.data;
};

/** An objective with a complete, blocker-free draft. */
async function drafted(user = manager) {
  const o = await newObjective(user);
  await ok(put(o.id, 'strategy', strategyBody(), user));
  await ok(put(o.id, 'audiences', [audienceBody()], user));
  await ok(put(o.id, 'budget', budgetBody(), user));
  const video = await videoProject();
  await ok(put(o.id, 'creatives', [creativeBody(video)], user));
  await ok(put(o.id, 'configuration', configBody(), user));
  return { ...o, video };
}
const pendingReview = async (id: string) => (await obj(id)).reviews.find((r: any) => r.status === 'PENDING');
const decide = async (id: string, user: TestUser, decision: 'APPROVE' | 'REJECT' = 'APPROVE', comment?: string) => as(user).post(`/objectives/${id}/reviews/${(await pendingReview(id)).id}/decision`, { decision, ...(comment && { comment }) });
/** Campaign review requested by the manager and approved by the owner. */
async function reviewed() {
  const o = await drafted();
  await ok(as(manager).post(`/meta-campaigns/${o.id}/review/request`, {}));
  await ok(decide(o.id, owner));
  return o;
}
/** ...and the budget requested by the manager, acknowledged and approved by the owner. */
async function budgetApproved() {
  const o = await reviewed();
  await ok(as(manager).post(`/meta-campaigns/${o.id}/budget-approval/request`, {}));
  const version = (await plan(o.id)).budget.version;
  await ok(as(owner).post(`/meta-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: version }));
  await ok(decide(o.id, owner, 'APPROVE', 'Within plan'));
  return o;
}

beforeAll(async () => {
  [owner, manager, analyst, viewer, rep, outsider] = (await Promise.all(['M Owner', 'M Manager', 'M Analyst', 'M Viewer', 'M Rep', 'M Outsider'].map((n) => registerUser(app, n)))) as [TestUser, TestUser, TestUser, TestUser, TestUser, TestUser];
  orgId = (await createOrganization(owner, 'Meta Org')).id;
  otherOrg = (await createOrganization(outsider, 'Other Meta Org')).id;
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
  strategyOut = null;
  searchResults = [webResult(1), webResult(2)];
  useSearch(true);
});

describe('workflow', () => {
  it('creates objectives on version 2 with the eleven steps', async () => {
    const o = await newObjective();
    const full = await obj(o.id);
    expect(full.workflow).toMatchObject({ key: 'meta-campaign', version: 2 });
    expect(full.steps).toHaveLength(11);
    expect((await as(manager).post(`/objectives/${o.id}/steps/budget-approval/skip`, {})).status).toBe(409);
  });
});

describe('opportunity discovery', () => {
  it('states what is missing and never estimates demand, audience size, spend or leads', async () => {
    useSearch(false);
    const res = await ok(as(manager).post('/meta-campaigns/opportunities/generate', { runLocations: ['India'], aboutLocations: ['Ireland'] }), 201);
    expect(res.items.length).toBeGreaterThan(3);
    for (const o of res.items) {
      expect(o).toMatchObject({ status: 'NEW', suggestion: expect.any(String), audience: expect.any(String), segment: expect.any(String), objective: expect.stringMatching(/^OUTCOME_/), hasPerformanceEvidence: false });
      expect(o.limitations.join(' ')).toMatch(/no demand, audience-size or cost estimate/i);
      expect(o.missing.join(' ')).toMatch(/No synchronized Meta campaign performance/);
      expect(o.evidence.some((e: any) => e.kind === 'PERFORMANCE')).toBe(false);
      expect(JSON.stringify(o)).not.toMatch(/estimated reach|expected leads|conversion rate of|competitors spend/i);
    }
  });

  it('uses synchronized performance, leads (only when permitted), intake and approved content as recorded evidence', async () => {
    const account = new Types.ObjectId();
    const campaign = new Types.ObjectId();
    await AdAccountModel.collection.insertOne({ _id: account, organizationId: oid(), integrationId: new Types.ObjectId(), provider: 'META_ADS', externalId: '123', name: 'SYNTHETIC ad account', currency: 'EUR', selected: true, archivedAt: null, performanceSync: { lastSuccessfulAt: new Date() }, sync: {} });
    await CampaignModel.collection.insertOne({ _id: campaign, organizationId: oid(), integrationId: new Types.ObjectId(), adAccountId: account, provider: 'META_ADS', externalId: '900', name: 'SYNTHETIC past lead campaign', status: 'PAUSED', objective: 'OUTCOME_LEADS', providerData: {}, lastSyncedAt: new Date(), removedAt: null });
    const days = Array.from({ length: 20 }, (_, i) => new Date(Date.now() - (i + 2) * 86_400_000).toISOString().slice(0, 10));
    await PerformanceMetricModel.collection.insertMany(days.map((date) => ({ organizationId: oid(), integrationId: new Types.ObjectId(), adAccountId: account, provider: 'META_ADS', level: 'CAMPAIGN', date, currency: 'EUR', campaignId: campaign, campaignExternalId: '900', adGroupExternalId: null, adExternalId: null, entityExternalId: '900', breakdownType: null, metrics: { spendMicros: 10_000_000, impressions: 1_000, clicks: 20, conversions: 0, conversionValueMicros: 0, leads: 2, reach: 800 }, source: { apiVersion: 'test', syncRunId: new Types.ObjectId(), fetchedAt: new Date() } })));
    await IntakeRecordModel.create({ organizationId: oid(), countryKey: 'germany', country: 'Germany', name: 'Winter semester', kind: 'OFFICIAL_UNIVERSITY', monthFrom: 10, monthTo: 10, startDate: '2030-10-01', sourceUrl: 'https://tu.example/dates', sourceTitle: 'TU dates', confidence: 'HIGH', createdBy: new Types.ObjectId() } as never);
    await LeadModel.collection.insertOne({ organizationId: oid(), status: 'NEW', receivedAt: new Date(), contact: {}, source: {} });
    await contentItem('APPROVED', 1);
    const res = await ok(as(manager).post('/meta-campaigns/opportunities/generate', TARGET), 201);
    const kinds = new Set(res.items.flatMap((o: any) => o.evidence.map((e: any) => e.kind)));
    for (const k of ['PERFORMANCE', 'CRM', 'INTAKE', 'IVYHUTS', 'CONTENT']) expect(kinds.has(k), [...kinds].join()).toBe(true);
    const lead = res.items.find((o: any) => o.objective === 'OUTCOME_LEADS' && o.hasPerformanceEvidence);
    expect(lead.evidence.find((e: any) => e.kind === 'PERFORMANCE').note).toMatch(/200\.00 EUR spend, 20000 impressions, 400 clicks, 40 leads.*not specific to/);
    expect(res.items.find((o: any) => o.objective === 'OUTCOME_TRAFFIC').hasPerformanceEvidence).toBe(false);
  });

  it('filters, sorts, dismisses, restores, attaches and keeps history', async () => {
    const a = await ok(as(manager).post('/meta-campaigns/opportunities/generate', TARGET), 201);
    const list = (await as(manager).get('/meta-campaigns/opportunities?campaignType=LEAD_GENERATION&limit=50')).body.data.items;
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((o: any) => o.campaignType === 'LEAD_GENERATION')).toBe(true);
    const titles = (await as(manager).get('/meta-campaigns/opportunities?sort=title&limit=50')).body.data.items.map((o: any) => o.title);
    expect(titles).toEqual([...titles].sort((x: string, y: string) => x.localeCompare(y)));
    const t = a.items[0];
    await ok(as(manager).patch(`/meta-campaigns/opportunities/${t.id}`, { status: 'DISMISSED' }));
    expect((await as(manager).get('/meta-campaigns/opportunities?limit=50')).body.data.items.some((o: any) => o.id === t.id)).toBe(false);
    await ok(as(manager).patch(`/meta-campaigns/opportunities/${t.id}`, { status: 'NEW' }));
    const empty = await ok(as(manager).post('/objectives', { type: 'META_CAMPAIGN', title: 'Empty campaign' }), 201);
    await ok(as(manager).post(`/meta-campaigns/opportunities/${t.id}/attach`, { objectiveId: empty.objective.id }));
    expect(step(await obj(empty.objective.id), 'opportunity').output.opportunityId).toBe(t.id);
    const b = await ok(as(manager).post('/meta-campaigns/opportunities/generate', TARGET), 201);
    expect((await as(manager).get('/meta-campaigns/opportunities')).body.data.batches.map((x: any) => x.id)).toEqual(expect.arrayContaining([a.batchId, b.batchId]));
    expect((await as(manager).post('/meta-campaigns/opportunities/generate', {})).status).toBe(400);
  });
});

describe('where the ads run and what they are about', () => {
  const generate = async (body: Record<string, unknown>) => (await ok(as(manager).post('/meta-campaigns/opportunities/generate', body), 201)).items as any[];

  it('keeps the two locations apart', async () => {
    const items = await generate(TARGET);
    for (const o of items) expect(o).toMatchObject({ runIn: [{ type: 'COUNTRY', value: 'India' }], allListings: false });
    expect(new Set(items.map((o) => o.city ?? o.country))).toEqual(new Set(['Germany', 'Berlin']));
    expect(items.find((o) => o.city === 'Berlin').country).toBe('Germany');
  });

  it('treats no named place as all Ivyhuts listings, through to research and strategy', async () => {
    const items = await generate({ runLocations: ['India', 'Dubai'] });
    expect(items.length).toBeGreaterThanOrEqual(5);
    for (const o of items) {
      expect(o).toMatchObject({ allListings: true, country: null, city: null, university: null, runIn: [{ type: 'COUNTRY', value: 'India' }, { type: 'CITY', value: 'Dubai' }] });
      expect(o.title).toContain('All Ivyhuts listings');
    }
    expect(items.flatMap((o) => o.evidence).find((e: any) => e.kind === 'IVYHUTS').note).toMatch(/every listing.*1 cities in 1 countries/);
    const id = (await ok(as(manager).post(`/meta-campaigns/opportunities/${items[0].id}/objective`), 201)).objective.id;
    const r = await ok(as(manager).post(`/meta-campaigns/${id}/research`), 202);
    expect(r.started.map((x: any) => x.type)).not.toContain('COUNTRY');
    await ok(as(manager).post(`/meta-campaigns/${id}/strategy/generate`, {}), 202);
    expect((await waitStrategy(id)).status).toBe('DONE');
    expect((await plan(id)).strategy.value.market).toBe('Ads run in India, Dubai; about All Ivyhuts listings');
  });

  it('requires a place for the ads to run', async () => {
    expect((await as(manager).post('/meta-campaigns/opportunities/generate', { aboutLocations: ['Berlin'] })).status).toBe(400);
    expect((await as(manager).post('/meta-campaigns/opportunities/generate', { runLocations: [] })).status).toBe(400);
  });

  it('counts competitors saved without a discovery status, and says how to get their ads', async () => {
    await CompetitorModel.collection.insertOne({ _id: new Types.ObjectId(), organizationId: oid(), name: 'SYNTHETIC Early Rival', normalizedName: 'synthetic early rival', status: 'TRACKED', adLibraryPageIds: [], adCountries: [] });
    try {
      const missing = (await generate(TARGET))[0].missing.join(' ');
      expect(missing).not.toContain('No competitors are tracked');
      expect(missing).toContain('Add the Facebook page id of SYNTHETIC Early Rival');
    } finally {
      await CompetitorModel.deleteMany({ organizationId: oid() });
    }
  });

  it('uses collected Meta Ad Library ads as evidence without letting their figures support our copy', async () => {
    const competitor = new Types.ObjectId();
    await CompetitorModel.collection.insertOne({ _id: competitor, organizationId: oid(), name: 'SYNTHETIC Rival', normalizedName: 'synthetic rival', status: 'TRACKED', discoveryStatus: 'CONFIRMED', adLibraryPageIds: ['1'], adCountries: ['GB'] });
    const ad = (externalId: string, title: string) => ({ organizationId: oid(), competitorId: competitor, source: 'META_AD_LIBRARY', externalId, titles: [title], bodies: [], descriptions: [], captions: [], platforms: ['FACEBOOK'], isActive: true, libraryUrl: `https://www.facebook.com/ads/library/?id=${externalId}`, lastSeenAt: new Date() });
    await CompetitorAdModel.collection.insertMany([ad('11', 'Rooms in Berlin from 777 a month'), ad('12', 'Move to Dublin')]);
    try {
      const items = await generate(TARGET);
      const berlin = items.find((o) => o.city === 'Berlin');
      const e = berlin.evidence.find((x: any) => x.kind === 'AD_LIBRARY');
      expect(e.note).toMatch(/1 of 2 collected ads mention Berlin.*SYNTHETIC Rival \(1\).*Rooms in Berlin from 777/);
      expect(e.url).toContain('id=11');
      expect(berlin.missing).toContain('Competitor ads were not collected for India, where the ads will run.');
      expect((await generate({ runLocations: ['United Kingdom'] }))[0].evidence.find((x: any) => x.kind === 'AD_LIBRARY').note).toMatch(/^2 collected ads/);
      const id = (await ok(as(manager).post(`/meta-campaigns/opportunities/${berlin.id}/objective`), 201)).objective.id;
      await ok(put(id, 'configuration', configBody({ ad: { primaryText: 'Rooms from 777 a month.' } })));
      expect((await plan(id)).checks.find((c: any) => c.id === 'figures').detail).toContain('777');
    } finally {
      await CompetitorAdModel.deleteMany({ organizationId: oid() });
      await CompetitorModel.deleteMany({ organizationId: oid() });
    }
  });
});

describe('research and strategy', () => {
  it('starts linked research once and reports what cannot run', async () => {
    const o = await newObjective();
    const r = await ok(as(manager).post(`/meta-campaigns/${o.id}/research`), 202);
    expect(r.started.length).toBeGreaterThanOrEqual(2);
    await until(async () => (await ResearchSessionModel.find({ organizationId: oid(), 'links.objectiveId': new Types.ObjectId(o.id) }).lean<any[]>()).every((s) => !['RUNNING', 'DRAFT'].includes(s.status)));
    expect(step(await obj(o.id), 'research').output.researchSessionIds).toHaveLength(r.started.length);
    const again = await ok(as(manager).post(`/meta-campaigns/${o.id}/research`), 202);
    expect(again.started).toEqual([]);
    useSearch(false);
    const other = await newObjective();
    const none = await ok(as(manager).post(`/meta-campaigns/${other.id}/research`), 202);
    expect(none.skipped.length).toBeGreaterThan(0);
    expect(none.skipped.every((s: any) => s.reason)).toBe(true);
  });

  it('generates a strategy from the evidence, keeps only real evidence ids, and says what is missing', async () => {
    const o = await newObjective();
    const r = await ok(as(manager).post(`/meta-campaigns/${o.id}/research`), 202);
    await until(async () => (await ResearchSessionModel.find({ organizationId: oid(), 'links.objectiveId': new Types.ObjectId(o.id) }).lean<any[]>()).length === r.started.length);
    await new Promise((res) => setTimeout(res, 150));
    await ok(as(manager).post(`/meta-campaigns/${o.id}/strategy/generate`, {}), 202);
    expect((await waitStrategy(o.id)).status).toBe('DONE');
    const w = await plan(o.id);
    expect(w.strategy).toMatchObject({ version: 1, source: 'ai', value: { campaignObjective: 'OUTCOME_LEADS', market: expect.stringMatching(/Berlin|Germany/), destinationUrl: '' } });
    expect(JSON.stringify(w.strategy.evidence)).not.toMatch(/E77/);
    expect(prompts.find((p) => p.responseSchema?.name === 'meta_strategy')!.system).toMatch(/never state or estimate reach/i);
    expect((await obj(o.id)).deliverables.some((d: any) => d.stepId === 'strategy')).toBe(true);
  });

  it('edits, versions, restores, regenerates one section and attaches research', async () => {
    const o = await newObjective();
    await ok(as(manager).post(`/meta-campaigns/${o.id}/strategy/generate`, {}), 202);
    await waitStrategy(o.id);
    await ok(put(o.id, 'strategy', strategyBody({ coreMessage: 'Edited message' })));
    expect((await plan(o.id)).strategy).toMatchObject({ version: 2, source: 'ai-edited' });
    expect((await as(manager).put(`/meta-campaigns/${o.id}/strategy`, { strategy: strategyBody(), version: 1 })).status).toBe(409);
    const restored = await ok(as(manager).post(`/meta-campaigns/${o.id}/restore`, { part: 'strategy', versionNumber: 1 }));
    expect(restored.strategy).toMatchObject({ version: 3, source: 'restored' });
    await ok(put(o.id, 'strategy', strategyBody({ coreMessage: 'Keep me', offer: 'Old offer' })));
    strategyOut = aiStrategy({ offer: 'New offer', coreMessage: 'Should be ignored' });
    await ok(as(manager).post(`/meta-campaigns/${o.id}/strategy/generate`, { section: 'offer' }), 202);
    await waitStrategy(o.id);
    const after = await plan(o.id);
    expect(after.strategy.value).toMatchObject({ offer: 'New offer', coreMessage: 'Keep me', destinationUrl: 'https://ivyhuts.example/berlin' });
    expect(after.strategy.versions[0].reason).toBe('Regenerated: offer');
    const r = await ok(as(manager).post(`/meta-campaigns/${o.id}/research`), 202);
    const attached = await ok(as(manager).put(`/meta-campaigns/${o.id}/strategy/evidence`, { sessionIds: [r.started[0].id] }));
    expect(attached.strategy.evidence.some((e: any) => e.sessionId === r.started[0].id)).toBe(true);
    expect((await as(manager).put(`/meta-campaigns/${o.id}/strategy/evidence`, { sessionIds: [String(new Types.ObjectId())] })).status).toBe(400);
  });

  it('records a failed generation and allows a retry', async () => {
    const o = await newObjective();
    failAi = true;
    await ok(as(manager).post(`/meta-campaigns/${o.id}/strategy/generate`, {}), 202);
    expect((await waitStrategy(o.id)).status).toBe('FAILED');
    failAi = false;
    await ok(as(manager).post(`/meta-campaigns/${o.id}/strategy/generate`, {}), 202);
    expect((await waitStrategy(o.id)).status).toBe('DONE');
  });
});

describe('strategy generation completes only after every write', () => {
  const generate = (id: string, body: Record<string, unknown> = {}) => ok(as(manager).post(`/meta-campaigns/${id}/strategy/generate`, body), 202);
  const status = async (id: string) => (await as(manager).get(`/meta-campaigns/${id}/strategy/status`)).body.data.meta;
  const taskStatus = async (taskId: string) => (await AiTaskModel.findOne({ organizationId: oid(), _id: new Types.ObjectId(taskId) }).lean<{ status: string }>())!.status;
  const strategyDeliverables = async (id: string) => (await obj(id)).deliverables.filter((d: any) => d.stepId === 'strategy');

  it('does not read as done while the deliverable is still being registered', async () => {
    const o = await newObjective();
    const write = holdObjectiveWrite('addDeliverable', 'strategy');
    try {
      const { taskId } = await generate(o.id);
      await write.entered;
      expect(await status(o.id)).toMatchObject({ status: 'PENDING', taskId });
      expect((await plan(o.id)).strategyMeta.status).toBe('PENDING');
      expect(await taskStatus(taskId)).toBe('RUNNING');
      write.release();
      expect(await waitStrategy(o.id)).toMatchObject({ status: 'DONE', taskId });
      expect(await strategyDeliverables(o.id)).toHaveLength(1);
      await until(async () => (await taskStatus(taskId)) === 'SUCCEEDED');
    } finally {
      write.restore();
    }
  });

  it('does not read as done while an outdated approval is still being withdrawn', async () => {
    const o = await reviewed();
    const write = holdObjectiveWrite('invalidateApproval', 'review');
    try {
      strategyOut = aiStrategy({ offer: 'A different offer' });
      await generate(o.id, { section: 'offer' });
      await write.entered;
      expect((await status(o.id)).status).toBe('PENDING');
      write.release();
      expect((await waitStrategy(o.id)).status).toBe('DONE');
      expect(step(await obj(o.id), 'review').output.approval ?? null).toBeNull();
    } finally {
      write.restore();
    }
  });

  it('reports a failed deliverable registration as failed, and a new attempt recovers', async () => {
    const o = await newObjective();
    const fault = failObjectiveWrite('addDeliverable', 'strategy');
    try {
      const { taskId } = await generate(o.id);
      const meta = await waitStrategy(o.id);
      expect(fault.happened()).toBe(true);
      expect(meta.status).toBe('FAILED');
      expect(await taskStatus(taskId)).toBe('FAILED');
      expect(await strategyDeliverables(o.id)).toHaveLength(0);
      expect(step(await obj(o.id), 'strategy').output.strategy).toBeUndefined();
    } finally {
      fault.restore();
    }
    await generate(o.id);
    expect((await waitStrategy(o.id)).status).toBe('DONE');
    expect(await strategyDeliverables(o.id)).toHaveLength(1);
    expect(step(await obj(o.id), 'strategy').output.strategy.version).toBe((await plan(o.id)).strategy.version);
  });

  it('reports a failed approval withdrawal as failed', async () => {
    const o = await reviewed();
    const fault = failObjectiveWrite('invalidateApproval', 'review');
    try {
      strategyOut = aiStrategy({ offer: 'Another offer' });
      await generate(o.id, { section: 'offer' });
      expect((await waitStrategy(o.id)).status).toBe('FAILED');
      expect(fault.happened()).toBe(true);
      // The approval itself never rested on the step data: the changed plan already reads as outdated.
      expect((await plan(o.id)).approvals.campaign.status).toBe('STALE');
    } finally {
      fault.restore();
    }
  });

  it('finishes a re-queued task without writing a second version or deliverable', async () => {
    const o = await newObjective();
    const fault = failObjectiveWrite('addDeliverable', 'strategy');
    let taskId: string;
    try {
      ({ taskId } = await generate(o.id));
      expect((await waitStrategy(o.id)).status).toBe('FAILED');
    } finally {
      fault.restore();
    }
    // What lease recovery does after a worker stops part way: the same task runs again.
    await AiTaskModel.updateOne({ organizationId: oid(), _id: new Types.ObjectId(taskId) }, { $set: { status: 'QUEUED', error: null, 'lease.owner': null } });
    await createAiModule(ctx).orchestrator.process(orgId, taskId);
    expect(await taskStatus(taskId)).toBe('SUCCEEDED');
    const p = await plan(o.id);
    expect(p.strategy.version).toBe(1);
    expect(p.strategyMeta).toMatchObject({ status: 'DONE', taskId });
    expect(await strategyDeliverables(o.id)).toHaveLength(1);
  });

  it('never lets the pending marker overwrite a job that finished first', async () => {
    const o = await newObjective();
    const original = AiOrchestrator.prototype.submit;
    let seenAtSubmit: string | undefined;
    const spy = vi.spyOn(AiOrchestrator.prototype, 'submit').mockImplementation(async function (this: AiOrchestrator, ...args) {
      seenAtSubmit = step(await obj(o.id), 'strategy').output.strategyMeta?.status;
      const task = await original.apply(this, args);
      // The request is held here until the job is completely finished.
      await until(async () => (await taskStatus(String(task._id))) === 'SUCCEEDED');
      return task;
    });
    try {
      await generate(o.id);
    } finally {
      spy.mockRestore();
    }
    expect(seenAtSubmit).toBe('PENDING');
    expect((await status(o.id)).status).toBe('DONE');
    expect((await plan(o.id)).strategyMeta.status).toBe('DONE');
  });
});

describe('audience, budget and creative planning', () => {
  it('saves audiences as versions and refuses sensitive targeting and minors', async () => {
    const o = await newObjective();
    await ok(put(o.id, 'audiences', [audienceBody({ lookalikes: [{ label: 'Similar to leads', sizePct: 1 }] })]));
    const w = await plan(o.id);
    expect(w.audiences.version).toBe(1);
    expect(w.audiences.value[0].lookalikes[0].status).toBe('PROPOSED');
    for (const bad of [{ interests: ['Christian student groups'] }, { behaviors: ['Recently diagnosed'] }, { ageMin: 16 }, { ageMin: 30, ageMax: 20 }]) {
      const r = await as(manager).put(`/meta-campaigns/${o.id}/audiences`, { audiences: [audienceBody(bad)], version: 1 });
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await as(manager).put(`/meta-campaigns/${o.id}/audiences`, { audiences: [audienceBody(), audienceBody()], version: 1 })).status).toBe(400);
    // A restriction of the special ad category shows as a blocker once the category is chosen.
    await ok(put(o.id, 'audiences', [audienceBody({ ageMin: 22 })]));
    await ok(put(o.id, 'configuration', configBody()));
    expect((await plan(o.id)).checks.find((c: any) => c.id === 'category:aud-1')).toMatchObject({ ok: false, severity: 'BLOCKER' });
    await ok(as(manager).post(`/meta-campaigns/${o.id}/restore`, { part: 'audiences', versionNumber: 1 }));
    expect((await plan(o.id)).audiences.value[0].ageMin).toBe(18);
  });

  it('computes totals, allocations and scenarios, and forecasts only from real history or a labelled assumption', async () => {
    const o = await newObjective();
    await ok(put(o.id, 'budget', budgetBody({ currency: 'GBP', allocations: [{ key: 'a1', name: 'A', sharePct: 70 }, { key: 'a2', name: 'B', sharePct: 30 }], scenarios: [{ name: 'Higher', budgetType: 'DAILY', amount: 40, days: 14 }] })));
    let w = await plan(o.id);
    expect(w.budgetSummary).toMatchObject({ totalMinor: 28_000, days: 14 });
    expect(w.budgetSummary.allocations.map((a: any) => a.amountMinor)).toEqual([19_600, 8_400]);
    expect(w.budgetSummary.scenarios[0].totalMinor).toBe(56_000);
    expect(w.forecast.every((l: any) => !l.available && l.value === null)).toBe(true);
    await ok(put(o.id, 'budget', budgetBody({ currency: 'GBP', assumedMetrics: { cpm: 8, cpc: null, costPerLead: null } })));
    w = await plan(o.id);
    expect(w.forecast.find((l: any) => l.metric === 'impressions')).toMatchObject({ source: 'YOUR_ASSUMPTION', value: 35_000 });
    // With synchronized history in the budget currency (inserted earlier), the projection says so.
    await ok(put(o.id, 'budget', budgetBody()));
    w = await plan(o.id);
    expect(w.forecast.find((l: any) => l.metric === 'clicks')).toMatchObject({ source: 'ACCOUNT_HISTORY', available: true });
    expect(w.history).toMatchObject({ currency: 'EUR', leads: 40 });
    expect((await as(manager).put(`/meta-campaigns/${o.id}/budget`, { budget: budgetBody({ amount: -1 }), version: w.budget.version })).status).toBe(400);
    expect((await as(manager).put(`/meta-campaigns/${o.id}/budget`, { budget: budgetBody({ endDate: '2032-01-01' }), version: w.budget.version })).status).toBe(400);
    expect((await as(manager).put(`/meta-campaigns/${o.id}/budget`, { budget: budgetBody(), version: 0 })).status).toBe(409);
  });

  it('marks a creative ready only when its approved asset really exists', async () => {
    const o = await newObjective();
    const approvedVideo = await videoProject();
    const draftVideo = await videoProject({ status: 'RENDERED' });
    const unrendered = await videoProject({ renders: [{ status: 'FAILED' }] });
    const ugc = await videoProject({ ugc: { clips: [] } });
    const withImage = await contentItem('APPROVED', 1);
    const twoImages = await contentItem('APPROVED', 2);
    const textOnly = await contentItem('APPROVED', 0);
    const placeholder = await contentItem('APPROVED', 1, { placeholder: true });
    const draft = await contentItem('DRAFT', 1);
    const image = (key: string, refId: string, type = 'IMAGE') => creativeBody(null, { key, type, asset: { kind: 'CONTENT_ITEM', refId } });
    await ok(put(o.id, 'creatives', [creativeBody(approvedVideo, { key: 'ok-video' }), creativeBody(draftVideo, { key: 'draft-video' }), creativeBody(unrendered, { key: 'no-file' }), creativeBody(ugc, { key: 'wrong-kind' }), creativeBody(ugc, { key: 'ok-ugc', type: 'UGC_VIDEO' }), image('ok-image', withImage), image('one-image', withImage, 'CAROUSEL'), image('ok-carousel', twoImages, 'CAROUSEL'), image('text-only', textOnly), image('placeholder', placeholder), image('draft-item', draft), creativeBody(null, { key: 'nothing' })]));
    const ready = Object.fromEntries((await plan(o.id)).readiness.map((r: any) => [r.key, r.ready]));
    expect(ready).toEqual({ 'ok-video': true, 'draft-video': false, 'no-file': false, 'wrong-kind': false, 'ok-ugc': true, 'ok-image': true, 'one-image': false, 'ok-carousel': true, 'text-only': false, placeholder: false, 'draft-item': false, nothing: false });
    const assets = await ok(as(manager).get(`/meta-campaigns/${o.id}/assets`));
    expect(assets.videos.map((v: any) => v.id)).toContain(approvedVideo);
    expect(assets.videos.map((v: any) => v.id)).not.toContain(draftVideo);
    expect(assets.content.map((c: any) => c.id)).not.toContain(draft);
    // Another organization's asset cannot be linked.
    const foreign = await videoProject({}, otherOrg);
    const r = await put(o.id, 'creatives', [creativeBody(foreign)]);
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/not found/);
    expect((await obj(o.id)).evidence).toBeDefined();
  });
});

describe('campaign review', () => {
  it('refuses a review while blockers remain, then approves a complete draft without launching anything', async () => {
    const o = await drafted();
    await ok(put(o.id, 'configuration', configBody({ campaign: { specialAdCategory: 'UNDECLARED' } })));
    const refused = await as(manager).post(`/meta-campaigns/${o.id}/review/request`, {});
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/special ad category/i);
    await ok(put(o.id, 'configuration', configBody()));
    await ok(as(manager).post(`/meta-campaigns/${o.id}/review/request`, { note: 'Ready' }));
    expect((await plan(o.id)).approvals.campaign.status).toBe('REQUESTED');
    // Locked while pending.
    expect((await put(o.id, 'strategy', strategyBody({ offer: 'Changed' }))).status).toBe(409);
    await ok(decide(o.id, owner, 'REJECT', 'Tighten the copy'));
    expect((await plan(o.id)).approvals.campaign.status).toBe('REJECTED');
    await ok(as(manager).post(`/meta-campaigns/${o.id}/review/request`, {}));
    await ok(decide(o.id, owner));
    const w = await plan(o.id);
    expect(w.approvals.campaign).toMatchObject({ status: 'APPROVED', record: { approverName: 'M Owner' } });
    expect(w.approvals.budget.status).toBe('NONE');
    expect(step(await obj(o.id), 'review').output.approval).toMatchObject({ approver: 'M Owner' });
    expect(await CampaignModel.countDocuments({ organizationId: oid(), name: 'Berlin enquiries' })).toBe(0);
  });

  it('invalidates the campaign approval on any material change, but not the budget approval for a copy change', async () => {
    const o = await budgetApproved();
    await ok(put(o.id, 'configuration', configBody({ ad: { headline: 'Rooms near campus' } })));
    const w = await plan(o.id);
    expect(w.approvals.campaign.status).toBe('STALE');
    expect(w.approvals.budget.status).toBe('APPROVED');
    const after = await obj(o.id);
    expect(step(after, 'review').output.approval ?? null).toBeNull();
    expect((await as(manager).get(`/meta-campaigns/${o.id}/launch`)).body.data.ready).toBe(false);
    // Restoring the approved content restores the match: the decision covered exactly that content.
    await ok(put(o.id, 'configuration', configBody()));
    expect((await plan(o.id)).approvals.campaign.status).toBe('APPROVED');
  });
});

describe('content that belongs to a content objective', () => {
  const link = (itemId: string) => [creativeBody(null, { type: 'IMAGE', asset: { kind: 'CONTENT_ITEM', refId: itemId } })];

  it('cannot be a creative on Content Studio approval alone, and says why', async () => {
    const source = await sourceArticle(orgId);
    const o = await drafted();
    const assets = await ok(as(manager).get(`/meta-campaigns/${o.id}/assets`));
    expect(assets.content.some((c: any) => c.id === source.itemId)).toBe(false);
    expect(assets.blocked.find((b: any) => b.id === source.itemId)).toMatchObject({ reason: expect.stringContaining('has not been approved in that objective'), objective: { id: source.objectiveId } });
    // Linking it through the API is saved as a draft choice, but it is never ready and the campaign cannot be submitted.
    await ok(put(o.id, 'creatives', link(source.itemId)));
    const w = await plan(o.id);
    expect(w.readiness[0]).toMatchObject({ ready: false, reason: expect.stringContaining('has not been approved in that objective') });
    const refused = await as(manager).post(`/meta-campaigns/${o.id}/review/request`, {});
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);

    await source.approve();
    expect((await ok(as(manager).get(`/meta-campaigns/${o.id}/assets`))).content.some((c: any) => c.id === source.itemId)).toBe(true);
    expect((await plan(o.id)).readiness[0].ready).toBe(true);
    await ok(as(manager).post(`/meta-campaigns/${o.id}/review/request`, {}));
  });

  it('outdates the campaign approval when the content loses its approval, without touching the budget terms', async () => {
    const source = await sourceArticle(orgId);
    await source.approve();
    const o = await drafted();
    await ok(put(o.id, 'creatives', link(source.itemId)));
    await ok(as(manager).post(`/meta-campaigns/${o.id}/review/request`, {}));
    await ok(decide(o.id, owner));
    let view = await obj(o.id);
    // The campaign alone is not "approved": the budget is a separate authorization.
    expect(view).toMatchObject({ status: 'IN_PROGRESS', readiness: { approved: false, requirements: [{ key: 'campaign', state: 'APPROVED' }, { key: 'budget', state: 'NOT_APPROVED' }] } });

    await source.withdraw();
    // Opening the objective is enough: nothing else needs to be visited.
    view = await obj(o.id);
    expect(view.readiness.requirements[0]).toMatchObject({ key: 'campaign', state: 'OUTDATED' });
    expect(step(view, 'review').output.approval ?? null).toBeNull();
    expect((await plan(o.id)).approvals.campaign.status).toBe('STALE');
    expect((await as(manager).post(`/meta-campaigns/${o.id}/budget-approval/request`, {})).status).toBe(409);
    expect((await as(manager).post(`/objectives/${o.id}/steps/review/complete`, {})).status).toBe(409);
  });

  it('reads as approved only with both the campaign and the budget, and never as authorization to launch', async () => {
    const o = await budgetApproved();
    expect(await obj(o.id)).toMatchObject({ status: 'APPROVED', readiness: { approved: true, requirements: [{ state: 'APPROVED' }, { state: 'APPROVED' }] } });
    expect((await ok(as(manager).get(`/meta-campaigns/${o.id}/launch`))).notice).toMatch(/Nothing here creates or launches/);
    await VideoProjectModel.collection.updateOne({ _id: new Types.ObjectId(o.video) }, { $set: { status: 'RENDERED' } });
    expect(await obj(o.id)).toMatchObject({ status: 'IN_PROGRESS', readiness: { approved: false, requirements: [{ key: 'campaign', state: 'OUTDATED' }, { key: 'budget', state: 'APPROVED' }] } });
  });

  it('never uses another organization’s objective content', async () => {
    const foreign = await sourceArticle(otherOrg);
    await foreign.approve();
    const o = await drafted();
    expect((await put(o.id, 'creatives', link(foreign.itemId))).status).toBe(400);
    const assets = await ok(as(manager).get(`/meta-campaigns/${o.id}/assets`));
    expect(JSON.stringify(assets)).not.toContain(foreign.itemId);
  });
});

describe('linked assets', () => {
  it('outdates the campaign approval when a linked video or post changes, but not the budget approval', async () => {
    const o = await budgetApproved();
    await VideoProjectModel.collection.updateOne({ _id: new Types.ObjectId(o.video) }, { $set: { renders: [{ status: 'SUCCEEDED', storageKey: 'new-render', finishedAt: new Date() }] } });
    const p = await plan(o.id);
    expect(p.approvals).toMatchObject({ campaign: { status: 'STALE' }, budget: { status: 'APPROVED' } });
    expect((await ok(as(manager).get(`/meta-campaigns/${o.id}/launch`))).ready).toBe(false);
    expect((await as(manager).post(`/objectives/${o.id}/steps/review/complete`, {})).status).toBe(409);

    const item = await contentItem('APPROVED', 1);
    const b = await drafted();
    await ok(put(b.id, 'creatives', [creativeBody(null, { type: 'IMAGE', asset: { kind: 'CONTENT_ITEM', refId: item } })]));
    await ok(as(manager).post(`/meta-campaigns/${b.id}/review/request`, {}));
    await ok(decide(b.id, owner));
    await ContentItemModel.collection.updateOne({ _id: new Types.ObjectId(item) }, { $set: { status: 'SCHEDULED' } });
    expect((await plan(b.id)).approvals.campaign.status).toBe('APPROVED');
    await ContentItemModel.collection.updateOne({ _id: new Types.ObjectId(item) }, { $set: { body: { caption: 'Changed after approval' } } });
    expect((await plan(b.id)).approvals.campaign.status).toBe('STALE');
  });

  it('refuses a campaign decision if an asset changed while the review was pending', async () => {
    const o = await drafted();
    await ok(as(manager).post(`/meta-campaigns/${o.id}/review/request`, {}));
    await VideoProjectModel.collection.updateOne({ _id: new Types.ObjectId(o.video) }, { $set: { renders: [{ status: 'SUCCEEDED', storageKey: 'swapped', finishedAt: new Date() }] } });
    expect((await decide(o.id, owner)).status).toBe(409);
  });
});

describe('budget approval gate', () => {
  it('is separate from the campaign review and needs the campaign approved first', async () => {
    const o = await drafted();
    const early = await as(manager).post(`/meta-campaigns/${o.id}/budget-approval/request`, {});
    expect(early.status).toBe(409);
    expect(early.body.error.message).toMatch(/campaign review must approve/i);
  });

  it('needs a different, authorized person who acknowledged the risks of that exact version', async () => {
    const o = await reviewed();
    await ok(as(manager).post(`/meta-campaigns/${o.id}/budget-approval/request`, { note: 'Please approve' }));
    const version = (await plan(o.id)).budget.version;
    // No acknowledgement yet.
    const noAck = await decide(o.id, owner);
    expect(noAck.status).toBe(409);
    expect(noAck.body.error.message).toMatch(/Acknowledge the budget risks/);
    // The requester cannot approve, even as a manager.
    expect((await as(manager).post(`/meta-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: version })).status).toBe(403);
    expect((await decide(o.id, manager)).status).toBe(403);
    // Roles without budget permission.
    for (const u of [analyst, viewer, rep]) {
      expect((await as(u).post(`/meta-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: version })).status).toBe(403);
      expect((await decide(o.id, u)).status).toBe(403);
    }
    expect((await as(owner).post(`/meta-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: false, budgetVersion: version })).status).toBe(400);
    expect((await as(owner).post(`/meta-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: version + 1 })).status).toBe(409);
    await ok(as(owner).post(`/meta-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: version }));
    await ok(decide(o.id, owner, 'APPROVE', 'Approved for two weeks'));
    const w = await plan(o.id);
    expect(w.approvals.budget).toMatchObject({ status: 'APPROVED', record: { version, approverName: 'M Owner', comment: 'Approved for two weeks', snapshot: { totalMinor: 28_000, currency: 'EUR', days: 14, budgetType: 'DAILY' } } });
    expect(w.approvals.budget.record.decidedAt).toBeTruthy();
    const ledger = await MetaApprovalModel.find({ organizationId: oid(), objectiveId: new Types.ObjectId(o.id), scope: 'BUDGET' }).lean<any[]>();
    expect(ledger).toHaveLength(1);
    expect(ledger[0].acknowledgements).toHaveLength(1);
    const audits = await AuditLogModel.find({ organizationId: oid(), action: 'meta_campaign.budget_approval' }).lean<any[]>();
    expect(audits.map((a) => a.metadata.event)).toEqual(expect.arrayContaining(['requested', 'risks_acknowledged', 'approved']));
  });

  it('is invalidated by any material budget change, and not by a comparison scenario', async () => {
    const o = await budgetApproved();
    await ok(put(o.id, 'budget', budgetBody({ scenarios: [{ name: 'What if', budgetType: 'DAILY', amount: 50, days: 14 }] })));
    expect((await plan(o.id)).approvals.budget.status).toBe('APPROVED');
    for (const change of [{ amount: 21 }, { endDate: '2030-03-15' }, { currency: 'USD' }, { budgetType: 'LIFETIME' }, { allocations: [{ key: 'a1', name: 'Main', sharePct: 60 }, { key: 'a2', name: 'New', sharePct: 40 }] }, { rationale: 'A different reason altogether for this money.' }]) {
      await ok(put(o.id, 'budget', budgetBody(change)));
      const w = await plan(o.id);
      expect(w.approvals.budget.status, JSON.stringify(change)).toBe('STALE');
      expect(w.approvals.campaign.status).toBe('STALE');
    }
    const after = await obj(o.id);
    expect(step(after, 'budget-approval').output.approval ?? null).toBeNull();
    expect((await as(manager).post(`/meta-campaigns/${o.id}/launch/preparation`, { confirmations: META_LAUNCH_CONFIRMATIONS.map((c) => c.id) })).status).toBe(409);
  });

  it('is invalidated by every setting that decides how or where the money is spent, and by nothing else', async () => {
    const o = await budgetApproved();
    const current = await plan(o.id);
    const configuration = current.configuration.value;
    const audiences = current.audiences.value;
    const campaign = (over: Record<string, unknown>) => ({ ...configuration, campaign: { ...configuration.campaign, ...over } });
    const adSet = (over: Record<string, unknown>) => ({ ...configuration, adSets: [{ ...configuration.adSets[0], ...over }, ...configuration.adSets.slice(1)] });
    const audience = (over: Record<string, unknown>) => [{ ...audiences[0], ...over }, ...audiences.slice(1)];
    const status = async () => {
      const a = (await plan(o.id)).approvals;
      return { budget: a.budget.status, campaign: a.campaign.status };
    };
    const material: Array<[string, 'configuration' | 'audiences', unknown]> = [
      ['campaign objective', 'configuration', campaign({ objective: 'OUTCOME_TRAFFIC' })],
      ['buying type', 'configuration', campaign({ buyingType: 'RESERVATION' })],
      ['special ad category', 'configuration', campaign({ specialAdCategory: 'EMPLOYMENT' })],
      ['audience of an ad set', 'configuration', adSet({ audienceKey: '' })],
      ['placements', 'configuration', adSet({ placements: ['FACEBOOK_FEED'] })],
      ['optimization goal', 'configuration', adSet({ optimizationGoal: 'LINK_CLICKS' })],
      ['conversion location', 'configuration', adSet({ conversionLocation: 'WEBSITE' })],
      ['budget share', 'configuration', adSet({ budgetKey: '' })],
      ['ad set start', 'configuration', adSet({ startDate: '2030-03-02' })],
      ['ad set end', 'configuration', adSet({ endDate: '2030-03-13' })],
      ['another ad set', 'configuration', { ...configuration, adSets: [...configuration.adSets, { ...configuration.adSets[0], key: 's2' }] }],
      ['target location', 'audiences', audience({ locations: [{ type: 'CITY', value: 'Munich', radiusKm: 30 }] })],
      ['target radius', 'audiences', audience({ locations: [{ type: 'CITY', value: 'Berlin', radiusKm: 80 }] })],
    ];
    for (const [label, part, value] of material) {
      await ok(put(o.id, part, value));
      expect(await status(), label).toEqual({ budget: 'STALE', campaign: 'STALE' });
      expect(step(await obj(o.id), 'budget-approval').output.approval ?? null, label).toBeNull();
      const done = await as(owner).post(`/objectives/${o.id}/steps/budget-approval/complete`, {});
      expect(done.status, label).toBe(409);
      // Putting the approved settings back makes the approved fingerprint match again.
      await ok(put(o.id, part, part === 'configuration' ? configuration : audiences));
      expect((await status()).budget, `${label} restored`).toBe('APPROVED');
    }
    const immaterial: Array<[string, 'configuration' | 'audiences', unknown]> = [
      ['campaign name', 'configuration', campaign({ name: 'Another name', notes: 'A note' })],
      ['ad set name', 'configuration', adSet({ name: 'Renamed' })],
      ['ad copy', 'configuration', { ...configuration, ads: [{ ...configuration.ads[0], headline: 'A new headline' }] }],
      ['audience interests', 'audiences', audience({ interests: ['Study abroad'] })],
    ];
    for (const [label, part, value] of immaterial) {
      await ok(put(o.id, part, value));
      expect(await status(), label).toEqual({ budget: 'APPROVED', campaign: 'STALE' });
      await ok(put(o.id, part, part === 'configuration' ? configuration : audiences));
    }
    // The decision stays in the history, and each withdrawal of it is audited.
    const ledger = await MetaApprovalModel.find({ organizationId: oid(), objectiveId: new Types.ObjectId(o.id), scope: 'BUDGET' }).lean<any[]>();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ status: 'APPROVED', snapshot: { geography: expect.any(Array), spending: expect.any(Object) } });
    const audits = await AuditLogModel.find({ organizationId: oid(), action: 'meta_campaign.budget_approval', resourceId: ledger[0]._id }).lean<any[]>();
    expect(audits.filter((x) => x.metadata.event === 'invalidated').length).toBeGreaterThanOrEqual(1);
  });

  it('cannot be approved when the targeting changed underneath the pending request', async () => {
    const o = await reviewed();
    await ok(as(manager).post(`/meta-campaigns/${o.id}/budget-approval/request`, {}));
    const w = await plan(o.id);
    // Editing is refused while the request waits; the stored plan is changed directly to stand in for any other route.
    expect((await put(o.id, 'audiences', w.audiences.value)).status).toBe(409);
    await MetaCampaignPlanModel.updateOne({ organizationId: oid(), objectiveId: new Types.ObjectId(o.id) }, { $set: { 'audiences.value.0.locations.0.value': 'Hamburg' } });
    await ok(as(owner).post(`/meta-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: w.budget.version }));
    const r = await decide(o.id, owner, 'APPROVE', 'Yes');
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect((await plan(o.id)).approvals.budget.status).toBe('REQUESTED');
  });

  it('cannot be bypassed through the generic objective APIs', async () => {
    const o = await drafted();
    const forged = { approval: { approvedAt: new Date().toISOString(), approver: 'Me', version: 1 } };
    // Forging step data does not approve anything.
    await as(manager).patch(`/objectives/${o.id}/steps/budget-approval`, { output: forged });
    await as(manager).patch(`/objectives/${o.id}/steps/review`, { output: forged });
    expect((await plan(o.id)).approvals.budget.status).toBe('NONE');
    for (const s of ['review', 'budget-approval', 'launch']) {
      const r = await as(owner).post(`/objectives/${o.id}/steps/${s}/complete`, { output: forged });
      expect(r.status, s).toBe(409);
      expect((await as(owner).post(`/objectives/${o.id}/steps/${s}/confirm`, {})).status, s).toBeGreaterThanOrEqual(400);
    }
    expect((await as(owner).post(`/objectives/${o.id}/actions`, { action: 'complete' })).status).toBeGreaterThanOrEqual(400);
    expect((await as(manager).get(`/meta-campaigns/${o.id}/launch`)).body.data.ready).toBe(false);
    // A review requested through the generic API on the plan's deliverables cannot be approved.
    for (const stepId of ['budget', 'builder']) {
      const d = (await obj(o.id)).deliverables.find((x: any) => x.stepId === stepId);
      await ok(as(manager).post(`/objectives/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId: d.id }), 201);
      const r = await decide(o.id, owner);
      expect(r.status, stepId).toBe(409);
      expect(r.body.error.message).toMatch(/Request approval from the/);
      await ok(as(manager).post(`/objectives/${o.id}/reviews/${(await pendingReview(o.id)).id}/withdraw`, {}));
    }
    // A deliverable invented by the member for the budget step does not help either.
    const added = await as(manager).post(`/objectives/${o.id}/deliverables`, { kind: 'OTHER', title: 'My budget', stepId: 'budget' });
    expect(added.status).toBeLessThan(300);
    const fakeId = (await obj(o.id)).deliverables.find((x: any) => x.title === 'My budget').id;
    await ok(as(manager).post(`/objectives/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId: fakeId }), 201);
    expect((await decide(o.id, owner)).status).toBe(409);
    await ok(as(manager).post(`/objectives/${o.id}/reviews/${(await pendingReview(o.id)).id}/withdraw`, {}));
    expect(await MetaApprovalModel.countDocuments({ organizationId: oid(), objectiveId: new Types.ObjectId(o.id), status: 'APPROVED' })).toBe(0);
  });

  it('refuses a decision if the plan changed underneath a pending request', async () => {
    const o = await reviewed();
    await ok(as(manager).post(`/meta-campaigns/${o.id}/budget-approval/request`, {}));
    const version = (await plan(o.id)).budget.version;
    await ok(as(owner).post(`/meta-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: version }));
    await MetaCampaignPlanModel.updateOne({ organizationId: oid(), objectiveId: new Types.ObjectId(o.id) }, { $set: { 'budget.value.amount': 500 } });
    const r = await decide(o.id, owner);
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/changed after approval was requested/);
  });

  it('withdraws the ledger request when closing the objective withdraws its review', async () => {
    const o = await reviewed();
    await ok(as(manager).post(`/meta-campaigns/${o.id}/budget-approval/request`, {}));
    for (const action of ['pause', 'archive', 'restore', 'resume']) await ok(as(manager).post(`/objectives/${o.id}/actions`, { action }));
    expect((await obj(o.id)).reviews.some((r: any) => r.status === 'PENDING')).toBe(false);
    expect((await plan(o.id)).approvals.budget.status).toBe('NONE');
    expect((await as(owner).post(`/meta-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: 1 })).status).toBe(409);
    // A review asked for through the generic route cannot ride on the closed request.
    const deliverable = (await obj(o.id)).deliverables.find((d: any) => d.stepId === 'budget');
    expect((await as(manager).post(`/objectives/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId: deliverable.id })).status).toBe(201);
    const generic = await decide(o.id, owner);
    expect(generic.status).toBe(409);
    expect(generic.body.error.message).toMatch(/Request approval from/);
    await ok(as(manager).post(`/objectives/${o.id}/reviews/${(await pendingReview(o.id)).id}/withdraw`));
    await ok(as(manager).post(`/meta-campaigns/${o.id}/budget-approval/request`, {}));
    const rows = await MetaApprovalModel.find({ organizationId: oid(), objectiveId: new Types.ObjectId(o.id), scope: 'BUDGET' }).sort({ createdAt: 1 }).lean<any[]>();
    expect(rows.map((r) => r.status)).toEqual(['WITHDRAWN', 'REQUESTED']);
  });

  it('keeps earlier decisions in the ledger when a later change outdates them', async () => {
    const o = await budgetApproved();
    const read = () => MetaApprovalModel.find({ organizationId: oid(), objectiveId: new Types.ObjectId(o.id) }).sort({ createdAt: 1 }).lean<any[]>();
    const before = await read();
    await ok(put(o.id, 'budget', budgetBody({ amount: 33 })));
    expect((await plan(o.id)).approvals.budget.status).toBe('STALE');
    expect(await read()).toEqual(before);
  });

  it('treats a withdrawn request as undecided', async () => {
    const o = await reviewed();
    await ok(as(manager).post(`/meta-campaigns/${o.id}/budget-approval/request`, {}));
    await ok(as(manager).post(`/objectives/${o.id}/reviews/${(await pendingReview(o.id)).id}/withdraw`, {}));
    expect((await plan(o.id)).approvals.budget.status).toBe('NONE');
    await ok(as(manager).post(`/meta-campaigns/${o.id}/budget-approval/request`, {}));
  });
});

describe('launch preparation and export', () => {
  it('lists what is missing, then records a manual preparation for the approved versions without claiming a launch', async () => {
    const o = await reviewed();
    let l = await ok(as(manager).get(`/meta-campaigns/${o.id}/launch`));
    expect(l.ready).toBe(false);
    expect(l.items.find((i: any) => i.id === 'budget-approval')).toMatchObject({ ok: false, severity: 'BLOCKER' });
    expect(l.notice).toMatch(/Create the campaign yourself in Meta Ads Manager/);
    const p = await budgetApproved();
    l = await ok(as(manager).get(`/meta-campaigns/${p.id}/launch`));
    expect(l.ready).toBe(true);
    expect((await as(manager).post(`/meta-campaigns/${p.id}/launch/preparation`, { confirmations: ['manual-creation'] })).status).toBe(400);
    expect((await as(manager).post(`/objectives/${p.id}/steps/launch/complete`, {})).status).toBe(409);
    const done = await ok(as(manager).post(`/meta-campaigns/${p.id}/launch/preparation`, { confirmations: META_LAUNCH_CONFIRMATIONS.map((c) => c.id), note: 'Prepared for Monday' }), 201);
    expect(done.preparation).toMatchObject({ current: true, byName: 'M Manager', note: 'Prepared for Monday' });
    const full = await obj(p.id);
    expect(step(full, 'launch').output.preparation).toMatchObject({ createdInMeta: false });
    expect(JSON.stringify(full)).not.toMatch(/"status":"LAUNCHED"|campaign (has )?launched/i);
    for (const s of ['opportunity', 'research', 'strategy', 'audience', 'budget', 'creative', 'builder', 'review', 'budget-approval', 'launch']) {
      const body = s === 'research' ? { output: { researchSessionIds: ['x'] } } : {};
      const r = await as(manager).post(`/objectives/${p.id}/steps/${s}/complete`, body);
      expect(r.status, `${s}: ${JSON.stringify(r.body)}`).toBe(200);
    }
    const status = await ok(as(viewer).get(`/meta-campaigns/status?ids=${p.id},${o.id}`));
    expect(status.items.find((i: any) => i.objectiveId === p.id)).toMatchObject({ campaign: 'APPROVED', budget: 'APPROVED', launch: 'PREPARED' });
    expect(status.items.find((i: any) => i.objectiveId === o.id)).toMatchObject({ campaign: 'APPROVED', budget: 'NONE', launch: 'NOT_READY' });
    // A later change makes the preparation record outdated.
    await ok(put(p.id, 'budget', budgetBody({ amount: 30 })));
    expect((await ok(as(manager).get(`/meta-campaigns/${p.id}/launch`))).preparation.current).toBe(false);
    expect((await ok(as(manager).get(`/meta-campaigns/status?ids=${p.id}`))).items[0]).toMatchObject({ budget: 'STALE', launch: 'NOT_READY' });
  });

  it('exports configuration, copy and a brief that say they are drafts, with spreadsheet-safe cells', async () => {
    const o = await drafted();
    await ok(put(o.id, 'configuration', configBody({ ad: { headline: '=HYPERLINK("x")' } })));
    const json_ = await as(manager).get(`/meta-campaigns/${o.id}/export?kind=configuration`);
    expect(json_.headers['content-disposition']).toMatch(/attachment; filename="[\w.-]+-draft\.json"/);
    const body = JSON.parse(json_.text);
    expect(body).toMatchObject({ createdInMeta: false, approvals: { campaign: 'NONE', budget: 'NONE' } });
    expect(body.notice).toMatch(/NOT been created in Meta/);
    expect(body.adSets[0].ads[0].trackedUrl).toContain('utm_source=meta');
    const csv = await as(manager).get(`/meta-campaigns/${o.id}/export?kind=copy`);
    expect(csv.text).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv.text).toContain('NOT APPROVED draft');
    const brief = await as(manager).get(`/meta-campaigns/${o.id}/export?kind=brief`);
    expect(brief.text).toMatch(/LOCAL DRAFT/);
    expect((await as(manager).get(`/meta-campaigns/${o.id}/export?kind=xml`)).status).toBe(400);
    const empty = await newObjective();
    expect((await as(manager).get(`/meta-campaigns/${empty.id}/export`)).status).toBe(409);
  });
});

describe('measurement', () => {
  it('shows synchronized results of linked campaigns with source and sync time, and manual notes labelled', async () => {
    const o = await budgetApproved();
    const mark = (u = manager, name = ' synthetic PAST  lead campaign ') => as(u).post(`/meta-campaigns/${o.id}/launch/created`, { campaignName: name });
    // Not before preparation is recorded.
    expect((await mark()).status).toBe(409);
    const before = await ok(as(manager).get(`/meta-campaigns/${o.id}/measurement`));
    expect(before).toMatchObject({ created: null, results: [], matched: [] });
    const campaign = before.available.find((c: any) => c.name === 'SYNTHETIC past lead campaign').id;
    // Linking alone shows nothing: the campaign must first be marked as created.
    expect((await ok(as(manager).put(`/meta-campaigns/${o.id}/measurement/campaigns`, { campaignIds: [campaign] }))).results).toEqual([]);
    await ok(as(manager).put(`/meta-campaigns/${o.id}/measurement/campaigns`, { campaignIds: [] }));
    await ok(as(manager).post(`/meta-campaigns/${o.id}/launch/preparation`, { confirmations: META_LAUNCH_CONFIRMATIONS.map((c) => c.id) }), 201);
    expect((await mark(viewer)).status).toBe(403);
    expect((await mark(manager, '   ')).status).toBe(400);
    expect((await ok(mark(manager, 'No such campaign'), 201)).created).toMatchObject({ campaignName: 'No such campaign' });
    expect(await ok(as(manager).get(`/meta-campaigns/${o.id}/measurement`))).toMatchObject({ matched: [], results: [] });
    // The same name, in another letter case and spacing, is found without linking.
    await ok(mark(), 201);
    const m = await ok(as(manager).get(`/meta-campaigns/${o.id}/measurement?preset=last_90_days&compare=true`));
    expect(m.matched).toEqual([campaign]);
    expect(m.results[0]).toMatchObject({ name: 'SYNTHETIC past lead campaign', currency: 'EUR', current: { totals: { impressions: 20_000, leads: 40, spendMicros: 200_000_000 } } });
    expect(m.results[0].lastSyncedAt).toBeTruthy();
    expect(m.source).toMatch(/Synchronized/);
    expect((await as(manager).put(`/meta-campaigns/${o.id}/measurement/campaigns`, { campaignIds: [String(new Types.ObjectId())] })).status).toBe(400);
    const noted = await ok(as(manager).post(`/meta-campaigns/${o.id}/measurement/notes`, { note: 'Read from Ads Manager', metrics: { spend: 12.5, leads: 1 } }), 201);
    expect(noted.notes[0]).toMatchObject({ by: 'M Manager', note: 'Read from Ads Manager', metrics: { spend: 12.5, leads: 1 } });
    expect((await as(manager).post(`/meta-campaigns/${o.id}/measurement/notes`, { note: '' })).status).toBe(400);
    expect((await as(viewer).get(`/meta-campaigns/${o.id}/measurement`)).status).toBe(200);
    expect((await as(viewer).post(`/meta-campaigns/${o.id}/measurement/notes`, { note: 'x' })).status).toBe(403);
    // Undoing the mark hides the results again.
    expect((await ok(as(manager).delete(`/meta-campaigns/${o.id}/launch/created`))).created).toBeNull();
    expect((await ok(as(manager).get(`/meta-campaigns/${o.id}/measurement`))).results).toEqual([]);
    expect((await as(outsider, otherOrg).post(`/meta-campaigns/${o.id}/launch/created`, { campaignName: 'x' })).status).toBe(404);
  });
});

describe('resume, isolation and security', () => {
  it('keeps several objectives apart and persists their plans', async () => {
    const a = await drafted();
    const b = await newObjective();
    expect((await plan(a.id)).configuration.value.campaign.name).toBe('Berlin enquiries');
    expect((await plan(b.id)).configuration).toBeNull();
    expect((await plan(a.id, owner)).budget.version).toBe(1);
  });

  it('enforces campaign permissions on every kind of action', async () => {
    const o = await drafted();
    for (const u of [analyst, viewer]) {
      expect((await as(u).get(`/meta-campaigns/${o.id}/plan`)).status).toBe(200);
      expect((await as(u).get('/meta-campaigns/opportunities')).status).toBe(200);
      expect((await as(u).post('/meta-campaigns/opportunities/generate', TARGET)).status).toBe(403);
      for (const [path, body] of [['strategy', { strategy: strategyBody(), version: 1 }], ['audiences', { audiences: [], version: 1 }], ['budget', { budget: budgetBody(), version: 1 }], ['creatives', { creatives: [], version: 1 }], ['configuration', { configuration: configBody(), version: 1 }]] as const) expect((await as(u).put(`/meta-campaigns/${o.id}/${path}`, body)).status, path).toBe(403);
      for (const path of ['research', 'strategy/generate', 'review/request', 'budget-approval/request', 'launch/preparation']) expect((await as(u).post(`/meta-campaigns/${o.id}/${path}`, path === 'launch/preparation' ? { confirmations: [] } : {})).status, path).toBe(403);
    }
    for (const path of ['plan', 'launch', 'measurement', 'export']) expect((await as(rep).get(`/meta-campaigns/${o.id}/${path}`)).status, path).toBe(403);
    expect((await as(rep).get('/meta-campaigns/opportunities')).status).toBe(403);
    expect((await as(rep).get(`/meta-campaigns/status?ids=${o.id}`)).status).toBe(403);
  });

  it('isolates organizations on every route', async () => {
    const o = await drafted();
    const f = as(outsider, otherOrg);
    for (const path of ['plan', 'launch', 'measurement', 'export', 'assets', 'strategy/status']) expect((await f.get(`/meta-campaigns/${o.id}/${path}`)).status, path).toBe(404);
    for (const path of ['research', 'strategy/generate', 'review/request', 'budget-approval/request', 'restore']) expect((await f.post(`/meta-campaigns/${o.id}/${path}`, path === 'restore' ? { part: 'budget', versionNumber: 1 } : {})).status, path).toBe(404);
    expect((await f.post(`/meta-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: 1 })).status).toBe(404);
    expect((await f.post(`/meta-campaigns/${o.id}/launch/preparation`, { confirmations: [] })).status).toBe(404);
    expect((await f.post(`/meta-campaigns/${o.id}/measurement/notes`, { note: 'x' })).status).toBe(404);
    expect((await f.put(`/meta-campaigns/${o.id}/budget`, { budget: budgetBody(), version: 1 })).status).toBe(404);
    expect((await f.put(`/meta-campaigns/${o.id}/measurement/campaigns`, { campaignIds: [] })).status).toBe(404);
    expect((await f.post(`/meta-campaigns/opportunities/${o.opp.id}/objective`)).status).toBe(404);
    expect((await f.get('/meta-campaigns/opportunities')).body.data.items).toEqual([]);
    expect((await as(outsider, orgId).get('/meta-campaigns/opportunities')).status).toBeGreaterThanOrEqual(403);
    expect((await ok(f.get(`/meta-campaigns/status?ids=${o.id}`))).items).toEqual([]);
    const blog = await ok(as(manager).post('/objectives', { type: 'BLOG', title: 'A blog' }), 201);
    expect((await as(manager).get(`/meta-campaigns/${blog.objective.id}/plan`)).status).toBe(404);
  });

  it('requires authentication, validates input, sends no-store and exposes no credentials', async () => {
    const o = await drafted();
    expect((await (await import('supertest')).default(app).get('/api/v1/meta-campaigns/opportunities')).status).toBe(401);
    expect((await as(manager).get('/meta-campaigns/nope/plan')).status).toBe(400);
    expect((await as(manager).post(`/meta-campaigns/${o.id}/review/request`, { note: 'x', extra: 1 })).status).toBe(400);
    expect((await as(manager).put(`/meta-campaigns/${o.id}/configuration`, { configuration: { ...configBody(), launch: true }, version: 1 })).status).toBe(400);
    expect((await as(manager).put(`/meta-campaigns/${o.id}/configuration`, { configuration: configBody({ ad: { destinationUrl: 'javascript:alert(1)' } }), version: 1 })).status).toBe(400);
    const res = await as(manager).get(`/meta-campaigns/${o.id}/plan`);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(JSON.stringify(res.body)).not.toMatch(/accessToken|refreshToken|apiKey|secret|storageKey/i);
    expect((await as(manager).post(`/meta-campaigns/${o.id}/launch`, {})).status).toBe(404);
    expect((await as(manager).post(`/meta-campaigns/${o.id}/publish`, {})).status).toBe(404);
  });

  it('audits planning without ad copy', async () => {
    await drafted();
    const rows = await AuditLogModel.find({ organizationId: oid(), action: /^meta_campaign\./ }).lean<any[]>();
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ['meta_campaign.opportunities', 'meta_campaign.plan', 'meta_campaign.review', 'meta_campaign.export']) expect(actions.has(a), a).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/Find a room before you arrive/);
  });

  it('rate limits AI and research work and approval actions per member', async () => {
    const u = await registerUser(strictApp, 'Limit Owner');
    const org = (await createOrganization(u, 'Limit Org')).id;
    const call = () => u.agent.post('/api/v1/meta-campaigns/opportunities/generate').set(ORGANIZATION_HEADER, org).send({ runLocations: ['India'], aboutLocations: ['Germany'] });
    const statuses: number[] = [];
    for (let i = 0; i < 14; i += 1) statuses.push((await call()).status);
    expect(statuses.slice(0, 12).every((s) => s === 201)).toBe(true);
    expect(statuses.slice(12)).toContain(429);
    const approvals: number[] = [];
    for (let i = 0; i < 22; i += 1) approvals.push((await u.agent.post(`/api/v1/meta-campaigns/${new Types.ObjectId()}/review/request`).set(ORGANIZATION_HEADER, org).send({})).status);
    expect(approvals.slice(20)).toEqual([429, 429]);
  });
});

describeVersionOneAttach({
  orgId: () => orgId,
  type: 'META_CAMPAIGN',
  workflowKey: 'meta-campaign',
  base: 'meta-campaigns',
  post: (path, body) => as(manager).post(path, body ?? {}),
  patch: (path, body) => as(manager).patch(path, body),
  get: (path) => as(manager).get(path),
  opportunity: async () => (await as(manager).post('/meta-campaigns/opportunities/generate', TARGET)).body.data.items[0],
});

describe('Google Drive copies', () => {
  it('copies ad files only with both campaign and budget approval, and a copy authorizes nothing', async () => {
    const early = await reviewed();
    expect(await sendToDrive(ctx, orgId, early.id)).toMatchObject({ queued: 0, paths: [], approvalsUnchanged: true });
    const o = await budgetApproved();
    const sent = await sendToDrive(ctx, orgId, o.id);
    expect(sent).toMatchObject({ failedFirst: 1, statuses: ['UPLOADED'], approvalsUnchanged: true });
    expect(sent.paths.every((p) => p.startsWith('Pulse Grow/Advertising/Meta/'))).toBe(true);
    expect(sent.paths.map((p) => p.split('/').pop())).toContain('ad-copy.csv');
  });
  it('queues nothing on the campaign approval alone, and the ad files on the budget approval', async () => {
    let o!: Awaited<ReturnType<typeof reviewed>>;
    expect((await queuedByApproval(ctx, orgId, async () => (o = await reviewed()))).files).toEqual([]);
    await ok(as(manager).post(`/meta-campaigns/${o.id}/budget-approval/request`, {}));
    const version = (await plan(o.id)).budget.version;
    await ok(as(owner).post(`/meta-campaigns/${o.id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: version }));
    const queued = await queuedByApproval(ctx, orgId, () => ok(decide(o.id, owner, 'APPROVE', 'Within plan')));
    expect(queued.files).toContain('ad-copy.csv');
    expect(queued.statuses).toEqual(['PENDING']);
  });
});

// Last in the file: it clears the recorded results the earlier tests rely on.
describe('recommendations', () => {
  const recommend = async (id: string, user = manager) => ok(as(user).get(`/meta-campaigns/${id}/recommendations`));
  const metrics = async (days: number) => {
    const campaign = new Types.ObjectId();
    await CampaignModel.collection.insertOne({ _id: campaign, organizationId: oid(), integrationId: new Types.ObjectId(), adAccountId: new Types.ObjectId(), provider: 'META_ADS', externalId: 'rec', name: 'SYNTHETIC history', status: 'PAUSED', objective: 'OUTCOME_LEADS', providerData: {}, lastSyncedAt: new Date(), removedAt: null });
    await PerformanceMetricModel.collection.insertMany(Array.from({ length: days }, (_, i) => ({ organizationId: oid(), integrationId: new Types.ObjectId(), adAccountId: new Types.ObjectId(), provider: 'META_ADS', level: 'CAMPAIGN', date: new Date(Date.now() - (i + 2) * 86_400_000).toISOString().slice(0, 10), currency: 'INR', campaignId: null, campaignExternalId: 'rec', entityExternalId: `rec-${i}`, breakdownType: null, metrics: { spendMicros: 600_000_000, impressions: 10_000, clicks: 200, conversions: 0, leads: 7 } })));
  };
  const clear = async () => {
    await PerformanceMetricModel.deleteMany({ organizationId: oid() });
    await CampaignModel.deleteMany({ organizationId: oid() });
  };

  it('does not invent a budget without spend history, and says what must come first', async () => {
    await clear();
    const o = await newObjective();
    const r = await recommend(o.id);
    expect(r.budget.value.amount).toBe(0);
    expect(r.budget.needs.join(' ')).toMatch(/no Meta spend is on record/);
    expect(r.configuration.value).toBeNull();
    expect(r.creatives.value).toBeNull();
    expect(r.audiences.value[0]).toMatchObject({ ageMin: 18, ageMax: 65, gender: 'ALL', locations: [{ type: 'COUNTRY', value: 'India' }] });
    expect((await as(outsider, otherOrg).get(`/meta-campaigns/${o.id}/recommendations`)).status).toBe(404);
  });

  it('calculates the budget from recorded results and builds a plan that can be accepted step by step', async () => {
    await clear();
    await metrics(10);
    try {
      const o = await newObjective();
      await ok(put(o.id, 'strategy', strategyBody()));
      await ok(put(o.id, 'audiences', (await recommend(o.id)).audiences.value));
      const { budget } = await recommend(o.id);
      // 600 a day on average; 50 leads a week at 85.71 each is 612.24 a day, rounded up.
      expect(budget.value).toMatchObject({ currency: 'INR', budgetType: 'DAILY', amount: 620, allocations: [{ sharePct: 100 }] });
      expect(budget.basis.join(' ')).toMatch(/same objective.*INR 6,000 spent over 10 days.*INR 85\.71 \(70 leads\)/);
      await ok(put(o.id, 'budget', budget.value));
      await ok(put(o.id, 'creatives', (await recommend(o.id)).creatives.value));
      const { configuration } = await recommend(o.id);
      expect(configuration.value.campaign.specialAdCategory).toBe('HOUSING');
      await ok(put(o.id, 'configuration', configuration.value));
      const blockers = (await plan(o.id)).checks.filter((c: any) => !c.ok && c.severity === 'BLOCKER').map((c: any) => c.id);
      // Only what a person must supply is left: an approved asset.
      expect(blockers.every((id: string) => id.startsWith('creative:')), blockers.join()).toBe(true);
    } finally {
      await clear();
    }
  });
});
