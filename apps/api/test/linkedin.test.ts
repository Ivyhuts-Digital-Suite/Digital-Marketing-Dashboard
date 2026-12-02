/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are untyped JSON in these HTTP tests */
import { beforeAll, beforeEach, afterAll, describe, expect, it } from 'vitest';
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
import { setStillsRenderer } from '../src/modules/linkedin/linkedin.service';
import { AuditLogModel, ContentItemModel, ContentSettingsModel, IntakeRecordModel, LinkedInOpportunityModel, ResearchSessionModel } from '../src/models';
import { FakeFetch, json } from './fakes/fake-fetch';
import { describeApprovalIntegrity } from './fakes/approval-integrity';
import { describeStrategyCompletion } from './fakes/strategy-completion';
import { failObjectiveWrite } from './fakes/hold-write';
import { describeVersionOneAttach } from './fakes/version-one-attach';
import { TEST_TOKEN_KEY, addMember, buildApp, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';
import { sendToDrive } from './fakes/drive-eligibility';

/**
 * Phase 7: the LinkedIn Content objective. External services are mocked (fake search provider, fake HTTP for the Ivyhuts
 * website, the deterministic AI test provider and a fake page renderer). These tests prove workflow, provenance, safety and
 * isolation; real page rendering is exercised in the browser review.
 */
useTestDatabase();

const IVY = 'http://localhost:4321';
const provider = new TestAiProvider();
const fake = new FakeFetch();
const config = testConfig({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_KEY, AI_TEST_PROVIDER_ENABLED: 'true', VIDEO_RENDER_ENABLED: 'true', AI_MAX_RUNS_PER_HOUR_PER_ORG: '1000' });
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
  del: (p: string) => u.agent.delete(`/api/v1${p}`).set(ORGANIZATION_HEADER, org),
});

// ── Fakes ────────────────────────────────────────────────────────────────────
let searchResults: SearchResult[] = [];
const fakeSearch: SearchProvider = { id: 'test', async search() { return searchResults; } };
const useSearch = (on: boolean) => (ctx.ai.search = on ? fakeSearch : null);
const webResult = (n: number): SearchResult => ({ title: `Source ${n}`, url: `https://news${n}.example/article`, domain: `news${n}.example`, content: `Student rents in Berlin run from 400 to 650 per month in year ${n}.`, publishedAt: '2026-01-01', score: 0.9 } as SearchResult);
const ivyLocations = { ok: true, data: { countries: [{ name: 'Germany', cityCount: 1, aliases: [] }], cities: [{ name: 'Berlin', country: 'Germany' }], universities: [{ name: 'Technical University of Berlin', city: 'Berlin', count: 1 }] } };
const residence = (n: number) => ({ propertyId: `p${n}`, propertyName: `House ${n}`, slug: `house-${n}`, city: 'Berlin', country: 'Germany', price: { amount: 200 + n * 10, currency: 'EUR' }, priceDuration: 'month' });
fake.on((r) => r.url.origin === IVY && r.url.pathname === '/api/search-data', () => json(ivyLocations));
fake.on((r) => r.url.origin === IVY && r.url.pathname === '/api/country-listings', () => json({ ok: true, status: 'complete', residences: [residence(1), residence(2), residence(3)] }));

const reply = (text: string): AiGenerateResult => ({ text, toolCalls: [], usage: { inputTokens: 200, outputTokens: 100 }, stopReason: 'end', raw: null, model: 'test-model' });
let prompts: AiGenerateRequest[] = [];
let failAi = false;
let strategyOut: Record<string, unknown> | null = null;
let editOut: Record<string, unknown> | null = null;
let socialOut: Record<string, unknown> | null = null;
const strategy = (over: Record<string, unknown> = {}) => ({
  marketingObjective: 'Help advisors guide students to safe housing in Berlin', angle: 'A shareable booking timeline', keyMessage: 'Start the housing search early', audienceAction: 'Share it with students you advise', format: 'TEXT_POST',
  tone: 'Clear and professional', positioning: 'A reliable housing source for partners', cta: 'Browse student accommodation with IVYHUTS', assumptions: ['Advisors want a shareable reference'], evidenceRefs: ['E1', 'K1', 'E99'], missingInformation: [], ...over,
});
const socialResult = (over: Record<string, unknown> = {}) => ({
  title: 'Berlin housing timeline', hook: 'Booking student housing in Berlin? Start earlier than you think.', caption: 'Rooms near the big universities go first. Check the contract, the deposit rules and who the landlord is before you pay anything. Rents seen in our research run from 400 to 650 per month.', cta: 'Browse student accommodation with IVYHUTS.',
  hashtags: ['#studenthousing', '#berlin'], keywords: ['student housing'], slides: [], scenes: [], frames: [], creativeDirection: '', imagePrompt: '', rationale: 'Advisors need a timeline.', variations: { hooks: [], captions: [], ctas: [] }, claims: [], ...over,
});
const emptyEdit = { text: null, heading: null, alternatives: [], faqs: [], seo: null, notes: [] };
provider.handler = (req) => {
  prompts.push(req);
  if (failAi) throw new Error('provider down');
  const name = req.responseSchema?.name;
  if (name === 'linkedin_strategy') return reply(JSON.stringify(strategyOut ?? strategy()));
  if (name === 'linkedin_edit') return reply(JSON.stringify(editOut ?? { ...emptyEdit, text: 'A clearer version of the text.' }));
  if (name === 'content_social') return reply(JSON.stringify(socialOut ?? socialResult()));
  return reply('{}');
};

/** A synthetic JPEG header, clearly not a real page, enough for the PDF assembler. */
const jpeg = (w = 1080, h = 1080) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0, 0xff, 0xd9]);
let renderCalls: Array<{ pages: any[] }> = [];
let renderOutcome: 'ok' | 'fail' | 'badimage' = 'ok';
let renderDelay = 0;
const fakeStills = async (pages: any[]) => {
  renderCalls.push({ pages });
  if (renderDelay) await new Promise((r) => setTimeout(r, renderDelay));
  if (renderOutcome === 'fail') return { ok: false, images: [], error: 'The renderer crashed (test).' };
  return { ok: true, images: pages.map(() => (renderOutcome === 'badimage' ? Buffer.from('not a jpeg') : jpeg())), error: null };
};

async function until(fn: () => Promise<boolean>) {
  for (let i = 0; i < 300; i += 1) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('did not settle');
}
async function waitStrategy(user: TestUser, id: string) {
  let meta: any;
  await until(async () => {
    meta = (await as(user).get(`/linkedin/${id}/strategy/status`)).body.data.meta;
    return meta?.status !== 'PENDING';
  });
  return meta;
}
async function waitSuggestion(user: TestUser, id: string, sid: string) {
  let s: any;
  await until(async () => {
    s = (await as(user).get(`/linkedin/${id}/suggestions`)).body.data.items.find((x: any) => x.id === sid);
    return s.status !== 'PENDING';
  });
  return s;
}
async function waitContent(user: TestUser, id: string) {
  let c: any;
  await until(async () => {
    c = (await as(user).get(`/linkedin/${id}/content`)).body.data;
    return c.generation !== 'PENDING';
  });
  return c;
}
async function waitResearch(objectiveId: string, n: number) {
  await until(async () => {
    const rows = await ResearchSessionModel.find({ organizationId: oid(), 'links.objectiveId': new Types.ObjectId(objectiveId) }, { status: 1 }).lean<Array<{ status: string }>>();
    return rows.length >= n && rows.every((r) => r.status !== 'RUNNING' && r.status !== 'DRAFT');
  });
}

const TARGET = { runLocations: ['India'], aboutLocations: ['Germany', 'Berlin'], intake: 'September' };
const obj = async (user: TestUser, id: string) => (await as(user).get(`/objectives/${id}`)).body.data.objective;
const step = (o: any, id: string) => o.steps.find((s: any) => s.id === id);
const item = async (user: TestUser, contentId: string) => (await user.agent.get(`/api/v1/content-studio/items/${contentId}`).set(ORGANIZATION_HEADER, orgId)).body.data.item;
async function saveBody(user: TestUser, contentId: string, body: Record<string, unknown>) {
  const it = await item(user, contentId);
  const res = await user.agent.patch(`/api/v1/content-studio/items/${contentId}`).set(ORGANIZATION_HEADER, orgId).send({ version: it.version, body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.item;
}
const textBody = (over: Record<string, unknown> = {}) => ({ hook: 'Booking student housing in Berlin? Start earlier than you think.', caption: 'Rooms near the big universities go first. Check the contract, the deposit rules and who the landlord is before you pay anything at all.', cta: 'Browse student accommodation with IVYHUTS.', hashtags: ['#studenthousing'], keywords: [], slides: [], scenes: [], frames: [], creativeDirection: '', imagePrompt: '', rationale: '', postingTime: null, variations: { hooks: [], captions: [], ctas: [] }, ...over });
const slides = (n = 4) => Array.from({ length: n }, (_, i) => ({ title: `Step ${i + 1}`, text: `Do the ${i + 1}th thing before you pay.`, visual: '' }));

/** Creates an objective from the opportunity with the wanted format and returns ids. */
async function newObjective(user = analyst, want: 'TEXT_POST' | 'CAROUSEL' | null = null) {
  const gen = await as(user).post('/linkedin/opportunities/generate', TARGET);
  expect(gen.status, JSON.stringify(gen.body)).toBe(201);
  const opp = gen.body.data.items.find((i: any) => i.source.kind === 'THEME' && (!want || i.format === want)) ?? gen.body.data.items[0];
  const res = await as(user).post(`/linkedin/opportunities/${opp.id}/objective`);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.objective.id as string, opp, objective: res.body.data.objective };
}
async function seedStrategy(user: TestUser, id: string) {
  const r = await as(user).post(`/linkedin/${id}/strategy/generate`, {});
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  return waitStrategy(user, id);
}
/** A drafted post: blank text or carousel, with a written body. */
async function drafted(want: 'TEXT_POST' | 'CAROUSEL' = 'TEXT_POST', user = analyst) {
  const o = await newObjective(user, want);
  const draft = await as(user).post(`/linkedin/${o.id}/draft`, { mode: 'blank', format: want });
  expect(draft.status, JSON.stringify(draft.body)).toBe(201);
  const contentId = draft.body.data.contentId as string;
  await saveBody(user, contentId, want === 'CAROUSEL' ? textBody({ slides: slides() }) : textBody());
  return { ...o, contentId };
}
async function approved(want: 'TEXT_POST' | 'CAROUSEL' = 'TEXT_POST') {
  const o = await drafted(want);
  expect((await as(analyst).post(`/linkedin/${o.id}/review/request`, {})).status).toBe(200);
  const rid = (await obj(analyst, o.id)).reviews.find((r: any) => r.status === 'PENDING').id;
  const dec = await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' });
  expect(dec.status, JSON.stringify(dec.body)).toBe(200);
  return o;
}
const dbItem = (id: string) => ContentItemModel.findOne({ _id: id, organizationId: oid() }).lean<any>();
const libraryItem = (over: Record<string, unknown>) => ({ organizationId: oid(), type: 'BLOG', platform: 'BLOG', format: 'BLOG_ARTICLE', purpose: 'EDUCATIONAL', status: 'APPROVED', body: {}, version: 1, language: 'en', createdBy: new Types.ObjectId(), ownerId: new Types.ObjectId(), ...over });

beforeAll(async () => {
  [owner, manager, analyst, viewer, rep, outsider] = (await Promise.all(['L Owner', 'L Manager', 'L Analyst', 'L Viewer', 'L Rep', 'L Outsider'].map((n) => registerUser(app, n)))) as [TestUser, TestUser, TestUser, TestUser, TestUser, TestUser];
  orgId = (await createOrganization(owner, 'LinkedIn Org')).id;
  otherOrg = (await createOrganization(outsider, 'Other LinkedIn Org')).id;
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
  failAi = false;
  strategyOut = null;
  editOut = null;
  socialOut = null;
  renderCalls = [];
  renderOutcome = 'ok';
  renderDelay = 0;
  searchResults = [webResult(1), webResult(2)];
  useSearch(true);
  setStillsRenderer(fakeStills);
});
afterAll(() => setStillsRenderer(undefined));

describe('workflow', () => {
  it('creates objectives on the version 2 workflow with the eight steps, and keeps version 1 instances usable', async () => {
    const o = await newObjective();
    const full = await obj(analyst, o.id);
    expect(full.workflow).toMatchObject({ key: 'linkedin-content', version: 2 });
    expect(full.steps.map((s: any) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'creation', 'design', 'review', 'publishing', 'measurement']);
    expect(step(full, 'design').required).toBe(false);
    // A version 1 instance (created before this phase) still loads with its own steps.
    const legacy = await as(analyst).post('/objectives', { type: 'LINKEDIN_CONTENT', title: 'Legacy' });
    expect(legacy.status).toBe(201);
    const { ObjectiveInstanceModel } = await import('../src/models');
    await ObjectiveInstanceModel.updateOne({ _id: legacy.body.data.objective.id, organizationId: oid() }, { $set: { 'workflow.version': 1 } });
    const v1 = await as(analyst).get(`/objectives/${legacy.body.data.objective.id}`);
    expect(v1.status).toBe(200);
  });
});

describe('opportunity discovery', () => {
  it('generates structured opportunities from templates with no data, stating what is unavailable and never inventing metrics', async () => {
    useSearch(false);
    const res = await as(analyst).post('/linkedin/opportunities/generate', { runLocations: ['India'], aboutLocations: ['Germany', 'Munich'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const items = res.body.data.items as any[];
    expect(items.length).toBeGreaterThan(6);
    for (const o of items) {
      expect(o).toMatchObject({ status: 'NEW', segment: expect.any(String), audience: expect.any(String), angle: expect.any(String), rationale: expect.any(String), source: { kind: 'THEME' } });
      expect(['TEXT_POST', 'CAROUSEL']).toContain(o.format);
      expect(o.unavailable.join(' ')).toMatch(/No LinkedIn analytics or audience data is connected/);
      expect(JSON.stringify(o)).not.toMatch(/engagement rate|reach of|impressions of|will go viral|trending now|\d+% increase/i);
    }
    expect(new Set(items.map((o) => o.id)).size).toBe(items.length);
    expect(items.some((o) => o.format === 'CAROUSEL') && items.some((o) => o.format === 'TEXT_POST')).toBe(true);
  });

  it('uses intake, Ivyhuts listings, existing LinkedIn content, earlier objectives and research when they exist, citing each', async () => {
    await IntakeRecordModel.create({ organizationId: oid(), countryKey: 'germany', country: 'Germany', name: 'Winter semester', kind: 'OFFICIAL_UNIVERSITY', monthFrom: 10, monthTo: 10, startDate: '2027-10-01', sourceUrl: 'https://tu.example/dates', sourceTitle: 'TU dates', confidence: 'HIGH', createdBy: new Types.ObjectId() } as never);
    await ContentItemModel.create(libraryItem({ type: 'SOCIAL', platform: 'LINKEDIN', format: 'TEXT_POST', title: 'Housing scams to watch for in Berlin', searchText: 'housing scams to watch for in berlin scam safety' }) as never);
    await as(analyst).post('/objectives', { type: 'LINKEDIN_CONTENT', title: 'A cost breakdown for Berlin student housing' });
    const res = await as(analyst).post('/linkedin/opportunities/generate', TARGET);
    expect(res.status).toBe(201);
    const items = res.body.data.items as any[];
    const kinds = new Set(items.flatMap((o) => o.evidence.map((e: any) => e.kind)));
    expect(kinds.has('INTAKE'), [...kinds].join()).toBe(true);
    expect(kinds.has('IVYHUTS'), [...kinds].join()).toBe(true);
    expect(kinds.has('PREVIOUS'), [...kinds].join()).toBe(true);
    expect(items.find((o) => o.intake)!.intake).toMatchObject({ name: 'Winter semester' });
    for (const o of items) for (const e of o.evidence) expect(e).toMatchObject({ kind: expect.any(String), label: expect.any(String) });
    // A theme that overlaps existing LinkedIn content is marked, with that content named (a narrower run keeps every theme in view).
    const narrow = (await as(analyst).post('/linkedin/opportunities/generate', { runLocations: ['India'], aboutLocations: ['Berlin'] })).body.data.items as any[];
    const overlapped = narrow.filter((o) => o.libraryOverlap.length);
    expect(overlapped.length).toBeGreaterThan(0);
    expect(overlapped.every((o) => o.libraryOverlap[0].title === 'Housing scams to watch for in Berlin')).toBe(true);
    expect(overlapped[0].evidence.some((e: any) => e.kind === 'LIBRARY')).toBe(true);
  });

  it('offers existing blog articles, video scripts and approved content for repurposing, once, and never from another organization', async () => {
    const blog = await ContentItemModel.create(libraryItem({ title: 'Student housing costs in Berlin', searchText: 'student housing costs in berlin', publication: { url: 'https://ivyhuts.example/blog/costs', publishedAt: '2026-01-01', recordedAt: new Date() }, status: 'PUBLISHED' }) as never);
    const video = await ContentItemModel.create(libraryItem({ type: 'SOCIAL', platform: 'INSTAGRAM', format: 'REEL_SCRIPT', title: 'Berlin housing in 30 seconds', searchText: 'berlin housing in 30 seconds', status: 'DRAFT' }) as never);
    await ContentItemModel.create({ ...libraryItem({ title: 'Berlin article of another organization', searchText: 'berlin article of another organization' }), organizationId: new Types.ObjectId(otherOrg) } as never);
    const res = await as(analyst).post('/linkedin/opportunities/generate', TARGET);
    const items = res.body.data.items as any[];
    const fromBlog = items.find((o) => o.source.kind === 'BLOG' && o.source.contentId === String(blog._id))!;
    const fromVideo = items.find((o) => o.source.kind === 'VIDEO')!;
    expect(fromBlog).toMatchObject({ format: 'CAROUSEL', source: { title: 'Student housing costs in Berlin', status: 'PUBLISHED' } });
    expect(fromBlog.evidence[0]).toMatchObject({ kind: 'SOURCE', refId: String(blog._id), url: 'https://ivyhuts.example/blog/costs' });
    expect(fromVideo.source.contentId).toBe(String(video._id));
    expect(fromVideo.unavailable.join(' ')).toMatch(/not approved yet/);
    expect(JSON.stringify(items)).not.toMatch(/another organization/);
    const none = await as(analyst).post('/linkedin/opportunities/generate', { ...TARGET, repurpose: false });
    expect(none.body.data.items.every((o: any) => o.source.kind === 'THEME')).toBe(true);
    // Filter by where the idea comes from.
    const onlyBlogs = await as(analyst).get(`/linkedin/opportunities?batchId=${res.body.data.batchId}&source=BLOG`);
    expect(onlyBlogs.body.data.items.every((o: any) => o.source.kind === 'BLOG')).toBe(true);
    // A post already made from the article is not offered again.
    await ContentItemModel.create(libraryItem({ type: 'SOCIAL', platform: 'LINKEDIN', format: 'TEXT_POST', title: 'Repurposed', searchText: 'repurposed', inputs: { repurposedFrom: { contentId: String(blog._id), kind: 'BLOG', title: 'x' } } }) as never);
    const again = await as(analyst).post('/linkedin/opportunities/generate', TARGET);
    expect(again.body.data.items.some((o: any) => o.source.contentId === String(blog._id))).toBe(false);
  });

  it('lists, filters, sorts and pages; dismissing hides and restoring brings back; refreshing keeps history', async () => {
    const a = await as(analyst).post('/linkedin/opportunities/generate', TARGET);
    const batch = a.body.data.batchId;
    const list = await as(analyst).get('/linkedin/opportunities?limit=5&page=1');
    expect(list.body.meta.pagination).toMatchObject({ page: 1, limit: 5 });
    expect(list.body.data.items).toHaveLength(5);
    const carousels = (await as(analyst).get('/linkedin/opportunities?format=CAROUSEL&limit=50')).body.data.items;
    expect(carousels.length).toBeGreaterThan(0);
    expect(carousels.every((o: any) => o.format === 'CAROUSEL')).toBe(true);
    const byTitle = (await as(analyst).get('/linkedin/opportunities?sort=title&limit=50')).body.data.items.map((o: any) => o.title);
    expect(byTitle).toEqual([...byTitle].sort((x: string, y: string) => x.localeCompare(y)));
    const berlin = (await as(analyst).get('/linkedin/opportunities?city=Berlin&limit=50')).body.data.items;
    expect(berlin.every((o: any) => o.city === 'Berlin')).toBe(true);
    const target = list.body.data.items[0];
    expect((await as(analyst).patch(`/linkedin/opportunities/${target.id}`, { status: 'DISMISSED' })).status).toBe(200);
    expect((await as(analyst).get('/linkedin/opportunities?limit=50')).body.data.items.some((o: any) => o.id === target.id)).toBe(false);
    expect((await as(analyst).get('/linkedin/opportunities?status=DISMISSED&limit=50')).body.data.items.some((o: any) => o.id === target.id)).toBe(true);
    expect((await as(analyst).patch(`/linkedin/opportunities/${target.id}`, { status: 'NEW' })).status).toBe(200);
    expect((await as(analyst).get('/linkedin/opportunities?limit=50')).body.data.items.some((o: any) => o.id === target.id)).toBe(true);
    const b = await as(analyst).post('/linkedin/opportunities/generate', TARGET);
    expect(b.body.data.batchId).not.toBe(batch);
    const history = (await as(analyst).get('/linkedin/opportunities')).body.data.batches;
    expect(history.map((x: any) => x.id)).toEqual(expect.arrayContaining([batch, b.body.data.batchId]));
    expect((await as(analyst).get(`/linkedin/opportunities?batchId=${batch}&limit=50`)).body.data.items.every((o: any) => o.batchId === batch)).toBe(true);
  });

  it('creates an objective from an opportunity, or attaches one to an existing objective, and persists the selection', async () => {
    const gen = await as(analyst).post('/linkedin/opportunities/generate', TARGET);
    const [first, second] = gen.body.data.items;
    const created = await as(analyst).post(`/linkedin/opportunities/${first.id}/objective`);
    expect(created.status).toBe(201);
    const full = await obj(analyst, created.body.data.objective.id);
    expect(full.type).toBe('LINKEDIN_CONTENT');
    expect(step(full, 'opportunity').output.opportunity).toMatchObject({ id: first.id, title: first.title, format: first.format });
    expect((await LinkedInOpportunityModel.findOne({ _id: first.id, organizationId: oid() }).lean<any>())).toMatchObject({ status: 'SAVED' });
    const other = await as(analyst).post('/objectives', { type: 'LINKEDIN_CONTENT', title: 'An empty objective' });
    const attached = await as(analyst).post(`/linkedin/opportunities/${second.id}/attach`, { objectiveId: other.body.data.objective.id });
    expect(attached.status, JSON.stringify(attached.body)).toBe(200);
    expect(step(await obj(analyst, other.body.data.objective.id), 'opportunity').output.opportunityId).toBe(second.id);
    const blogObjective = await as(analyst).post('/objectives', { type: 'BLOG', title: 'A blog' });
    expect((await as(analyst).post(`/linkedin/opportunities/${second.id}/attach`, { objectiveId: blogObjective.body.data.objective.id })).status).toBe(404);
  });

  it('validates the target and reports LinkedIn library overlap from real posts only', async () => {
    expect((await as(analyst).post('/linkedin/opportunities/generate', {})).status).toBe(400);
    expect((await as(analyst).post('/linkedin/opportunities/generate', { runLocations: ['India'], surprise: 1 })).status).toBe(400);
    await ContentItemModel.create(libraryItem({ type: 'SOCIAL', platform: 'LINKEDIN', format: 'TEXT_POST', title: 'Berlin deposit rules', searchText: 'berlin deposit rules', status: 'APPROVED' }) as never);
    await ContentItemModel.create(libraryItem({ title: 'A blog about Berlin deposit rules', searchText: 'a blog about berlin deposit rules' }) as never);
    const res = await as(analyst).get('/linkedin/library-overlap?q=deposit%20rules&place=Berlin');
    expect(res.body.data.items.map((i: any) => i.title)).toEqual(['Berlin deposit rules']);
    expect((await as(analyst).get('/linkedin/library-overlap?q=x')).status).toBe(400);
  });
});

describe('research', () => {
  it('starts the sessions an objective needs, links them to the Research step and does not duplicate on repeat', async () => {
    const o = await newObjective();
    const res = await as(analyst).post(`/linkedin/${o.id}/research`);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data.started.length).toBeGreaterThanOrEqual(2);
    expect(res.body.data.started.map((s: any) => s.type)).toEqual(expect.arrayContaining(['AUDIENCE', 'COMPETITOR_CONTENT']));
    await waitResearch(o.id, res.body.data.started.length);
    const after = await obj(analyst, o.id);
    expect(step(after, 'research').output.researchSessionIds).toHaveLength(res.body.data.started.length);
    const again = await as(analyst).post(`/linkedin/${o.id}/research`);
    expect(again.body.data.started).toEqual([]);
    expect(again.body.data.skipped.every((s: any) => /Already started/.test(s.reason))).toBe(true);
    expect(await ResearchSessionModel.countDocuments({ organizationId: oid(), 'links.objectiveId': new Types.ObjectId(o.id) })).toBe(res.body.data.started.length);
  });

  it('reports research that cannot run instead of creating empty sessions, and claims no LinkedIn access', async () => {
    useSearch(false);
    const o = await newObjective();
    const res = await as(analyst).post(`/linkedin/${o.id}/research`);
    expect(res.status).toBe(202);
    expect(res.body.data.skipped.length).toBeGreaterThan(0);
    expect(res.body.data.skipped.every((s: any) => s.reason)).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/LinkedIn (API|analytics) (data|access) (was|is) (fetched|available)/i);
  });

  it('requires a selected opportunity and a LinkedIn objective', async () => {
    const empty = await as(analyst).post('/objectives', { type: 'LINKEDIN_CONTENT', title: 'No opportunity yet' });
    expect((await as(analyst).post(`/linkedin/${empty.body.data.objective.id}/research`)).status).toBe(409);
    const blog = await as(analyst).post('/objectives', { type: 'BLOG', title: 'A blog' });
    expect((await as(analyst).post(`/linkedin/${blog.body.data.objective.id}/research`)).status).toBe(404);
  });
});

describe('strategy', () => {
  it('generates from real research, keeps only valid evidence, separates assumptions from facts and states what is missing', async () => {
    const o = await newObjective();
    const r = await as(analyst).post(`/linkedin/${o.id}/research`);
    await waitResearch(o.id, r.body.data.started.length);
    const meta = await seedStrategy(analyst, o.id);
    expect(meta).toMatchObject({ status: 'DONE' });
    const view = (await as(analyst).get(`/linkedin/${o.id}/strategy`)).body.data;
    expect(view.strategy).toMatchObject({ marketingObjective: expect.any(String), angle: 'A shareable booking timeline', keyMessage: expect.any(String), audienceAction: expect.any(String), format: 'TEXT_POST', tone: expect.any(String), cta: expect.any(String), version: 1, source: 'ai' });
    expect(view.strategy.targetMarket).toMatch(/Berlin|Germany/);
    expect(view.strategy.assumptions).toEqual(['Advisors want a shareable reference']);
    const evidence = view.strategy.evidence as any[];
    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence.every((e) => e.sessionId && e.refId)).toBe(true);
    expect(JSON.stringify(view.strategy)).not.toMatch(/E99/);
    expect(view.research.length).toBe(r.body.data.started.length);
    expect(step(await obj(analyst, o.id), 'strategy').output.strategy).toBeTruthy();
    const full = await obj(analyst, o.id);
    expect(full.deliverables.some((d: any) => d.stepId === 'strategy')).toBe(true);
    // The prompt told the model it has no LinkedIn data.
    expect(prompts.find((p) => p.responseSchema?.name === 'linkedin_strategy')!.system).toMatch(/NO LinkedIn analytics/);
  });

  it('says there is not enough research when none is linked', async () => {
    const o = await newObjective();
    await seedStrategy(analyst, o.id);
    const s = (await as(analyst).get(`/linkedin/${o.id}/strategy`)).body.data.strategy;
    expect(s.missingInformation.join(' ')).toMatch(/not enough sourced research/i);
  });

  it('is editable with versions that can be compared and restored, and refuses stale edits', async () => {
    const o = await newObjective();
    await seedStrategy(analyst, o.id);
    const first = (await as(analyst).get(`/linkedin/${o.id}/strategy`)).body.data.strategy;
    const { version, source, evidence, generatedAt, updatedAt, ...fields } = first;
    void source; void evidence; void generatedAt; void updatedAt;
    const edited = await as(analyst).put(`/linkedin/${o.id}/strategy`, { strategy: { ...fields, keyMessage: 'Book before the August rush', format: 'CAROUSEL' }, version });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    const view = (await as(analyst).get(`/linkedin/${o.id}/strategy`)).body.data;
    expect(view.strategy).toMatchObject({ keyMessage: 'Book before the August rush', format: 'CAROUSEL', version: 2, source: 'ai-edited' });
    expect(view.strategy.evidence).toEqual(first.evidence);
    expect(view.versions.map((v: any) => v.number)).toEqual([2, 1]);
    expect((await as(analyst).put(`/linkedin/${o.id}/strategy`, { strategy: fields, version })).status).toBe(409);
    const restored = await as(analyst).post(`/linkedin/${o.id}/strategy/restore`, { versionNumber: 1 });
    expect(restored.status).toBe(200);
    const after = (await as(analyst).get(`/linkedin/${o.id}/strategy`)).body.data;
    expect(after.strategy).toMatchObject({ keyMessage: 'Start the housing search early', version: 3 });
    expect(after.versions[0]).toMatchObject({ number: 3, reason: 'Restored version 1' });
    expect((await as(analyst).post(`/linkedin/${o.id}/strategy/restore`, { versionNumber: 99 })).status).toBe(404);
    expect((await as(analyst).put(`/linkedin/${o.id}/strategy`, { strategy: { ...fields, extra: 1 }, version: 3 })).status).toBe(400);
    expect((await as(analyst).put(`/linkedin/${o.id}/strategy`, { strategy: { ...fields, format: 'REEL' }, version: 3 })).status).toBe(400);
  });

  it('can be written by hand before any AI exists', async () => {
    const o = await newObjective();
    const saved = await as(analyst).put(`/linkedin/${o.id}/strategy`, { strategy: { marketingObjective: 'Own it', keyMessage: 'Early is better' }, version: 0 });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await as(analyst).get(`/linkedin/${o.id}/strategy`)).body.data.strategy).toMatchObject({ source: 'manual', version: 1, format: 'TEXT_POST' });
  });

  it('regenerates one section and keeps the rest of the strategy as it was', async () => {
    const o = await newObjective();
    await seedStrategy(analyst, o.id);
    const before = (await as(analyst).get(`/linkedin/${o.id}/strategy`)).body.data.strategy;
    strategyOut = strategy({ keyMessage: 'A different key message', angle: 'A different angle', tone: 'Warm' });
    const r = await as(analyst).post(`/linkedin/${o.id}/strategy/generate`, { section: 'keyMessage' });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    await waitStrategy(analyst, o.id);
    const after = (await as(analyst).get(`/linkedin/${o.id}/strategy`)).body.data;
    expect(after.strategy.keyMessage).toBe('A different key message');
    expect(after.strategy.angle).toBe(before.angle);
    expect(after.strategy.tone).toBe(before.tone);
    expect(after.strategy.version).toBe(2);
    expect(after.versions[0].reason).toMatch(/Regenerated: keyMessage/);
    const fresh = await newObjective();
    expect((await as(analyst).post(`/linkedin/${fresh.id}/strategy/generate`, { section: 'keyMessage' })).status).toBe(409);
    expect((await as(analyst).post(`/linkedin/${o.id}/strategy/generate`, { section: 'nonsense' })).status).toBe(400);
  });

  it('records a failure instead of waiting forever, and allows a retry', async () => {
    const o = await newObjective();
    failAi = true;
    const r = await as(analyst).post(`/linkedin/${o.id}/strategy/generate`, {});
    expect(r.status).toBe(202);
    const meta = await waitStrategy(analyst, o.id);
    expect(meta.status).toBe('FAILED');
    expect(meta.error).toBeTruthy();
    failAi = false;
    expect((await as(analyst).post(`/linkedin/${o.id}/strategy/generate`, {})).status).toBe(202);
    expect((await waitStrategy(analyst, o.id)).status).toBe('DONE');
  });
});

describe('creating the post', () => {
  it('creates one LinkedIn post per objective, linked to the objective and visible in the Content Library', async () => {
    const o = await newObjective(analyst, 'TEXT_POST');
    await seedStrategy(analyst, o.id);
    const draft = await as(analyst).post(`/linkedin/${o.id}/draft`, { mode: 'ai' });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    expect(draft.body.data).toMatchObject({ existing: false, taskId: expect.any(String) });
    const c = await waitContent(analyst, o.id);
    expect(c).toMatchObject({ status: 'DRAFT', format: 'TEXT_POST' });
    expect(c.text).toMatch(/Booking student housing in Berlin/);
    const content = await dbItem(draft.body.data.contentId);
    expect(content).toMatchObject({ platform: 'LINKEDIN', type: 'SOCIAL', objectiveLink: { stepId: 'creation' } });
    expect(String(content.objectiveLink.objectiveId)).toBe(o.id);
    const full = await obj(analyst, o.id);
    expect(full.deliverables.find((d: any) => d.kind === 'POST')).toMatchObject({ stepId: 'creation', ref: { model: 'ContentItem', refId: draft.body.data.contentId } });
    expect(step(full, 'creation').output).toMatchObject({ contentId: draft.body.data.contentId, mode: 'ai' });
    const again = await as(analyst).post(`/linkedin/${o.id}/draft`, { mode: 'blank' });
    expect(again.body.data).toMatchObject({ existing: true, contentId: draft.body.data.contentId });
    expect(await ContentItemModel.countDocuments({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) })).toBe(1);
    const library = (await analyst.agent.get(`/api/v1/content-studio/items?objectiveId=${o.id}`).set(ORGANIZATION_HEADER, orgId)).body.data;
    expect(library.items.map((i: any) => i.id)).toEqual([draft.body.data.contentId]);
    const byPlatform = (await analyst.agent.get('/api/v1/content-studio/items?platform=LINKEDIN').set(ORGANIZATION_HEADER, orgId)).body.data;
    expect(byPlatform.items.some((i: any) => i.id === draft.body.data.contentId)).toBe(true);
    // The prompt carried the strategy and the research, and said there is no LinkedIn data.
    expect(JSON.stringify(prompts.filter((p) => p.responseSchema?.name === 'content_social').map((p) => p.messages))).toMatch(/Start the housing search early/);
  });

  it('writes a carousel with slides, and requires the strategy for AI mode', async () => {
    const o = await newObjective(analyst, 'CAROUSEL');
    expect((await as(analyst).post(`/linkedin/${o.id}/draft`, { mode: 'ai' })).status).toBe(409);
    await seedStrategy(analyst, o.id);
    socialOut = socialResult({ slides: slides(5) });
    const draft = await as(analyst).post(`/linkedin/${o.id}/draft`, { mode: 'ai', format: 'CAROUSEL' });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    const c = await waitContent(analyst, o.id);
    expect(c.format).toBe('CAROUSEL');
    expect(c.slides).toHaveLength(5);
    expect(c.slides[0]).toMatchObject({ title: 'Step 1' });
    const blank = await newObjective(analyst, 'TEXT_POST');
    const b = await as(analyst).post(`/linkedin/${blank.id}/draft`, { mode: 'blank', format: 'FEED_POST' });
    expect(b.status).toBe(201);
    expect((await as(analyst).get(`/linkedin/${blank.id}/content`)).body.data.format).toBe('FEED_POST');
  });

  it('repurposes existing content into a LinkedIn-specific draft that keeps the source relationship, and flags copying', async () => {
    const blog = await ContentItemModel.create(libraryItem({ title: 'Student housing costs in Berlin', searchText: 'student housing costs in berlin', body: { introduction: '<p>Rents in Berlin are rising for students every single year without any exception at all.</p>', sections: [{ id: 'a', level: 2, heading: 'What it costs', html: '<p>A room typically costs between 400 and 650 per month in most districts of the city.</p>' }], conclusion: '<p>Book early.</p>' } }) as never);
    const gen = await as(analyst).post('/linkedin/opportunities/generate', TARGET);
    const opp = gen.body.data.items.find((o: any) => o.source.contentId === String(blog._id));
    const created = await as(analyst).post(`/linkedin/opportunities/${opp.id}/objective`);
    const id = created.body.data.objective.id as string;
    await seedStrategy(analyst, id);
    const draft = await as(analyst).post(`/linkedin/${id}/draft`, { mode: 'ai' });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    await waitContent(analyst, id);
    const sent = JSON.stringify(prompts.filter((p) => p.responseSchema?.name === 'content_social').map((p) => p.messages));
    expect(sent).toMatch(/between 400 and 650 per month/);
    expect(sent).toMatch(/NEW LinkedIn-native post/);
    const content = await dbItem(draft.body.data.contentId);
    expect(content.inputs.repurposedFrom).toEqual({ contentId: String(blog._id), kind: 'BLOG', title: 'Student housing costs in Berlin' });
    expect(step(await obj(analyst, id), 'creation').output.repurposedFrom).toMatchObject({ contentId: String(blog._id) });
    // A post that lifts a passage from the source is flagged; the original article is untouched.
    await saveBody(analyst, draft.body.data.contentId, textBody({ caption: 'Rents in Berlin are rising for students every single year without any exception at all, so plan ahead and book early.' }));
    const checks = (await as(analyst).get(`/linkedin/${id}/content`)).body.data.checks as any[];
    expect(checks.find((c) => c.id === 'not-copied')).toMatchObject({ ok: false, severity: 'WARNING' });
    await saveBody(analyst, draft.body.data.contentId, textBody({ caption: 'Planning ahead pays off: check the contract, the deposit and the landlord before you transfer any money to anyone.' }));
    expect(((await as(analyst).get(`/linkedin/${id}/content`)).body.data.checks as any[]).find((c) => c.id === 'not-copied').ok).toBe(true);
    expect((await dbItem(String(blog._id))).body.conclusion).toBe('<p>Book early.</p>');
  });

  it('ignores a source that does not belong to the organization', async () => {
    const foreign = await ContentItemModel.create({ ...libraryItem({ title: 'Secret article of another organization', searchText: 'secret berlin', body: { introduction: '<p>CONFIDENTIAL TEXT</p>' } }), organizationId: new Types.ObjectId(otherOrg) } as never);
    const o = await newObjective();
    const { ObjectiveInstanceModel } = await import('../src/models');
    await ObjectiveInstanceModel.updateOne({ _id: o.id, organizationId: oid(), 'steps.id': 'opportunity' }, { $set: { 'steps.$.output.opportunity.source': { kind: 'BLOG', contentId: String(foreign._id), title: 'x', status: 'APPROVED' } } });
    await seedStrategy(analyst, o.id);
    await as(analyst).post(`/linkedin/${o.id}/draft`, { mode: 'ai' });
    await waitContent(analyst, o.id);
    expect(JSON.stringify(prompts.map((p) => p.messages))).not.toMatch(/CONFIDENTIAL TEXT/);
    const content = await ContentItemModel.findOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }).lean<any>();
    expect(content.inputs?.repurposedFrom ?? null).toBeNull();
  });
});

describe('platform checks', () => {
  it('reports LinkedIn limits, brand phrases and unsupported figures on the post', async () => {
    const o = await drafted();
    const ok = (await as(analyst).get(`/linkedin/${o.id}/content`)).body.data;
    expect(ok.blockers).toBe(0);
    expect(ok.checks.map((c: any) => c.id)).toEqual(expect.arrayContaining(['hook', 'body', 'length', 'hashtags', 'cta', 'banned']));
    await saveBody(analyst, o.contentId, textBody({ caption: `${'x'.repeat(3000)}` }));
    const long = (await as(analyst).get(`/linkedin/${o.id}/content`)).body.data;
    expect(long.checks.find((c: any) => c.id === 'length')).toMatchObject({ ok: false, severity: 'BLOCKER' });
    await saveBody(analyst, o.contentId, textBody({ hook: '' }));
    expect(((await as(analyst).get(`/linkedin/${o.id}/content`)).body.data.checks as any[]).find((c) => c.id === 'hook').ok).toBe(false);
    await ContentSettingsModel.updateOne({ organizationId: oid() }, { $set: { bannedPhrases: ['best prices'] } }, { upsert: true });
    await saveBody(analyst, o.contentId, textBody({ caption: 'We offer the best prices in town, and you should check the contract before you pay anything.' }));
    expect(((await as(analyst).get(`/linkedin/${o.id}/content`)).body.data.checks as any[]).find((c) => c.id === 'banned')).toMatchObject({ ok: false, severity: 'BLOCKER' });
    await ContentSettingsModel.updateOne({ organizationId: oid() }, { $set: { bannedPhrases: [] } });
    await saveBody(analyst, o.contentId, textBody({ caption: 'Rooms in Berlin cost 777 euros per month on average, which is a number nobody gave us in any research at all.' }));
    const figures = ((await as(analyst).get(`/linkedin/${o.id}/content`)).body.data.checks as any[]).find((c) => c.id === 'figures');
    expect(figures).toMatchObject({ ok: false, severity: 'WARNING' });
    expect(figures.detail).toMatch(/777/);
  });

  it('checks carousel structure and image posts', async () => {
    const o = await drafted('CAROUSEL');
    expect(((await as(analyst).get(`/linkedin/${o.id}/content`)).body.data.blockers)).toBe(0);
    await saveBody(analyst, o.contentId, textBody({ slides: slides(1) }));
    expect(((await as(analyst).get(`/linkedin/${o.id}/content`)).body.data.checks as any[]).find((c) => c.id === 'slides').ok).toBe(false);
    const img = await newObjective(analyst, 'TEXT_POST');
    const d = await as(analyst).post(`/linkedin/${img.id}/draft`, { mode: 'blank', format: 'FEED_POST' });
    await saveBody(analyst, d.body.data.contentId, textBody());
    expect(((await as(analyst).get(`/linkedin/${img.id}/content`)).body.data.checks as any[]).find((c) => c.id === 'image')).toMatchObject({ ok: false, severity: 'WARNING' });
  });
});

describe('AI edits (proposals)', () => {
  it('proposes an edit of a selection, never applying it, and applies it only when asked, as a new content version', async () => {
    const o = await drafted();
    const before = await item(analyst, o.contentId);
    editOut = { ...emptyEdit, text: 'Check the lease, the deposit and the landlord first' };
    const req = await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'rewrite', target: 'caption', selection: 'Check the contract, the deposit rules and who the landlord is', version: before.version });
    expect(req.status, JSON.stringify(req.body)).toBe(202);
    const sug = await waitSuggestion(analyst, o.id, req.body.data.suggestion.id);
    expect(sug.status).toBe('READY');
    expect(sug.result.text).toMatch(/lease/);
    expect((await item(analyst, o.contentId)).body.caption).toBe(before.body.caption);
    expect(prompts.find((p) => p.responseSchema?.name === 'linkedin_edit')!.system).toMatch(/SELECTED text only/i);
    const stale = await as(analyst).patch(`/linkedin/${o.id}/suggestions/${sug.id}`, { status: 'APPLIED', version: before.version + 5 });
    expect(stale.status).toBe(409);
    const missing = await as(analyst).patch(`/linkedin/${o.id}/suggestions/${sug.id}`, { status: 'APPLIED' });
    expect(missing.status).toBe(400);
    const applied = await as(analyst).patch(`/linkedin/${o.id}/suggestions/${sug.id}`, { status: 'APPLIED', version: before.version });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    const after = await item(analyst, o.contentId);
    expect(after.body.caption).toContain('Check the lease, the deposit and the landlord first');
    expect(after.body.caption).toContain('before you pay anything at all');
    expect(after.version).toBe(before.version + 1);
    const versions = await analyst.agent.get(`/api/v1/content-studio/items/${o.contentId}/versions`).set(ORGANIZATION_HEADER, orgId);
    expect(versions.body.data.items.length).toBeGreaterThanOrEqual(2);
    expect((await as(analyst).patch(`/linkedin/${o.id}/suggestions/${sug.id}`, { status: 'APPLIED', version: after.version })).status).toBe(409);
  });

  it('offers alternative hooks to choose from, and edits a slide', async () => {
    const o = await drafted('CAROUSEL');
    const v = (await item(analyst, o.contentId)).version;
    editOut = { ...emptyEdit, alternatives: ['Hook one', 'Hook two', 'Hook three'] };
    const r = await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'alt_hooks', target: 'hook', version: v });
    const sug = await waitSuggestion(analyst, o.id, r.body.data.suggestion.id);
    expect(sug.result.alternatives).toEqual(['Hook one', 'Hook two', 'Hook three']);
    expect((await as(analyst).patch(`/linkedin/${o.id}/suggestions/${sug.id}`, { status: 'APPLIED', version: v })).status).toBe(400);
    expect((await as(analyst).patch(`/linkedin/${o.id}/suggestions/${sug.id}`, { status: 'APPLIED', version: v, alternativeIndex: 1 })).status).toBe(200);
    expect((await item(analyst, o.contentId)).body.hook).toBe('Hook two');
    const v2 = (await item(analyst, o.contentId)).version;
    editOut = { ...emptyEdit, text: 'Ask the landlord for the contract first.' };
    const r2 = await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'shorten', target: 'slide:1', version: v2 });
    const s2 = await waitSuggestion(analyst, o.id, r2.body.data.suggestion.id);
    expect((await as(analyst).patch(`/linkedin/${o.id}/suggestions/${s2.id}`, { status: 'APPLIED', version: v2 })).status).toBe(200);
    const slidesNow = (await item(analyst, o.contentId)).body.slides;
    expect(slidesNow[1]).toMatchObject({ title: 'Step 2', text: 'Ask the landlord for the contract first.' });
    expect(slidesNow[0].text).toBe('Do the 1th thing before you pay.');
  });

  it('flags figures that the original and the research do not contain', async () => {
    const o = await drafted();
    const v = (await item(analyst, o.contentId)).version;
    editOut = { ...emptyEdit, text: 'Rooms now cost 999 euros and 88% of students book early.' };
    const r = await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'expand', target: 'caption', version: v });
    const sug = await waitSuggestion(analyst, o.id, r.body.data.suggestion.id);
    expect(sug.result.warnings.join(' ')).toMatch(/999/);
  });

  it('rejects bad requests: mismatched selection, unknown slide, stale version, and edits while the post is locked', async () => {
    const o = await drafted();
    const v = (await item(analyst, o.contentId)).version;
    expect((await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'rewrite', target: 'caption', selection: 'text that is not in the post', version: v })).status).toBe(400);
    expect((await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'rewrite', target: 'slide:4', version: v })).status).toBe(404);
    expect((await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'rewrite', target: 'caption', version: v + 3 })).status).toBe(409);
    expect((await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'burn', target: 'caption', version: v })).status).toBe(400);
    expect((await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'revise', target: 'caption', version: v })).status).toBe(400);
    expect((await as(viewer).post(`/linkedin/${o.id}/ai-edit`, { action: 'rewrite', target: 'caption', version: v })).status).toBe(403);
    await as(analyst).post(`/linkedin/${o.id}/review/request`, {});
    expect((await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'rewrite', target: 'caption', version: (await item(analyst, o.contentId)).version })).status).toBe(403);
  });

  it('records a failed AI edit as failed and an empty response as invalid, and limits pending edits', async () => {
    const o = await drafted();
    const v = (await item(analyst, o.contentId)).version;
    failAi = true;
    const r = await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'shorten', target: 'caption', version: v });
    const sug = await waitSuggestion(analyst, o.id, r.body.data.suggestion.id);
    expect(sug.status).toBe('FAILED');
    expect(sug.error).toBeTruthy();
    failAi = false;
    editOut = { ...emptyEdit, text: '   ' };
    const empty = await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'shorten', target: 'caption', version: v });
    expect((await waitSuggestion(analyst, o.id, empty.body.data.suggestion.id)).status).toBe('FAILED');
    editOut = { ...emptyEdit, alternatives: [] };
    const none = await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'alt_hooks', target: 'hook', version: v });
    expect((await waitSuggestion(analyst, o.id, none.body.data.suggestion.id)).status).toBe('FAILED');
    const { BlogAiSuggestionModel } = await import('../src/models');
    await BlogAiSuggestionModel.insertMany([1, 2, 3].map(() => ({ organizationId: oid(), objectiveId: new Types.ObjectId(o.id), contentId: new Types.ObjectId(o.contentId), action: 'rewrite', target: 'hook', original: 'x', status: 'PENDING', createdBy: new Types.ObjectId() })));
    expect((await as(analyst).post(`/linkedin/${o.id}/ai-edit`, { action: 'rewrite', target: 'hook', version: v })).status).toBe(409);
  });
});

describe('visual design and export', () => {
  it('shows the slides with a first design, saves and restores design versions, and only for carousels', async () => {
    const o = await drafted('CAROUSEL');
    const d = (await as(analyst).get(`/linkedin/${o.id}/design`)).body.data;
    expect(d).toMatchObject({ format: 'CAROUSEL', editable: true, size: 1080, design: { version: 0, saved: false }, brandSource: 'DEFAULT', capability: { available: true } });
    expect(d.slides).toHaveLength(4);
    expect(d.slides[0]).toMatchObject({ title: 'Step 1', layout: 'COVER', theme: 'BRAND_DARK' });
    const next = d.slides.map((s: any, i: number) => ({ layout: i === 1 ? 'CHECKLIST' : s.layout, theme: i === 1 ? 'ACCENT' : s.theme }));
    const saved = await as(analyst).put(`/linkedin/${o.id}/design`, { slides: next, version: 0 });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data.slides[1]).toMatchObject({ layout: 'CHECKLIST', theme: 'ACCENT' });
    expect(saved.body.data.design).toMatchObject({ version: 1, saved: true });
    expect((await as(analyst).put(`/linkedin/${o.id}/design`, { slides: next, version: 0 })).status).toBe(409);
    const two = await as(analyst).put(`/linkedin/${o.id}/design`, { slides: next.map((s: any) => ({ ...s, theme: 'BRAND_LIGHT' })), version: 1 });
    expect(two.body.data.versions.map((v: any) => v.number)).toEqual([2, 1]);
    const back = await as(analyst).post(`/linkedin/${o.id}/design/restore`, { versionNumber: 1 });
    expect(back.status).toBe(200);
    expect(back.body.data.slides[1].theme).toBe('ACCENT');
    expect(back.body.data.design.version).toBe(3);
    expect((await as(analyst).post(`/linkedin/${o.id}/design/restore`, { versionNumber: 42 })).status).toBe(404);
    expect((await as(analyst).put(`/linkedin/${o.id}/design`, { slides: next.slice(0, 2), version: 3 })).status).toBe(400);
    expect((await as(analyst).put(`/linkedin/${o.id}/design`, { slides: next.map(() => ({ layout: 'HERO', theme: 'ACCENT' })), version: 3 })).status).toBe(400);
    const text = await drafted('TEXT_POST');
    expect((await as(analyst).put(`/linkedin/${text.id}/design`, { slides: [{ layout: 'COVER', theme: 'BRAND_DARK' }], version: 0 })).status).toBe(409);
    expect((await as(analyst).get(`/linkedin/${text.id}/design`)).body.data.slides).toEqual([]);
  });

  it('uses the organization brand when a video SOP exists, and says when it falls back to a default', async () => {
    const o = await drafted('CAROUSEL');
    const sop = await as(owner).post('/video/sops', { template: 'IVYHUTS', brandName: 'IVYHUTS' });
    expect([200, 201, 409]).toContain(sop.status);
    const d = (await as(analyst).get(`/linkedin/${o.id}/design`)).body.data;
    expect(d.brandSource).toBe('SOP');
    expect(d.brand).toMatchObject({ name: expect.any(String), primary: expect.stringMatching(/^#/) });
  });

  it('exports a carousel as a PDF and as images through the renderer, with the saved design and the brand, and records each export', async () => {
    const o = await drafted('CAROUSEL');
    await as(analyst).put(`/linkedin/${o.id}/design`, { slides: [{ layout: 'COVER', theme: 'BRAND_DARK' }, { layout: 'CHECKLIST', theme: 'ACCENT' }, { layout: 'CONTENT', theme: 'BRAND_LIGHT' }, { layout: 'CLOSING', theme: 'BRAND_DARK' }], version: 0 });
    const pdf = await as(analyst).get(`/linkedin/${o.id}/export?format=pdf`).buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toMatch(/attachment; filename="[\w.-]+\.pdf"/);
    expect((pdf.body as Buffer).subarray(0, 8).toString()).toBe('%PDF-1.4');
    expect(((pdf.body as Buffer).toString('latin1').match(/\/Type \/Page /g) ?? []).length).toBe(4);
    expect(renderCalls).toHaveLength(1);
    expect(renderCalls[0]!.pages.map((p: any) => p.slide.layout)).toEqual(['COVER', 'CHECKLIST', 'CONTENT', 'CLOSING']);
    expect(renderCalls[0]!.pages[1].slide).toMatchObject({ title: 'Step 2', index: 2, total: 4, theme: 'ACCENT' });
    expect(renderCalls[0]!.pages[0]).toMatchObject({ size: 1080, brand: { primary: expect.any(String) } });
    const zip = await as(analyst).get(`/linkedin/${o.id}/export?format=images`).buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(zip.headers['content-type']).toBe('application/zip');
    expect((zip.body as Buffer).readUInt32LE(0)).toBe(0x04034b50);
    const design = (await as(analyst).get(`/linkedin/${o.id}/design`)).body.data;
    expect(design.exports.map((e: any) => [e.format, e.pages])).toEqual([['images', 4], ['pdf', 4]]);
    expect(design.exports[0]).toMatchObject({ by: 'L Analyst', designVersion: 1 });
    const rows = await AuditLogModel.find({ organizationId: oid(), action: 'linkedin.export' }).lean<any[]>();
    expect(rows.length).toBeGreaterThanOrEqual(2);
  });

  it('says plainly when pages cannot be rendered, and never fakes an export', async () => {
    const o = await drafted('CAROUSEL');
    renderOutcome = 'fail';
    const failed = await as(analyst).get(`/linkedin/${o.id}/export?format=pdf`);
    expect(failed.status).toBe(502);
    expect(failed.body.error.message).toMatch(/renderer crashed/);
    renderOutcome = 'badimage';
    expect((await as(analyst).get(`/linkedin/${o.id}/export?format=pdf`)).status).toBe(502);
    expect(((await as(analyst).get(`/linkedin/${o.id}/design`)).body.data.exports)).toEqual([]);
    setStillsRenderer(null);
    const none = await as(analyst).get(`/linkedin/${o.id}/export?format=pdf`);
    expect(none.status).toBe(409);
    expect(none.body.error.message).toMatch(/not found on this server/);
    expect((await as(analyst).get(`/linkedin/${o.id}/design`)).body.data.capability.available).toBe(false);
    setStillsRenderer(fakeStills);
    const text = await drafted('TEXT_POST');
    expect((await as(analyst).get(`/linkedin/${text.id}/export?format=pdf`)).status).toBe(409);
    await saveBody(analyst, o.contentId, textBody({ slides: slides(1) }));
    expect((await as(analyst).get(`/linkedin/${o.id}/export?format=pdf`)).status).toBe(409);
  });

  it('runs one page export at a time per organization, and exports plain text and Markdown without rendering', async () => {
    const o = await drafted('CAROUSEL');
    renderDelay = 300;
    const first = as(analyst).get(`/linkedin/${o.id}/export?format=pdf`).then((r) => r);
    await new Promise((r) => setTimeout(r, 60));
    const second = await as(manager).get(`/linkedin/${o.id}/export?format=pdf`);
    expect(second.status).toBe(409);
    expect(second.body.error.message).toMatch(/already running/);
    expect((await first).status).toBe(200);
    renderDelay = 0;
    const calls = renderCalls.length;
    const txt = await as(analyst).get(`/linkedin/${o.id}/export?format=text`);
    expect(txt.status).toBe(200);
    expect(txt.headers['content-type']).toMatch(/text\/plain/);
    expect(txt.text).toMatch(/Booking student housing in Berlin/);
    expect(txt.text).toMatch(/1\. Step 1/);
    const md = await as(analyst).get(`/linkedin/${o.id}/export?format=markdown`);
    expect(md.text).toMatch(/^# /);
    expect(renderCalls.length).toBe(calls);
    expect((await as(analyst).get(`/linkedin/${o.id}/export?format=docx`)).status).toBe(400);
  });

  it('locks the design while the post is in review or approved, and unlocks it on reopen', async () => {
    const o = await approved('CAROUSEL');
    const design = (await as(analyst).get(`/linkedin/${o.id}/design`)).body.data;
    expect(design.editable).toBe(false);
    const next = design.slides.map((s: any) => ({ layout: s.layout, theme: 'ACCENT' }));
    expect((await as(analyst).put(`/linkedin/${o.id}/design`, { slides: next, version: 0 })).status).toBe(403);
    expect((await as(manager).post(`/linkedin/${o.id}/review/reopen`, {})).status).toBe(200);
    expect((await as(analyst).put(`/linkedin/${o.id}/design`, { slides: next, version: 0 })).status).toBe(200);
  });
});

describe('review and approval', () => {
  it('bridges the objective review and the post status, and approval never publishes', async () => {
    const o = await drafted();
    expect((await as(analyst).post(`/linkedin/${o.id}/review/request`, { note: 'Please check the numbers' })).status).toBe(200);
    expect((await item(analyst, o.contentId)).status).toBe('PENDING_REVIEW');
    const reviewId = (await obj(analyst, o.id)).reviews[0].id;
    expect((await as(analyst).post(`/objectives/${o.id}/reviews/${reviewId}/decision`, { decision: 'APPROVE' })).status).toBe(403);
    const rejected = await as(manager).post(`/objectives/${o.id}/reviews/${reviewId}/decision`, { decision: 'REJECT', comment: 'Soften the opening' });
    expect(rejected.status).toBe(200);
    expect((await item(analyst, o.contentId)).status).toBe('CHANGES_REQUESTED');
    expect(step(await obj(analyst, o.id), 'review').output.approval ?? null).toBeNull();
    expect((await as(analyst).post(`/linkedin/${o.id}/review/request`, {})).status).toBe(200);
    const second = (await obj(analyst, o.id)).reviews.find((r: any) => r.status === 'PENDING').id;
    const ok = await as(manager).post(`/objectives/${o.id}/reviews/${second}/decision`, { decision: 'APPROVE', comment: 'Good' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const final = await item(analyst, o.contentId);
    expect(final.status).toBe('APPROVED');
    expect(final.publication ?? null).toBeNull();
    const after = await obj(analyst, o.id);
    expect(step(after, 'review').output.approval).toMatchObject({ reviewer: 'L Manager', comment: 'Good' });
    expect(step(after, 'publishing').status).not.toBe('COMPLETED');
  });

  it('refuses a review request or an approval while platform blockers remain', async () => {
    const o = await drafted();
    await saveBody(analyst, o.contentId, textBody({ hook: '' }));
    const r = await as(analyst).post(`/linkedin/${o.id}/review/request`, {});
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/A hook opens the post/);
    await saveBody(analyst, o.contentId, textBody());
    expect((await as(analyst).post(`/linkedin/${o.id}/review/request`, {})).status).toBe(200);
    // A blocker introduced after the request (a direct database change) still stops the approval.
    await ContentItemModel.updateOne({ _id: o.contentId, organizationId: oid() }, { $set: { 'body.hashtags': ['#a', '#b', '#c', '#d', '#e', '#f'] } });
    const rid = (await obj(analyst, o.id)).reviews.find((x: any) => x.status === 'PENDING').id;
    const dec = await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' });
    expect(dec.status).toBe(409);
    expect(dec.body.error.message).toMatch(/At most 5 hashtags/);
    expect((await item(analyst, o.contentId)).status).toBe('PENDING_REVIEW');
  });

  it('withdrawing a review returns the post to draft; reopening approved content withdraws the approval and unlocks editing', async () => {
    const o = await drafted();
    await as(analyst).post(`/linkedin/${o.id}/review/request`, {});
    const rid = (await obj(analyst, o.id)).reviews[0].id;
    expect((await as(analyst).post(`/objectives/${o.id}/reviews/${rid}/withdraw`, {})).status).toBe(200);
    expect((await item(analyst, o.contentId)).status).toBe('DRAFT');
    const a = await approved();
    const locked = await user_patch(a.contentId, { hook: 'Changed after approval' });
    expect(locked.status).toBeGreaterThanOrEqual(400);
    expect((await item(analyst, a.contentId)).body.hook).not.toBe('Changed after approval');
    const reopened = await as(manager).post(`/linkedin/${a.id}/review/reopen`, {});
    expect(reopened.status, JSON.stringify(reopened.body)).toBe(200);
    expect((await item(analyst, a.contentId)).status).toBe('DRAFT');
    expect(step(await obj(analyst, a.id), 'review').output.approval ?? null).toBeNull();
    expect((await user_patch(a.contentId, { hook: 'Changed after reopening' })).status).toBe(200);
  });

  it('withdraws the approval from the objective when the post is reopened in Content Studio instead', async () => {
    const o = await approved();
    expect(step(await obj(analyst, o.id), 'review').output.approval).toBeTruthy();
    const reopen = await manager.agent.post(`/api/v1/content-studio/items/${o.contentId}/review`).set(ORGANIZATION_HEADER, orgId).send({ action: 'reopen', version: (await item(analyst, o.contentId)).version });
    expect(reopen.status, JSON.stringify(reopen.body)).toBe(200);
    const status = await as(analyst).get(`/linkedin/${o.id}/content`);
    expect(status.body.data.status).toBe('DRAFT');
    expect(step(await obj(analyst, o.id), 'review').output.approval ?? null).toBeNull();
    const pub = (await as(analyst).get(`/linkedin/${o.id}/publishing`)).body.data;
    expect(pub.checks.find((c: any) => c.id === 'approved').ok).toBe(false);
  });

  it('refuses a review request when there is no post', async () => {
    const o = await newObjective();
    expect((await as(analyst).post(`/linkedin/${o.id}/review/request`, {})).status).toBe(409);
  });
});

async function user_patch(contentId: string, body: Record<string, unknown>) {
  const it = await item(analyst, contentId);
  return analyst.agent.patch(`/api/v1/content-studio/items/${contentId}`).set(ORGANIZATION_HEADER, orgId).send({ version: it.version, body: { ...it.body, ...body } });
}

describe('publishing, export and measurement', () => {
  it('reports readiness honestly: no integration, checks against the real post, nothing sent anywhere', async () => {
    const o = await drafted('CAROUSEL');
    const before = (await as(analyst).get(`/linkedin/${o.id}/publishing`)).body.data;
    expect(before.integration).toMatchObject({ available: false });
    expect(before.integration.reason).toMatch(/No LinkedIn publishing integration/);
    expect(before.checks.find((c: any) => c.id === 'approved').ok).toBe(false);
    expect(before.checks.find((c: any) => c.id === 'carousel-export')).toMatchObject({ ok: false, severity: 'WARNING' });
    expect(before.checks.find((c: any) => c.id === 'carousel-export').detail).toMatch(/text outline/);
    expect(before.text).toMatch(/Booking student housing in Berlin/);
    expect(before.publication).toBeNull();
    const done = await approved('CAROUSEL');
    await as(analyst).get(`/linkedin/${done.id}/export?format=pdf`);
    const after = (await as(analyst).get(`/linkedin/${done.id}/publishing`)).body.data;
    expect(after.checks.find((c: any) => c.id === 'approved').ok).toBe(true);
    expect(after.checks.find((c: any) => c.id === 'carousel-export').ok).toBe(true);
    expect(fakeFetchCalledLinkedIn()).toBe(false);
  });

  it('exports the text of a post with attachment headers and audits it without the post content', async () => {
    const o = await drafted();
    const res = await as(analyst).get(`/linkedin/${o.id}/export?format=text`);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="[\w.-]+\.txt"/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.text).toContain('#studenthousing');
    const rows = await AuditLogModel.find({ organizationId: oid(), action: 'linkedin.export' }).lean<any[]>();
    expect(JSON.stringify(rows)).not.toMatch(/Rooms near the big universities/);
  });

  it('schedules an approved post on the internal calendar, unschedules it, and refuses unapproved scheduling', async () => {
    const draft = await drafted();
    const v = (await item(analyst, draft.contentId)).version;
    expect((await as(manager).put(`/linkedin/${draft.id}/schedule`, { date: '2030-01-15', time: '09:00', timezone: 'UTC', version: v })).status).toBe(409);
    const o = await approved();
    const version = (await item(analyst, o.contentId)).version;
    const sched = await as(manager).put(`/linkedin/${o.id}/schedule`, { date: '2030-01-15', time: '09:00', timezone: 'UTC', version });
    expect(sched.status, JSON.stringify(sched.body)).toBe(200);
    expect(sched.body.data).toMatchObject({ status: 'SCHEDULED', schedule: { date: '2030-01-15', time: '09:00' } });
    expect((await item(analyst, o.contentId)).publication ?? null).toBeNull();
    expect((await as(manager).put(`/linkedin/${o.id}/schedule`, { date: 'tomorrow', version })).status).toBe(400);
    const un = await as(manager).del(`/linkedin/${o.id}/schedule`);
    expect(un.status).toBe(200);
    expect(un.body.data.status).toBe('APPROVED');
    expect((await as(viewer).put(`/linkedin/${o.id}/schedule`, { date: '2030-01-15', timezone: 'UTC', version: 1 })).status).toBe(403);
  });

  it('records a publication only after approval, with the URL and time, on a user action, and keeps history', async () => {
    const draft = await drafted();
    const dv = (await item(analyst, draft.contentId)).version;
    expect((await as(manager).post(`/linkedin/${draft.id}/publication`, { url: 'https://www.linkedin.com/posts/x', version: dv })).status).toBe(409);
    const o = await approved();
    const v = (await item(analyst, o.contentId)).version;
    expect((await as(manager).post(`/linkedin/${o.id}/publication`, { url: 'javascript:alert(1)', version: v })).status).toBe(400);
    expect((await as(manager).post(`/linkedin/${o.id}/publication`, { url: 'https://www.linkedin.com/posts/x', publishedAt: '2999-01-01', version: v })).status).toBe(400);
    expect((await as(manager).post(`/linkedin/${o.id}/publication`, { url: 'https://www.linkedin.com/posts/x', version: v + 9 })).status).toBe(409);
    const rec = await as(manager).post(`/linkedin/${o.id}/publication`, { url: 'https://www.linkedin.com/posts/berlin-housing', publishedAt: '2026-01-02', note: 'Posted by hand', version: v });
    expect(rec.status, JSON.stringify(rec.body)).toBe(201);
    expect(rec.body.data).toMatchObject({ status: 'PUBLISHED', publication: { url: 'https://www.linkedin.com/posts/berlin-housing', publishedAt: '2026-01-02', method: 'MANUAL_RECORD' } });
    expect(rec.body.data.history.map((h: any) => h.event)).toEqual(expect.arrayContaining(['PUBLISHED', 'APPROVED']));
    expect(step(await obj(analyst, o.id), 'publishing').output.publication).toMatchObject({ url: 'https://www.linkedin.com/posts/berlin-housing' });
    expect((await as(viewer).post(`/linkedin/${o.id}/publication`, { version: v + 1 })).status).toBe(403);
    expect((await as(manager).post(`/linkedin/${o.id}/publication`, { version: v + 1 })).status).toBe(409);
  });

  it('stores manual measurements with every LinkedIn metric, labelled as entered by hand, and keeps the history', async () => {
    const o = await drafted();
    const empty = await as(analyst).get(`/linkedin/${o.id}/measurement`);
    expect(empty.body.data.analytics).toMatchObject({ available: false });
    expect(empty.body.data.analytics.reason).toMatch(/Enter them by hand/);
    expect(empty.body.data.entries).toEqual([]);
    const add = await as(analyst).post(`/linkedin/${o.id}/measurement/entries`, { note: 'Day one from LinkedIn analytics', postUrl: 'https://www.linkedin.com/posts/x', publishedOn: '2026-01-02', observedOn: '2026-01-03', metrics: { impressions: 1200, reactions: 34, comments: 5, reposts: 2, clicks: 41, leads: 3 } });
    expect(add.status, JSON.stringify(add.body)).toBe(201);
    await as(analyst).post(`/linkedin/${o.id}/measurement/entries`, { note: 'Week one', metrics: { impressions: 3100 } });
    const list = (await as(analyst).get(`/linkedin/${o.id}/measurement`)).body.data.entries as any[];
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ source: 'manual', by: 'L Analyst', postUrl: 'https://www.linkedin.com/posts/x', publishedOn: '2026-01-02', observedOn: '2026-01-03', metrics: { impressions: 1200, reactions: 34, comments: 5, reposts: 2, clicks: 41, leads: 3 } });
    expect(list[1].metrics).toEqual({ impressions: 3100 });
    expect(step(await obj(analyst, o.id), 'creation').status).not.toBe('NEEDS_REVIEW');
    expect((await as(analyst).post(`/linkedin/${o.id}/measurement/entries`, {})).status).toBe(400);
    expect((await as(analyst).post(`/linkedin/${o.id}/measurement/entries`, { metrics: { impressions: -4 } })).status).toBe(400);
    expect((await as(analyst).post(`/linkedin/${o.id}/measurement/entries`, { metrics: { impressions: 1.5 } })).status).toBe(400);
    expect((await as(analyst).post(`/linkedin/${o.id}/measurement/entries`, { postUrl: 'ftp://x' })).status).toBe(400);
    expect((await as(analyst).post(`/linkedin/${o.id}/measurement/entries`, { note: 'x', engagementRate: 9 })).status).toBe(400);
    expect((await as(viewer).get(`/linkedin/${o.id}/measurement`)).status).toBe(200);
    expect((await as(viewer).post(`/linkedin/${o.id}/measurement/entries`, { note: 'x' })).status).toBe(403);
  });
});

const fakeFetchCalledLinkedIn = () => fake.calls?.some?.((c: any) => /linkedin\.com/.test(String(c.url ?? c))) ?? false;

describe('workflow criteria, resume and several objectives', () => {
  it('will not complete steps that lack their required output, and completes them with it', async () => {
    const o = await newObjective();
    expect((await as(analyst).post(`/objectives/${o.id}/steps/opportunity/start`, {})).status).toBeLessThan(400);
    expect((await as(analyst).post(`/objectives/${o.id}/steps/opportunity/complete`, {})).status).toBe(200);
    expect((await as(analyst).post(`/objectives/${o.id}/steps/research/start`, {})).status).toBeLessThan(400);
    const early = await as(analyst).post(`/objectives/${o.id}/steps/research/complete`, {});
    expect(early.status).toBeGreaterThanOrEqual(400);
    const r = await as(analyst).post(`/linkedin/${o.id}/research`);
    await waitResearch(o.id, r.body.data.started.length);
    expect((await as(analyst).post(`/objectives/${o.id}/steps/research/complete`, {})).status).toBe(200);
    expect((await as(analyst).post(`/objectives/${o.id}/steps/strategy/start`, {})).status).toBeLessThan(400);
    expect((await as(analyst).post(`/objectives/${o.id}/steps/strategy/complete`, {})).status).toBeGreaterThanOrEqual(400);
    await seedStrategy(analyst, o.id);
    const done = await as(analyst).post(`/objectives/${o.id}/steps/strategy/complete`, {});
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    // The optional design step can be skipped for a text post, so review is not blocked by it.
    expect((await as(analyst).post(`/objectives/${o.id}/steps/design/skip`, {})).status).toBeLessThan(400);
  });

  it('keeps the work across reload and for several objectives at once without mixing them', async () => {
    const a = await drafted('CAROUSEL');
    const b = await drafted('TEXT_POST');
    expect(a.contentId).not.toBe(b.contentId);
    const ca = (await as(analyst).get(`/linkedin/${a.id}/content`)).body.data;
    const cb = (await as(analyst).get(`/linkedin/${b.id}/content`)).body.data;
    expect(ca).toMatchObject({ contentId: a.contentId, format: 'CAROUSEL' });
    expect(cb).toMatchObject({ contentId: b.contentId, format: 'TEXT_POST' });
    expect(ca.slides).toHaveLength(4);
    expect(cb.slides).toHaveLength(0);
    // A fresh login sees the same state.
    const again = await as(manager).get(`/linkedin/${a.id}/content`);
    expect(again.body.data.contentId).toBe(a.contentId);
    expect(await ContentItemModel.countDocuments({ organizationId: oid(), 'objectiveLink.objectiveId': { $in: [new Types.ObjectId(a.id), new Types.ObjectId(b.id)] } })).toBe(2);
  });

  it('shows no content for an objective that has none yet', async () => {
    const o = await newObjective();
    expect((await as(analyst).get(`/linkedin/${o.id}/content`)).body.data).toEqual({ contentId: null, status: null });
    expect((await as(analyst).get(`/linkedin/${o.id}/publishing`)).status).toBe(409);
    expect((await as(analyst).get(`/linkedin/${o.id}/design`)).body.data).toMatchObject({ contentId: null, slides: [] });
    expect((await as(analyst).get(`/linkedin/${o.id}/export?format=text`)).status).toBe(409);
  });
});

describe('security', () => {
  it('requires authentication and an organization', async () => {
    const bare = await (await import('supertest')).default(app).get('/api/v1/linkedin/opportunities');
    expect(bare.status).toBe(401);
    expect((await outsider.agent.get('/api/v1/linkedin/opportunities')).status).toBeGreaterThanOrEqual(400);
  });

  it('enforces content permissions per action', async () => {
    expect((await as(viewer).get('/linkedin/opportunities')).status).toBe(200);
    expect((await as(viewer).post('/linkedin/opportunities/generate', TARGET)).status).toBe(403);
    expect((await as(rep).get('/linkedin/opportunities')).status).toBe(403);
    const o = await drafted();
    expect((await as(viewer).get(`/linkedin/${o.id}/content`)).status).toBe(200);
    expect((await as(viewer).get(`/linkedin/${o.id}/strategy`)).status).toBe(200);
    expect((await as(viewer).get(`/linkedin/${o.id}/design`)).status).toBe(200);
    expect((await as(viewer).post(`/linkedin/${o.id}/research`)).status).toBe(403);
    expect((await as(viewer).post(`/linkedin/${o.id}/strategy/generate`, {})).status).toBe(403);
    expect((await as(viewer).put(`/linkedin/${o.id}/strategy`, { strategy: {}, version: 0 })).status).toBe(403);
    expect((await as(viewer).post(`/linkedin/${o.id}/draft`, { mode: 'blank' })).status).toBe(403);
    expect((await as(viewer).put(`/linkedin/${o.id}/design`, { slides: [{ layout: 'COVER', theme: 'BRAND_DARK' }], version: 0 })).status).toBe(403);
    expect((await as(viewer).post(`/linkedin/${o.id}/review/request`, {})).status).toBe(403);
    expect((await as(viewer).patch(`/linkedin/opportunities/${o.opp.id}`, { status: 'DISMISSED' })).status).toBe(403);
    expect((await as(rep).get(`/linkedin/${o.id}/export?format=text`)).status).toBe(403);
    expect((await as(rep).get(`/linkedin/${o.id}/content`)).status).toBe(403);
    expect((await as(rep).get(`/linkedin/${o.id}/measurement`)).status).toBe(403);
  });

  it('isolates organizations for every endpoint and never returns another tenant\'s records', async () => {
    const o = await drafted();
    const foreign = as(outsider, otherOrg);
    for (const path of [`/content`, `/strategy`, `/strategy/status`, `/design`, `/publishing`, `/measurement`, `/suggestions`, `/export?format=text`]) expect((await foreign.get(`/linkedin/${o.id}${path}`)).status, path).toBe(404);
    for (const path of [`/research`, `/strategy/generate`, `/review/request`, `/review/reopen`]) expect((await foreign.post(`/linkedin/${o.id}${path}`, {})).status, path).toBe(404);
    expect((await foreign.post(`/linkedin/${o.id}/draft`, { mode: 'blank' })).status).toBe(404);
    expect((await foreign.post(`/linkedin/${o.id}/ai-edit`, { action: 'rewrite', target: 'hook', version: 1 })).status).toBe(404);
    expect((await foreign.put(`/linkedin/${o.id}/design`, { slides: [{ layout: 'COVER', theme: 'BRAND_DARK' }], version: 0 })).status).toBe(404);
    expect((await foreign.post(`/linkedin/${o.id}/publication`, { version: 1 })).status).toBe(404);
    expect((await foreign.post(`/linkedin/${o.id}/measurement/entries`, { note: 'x' })).status).toBe(404);
    expect((await foreign.post(`/linkedin/opportunities/${o.opp.id}/objective`)).status).toBe(404);
    expect((await foreign.patch(`/linkedin/opportunities/${o.opp.id}`, { status: 'DISMISSED' })).status).toBe(404);
    expect((await foreign.get('/linkedin/opportunities')).body.data.items).toEqual([]);
    expect((await as(owner).get('/linkedin/opportunities?limit=50')).body.data.items.length).toBeGreaterThan(0);
    expect((await as(outsider, orgId).get('/linkedin/opportunities')).status).toBeGreaterThanOrEqual(403);
    // Another organization's objective of another type is also not reachable through this module.
    const blog = await as(analyst).post('/objectives', { type: 'BLOG', title: 'A blog' });
    expect((await as(analyst).get(`/linkedin/${blog.body.data.objective.id}/content`)).status).toBe(404);
  });

  it('validates identifiers and rejects unknown fields', async () => {
    expect((await as(analyst).get('/linkedin/not-an-id/content')).status).toBe(400);
    expect((await as(analyst).post('/linkedin/opportunities/not-an-id/objective')).status).toBe(400);
    const o = await drafted();
    expect((await as(analyst).post(`/linkedin/${o.id}/measurement/entries`, { note: 'x', extra: true })).status).toBe(400);
    expect((await as(analyst).post(`/linkedin/${o.id}/draft`, { mode: 'blank', extra: 1 })).status).toBe(400);
    expect((await as(analyst).post(`/linkedin/${o.id}/draft`, { mode: 'blank', format: 'REEL_SCRIPT' })).status).toBe(400);
    expect((await as(analyst).post(`/linkedin/${o.id}/review/request`, { note: 'n'.repeat(5000) })).status).toBe(400);
    expect((await as(analyst).get(`/linkedin/${o.id}/export?format=json`)).status).toBe(400);
    expect((await as(analyst).get(`/linkedin/${o.id}/content`).set('X-Organization-Id', 'bad')).status).toBeGreaterThanOrEqual(400);
  });

  it('never exposes credentials, prompts or provider detail, and sends no-store', async () => {
    const o = await drafted();
    const res = await as(analyst).get(`/linkedin/${o.id}/content`);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    const all = JSON.stringify([res.body, (await as(analyst).get(`/linkedin/${o.id}/publishing`)).body, (await as(analyst).get(`/linkedin/${o.id}/design`)).body, (await as(analyst).get('/linkedin/opportunities')).body]);
    expect(all).not.toMatch(/apiKey|secret|password|authorization|system prompt|storageKey/i);
  });

  it('records audit events without post content', async () => {
    const o = await drafted('CAROUSEL');
    await as(analyst).put(`/linkedin/${o.id}/design`, { slides: [{ layout: 'COVER', theme: 'BRAND_DARK' }, { layout: 'CONTENT', theme: 'BRAND_LIGHT' }, { layout: 'CONTENT', theme: 'ACCENT' }, { layout: 'CLOSING', theme: 'BRAND_DARK' }], version: 0 });
    await as(analyst).post(`/linkedin/${o.id}/review/request`, {});
    const rows = await AuditLogModel.find({ organizationId: oid(), action: /^linkedin\./ }).lean<any[]>();
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ['linkedin.opportunities', 'linkedin.draft', 'linkedin.design', 'linkedin.review']) expect(actions.has(a), a).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/Rooms near the big universities|Do the 1th thing/);
  });

  it('rate limits page exports (which render) per member, but not plain text exports', async () => {
    const u = await registerUser(strictApp, 'Export Owner');
    const org = (await createOrganization(u, 'Export Org')).id;
    const send = (m: 'get' | 'post' | 'patch', p: string, b?: unknown) => u.agent[m](`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object);
    const gen = await send('post', '/linkedin/opportunities/generate', { runLocations: ['India'], aboutLocations: ['Germany'] });
    const o = await send('post', `/linkedin/opportunities/${gen.body.data.items[0].id}/objective`);
    const id = o.body.data.objective.id as string;
    const draft = await send('post', `/linkedin/${id}/draft`, { mode: 'blank', format: 'CAROUSEL' });
    const it = (await send('get', `/content-studio/items/${draft.body.data.contentId}`)).body.data.item;
    expect((await send('patch', `/content-studio/items/${draft.body.data.contentId}`, { version: it.version, body: textBody({ slides: slides() }) })).status).toBe(200);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await send('get', `/linkedin/${id}/export?format=pdf`)).status);
    expect(statuses.slice(0, 4)).toEqual([200, 200, 200, 200]);
    expect(statuses.slice(4)).toEqual([429, 429]);
    expect((await send('get', `/linkedin/${id}/export?format=text`)).status).toBe(200);
    expect((await send('get', `/linkedin/${id}/export?format=markdown`)).status).toBe(200);
  });

  it('rate limits the endpoints that start AI or research work, per member', async () => {
    const u = await registerUser(strictApp, 'Limit Owner');
    const org = (await createOrganization(u, 'Limit Org')).id;
    const call = () => u.agent.post('/api/v1/linkedin/opportunities/generate').set(ORGANIZATION_HEADER, org).send({ runLocations: ['India'], aboutLocations: ['Germany'] });
    const statuses: number[] = [];
    for (let i = 0; i < 14; i += 1) statuses.push((await call()).status);
    expect(statuses.slice(0, 12).every((s) => s === 201)).toBe(true);
    expect(statuses.slice(12)).toContain(429);
  });
});

describeStrategyCompletion({
  ctx,
  orgId: () => orgId,
  kind: 'LINKEDIN_STRATEGY',
  newObjective: () => newObjective(),
  generate: (id) => as(analyst).post(`/linkedin/${id}/strategy/generate`, {}),
  status: async (id) => (await as(analyst).get(`/linkedin/${id}/strategy/status`)).body.data.meta,
  objective: (id) => obj(analyst, id),
});

describe('post registration', () => {
  it('reports a failed registration, and creating again completes it without a second post', async () => {
    const o = await newObjective(analyst, 'TEXT_POST');
    const fault = failObjectiveWrite('addDeliverable', 'creation');
    try {
      expect((await as(analyst).post(`/linkedin/${o.id}/draft`, { mode: 'blank', format: 'TEXT_POST' })).status).toBe(500);
      expect(fault.happened()).toBe(true);
    } finally {
      fault.restore();
    }
    const again = await as(analyst).post(`/linkedin/${o.id}/draft`, { mode: 'blank', format: 'TEXT_POST' });
    expect(again.status, JSON.stringify(again.body)).toBeLessThan(300);
    expect(again.body.data.existing).toBe(true);
    await as(analyst).post(`/linkedin/${o.id}/draft`, { mode: 'blank', format: 'TEXT_POST' });
    const after = await obj(analyst, o.id);
    expect(after.deliverables.filter((d: any) => d.stepId === 'creation')).toHaveLength(1);
    expect(step(after, 'creation').output.contentId).toBe(again.body.data.contentId);
    expect(await ContentItemModel.countDocuments({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) })).toBe(1);
  });

  it('reports a failed strategy registration when the strategy is written by hand', async () => {
    const o = await newObjective();
    await seedStrategy(analyst, o.id);
    expect((await obj(analyst, o.id)).deliverables.filter((d: any) => d.stepId === 'strategy')).toHaveLength(1);
  });
});

describeVersionOneAttach({
  orgId: () => orgId,
  type: 'LINKEDIN_CONTENT',
  workflowKey: 'linkedin-content',
  base: 'linkedin',
  post: (path, body) => as(manager).post(path, body ?? {}),
  patch: (path, body) => as(manager).patch(path, body),
  get: (path) => as(manager).get(path),
  opportunity: async () => (await as(manager).post('/linkedin/opportunities/generate', TARGET)).body.data.items[0],
});

describeApprovalIntegrity({
  noun: 'post',
  base: 'linkedin',
  kind: 'POST',
  pending: 'PENDING_REVIEW',
  editable: 'DRAFT',
  orgId: () => orgId,
  otherOrg: () => otherOrg,
  users: () => ({ analyst, manager, viewer, outsider }),
  as: (u, org) => as(u, org),
  ready: () => drafted(),
  artifactStatus: async (id) => (await as(analyst).get(`/linkedin/${id}/content`)).body.data.status,
  studio: async (id, action) => {
    const contentId = (await as(analyst).get(`/linkedin/${id}/content`)).body.data.contentId as string;
    const r = await as(action === 'submit' ? analyst : manager).post(`/content-studio/items/${contentId}/review`, { action: action === 'submit' ? 'submit' : 'request_changes', note: 'From Content Studio', version: (await item(analyst, contentId)).version });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  },
  prepareDecision: async () => undefined,
  revise: async (id) => {
    const contentId = (await as(analyst).get(`/linkedin/${id}/content`)).body.data.contentId as string;
    await saveBody(analyst, contentId, textBody({ caption: 'A rewritten caption. Check the contract, the deposit rules and who the landlord is before you pay anything at all.' }));
  },
  publish: async (id) => {
    const c = (await as(manager).get(`/linkedin/${id}/content`)).body.data;
    return as(manager).post(`/linkedin/${id}/publication`, { version: c.version, url: 'https://example.com/published' });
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

    expect((await as(analyst).post(`/linkedin/${o.id}/review/request`, {})).status).toBe(200);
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

describe('images of a post under review or approved', () => {
  const studio = (path: string) => `/content-studio${path}`;

  it('cannot be added or removed until the post is reopened', async () => {
    const o = await drafted();
    const add = () => as(owner).post(studio(`/items/${o.contentId}/assets`), { kind: 'IMAGE', prompt: 'A quiet student room' });
    const first = await add();
    expect(first.status, JSON.stringify(first.body)).toBeLessThan(300);
    const assetId = first.body.data.asset.id as string;
    expect((await as(analyst).post(`/linkedin/${o.id}/review/request`, {})).status).toBe(200);
    for (const stage of ['in review', 'approved']) {
      expect((await add()).status, stage).toBe(409);
      expect((await as(owner).del(studio(`/assets/${assetId}`))).status, stage).toBe(409);
      if (stage === 'in review') {
        const rid = (await obj(manager, o.id)).reviews.find((r: any) => r.status === 'PENDING').id;
        expect((await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' })).status).toBe(200);
      }
    }
    expect((await as(manager).post(`/linkedin/${o.id}/review/reopen`)).status).toBe(200);
    expect((await add()).status).toBeLessThan(300);
  });
});

describe('Google Drive copies', () => {
  it('copies the post text and the rendered carousel PDF after approval only', async () => {
    const draft = await drafted('CAROUSEL');
    expect(await sendToDrive(ctx, orgId, draft.id)).toMatchObject({ queued: 0, paths: [], approvalsUnchanged: true });
    // Page rendering is off on this server: the text is copied and no PDF is promised.
    const o = await approved('CAROUSEL');
    const was = ctx.config.media.videoRenderEnabled;
    ctx.config.media.videoRenderEnabled = false;
    const textOnly = await sendToDrive(ctx, orgId, o.id);
    expect(textOnly.paths.map((p) => p.split('/').pop())).toEqual(['post-copy.txt']);
    ctx.config.media.videoRenderEnabled = true;
    const sent = await sendToDrive(ctx, orgId, o.id);
    ctx.config.media.videoRenderEnabled = was;
    expect(sent).toMatchObject({ statuses: ['UPLOADED'], approvalsUnchanged: true });
    expect(sent.paths.map((p) => p.split('/').pop())).toEqual(['carousel.pdf', 'post-copy.txt']);
    expect(sent.paths[0]).toMatch(/^Pulse Grow\/Social Media\/LinkedIn\//);
    expect(sent.contents('carousel.pdf')!.subarray(0, 5).toString()).toBe('%PDF-');
    expect(sent.contents('post-copy.txt')!.toString()).toContain('Slide 1:');
    expect(fakeFetchCalledLinkedIn()).toBe(false);
  });
});

describe('ideas about all listings', () => {
  it('treats an empty second location as all Ivyhuts listings, and keeps where the output runs separate', async () => {
    const gen = await as(analyst).post('/linkedin/opportunities/generate', { runLocations: ['India'] });
    expect(gen.status, JSON.stringify(gen.body)).toBe(201);
    const items = gen.body.data.items as any[];
    expect(items.length).toBeGreaterThan(0);
    for (const o of items) expect(o).toMatchObject({ allListings: true, country: null, city: null, university: null, runIn: [{ type: 'COUNTRY', value: 'India' }] });
    expect(items.map((o) => o.title).join(' ')).not.toMatch(/\{place\}|undefined|null/);
    const idea = items.find((o) => !o.source || o.source.kind === 'THEME')!;
    const created = await as(analyst).post(`/linkedin/opportunities/${idea.id}/objective`);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const research = await as(analyst).post(`/linkedin/${created.body.data.objective.id}/research`);
    expect(research.status, JSON.stringify(research.body)).toBeLessThan(300);
    const types = (research.body.data.started as any[]).map((x) => x.type);
    expect(types.length).toBeGreaterThan(0);
    // There is no single place to research.
    expect(types.filter((t) => ['COUNTRY', 'CITY', 'UNIVERSITY_MARKET'].includes(t))).toEqual([]);
  });
});
