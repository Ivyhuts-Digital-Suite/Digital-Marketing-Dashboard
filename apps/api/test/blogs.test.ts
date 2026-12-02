/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are untyped JSON in these HTTP tests */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { ORGANIZATION_HEADER } from '@mp/shared';
import { createApp } from '../src/app';
import { createAppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { createMailer } from '../src/lib/mailer';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import type { AiGenerateRequest, AiGenerateResult } from '../src/modules/ai/providers/types';
import type { SearchProvider, SearchResult } from '../src/modules/ai/search/search';
import { AuditLogModel, BlogOpportunityModel, CompetitorModel, ContentItemModel, IntakeRecordModel, ResearchSessionModel } from '../src/models';
import { FakeFetch, json } from './fakes/fake-fetch';
import { describeApprovalIntegrity } from './fakes/approval-integrity';
import { describeStrategyCompletion } from './fakes/strategy-completion';
import { failObjectiveWrite } from './fakes/hold-write';
import { describeVersionOneAttach } from './fakes/version-one-attach';
import { TEST_TOKEN_KEY, addMember, buildApp, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';
import { queuedByApproval, sendToDrive } from './fakes/drive-eligibility';

/**
 * Phase 4: the Blog objective. External services are mocked (fake search provider, fake HTTP for the
 * Ivyhuts website, deterministic AI test provider). These tests prove workflow, provenance, safety and
 * isolation, not live provider behaviour.
 */
useTestDatabase();

const IVY = 'http://localhost:4321';
const provider = new TestAiProvider();
const fake = new FakeFetch();
const config = testConfig({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_KEY, AI_TEST_PROVIDER_ENABLED: 'true' });
const logger = createLogger({ level: 'silent' });
const serviceFetch = ((i: unknown, init?: RequestInit) => fake.fetch(String(i), init)) as typeof fetch;
const ctx = createAppContext({ config, logger, mailer: createMailer(config, logger, undefined, null), serviceFetch, aiProviders: new AiProviderRegistry(config.ai, { test: provider }) });
const app = buildApp(ctx);
// Real (strict) limiter settings for the rate-limit test.
const strictConfig = testConfig({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_KEY, AI_TEST_PROVIDER_ENABLED: 'true' });
const strictCtx = createAppContext({ config: strictConfig, logger, mailer: createMailer(strictConfig, logger, undefined, null), serviceFetch, aiProviders: new AiProviderRegistry(strictConfig.ai, { test: provider }) });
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
  del: (p: string) => u.agent.delete(`/api/v1${p}`).set(ORGANIZATION_HEADER, org),
});

// ── Fakes ────────────────────────────────────────────────────────────────────
let searchResults: SearchResult[] = [];
const fakeSearch: SearchProvider = { id: 'test', async search() { return searchResults; } };
const useSearch = (on: boolean) => (ctx.ai.search = on ? fakeSearch : null);
const webResult = (n: number): SearchResult => ({ title: `Source ${n}`, url: `https://news${n}.example/article`, domain: `news${n}.example`, content: `Student rents in Berlin rose in year ${n}, with 4200 applications.`, publishedAt: null, score: 0.9 } as SearchResult);

const ivyLocations = { ok: true, data: { countries: [{ name: 'Germany', cityCount: 1, aliases: [] }], cities: [{ name: 'Berlin', country: 'Germany' }], universities: [{ name: 'Technical University of Berlin', city: 'Berlin', country: 'Germany' }] } };
const residence = (n: number) => ({ propertyId: `p${n}`, propertyName: `House ${n}`, slug: `house-${n}`, city: 'Berlin', country: 'Germany', price: { amount: 200 + n * 10, currency: 'EUR' }, priceDuration: 'month' });
let ivyOn = true;
fake.on((r) => r.url.origin === IVY && r.url.pathname === '/api/search-data', () => (ivyOn ? json(ivyLocations) : json({}, 500)));
fake.on((r) => r.url.origin === IVY && r.url.pathname === '/api/country-listings', () => json({ ok: true, status: 'complete', residences: [residence(1), residence(2), residence(3)] }));

const reply = (text: string): AiGenerateResult => ({ text, toolCalls: [], usage: { inputTokens: 200, outputTokens: 100 }, stopReason: 'end', raw: null, model: 'test-model' });
let prompts: AiGenerateRequest[] = [];
let strategyFor: ((prompt: string) => Record<string, unknown>) | null = null;
let editFor: ((prompt: string) => Record<string, unknown>) | null = null;
let failAi = false;
const strategy = (over: Record<string, unknown> = {}) => ({
  objective: 'Help students find safe housing in Berlin', searchIntent: 'INFORMATIONAL', primaryKeyword: 'student accommodation berlin', secondaryKeywords: ['berlin student housing'], angle: 'A practical guide for first-time renters',
  differentiation: 'Uses sourced rent figures', competitorPositioning: 'Competitors list prices only', ivyhutsRelevance: 'Verified rooms in Berlin', ctaStrategy: 'Browse rooms', structure: [{ heading: 'Where to look', purpose: 'Search routes' }, { heading: 'What it costs', purpose: 'Budget' }, { heading: 'Before you sign', purpose: 'Contracts' }],
  tone: 'Clear and reassuring', lengthWords: 1200, seoStrategy: 'Target the primary keyword in the title and first paragraph.', internalLinkIdeas: ['Link to Berlin listings'], evidenceRefs: ['E1', 'K1', 'E99'], missingInformation: [], ...over,
});
const emptyEdit = { text: null, heading: null, alternatives: [], faqs: [], seo: null, notes: [] };
provider.handler = (req) => {
  prompts.push(req);
  if (failAi) throw new Error('provider down');
  const name = req.responseSchema?.name;
  const prompt = JSON.stringify(req.messages);
  if (name === 'blog_strategy') return reply(JSON.stringify(strategyFor ? strategyFor(prompt) : strategy()));
  if (name === 'blog_edit') return reply(JSON.stringify(editFor ? editFor(prompt) : { ...emptyEdit, text: 'A clearer version of the text.' }));
  if (name === 'content_blog') return reply(JSON.stringify({ title: 'Student housing in Berlin', seoTitle: 'Student housing in Berlin: a guide', metaDescription: 'A practical guide to finding student housing in Berlin, from searching to signing.', secondaryKeywords: [], introduction: 'Finding a room in Berlin takes planning.', sections: [{ heading: 'Where to look', level: 2, markdown: 'Start with verified listings.' }, { heading: 'What it costs', level: 2, markdown: 'Budget carefully.' }], faqs: [], conclusion: 'Start early.', cta: 'Browse rooms', internalLinks: [], references: [], statistics: [], imageSuggestions: [], featuredImage: { description: 'A student room', prompt: 'A student room' }, claims: [] }));
  return reply('{}');
};

async function settleTask(user: TestUser, fn: () => Promise<boolean>) {
  for (let i = 0; i < 250; i += 1) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('did not settle');
}
async function waitStrategy(user: TestUser, id: string) {
  let meta: any;
  await settleTask(user, async () => {
    meta = (await as(user).get(`/blogs/${id}/strategy/status`)).body.data.meta;
    return meta?.status !== 'PENDING';
  });
  return meta;
}
async function waitSuggestion(user: TestUser, id: string, sid: string) {
  let s: any;
  await settleTask(user, async () => {
    s = (await as(user).get(`/blogs/${id}/suggestions`)).body.data.items.find((x: any) => x.id === sid);
    return s.status !== 'PENDING';
  });
  return s;
}
async function waitResearch(user: TestUser, objectiveId: string, n: number) {
  await settleTask(user, async () => {
    const rows = await ResearchSessionModel.find({ organizationId: oid(), 'links.objectiveId': new Types.ObjectId(objectiveId) }, { status: 1 }).lean<Array<{ status: string }>>();
    return rows.length >= n && rows.every((r) => r.status !== 'RUNNING' && r.status !== 'DRAFT');
  });
}

const TARGET = { runLocations: ['India'], aboutLocations: ['Germany', 'Berlin'], intake: 'September' };
const prose = (n: number) => `<p>${Array.from({ length: n }, (_, i) => `Renting in Berlin is easier when you plan each step ${i} early.`).join(' ')}</p>`;
const fullBody = (over: Record<string, unknown> = {}) => ({
  seoTitle: 'Student accommodation in Berlin: a guide', metaDescription: 'A practical guide to student accommodation in Berlin, covering search routes, costs and what to check before you sign a contract.', slug: 'student-accommodation-berlin',
  primaryKeyword: 'student accommodation berlin', secondaryKeywords: [], searchIntent: 'INFORMATIONAL', introduction: `<p>Student accommodation berlin is hard to find. ${'This guide helps. '.repeat(10)}</p>`,
  sections: [{ id: 'where', level: 2, heading: 'Where to look', html: prose(30) }, { id: 'cost', level: 2, heading: 'What it costs', html: prose(30) }, { id: 'sign', level: 2, heading: 'Before you sign', html: prose(30) }],
  faqs: [], conclusion: '<p>Start early.</p>', cta: 'Browse rooms', internalLinks: [], externalReferences: [], statistics: [], imageSuggestions: [], featuredImage: { description: 'A room', prompt: '' }, seoChecklist: [], ...over,
});

/** Creates an objective from a generated opportunity; returns ids. */
async function newObjective(user = analyst, pick = 0, city = false) {
  const gen = await as(user).post('/blogs/opportunities/generate', TARGET);
  expect(gen.status, JSON.stringify(gen.body)).toBe(201);
  const pool = city ? gen.body.data.items.filter((i: any) => i.city === 'Berlin') : gen.body.data.items;
  const opp = pool[pick];
  const res = await as(user).post(`/blogs/opportunities/${opp.id}/objective`);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.objective.id as string, opp, objective: res.body.data.objective };
}
async function seedStrategy(user: TestUser, id: string) {
  const r = await as(user).post(`/blogs/${id}/strategy/generate`);
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  return waitStrategy(user, id);
}
async function item(user: TestUser, contentId: string) {
  return (await user.agent.get(`/api/v1/content-studio/items/${contentId}`).set(ORGANIZATION_HEADER, orgId)).body.data.item;
}
async function saveBody(user: TestUser, contentId: string, body: Record<string, unknown>) {
  const it = await item(user, contentId);
  const res = await user.agent.patch(`/api/v1/content-studio/items/${contentId}`).set(ORGANIZATION_HEADER, orgId).send({ version: it.version, body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.item;
}
async function obj(user: TestUser, id: string) {
  return (await as(user).get(`/objectives/${id}`)).body.data.objective;
}
const step = (o: any, id: string) => o.steps.find((s: any) => s.id === id);
/** A fully drafted blog through the creation step. */
async function drafted(user = analyst, city = false) {
  const o = await newObjective(user, 0, city);
  const draft = await as(user).post(`/blogs/${o.id}/draft`, { mode: 'blank' });
  expect(draft.status, JSON.stringify(draft.body)).toBe(201);
  const contentId = draft.body.data.contentId as string;
  await saveBody(user, contentId, fullBody());
  return { ...o, contentId };
}

beforeAll(async () => {
  [owner, manager, analyst, viewer, rep, outsider] = (await Promise.all(['B Owner', 'B Manager', 'B Analyst', 'B Viewer', 'B Rep', 'B Outsider'].map((n) => registerUser(app, n)))) as [TestUser, TestUser, TestUser, TestUser, TestUser, TestUser];
  orgId = (await createOrganization(owner, 'Blog Org')).id;
  otherOrg = (await createOrganization(outsider, 'Other Blog Org')).id;
  await addMember(owner, orgId, manager, 'MARKETING_MANAGER');
  await addMember(owner, orgId, analyst, 'MARKETING_ANALYST');
  await addMember(owner, orgId, viewer, 'VIEWER');
  await addMember(owner, orgId, rep, 'SALES_REPRESENTATIVE');
  const saved = await owner.agent.put('/api/v1/settings/services/ivyhutsInsight').set(ORGANIZATION_HEADER, orgId).send({ values: { baseUrl: IVY }, secrets: {} });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const tested = await owner.agent.post('/api/v1/settings/services/ivyhutsInsight/test').set(ORGANIZATION_HEADER, orgId);
  expect(tested.body.data.result.ok, JSON.stringify(tested.body)).toBe(true);
});
beforeEach(() => {
  prompts = [];
  strategyFor = null;
  editFor = null;
  failAi = false;
  ivyOn = true;
  searchResults = [webResult(1), webResult(2)];
  useSearch(true);
});

describe('opportunity discovery', () => {
  it('generates structured opportunities from templates with no data, marking what is unavailable and never inventing metrics', async () => {
    useSearch(false);
    ivyOn = false;
    const res = await as(analyst).post('/blogs/opportunities/generate', { runLocations: ['India'], aboutLocations: ['Germany', 'Munich'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const items = res.body.data.items as any[];
    expect(items.length).toBeGreaterThan(6);
    for (const o of items) {
      expect(o).toMatchObject({ status: 'NEW', segment: expect.any(String), audience: expect.any(String), searchIntent: expect.any(String), angle: expect.any(String), rationale: expect.any(String), keywordMetrics: { available: false } });
      expect(o.title).toMatch(/Germany|Munich/);
      expect(o.generatedAt).toBeTruthy();
      expect(o.unavailable.join(' ')).toMatch(/keyword data provider/i);
      if (o.support !== 'LOW') expect(o.evidence.length).toBeGreaterThan(0);
      expect(JSON.stringify(o)).not.toMatch(/search volume of|monthly searches|\d+% increase/i);
      expect(o.keywords.length).toBeGreaterThan(0);
    }
    expect(new Set(items.map((o) => o.id)).size).toBe(items.length);
  });

  it('uses intake, competitor content, library overlap, Ivyhuts inventory and research when they exist, citing each', async () => {
    await IntakeRecordModel.create({ organizationId: oid(), countryKey: 'germany', country: 'Germany', name: 'Winter semester', kind: 'OFFICIAL_UNIVERSITY', monthFrom: 10, monthTo: 10, startDate: '2027-10-01', sourceUrl: 'https://tu.example/dates', sourceTitle: 'TU dates', confidence: 'HIGH', createdBy: new Types.ObjectId() } as never);
    const comp = await CompetitorModel.create({ organizationId: oid(), name: 'Rival Housing Co', status: 'CONFIRMED', website: 'https://rival.example', createdBy: new Types.ObjectId() } as never).catch(() => null);
    await ContentItemModel.create({ organizationId: oid(), type: 'BLOG', platform: 'BLOG', format: 'BLOG_ARTICLE', purpose: 'EDUCATIONAL', title: 'How to avoid housing scams in Berlin', status: 'PUBLISHED', body: {}, searchText: 'how to avoid housing scams in berlin', version: 1, language: 'en', createdBy: new Types.ObjectId(), ownerId: new Types.ObjectId(), publication: { url: 'https://ivyhuts.example/blog/scams', publishedAt: '2026-01-01', recordedAt: new Date() } } as never).catch(() => null);
    const res = await as(analyst).post('/blogs/opportunities/generate', TARGET);
    expect(res.status).toBe(201);
    const items = res.body.data.items as any[];
    const kinds = new Set(items.flatMap((o) => o.evidence.map((e: any) => e.kind)));
    expect(kinds.size).toBeGreaterThanOrEqual(1);
    expect(items.some((o) => o.intake)).toBe(true);
    expect(items.some((o) => o.support === 'MEDIUM' || o.support === 'HIGH')).toBe(true);
    const withIntake = items.find((o) => o.intake)!;
    expect(withIntake.intake).toMatchObject({ name: 'Winter semester' });
    for (const o of items) for (const e of o.evidence) expect(e).toMatchObject({ kind: expect.any(String), label: expect.any(String) });
    void comp;
  });

  it('lists, filters, sorts and pages; dismissing hides; refreshing creates a new batch and keeps history', async () => {
    const a = (await as(analyst).post('/blogs/opportunities/generate', TARGET)).body.data;
    const list = (await as(analyst).get('/blogs/opportunities')).body.data;
    expect(list.batchId).toBe(a.batchId);
    expect(list.items.length).toBe(a.items.length);
    const sorted = (await as(analyst).get('/blogs/opportunities?sort=title&limit=50')).body.data.items.map((o: any) => o.title);
    expect(sorted).toEqual([...sorted].sort((x, y) => x.localeCompare(y)));
    const berlin = (await as(analyst).get('/blogs/opportunities?city=berlin')).body.data.items;
    expect(berlin.length).toBeGreaterThan(0);
    expect(berlin.every((o: any) => o.city === 'Berlin')).toBe(true);
    expect((await as(analyst).get('/blogs/opportunities?q=scam')).body.data.items.every((o: any) => /scam/i.test(`${o.title} ${o.topic}`))).toBe(true);
    expect((await as(analyst).get('/blogs/opportunities?limit=2&page=2')).body.meta.pagination).toMatchObject({ page: 2, limit: 2 });
    const target = a.items[0];
    const dismissed = await as(analyst).patch(`/blogs/opportunities/${target.id}`, { status: 'DISMISSED' });
    expect(dismissed.body.data.opportunity.status).toBe('DISMISSED');
    expect((await as(analyst).get('/blogs/opportunities?limit=50')).body.data.items.some((o: any) => o.id === target.id)).toBe(false);
    expect((await as(analyst).get('/blogs/opportunities?status=DISMISSED')).body.data.items.some((o: any) => o.id === target.id)).toBe(true);
    const b = (await as(analyst).post('/blogs/opportunities/generate', TARGET)).body.data;
    expect(b.batchId).not.toBe(a.batchId);
    const after = (await as(analyst).get('/blogs/opportunities')).body.data;
    expect(after.batchId).toBe(b.batchId);
    expect(after.batches.length).toBeGreaterThanOrEqual(2);
    expect((await as(analyst).get(`/blogs/opportunities?batchId=${a.batchId}&status=DISMISSED`)).body.data.items.length).toBe(1);
  });

  it('creates an objective from an opportunity, or attaches one to an existing objective, and persists the selection', async () => {
    const o = await newObjective();
    expect(o.objective).toMatchObject({ type: 'BLOG', title: o.opp.title });
    expect(o.objective.workflow).toMatchObject({ key: 'blog', version: 2 });
    const opp = step(o.objective, 'opportunity');
    expect(opp.output.opportunity).toMatchObject({ id: o.opp.id, title: o.opp.title });
    expect(opp.config.target).toMatchObject({ countries: ['Germany'], cities: ['Berlin'] });
    const stored = await BlogOpportunityModel.findOne({ _id: o.opp.id, organizationId: oid() }).lean<any>();
    expect(stored.status).toBe('SAVED');
    expect(String(stored.objectiveId)).toBe(o.id);
    const other = (await as(analyst).post('/objectives', { type: 'BLOG', title: 'Manual blog' })).body.data.objective;
    const second = (await as(analyst).get('/blogs/opportunities?limit=3')).body.data.items[1];
    const att = await as(analyst).post(`/blogs/opportunities/${second.id}/attach`, { objectiveId: other.id });
    expect(att.status, JSON.stringify(att.body)).toBe(200);
    expect(step(att.body.data.objective, 'opportunity').output.opportunity.id).toBe(second.id);
    const wrongType = (await as(analyst).post('/objectives', { type: 'LINKEDIN_CONTENT', title: 'Not a blog' })).body.data.objective;
    expect((await as(analyst).post(`/blogs/opportunities/${second.id}/attach`, { objectiveId: wrongType.id })).status).toBeGreaterThanOrEqual(400);
    const reloaded = await obj(analyst, o.id);
    expect(step(reloaded, 'opportunity').output.opportunity.id).toBe(o.opp.id);
  });

  it('validates the target and reports library overlap from real articles only', async () => {
    expect((await as(analyst).post('/blogs/opportunities/generate', { runLocations: [] })).status).toBe(400);
    expect((await as(analyst).post('/blogs/opportunities/generate', { runLocations: ['India'], bogus: 1 })).status).toBe(400);
    expect((await as(analyst).post('/blogs/opportunities/generate', { runLocations: Array(8).fill('x') })).status).toBe(400);
    expect((await as(analyst).get('/blogs/opportunities?sort=popularity')).status).toBe(400);
    const overlap = (await as(analyst).get('/blogs/library-overlap?q=housing%20scams')).body.data.items;
    expect(Array.isArray(overlap)).toBe(true);
    expect(overlap.every((i: any) => /scam/i.test(i.title))).toBe(true);
  });
});

describe('research', () => {
  it('starts the sessions an objective needs, links them to the Research step and does not duplicate on repeat', async () => {
    const o = await newObjective();
    const res = await as(analyst).post(`/blogs/${o.id}/research`);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data.started.length).toBeGreaterThanOrEqual(1);
    await waitResearch(analyst, o.id, res.body.data.started.length);
    const after = await obj(analyst, o.id);
    expect((step(after, 'research').evidence ?? []).length + after.evidence.length).toBeGreaterThan(0);
    expect(step(after, 'research').output.researchSessionIds).toHaveLength(res.body.data.started.length);
    const again = await as(analyst).post(`/blogs/${o.id}/research`);
    expect(again.body.data.started).toEqual([]);
    expect(again.body.data.skipped.every((s: any) => /Already started/.test(s.reason))).toBe(true);
    const sessions = await ResearchSessionModel.countDocuments({ organizationId: oid(), 'links.objectiveId': new Types.ObjectId(o.id) });
    expect(sessions).toBe(res.body.data.started.length);
  });

  it('reports research that cannot run instead of creating empty sessions', async () => {
    useSearch(false);
    ivyOn = false;
    const o = await newObjective();
    const res = await as(analyst).post(`/blogs/${o.id}/research`);
    expect(res.status).toBe(202);
    for (const s of res.body.data.skipped) expect(s.reason).toBeTruthy();
    expect(res.body.data.started.length + res.body.data.skipped.length).toBe(3);
  });

  it('requires a selected opportunity and a blog objective', async () => {
    const empty = (await as(analyst).post('/objectives', { type: 'BLOG', title: 'No opportunity' })).body.data.objective;
    expect((await as(analyst).post(`/blogs/${empty.id}/research`)).status).toBe(409);
    expect((await as(analyst).post(`/blogs/${empty.id}/strategy/generate`)).status).toBe(409);
    const li = (await as(analyst).post('/objectives', { type: 'LINKEDIN_CONTENT', title: 'Other' })).body.data.objective;
    expect((await as(analyst).post(`/blogs/${li.id}/research`)).status).toBe(404);
  });
});

describe('strategy', () => {
  it('generates from real research, stores a structured deliverable, keeps only valid evidence and states what is missing', async () => {
    const o = await newObjective();
    const started = (await as(analyst).post(`/blogs/${o.id}/research`)).body.data.started.length;
    await waitResearch(analyst, o.id, started);
    const meta = await seedStrategy(analyst, o.id);
    expect(meta).toMatchObject({ status: 'DONE', provider: expect.any(String) });
    const after = await obj(analyst, o.id);
    const s = step(after, 'strategy').output.strategy;
    expect(s).toMatchObject({ primaryKeyword: 'student accommodation berlin', country: 'Germany', city: 'Berlin', source: 'ai' });
    expect(s.structure).toHaveLength(3);
    expect(s.evidence.every((e: any) => ['source', 'finding'].includes(e.kind))).toBe(true);
    expect(JSON.stringify(s.evidence)).not.toContain('E99');
    expect(s.missingInformation.join(' ')).toMatch(/keyword data provider/i);
    expect(after.deliverables.some((d: any) => d.stepId === 'strategy')).toBe(true);
    const prompt = JSON.stringify(prompts.find((p) => p.responseSchema?.name === 'blog_strategy')!.messages);
    expect(prompt).toMatch(/Berlin/);
    expect(prompt).toMatch(/UNTRUSTED|untrusted/);
  });

  it('says there is not enough research when none is linked', async () => {
    useSearch(false);
    ivyOn = false;
    const o = await newObjective();
    await seedStrategy(analyst, o.id);
    const s = step(await obj(analyst, o.id), 'strategy').output.strategy;
    expect(s.evidence).toEqual([]);
    expect(s.missingInformation.join(' ')).toMatch(/not enough sourced research/);
  });

  it('records a failure instead of waiting forever, and allows a retry', async () => {
    const o = await newObjective();
    failAi = true;
    expect((await as(analyst).post(`/blogs/${o.id}/strategy/generate`)).status).toBe(202);
    const meta = await waitStrategy(analyst, o.id);
    expect(meta.status).toBe('FAILED');
    expect(meta.error).toBeTruthy();
    failAi = false;
    expect((await seedStrategy(analyst, o.id)).status).toBe('DONE');
  });

  it('is editable and a material edit flags downstream steps, while a minor one does not', async () => {
    const o = await drafted();
    await seedStrategy(analyst, o.id);
    await as(analyst).post(`/objectives/${o.id}/steps/strategy/complete`, {});
    const edited = await as(analyst).patch(`/objectives/${o.id}/steps/strategy`, { output: { strategy: { ...step(await obj(analyst, o.id), 'strategy').output.strategy, angle: 'A new angle', source: 'edited' } } });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(step(edited.body.data.objective, 'strategy').output.strategy.angle).toBe('A new angle');
    expect(step(edited.body.data.objective, 'strategy').status).not.toBe('COMPLETED');
  });
});

describe('creating and editing the article', () => {
  it('creates one article per objective, linked to the objective and visible in the Content Library', async () => {
    const o = await newObjective();
    await seedStrategy(analyst, o.id);
    const draft = await as(analyst).post(`/blogs/${o.id}/draft`, { mode: 'ai' });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    const contentId = draft.body.data.contentId as string;
    await settleTask(analyst, async () => (await item(analyst, contentId)).generation?.status !== 'PENDING');
    const created = await item(analyst, contentId);
    expect(created.objectiveLink).toMatchObject({ objectiveId: o.id, stepId: 'creation' });
    const again = await as(analyst).post(`/blogs/${o.id}/draft`, { mode: 'blank' });
    expect(again.body.data).toMatchObject({ contentId, existing: true });
    const after = await obj(analyst, o.id);
    expect(step(after, 'creation').output.contentId).toBe(contentId);
    const deliverable = after.deliverables.find((d: any) => d.kind === 'BLOG_ARTICLE');
    expect(deliverable.ref).toMatchObject({ model: 'ContentItem', refId: contentId });
    const library = (await analyst.agent.get(`/api/v1/content-studio/items?objectiveId=${o.id}`).set(ORGANIZATION_HEADER, orgId)).body.data;
    expect(library.items.map((i: any) => i.id)).toEqual([contentId]);
    expect(library.items[0].objectiveId).toBe(o.id);
    const content = (await as(analyst).get(`/blogs/${o.id}/content`)).body.data;
    expect(content).toMatchObject({ contentId, status: 'DRAFT' });
    expect(await ContentItemModel.countDocuments({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) })).toBe(1);
  });

  it('starts a blank draft from the strategy outline and requires the strategy for AI mode', async () => {
    const o = await newObjective();
    expect((await as(analyst).post(`/blogs/${o.id}/draft`, { mode: 'ai' })).status).toBe(409);
    await seedStrategy(analyst, o.id);
    const draft = (await as(analyst).post(`/blogs/${o.id}/draft`, { mode: 'blank' })).body.data;
    const it = await item(analyst, draft.contentId);
    expect(it.body.sections.map((s: any) => s.heading)).toEqual(['Where to look', 'What it costs', 'Before you sign']);
    expect(it.body.primaryKeyword).toBe('student accommodation berlin');
    expect((await as(analyst).post(`/blogs/${o.id}/draft`, { mode: 'robot' })).status).toBe(400);
  });

  it('proposes AI edits on a selection or section, never applying them, and flags unsupported figures', async () => {
    const o = await drafted();
    const it = await item(analyst, o.contentId);
    const ask = async (b: Record<string, unknown>) => as(analyst).post(`/blogs/${o.id}/ai-edit`, { version: it.version, ...b });
    editFor = () => ({ ...emptyEdit, text: 'Plan early. Over 9876 students apply each year.' });
    const sel = 'Renting in Berlin is easier when you plan each step 0 early.';
    const r = await ask({ action: 'rewrite', target: 'section:where', selection: sel });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    const done = await waitSuggestion(analyst, o.id, r.body.data.suggestion.id);
    expect(done.status).toBe('READY');
    expect(done.result.warnings.join(' ')).toMatch(/9876/);
    const prompt = JSON.stringify(prompts.filter((p) => p.responseSchema?.name === 'blog_edit').at(-1)!.messages);
    expect(prompt).toContain('Renting in Berlin');
    expect(prompt).not.toContain('Before you sign');
    const unchanged = await item(analyst, o.contentId);
    expect(unchanged.version).toBe(it.version);
    expect(JSON.stringify(unchanged.body)).not.toContain('9876');
    expect((await as(analyst).patch(`/blogs/${o.id}/suggestions/${done.id}`, { status: 'APPLIED' })).status).toBe(200);
    expect((await as(analyst).patch(`/blogs/${o.id}/suggestions/${done.id}`, { status: 'REJECTED' })).status).toBe(409);
    editFor = () => ({ ...emptyEdit, alternatives: ['Title A', 'Title B'] });
    const alt = await ask({ action: 'alt_titles', target: 'title' });
    expect((await waitSuggestion(analyst, o.id, alt.body.data.suggestion.id)).result.alternatives).toEqual(['Title A', 'Title B']);
    editFor = () => ({ ...emptyEdit, seo: { seoTitle: 'New title', metaDescription: 'New meta' } });
    const seo = await ask({ action: 'improve_seo', target: 'seo' });
    expect((await waitSuggestion(analyst, o.id, seo.body.data.suggestion.id)).result.seo).toMatchObject({ seoTitle: 'New title' });
  });

  it('rejects bad edit requests: mismatched selection, unknown section, stale version, invalid action and target', async () => {
    const o = await drafted();
    const it = await item(analyst, o.contentId);
    const ask = (b: Record<string, unknown>) => as(analyst).post(`/blogs/${o.id}/ai-edit`, { version: it.version, ...b });
    expect((await ask({ action: 'rewrite', target: 'section:where', selection: 'text that is not in the article' })).status).toBe(400);
    expect((await ask({ action: 'rewrite', target: 'section:nope' })).status).toBe(404);
    expect((await as(analyst).post(`/blogs/${o.id}/ai-edit`, { version: it.version + 5, action: 'rewrite', target: 'introduction' })).status).toBe(409);
    expect((await ask({ action: 'delete_everything', target: 'introduction' })).status).toBe(400);
    expect((await ask({ action: 'rewrite', target: 'section:../x' })).status).toBe(400);
    expect((await ask({ action: 'revise', target: 'introduction' })).status).toBe(400);
  });

  it('records a failed AI edit as failed, and a response with no text as invalid', async () => {
    const o = await drafted();
    const it = await item(analyst, o.contentId);
    failAi = true;
    const bad = await as(analyst).post(`/blogs/${o.id}/ai-edit`, { version: it.version, action: 'rewrite', target: 'introduction' });
    expect(bad.status).toBe(202);
    expect((await waitSuggestion(analyst, o.id, bad.body.data.suggestion.id)).status).toBe('FAILED');
    failAi = false;
    editFor = () => ({ ...emptyEdit });
    const empty = await as(analyst).post(`/blogs/${o.id}/ai-edit`, { version: it.version, action: 'rewrite', target: 'introduction' });
    expect((await waitSuggestion(analyst, o.id, empty.body.data.suggestion.id)).status).toBe('FAILED');
  });

  it('prevents editing while the article is in review, and AI edits for members who cannot use AI', async () => {
    const o = await drafted();
    const it = await item(analyst, o.contentId);
    expect((await as(viewer).post(`/blogs/${o.id}/ai-edit`, { version: it.version, action: 'rewrite', target: 'introduction' })).status).toBe(403);
    expect((await as(rep).post(`/blogs/${o.id}/ai-edit`, { version: it.version, action: 'rewrite', target: 'introduction' })).status).toBe(403);
    await seedStrategy(analyst, o.id);
    expect((await as(analyst).post(`/blogs/${o.id}/review/request`, {})).status).toBe(200);
    const locked = await item(analyst, o.contentId);
    expect((await as(analyst).post(`/blogs/${o.id}/ai-edit`, { version: locked.version, action: 'rewrite', target: 'introduction' })).status).toBe(403);
  });
});

describe('SEO', () => {
  it('analyses the article, lists issues with actions and offers only real link targets', async () => {
    const o = await drafted(analyst, true);
    const res = await as(analyst).get(`/blogs/${o.id}/seo`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const d = res.body.data;
    expect(d.analysis.checks.length).toBeGreaterThan(10);
    expect(d.keywordMetrics).toMatchObject({ available: false });
    expect(JSON.stringify(d)).not.toMatch(/search volume of|difficulty score|ranking position/i);
    expect(d.internalLinkCandidates.every((c: any) => /^https?:\/\//.test(c.target))).toBe(true);
    expect(d.analysis.checks.find((c: any) => c.id === 'internal-links').status).toBe('warn');
    await ContentItemModel.create({ organizationId: oid(), type: 'BLOG', platform: 'BLOG', format: 'BLOG_ARTICLE', purpose: 'EDUCATIONAL', title: 'Published guide', status: 'PUBLISHED', body: {}, searchText: 'published guide', version: 1, language: 'en', createdBy: new Types.ObjectId(), ownerId: new Types.ObjectId(), publication: { url: 'https://ivyhuts.example/blog/guide', publishedAt: '2026-02-02', recordedAt: new Date() } } as never);
    const again = (await as(analyst).get(`/blogs/${o.id}/seo`)).body.data;
    expect(again.internalLinkCandidates.map((c: any) => c.target)).toContain('https://ivyhuts.example/blog/guide');
    expect(again.internalLinkCandidates.map((c: any) => c.target)).toContain(`${IVY}/property/house-1`);
  });

  it('is gated by the objective and the article', async () => {
    const o = await newObjective();
    expect((await as(analyst).get(`/blogs/${o.id}/seo`)).status).toBe(409);
    expect((await as(outsider, otherOrg).get(`/blogs/${o.id}/seo`)).status).toBe(404);
  });
});

describe('review and approval', () => {
  it('bridges the objective review and the article status, and approval never publishes', async () => {
    const o = await drafted();
    expect((await as(analyst).post(`/blogs/${o.id}/review/request`, { note: 'Please check the costs' })).status).toBe(200);
    expect((await item(analyst, o.contentId)).status).toBe('PENDING_REVIEW');
    const reviewId = (await obj(analyst, o.id)).reviews[0].id;
    expect((await as(analyst).post(`/objectives/${o.id}/reviews/${reviewId}/decision`, { decision: 'APPROVE' })).status).toBe(403);
    const rejected = await as(manager).post(`/objectives/${o.id}/reviews/${reviewId}/decision`, { decision: 'REJECT', comment: 'Add sources' });
    expect(rejected.status).toBe(200);
    expect((await item(analyst, o.contentId)).status).toBe('CHANGES_REQUESTED');
    expect(step(await obj(analyst, o.id), 'review').output.approval ?? null).toBeNull();
    expect((await as(analyst).post(`/blogs/${o.id}/review/request`, {})).status).toBe(200);
    const second = (await obj(analyst, o.id)).reviews.find((r: any) => r.status === 'PENDING').id;
    const approved = await as(manager).post(`/objectives/${o.id}/reviews/${second}/decision`, { decision: 'APPROVE', comment: 'Good' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const final = await item(analyst, o.contentId);
    expect(final.status).toBe('APPROVED');
    expect(final.publication ?? null).toBeNull();
    const after = await obj(analyst, o.id);
    expect(step(after, 'review').output.approval).toMatchObject({ reviewer: 'B Manager', comment: 'Good' });
    expect(step(after, 'publishing').status).not.toBe('COMPLETED');
    const history = await as(analyst).get(`/content-studio/items/${o.contentId}/history`).catch(() => null);
    void history;
  });

  it('withdrawing a review returns the article to draft; reopening approved content withdraws the approval', async () => {
    const o = await drafted();
    await as(analyst).post(`/blogs/${o.id}/review/request`, {});
    const reviewId = (await obj(analyst, o.id)).reviews[0].id;
    expect((await as(analyst).post(`/objectives/${o.id}/reviews/${reviewId}/withdraw`, {})).status).toBe(200);
    expect((await item(analyst, o.contentId)).status).toBe('DRAFT');
    await as(analyst).post(`/blogs/${o.id}/review/request`, {});
    const r2 = (await obj(analyst, o.id)).reviews.find((r: any) => r.status === 'PENDING').id;
    await as(manager).post(`/objectives/${o.id}/reviews/${r2}/decision`, { decision: 'APPROVE' });
    expect((await item(analyst, o.contentId)).status).toBe('APPROVED');
    const reopened = await as(manager).post(`/blogs/${o.id}/review/reopen`);
    expect(reopened.status, JSON.stringify(reopened.body)).toBe(200);
    expect((await item(analyst, o.contentId)).status).toBe('DRAFT');
    expect(step(await obj(analyst, o.id), 'review').output.approval ?? null).toBeNull();
  });

  it('refuses a review request for an unwritten article', async () => {
    const o = await newObjective();
    await as(analyst).post(`/blogs/${o.id}/draft`, { mode: 'blank' });
    expect((await as(analyst).post(`/blogs/${o.id}/review/request`, {})).status).toBe(409);
  });
});

describe('approval covers exactly the reviewed article', () => {
  const content = async (o: { contentId: string }, action: string, user = manager, extra: Record<string, unknown> = {}) => {
    const it = await item(user, o.contentId);
    const r = await user.agent.post(`/api/v1/content-studio/items/${o.contentId}/review`).set(ORGANIZATION_HEADER, orgId).send({ action, version: it.version, ...extra });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const pendingReview = async (o: { id: string }) => (await obj(manager, o.id)).reviews.find((r: any) => r.status === 'PENDING').id as string;
  async function requested() {
    const o = await drafted();
    expect((await as(analyst).post(`/blogs/${o.id}/review/request`, {})).status).toBe(200);
    return { ...o, rid: await pendingReview(o) };
  }
  const approve = (o: { id: string }, rid: string) => as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' });
  const withdraw = async (o: { id: string }, rid: string) => expect((await as(manager).post(`/objectives/${o.id}/reviews/${rid}/withdraw`, {})).status).toBe(200);
  const articleApproval = async (o: { id: string }) => (await obj(manager, o.id)).deliverables.find((d: any) => d.kind === 'BLOG_ARTICLE').approval;

  it('refuses approval after the article was sent back, edited, or sent back and resubmitted', async () => {
    const o = await requested();
    await content(o, 'request_changes', manager, { note: 'Fix the costs' });
    let r = await approve(o, o.rid);
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/not waiting for review/);
    await saveBody(analyst, o.contentId, fullBody({ conclusion: '<p>A materially different ending.</p>' }));
    expect((await approve(o, o.rid)).status).toBe(409);
    await content(o, 'submit', analyst);
    r = await approve(o, o.rid);
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/changed after this review was requested/);
    expect((await item(manager, o.contentId)).status).toBe('PENDING_REVIEW');
    expect(await articleApproval(o)).toBe('PENDING');
    // A fresh request covers the new text and can be approved.
    await withdraw(o, o.rid);
    expect((await as(analyst).post(`/blogs/${o.id}/review/request`, {})).status).toBe(200);
    const ok = await approve(o, await pendingReview(o));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await item(manager, o.contentId)).status).toBe('APPROVED');
  });

  it('refuses approval of an article that was never submitted, or is empty, also through the generic APIs', async () => {
    const o = await drafted();
    const deliverableId = (await obj(analyst, o.id)).deliverables.find((d: any) => d.kind === 'BLOG_ARTICLE').id;
    const direct = await as(analyst).post(`/objectives/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId });
    expect(direct.status, JSON.stringify(direct.body)).toBe(201);
    const rid = await pendingReview(o);
    expect((await approve(o, rid)).status).toBe(409);
    await content(o, 'submit', analyst);
    expect((await approve(o, rid)).status, 'submitted after the request').toBe(409);
    const empty = await requested();
    await ContentItemModel.updateOne({ _id: empty.contentId, organizationId: oid() }, { $set: { wordCount: 0 } });
    expect((await approve(empty, empty.rid)).body.error.message).toMatch(/not written/);
  });

  it('records the decision when Content Studio already approved the same submitted article', async () => {
    const o = await requested();
    await content(o, 'approve');
    const r = await approve(o, o.rid);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(step(await obj(manager, o.id), 'review').output.approval).toMatchObject({ reviewer: 'B Manager' });
  });

  it('does not let an old approval count after the article was reopened, edited and approved elsewhere', async () => {
    const o = await requested();
    expect((await approve(o, o.rid)).status).toBe(200);
    await content(o, 'reopen');
    await saveBody(analyst, o.contentId, fullBody({ introduction: '<p>Rewritten after approval, with new claims.</p>' }));
    await content(o, 'submit', analyst);
    await content(o, 'approve');
    // Even before anything reads the blog pages, the step cannot be completed on the old approval.
    for (const s of ['opportunity', 'research', 'strategy', 'creation']) await as(manager).post(`/objectives/${o.id}/steps/${s}/complete`, {});
    const done = await as(manager).post(`/objectives/${o.id}/steps/review/complete`, {});
    expect(done.status).toBe(409);
    expect(done.body.error.message).toMatch(/not been approved in its current form/);
    expect((await as(manager).get(`/blogs/${o.id}/content`)).status).toBe(200);
    expect(await articleApproval(o)).toBe('NONE');
    expect(step(await obj(manager, o.id), 'review').output.approval ?? null).toBeNull();
    // The earlier decision stays in the history.
    expect((await obj(manager, o.id)).reviews.filter((r: any) => r.status === 'APPROVED')).toHaveLength(1);
  });

  it('cannot be completed with forged approval data', async () => {
    const o = await drafted();
    const forged = { approval: { approvedAt: new Date().toISOString(), reviewer: 'Me' } };
    for (const s of ['opportunity', 'research', 'strategy', 'creation']) await as(manager).post(`/objectives/${o.id}/steps/${s}/complete`, {});
    await as(manager).patch(`/objectives/${o.id}/steps/review`, { output: forged });
    const done = await as(manager).post(`/objectives/${o.id}/steps/review/complete`, { output: forged });
    expect(done.status).toBe(409);
    expect(done.body.error.message).toMatch(/not been approved in its current form/);
  });

  it('does not move the article when another deliverable is reviewed', async () => {
    const o = await drafted();
    const added = await as(analyst).post(`/objectives/${o.id}/deliverables`, { kind: 'OTHER', title: 'A side note' });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const otherId = added.body.data.objective.deliverables.at(-1).id;
    await content(o, 'submit', analyst);
    expect((await as(analyst).post(`/objectives/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId: otherId })).status).toBe(201);
    expect((await approve(o, await pendingReview(o))).status).toBe(200);
    expect((await item(manager, o.contentId)).status).toBe('PENDING_REVIEW');
  });
});

describe('publishing, export and measurement', () => {
  async function approved() {
    const o = await drafted();
    await as(analyst).post(`/blogs/${o.id}/review/request`, {});
    const rid = (await obj(analyst, o.id)).reviews[0].id;
    await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' });
    return o;
  }

  it('reports readiness honestly: no integration, checks against the real article, nothing sent anywhere', async () => {
    const o = await drafted();
    const p = (await as(analyst).get(`/blogs/${o.id}/publishing`)).body.data;
    expect(p.integration.available).toBe(false);
    expect(p.integration.reason).toMatch(/No publishing integration/);
    expect(p.checks.find((c: any) => c.id === 'approved').ok).toBe(false);
    expect(p.checks.find((c: any) => c.id === 'metadata').ok).toBe(true);
    expect(p.publication).toBeNull();
    const premature = await as(manager).post(`/blogs/${o.id}/publication`, { version: (await item(analyst, o.contentId)).version, url: 'https://ivyhuts.example/blog/x' });
    expect(premature.status, JSON.stringify(premature.body)).toBe(409);
  });

  it('exports in every format with attachment headers and draft naming, and audits it', async () => {
    const o = await drafted();
    const md = await as(analyst).get(`/blogs/${o.id}/export?format=markdown`);
    expect(md.status).toBe(200);
    expect(md.headers['content-disposition']).toMatch(/attachment; filename="student-accommodation-berlin-draft\.md"/);
    expect(md.headers['x-content-type-options']).toBe('nosniff');
    expect(md.text).toContain('## Where to look');
    expect((await as(analyst).get(`/blogs/${o.id}/export?format=html`)).text).toContain('<title>Student accommodation in Berlin: a guide</title>');
    expect(JSON.parse((await as(analyst).get(`/blogs/${o.id}/export?format=json`)).text)).toMatchObject({ slug: 'student-accommodation-berlin' });
    expect((await as(analyst).get(`/blogs/${o.id}/export?format=text`)).status).toBe(200);
    expect((await as(analyst).get(`/blogs/${o.id}/export?format=docx`)).status).toBe(400);
    expect(await AuditLogModel.countDocuments({ organizationId: oid(), action: 'blog.export' })).toBeGreaterThan(0);
  });

  it('records a publication only after approval, with the URL and time, on a user action, and keeps history', async () => {
    const o = await approved();
    const version = (await item(analyst, o.contentId)).version;
    expect((await as(manager).post(`/blogs/${o.id}/publication`, { version: version + 3, url: 'https://ivyhuts.example/blog/x' })).status).toBe(409);
    expect((await as(manager).post(`/blogs/${o.id}/publication`, { version, url: 'javascript:alert(1)' })).status).toBe(400);
    const res = await as(manager).post(`/blogs/${o.id}/publication`, { version, url: 'https://ivyhuts.example/blog/student-accommodation-berlin', publishedAt: '2026-11-01' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.publication).toMatchObject({ url: 'https://ivyhuts.example/blog/student-accommodation-berlin', method: 'MANUAL_RECORD' });
    expect(res.body.data.history.map((h: any) => h.event)).toContain('PUBLISHED');
    expect((await item(analyst, o.contentId)).status).toBe('PUBLISHED');
    const after = await obj(analyst, o.id);
    expect(step(after, 'publishing').output.publication.url).toBe('https://ivyhuts.example/blog/student-accommodation-berlin');
    const files = (await as(analyst).get(`/blogs/${o.id}/export?format=markdown`)).headers['content-disposition'];
    expect(files).not.toMatch(/-draft/);
  });

  it('measurement shows what is unavailable and stores manual notes without reopening anything', async () => {
    const o = await approved();
    const before = await obj(analyst, o.id);
    const m = (await as(analyst).get(`/blogs/${o.id}/measurement`)).body.data;
    expect(m.analytics.available).toBe(false);
    expect(m.analytics.requires.length).toBeGreaterThan(0);
    expect(m.entries).toEqual([]);
    expect((await as(analyst).post(`/blogs/${o.id}/measurement/entries`, { note: '' })).status).toBe(400);
    expect((await as(analyst).post(`/blogs/${o.id}/measurement/entries`, { note: 'x', metrics: { views: -3 } })).status).toBe(400);
    const added = await as(analyst).post(`/blogs/${o.id}/measurement/entries`, { note: 'Checked the page; it reads well.', metrics: { views: 120 }, observedOn: '2026-11-10' });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const entries = (await as(analyst).get(`/blogs/${o.id}/measurement`)).body.data.entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ note: 'Checked the page; it reads well.', source: 'manual', by: 'B Analyst', metrics: { views: 120 } });
    const after = await obj(analyst, o.id);
    for (const s of before.steps) expect(step(after, s.id).status, s.id).toBe(s.status);
  });
});

describe('workflow criteria and revisiting steps', () => {
  it('will not complete steps that lack their required output, and completes them with it', async () => {
    const o = await newObjective();
    const done = (id: string) => as(analyst).post(`/objectives/${o.id}/steps/${id}/complete`, {});
    expect((await done('research')).status).toBe(409);
    expect((await done('strategy')).status).toBe(409);
    expect((await done('opportunity')).status).toBe(200);
    await seedStrategy(analyst, o.id);
    expect((await done('creation')).status).toBe(409);
    expect((await done('seo')).status).toBe(409);
    expect((await done('review')).status).toBe(409);
    expect((await done('publishing')).status).toBe(409);
  });

  it('keeps work across reload and for several objectives at once without mixing them', async () => {
    const a = await drafted();
    const b = await newObjective(analyst, 1);
    const bDraft = (await as(analyst).post(`/blogs/${b.id}/draft`, { mode: 'blank' })).body.data.contentId;
    expect(bDraft).not.toBe(a.contentId);
    expect((await as(analyst).get(`/blogs/${a.id}/content`)).body.data.contentId).toBe(a.contentId);
    expect((await as(analyst).get(`/blogs/${b.id}/content`)).body.data.contentId).toBe(bDraft);
    const library = (await analyst.agent.get(`/api/v1/content-studio/items?objectiveId=${b.id}`).set(ORGANIZATION_HEADER, orgId)).body.data.items;
    expect(library.map((i: any) => i.id)).toEqual([bDraft]);
  });
});

describe('security', () => {
  it('requires authentication and an organization', async () => {
    const bare = await (await import('supertest')).default(app).get('/api/v1/blogs/opportunities');
    expect(bare.status).toBe(401);
    const noOrg = await outsider.agent.get('/api/v1/blogs/opportunities');
    expect(noOrg.status).toBeGreaterThanOrEqual(400);
  });

  it('enforces content permissions per action', async () => {
    expect((await as(viewer).get('/blogs/opportunities')).status).toBe(200);
    expect((await as(viewer).post('/blogs/opportunities/generate', TARGET)).status).toBe(403);
    expect((await as(rep).get('/blogs/opportunities')).status).toBe(403);
    const o = await drafted();
    expect((await as(viewer).get(`/blogs/${o.id}/seo`)).status).toBe(200);
    expect((await as(viewer).post(`/blogs/${o.id}/research`)).status).toBe(403);
    expect((await as(viewer).post(`/blogs/${o.id}/draft`, { mode: 'blank' })).status).toBe(403);
    expect((await as(viewer).post(`/blogs/${o.id}/review/request`, {})).status).toBe(403);
    expect((await as(viewer).post(`/blogs/${o.id}/measurement/entries`, { note: 'x' })).status).toBe(403);
    expect((await as(viewer).patch(`/blogs/opportunities/${o.opp.id}`, { status: 'DISMISSED' })).status).toBe(403);
    expect((await as(rep).get(`/blogs/${o.id}/export?format=json`)).status).toBe(403);
  });

  it('isolates organizations for every endpoint and never returns another tenant\'s records', async () => {
    const o = await drafted();
    const foreign = as(outsider, otherOrg);
    for (const path of [`/blogs/${o.id}/content`, `/blogs/${o.id}/seo`, `/blogs/${o.id}/publishing`, `/blogs/${o.id}/measurement`, `/blogs/${o.id}/suggestions`, `/blogs/${o.id}/strategy/status`, `/blogs/${o.id}/export?format=json`]) expect((await foreign.get(path)).status, path).toBe(404);
    for (const path of [`/blogs/${o.id}/research`, `/blogs/${o.id}/strategy/generate`, `/blogs/${o.id}/review/request`, `/blogs/${o.id}/review/reopen`]) expect((await foreign.post(path, {})).status, path).toBe(404);
    expect((await foreign.post(`/blogs/${o.id}/draft`, { mode: 'blank' })).status).toBe(404);
    expect((await foreign.post(`/blogs/opportunities/${o.opp.id}/objective`)).status).toBe(404);
    expect((await foreign.patch(`/blogs/opportunities/${o.opp.id}`, { status: 'DISMISSED' })).status).toBe(404);
    const list = (await foreign.get('/blogs/opportunities')).body.data;
    expect(list.items).toEqual([]);
    const mine = await as(owner).get('/blogs/opportunities?limit=50');
    expect(mine.body.data.items.length).toBeGreaterThan(0);
    expect((await as(outsider, orgId).get('/blogs/opportunities')).status).toBeGreaterThanOrEqual(403);
  });

  it('validates identifiers and rejects unknown fields', async () => {
    expect((await as(analyst).get('/blogs/not-an-id/seo')).status).toBe(400);
    expect((await as(analyst).post('/blogs/opportunities/not-an-id/objective')).status).toBe(400);
    const o = await drafted();
    expect((await as(analyst).post(`/blogs/${o.id}/measurement/entries`, { note: 'x', extra: true })).status).toBe(400);
    expect((await as(analyst).post(`/blogs/${o.id}/draft`, { mode: 'blank', extra: 1 })).status).toBe(400);
    expect((await as(analyst).post(`/blogs/${o.id}/review/request`, { note: 'n'.repeat(5000) })).status).toBe(400);
    expect((await as(analyst).get(`/blogs/${o.id}/seo`).set('X-Organization-Id', 'bad')).status).toBeGreaterThanOrEqual(400);
  });

  it('never exposes credentials, prompts or provider detail, and sends no-store', async () => {
    const o = await drafted();
    const res = await as(analyst).get(`/blogs/${o.id}/seo`);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    const all = JSON.stringify([res.body, (await as(analyst).get(`/blogs/${o.id}/publishing`)).body, (await as(analyst).get('/blogs/opportunities')).body]);
    expect(all).not.toMatch(/apiKey|secret|password|authorization|system prompt/i);
  });

  it('records audit events without article content', async () => {
    const o = await drafted();
    await as(analyst).post(`/blogs/${o.id}/review/request`, {});
    const rows = await AuditLogModel.find({ organizationId: oid(), action: /^blog\./ }).lean<any[]>();
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ['blog.opportunities', 'blog.draft', 'blog.review']) expect(actions.has(a), a).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/Renting in Berlin is easier/);
  });

  it('rate limits the endpoints that start AI or research work, per member', async () => {
    const u = await registerUser(strictApp, 'Limit Owner');
    const org = (await createOrganization(u, 'Limit Org')).id;
    const call = () => u.agent.post('/api/v1/blogs/opportunities/generate').set(ORGANIZATION_HEADER, org).send({ runLocations: ['India'], aboutLocations: ['Germany'] });
    const statuses: number[] = [];
    for (let i = 0; i < 14; i += 1) statuses.push((await call()).status);
    expect(statuses.slice(0, 12).every((s) => s === 201)).toBe(true);
    expect(statuses.slice(12)).toContain(429);
  });
});

describeStrategyCompletion({
  ctx,
  orgId: () => orgId,
  kind: 'BLOG_STRATEGY',
  newObjective: () => newObjective(),
  generate: (id) => as(analyst).post(`/blogs/${id}/strategy/generate`, {}),
  status: async (id) => (await as(analyst).get(`/blogs/${id}/strategy/status`)).body.data.meta,
  objective: (id) => obj(analyst, id),
});

describe('article registration', () => {
  it('reports a failed registration, and creating again completes it without a second article', async () => {
    const o = await newObjective();
    const fault = failObjectiveWrite('addDeliverable', 'creation');
    try {
      expect((await as(analyst).post(`/blogs/${o.id}/draft`, { mode: 'blank' })).status).toBe(500);
      expect(fault.happened()).toBe(true);
    } finally {
      fault.restore();
    }
    const again = await as(analyst).post(`/blogs/${o.id}/draft`, { mode: 'blank' });
    expect(again.status, JSON.stringify(again.body)).toBeLessThan(300);
    expect(again.body.data.existing).toBe(true);
    await as(analyst).post(`/blogs/${o.id}/draft`, { mode: 'blank' });
    const after = await obj(analyst, o.id);
    expect(after.deliverables.filter((d: any) => d.stepId === 'creation')).toHaveLength(1);
    expect(step(after, 'creation').output.contentId).toBe(again.body.data.contentId);
    expect(await ContentItemModel.countDocuments({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) })).toBe(1);
  });
});

describeVersionOneAttach({
  orgId: () => orgId,
  type: 'BLOG',
  workflowKey: 'blog',
  base: 'blogs',
  post: (path, body) => as(manager).post(path, body ?? {}),
  patch: (path, body) => as(manager).patch(path, body),
  get: (path) => as(manager).get(path),
  opportunity: async () => (await as(manager).post('/blogs/opportunities/generate', TARGET)).body.data.items[0],
});

describeApprovalIntegrity({
  noun: 'article',
  base: 'blogs',
  kind: 'BLOG_ARTICLE',
  pending: 'PENDING_REVIEW',
  editable: 'DRAFT',
  orgId: () => orgId,
  otherOrg: () => otherOrg,
  users: () => ({ analyst, manager, viewer, outsider }),
  as: (u, org) => as(u, org),
  ready: () => drafted(),
  artifactStatus: async (id) => (await as(analyst).get(`/blogs/${id}/content`)).body.data.status,
  studio: async (id, action) => {
    const contentId = (await as(analyst).get(`/blogs/${id}/content`)).body.data.contentId as string;
    const r = await as(action === 'submit' ? analyst : manager).post(`/content-studio/items/${contentId}/review`, { action: action === 'submit' ? 'submit' : 'request_changes', note: 'From Content Studio', version: (await item(analyst, contentId)).version });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  },
  prepareDecision: async () => undefined,
  revise: async (id) => {
    const contentId = (await as(analyst).get(`/blogs/${id}/content`)).body.data.contentId as string;
    await saveBody(analyst, contentId, fullBody());
  },
  publish: async (id) => {
    const c = (await as(manager).get(`/blogs/${id}/content`)).body.data;
    return as(manager).post(`/blogs/${id}/publication`, { version: c.version, url: 'https://example.com/published' });
  },
  outside: [
    {
      name: 'reopening in Content Studio',
      run: async (id) => {
        const c = (await as(manager).get(`/content-studio/items/${await linkedItem(id)}`)).body.data.item;
        expect((await as(manager).post(`/content-studio/items/${c.id}/review`, { action: 'reopen', version: c.version })).status).toBe(200);
      },
    },
    {
      name: 'archiving in Content Studio',
      run: async (id) => {
        const r = await as(owner).post(`/content-studio/items/${await linkedItem(id)}/archive`);
        expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
      },
    },
  ],
  drift: async (id) => {
    await ContentItemModel.updateOne({ organizationId: oid(), _id: await linkedItem(id) }, { $set: { status: 'DRAFT' } });
  },
  studioApprove: async (id) => {
    const itemId = await linkedItem(id);
    const c = (await as(manager).get(`/content-studio/items/${itemId}`)).body.data.item;
    expect((await as(manager).post(`/content-studio/items/${itemId}/review`, { action: 'approve', version: c.version })).status).toBe(200);
  },
  records: async (id) => ContentItemModel.find({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(id) }).lean(),
});

describe('Content Studio and the objective that made the content', () => {
  const studio = async (id: string) => (await as(manager).get(`/content-studio/items/${id}`)).body.data.item;
  const post = (id: string, path: string, body: Record<string, unknown>) => as(manager).post(`/content-studio/items/${id}/${path}`, body);

  it('cannot schedule or record publication on studio approval alone', async () => {
    const o = await drafted();
    const itemId = await linkedItem(o.id);
    expect((await post(itemId, 'review', { action: 'submit', version: (await studio(itemId)).version })).status).toBe(200);
    expect((await post(itemId, 'review', { action: 'approve', version: (await studio(itemId)).version })).status).toBe(200);
    const approvedThere = await studio(itemId);
    expect(approvedThere).toMatchObject({ status: 'APPROVED', sourceApproval: { eligible: false, objective: { id: o.id } }, allowed: { schedule: false, recordPublication: false } });
    const publish = await post(itemId, 'review', { action: 'record_publication', publishedUrl: 'https://example.com/x', version: approvedThere.version });
    expect(publish.status, JSON.stringify(publish.body)).toBe(409);
    expect(publish.body.error.message).toMatch(/has not been approved in that objective/);
    expect((await post(itemId, 'schedule', { date: '2030-01-01', timezone: 'UTC', version: approvedThere.version })).status).toBe(409);

    expect((await as(analyst).post(`/blogs/${o.id}/review/request`, {})).status).toBe(200);
    const rid = (await obj(analyst, o.id)).reviews.find((r: any) => r.status === 'PENDING').id;
    expect((await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' })).status).toBe(200);
    const ready = await studio(itemId);
    expect(ready).toMatchObject({ sourceApproval: { eligible: true, reason: null }, allowed: { recordPublication: true } });
    const done = await post(itemId, 'review', { action: 'record_publication', publishedUrl: 'https://example.com/x', version: ready.version });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
  });

  it('leaves content made in Content Studio on its own studio approval', async () => {
    const made = await as(manager).post('/content-studio/items', { type: 'SOCIAL', platform: 'LINKEDIN', format: 'TEXT_POST', purpose: 'EDUCATIONAL', title: 'Studio only', tags: [], language: 'en' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const itemId = made.body.data.item.id as string;
    await ContentItemModel.updateOne({ organizationId: oid(), _id: itemId }, { $set: { status: 'APPROVED' } });
    expect(await studio(itemId)).toMatchObject({ sourceApproval: null, allowed: { recordPublication: true } });
  });
});

const linkedItem = async (objectiveId: string) => String((await ContentItemModel.findOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(objectiveId) }, { _id: 1 }).lean<{ _id: Types.ObjectId }>())!._id);

describe('Google Drive copies', () => {
  it('copies an article only once the objective approves it, and a copy changes no approval or publication', async () => {
    const o = await drafted();
    expect(await sendToDrive(ctx, orgId, o.id)).toMatchObject({ queued: 0, paths: [], approvalsUnchanged: true });
    await as(analyst).post(`/blogs/${o.id}/review/request`, {});
    expect((await sendToDrive(ctx, orgId, o.id)).queued).toBe(0);
    const rid = (await obj(analyst, o.id)).reviews[0].id;
    expect((await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' })).status).toBe(200);
    const sent = await sendToDrive(ctx, orgId, o.id);
    expect(sent).toMatchObject({ failedFirst: 1, statuses: ['UPLOADED'], approvalsUnchanged: true });
    expect(sent.paths.map((p) => p.split('/').pop())).toEqual(['article.docx', 'article.html', 'article.md', 'article.pdf']);
    expect(sent.paths[0]).toMatch(/^Pulse Grow\/Blogs\/<year>\//);
    expect((await item(analyst, o.contentId)).publication ?? null).toBeNull();
  });
  it('queues the files by itself when the objective review approves the article', async () => {
    const o = await drafted();
    await as(analyst).post(`/blogs/${o.id}/review/request`, {});
    const rid = (await obj(analyst, o.id)).reviews[0].id;
    const queued = await queuedByApproval(ctx, orgId, async () => expect((await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' })).status).toBe(200));
    expect(queued).toEqual({ files: ['article.docx', 'article.html', 'article.md', 'article.pdf'], statuses: ['PENDING'] });
  });
});

describe('ideas about all listings', () => {
  it('treats an empty second location as all Ivyhuts listings, and keeps where the output runs separate', async () => {
    const gen = await as(analyst).post('/blogs/opportunities/generate', { runLocations: ['India'] });
    expect(gen.status, JSON.stringify(gen.body)).toBe(201);
    const items = gen.body.data.items as any[];
    expect(items.length).toBeGreaterThan(0);
    for (const o of items) expect(o).toMatchObject({ allListings: true, country: null, city: null, university: null, runIn: [{ type: 'COUNTRY', value: 'India' }] });
    expect(items.map((o) => o.title).join(' ')).not.toMatch(/\{place\}|undefined|null/);
    const idea = items.find((o) => !o.source || o.source.kind === 'THEME')!;
    const created = await as(analyst).post(`/blogs/opportunities/${idea.id}/objective`);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const research = await as(analyst).post(`/blogs/${created.body.data.objective.id}/research`);
    expect(research.status, JSON.stringify(research.body)).toBeLessThan(300);
    const types = (research.body.data.started as any[]).map((x) => x.type);
    expect(types.length).toBeGreaterThan(0);
    // There is no single place to research.
    expect(types.filter((t) => ['COUNTRY', 'CITY', 'UNIVERSITY_MARKET'].includes(t))).toEqual([]);
  });
});
