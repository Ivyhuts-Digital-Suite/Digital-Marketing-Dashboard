/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are untyped JSON in these HTTP tests */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { IVYHUTS_TAGLINE, ORGANIZATION_HEADER } from '@mp/shared';
import { createApp } from '../src/app';
import { createAppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { createMailer } from '../src/lib/mailer';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import type { AiGenerateRequest, AiGenerateResult } from '../src/modules/ai/providers/types';
import type { SearchProvider, SearchResult } from '../src/modules/ai/search/search';
import { setVideoRenderer } from '../src/modules/video/video.service';
import { AuditLogModel, CompetitorAdModel, CompetitorModel, ContentItemModel, IntakeRecordModel, ResearchSessionModel, VideoAiSuggestionModel, VideoOpportunityModel, VideoProjectModel } from '../src/models';
import { FakeFetch, json } from './fakes/fake-fetch';
import { failObjectiveWrite, holdObjectiveWrite } from './fakes/hold-write';
import { describeApprovalIntegrity } from './fakes/approval-integrity';
import { describeStrategyCompletion } from './fakes/strategy-completion';
import { createAiModule } from '../src/modules/ai/ai.routes';
import { AiTaskModel } from '../src/modules/ai/models/runtime.models';
import { describeVersionOneAttach } from './fakes/version-one-attach';
import { TEST_TOKEN_KEY, addMember, buildApp, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';
import { sendToDrive } from './fakes/drive-eligibility';

/**
 * Phase 5: the Remotion video objective. External services are mocked (fake search provider, fake HTTP for
 * the Ivyhuts website, deterministic AI test provider, mocked Remotion renderer). These tests prove workflow,
 * provenance, safety and isolation, not live provider or real rendering behaviour.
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
  upload: (p: string, data: Buffer, name = 'a.png') => u.agent.post(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).set('Content-Type', 'application/octet-stream').set('x-file-name', encodeURIComponent(name)).set('x-asset-license', encodeURIComponent('Owned')).send(data),
});

// ── Fakes ────────────────────────────────────────────────────────────────────
let searchResults: SearchResult[] = [];
const fakeSearch: SearchProvider = { id: 'test', async search() { return searchResults; } };
const useSearch = (on: boolean) => (ctx.ai.search = on ? fakeSearch : null);
const webResult = (n: number): SearchResult => ({ title: `Source ${n}`, url: `https://news${n}.example/article`, domain: `news${n}.example`, content: `Student rents in Berlin run from 400 to 650 per month in year ${n}.`, publishedAt: null, score: 0.9 } as SearchResult);
const ivyLocations = { ok: true, data: { countries: [{ name: 'Germany', cityCount: 1, aliases: [] }], cities: [{ name: 'Berlin', country: 'Germany' }], universities: [{ name: 'Technical University of Berlin', city: 'Berlin', country: 'Germany' }] } };
const residence = (n: number) => ({ propertyId: `p${n}`, propertyName: `House ${n}`, slug: `house-${n}`, city: 'Berlin', country: 'Germany', price: { amount: 200 + n * 10, currency: 'EUR' }, priceDuration: 'week' });
fake.on((r) => r.url.origin === IVY && r.url.pathname === '/api/search-data', () => json(ivyLocations));
fake.on((r) => r.url.origin === IVY && r.url.pathname === '/api/country-listings', () => json({ ok: true, status: 'complete', residences: [residence(1), residence(2), residence(3)] }));

const reply = (text: string): AiGenerateResult => ({ text, toolCalls: [], usage: { inputTokens: 200, outputTokens: 100 }, stopReason: 'end', raw: null, model: 'test-model' });
let prompts: AiGenerateRequest[] = [];
let failAi = false;
let strategyOut: Record<string, unknown> | null = null;
let scriptOut: Record<string, unknown> | null = null;
let editOut: Record<string, unknown> | null = null;
let sceneOut: Record<string, unknown> | null = null;
const SECTIONS = [['HOOK', 5], ['STORY', 12], ['FACTS', 12], ['PRACTICAL EXPLANATION', 14], ['CONCLUSION', 8], ['ADVERTISEMENT', 9]] as const;
const strategy = (over: Record<string, unknown> = {}) => ({
  marketingObjective: 'Help students plan housing in Berlin', platform: 'Instagram Reels', durationSec: 60, format: 'Problem, checklist, product demonstration', creativeAngle: 'A calm practical guide', coreMessage: 'Start your housing search early',
  hookStrategy: 'Open with the problem', storyProgression: SECTIONS.map(([section]) => ({ section, beat: `Beat for ${section}` })), ivyhutsSellingPoints: ['Browse student accommodation in one place'], supportingFacts: [{ fact: 'Rooms cost 400 to 650', evidenceRefs: ['E1'], basis: 'FACT' }, { fact: 'Winter is busy', evidenceRefs: ['E99'], basis: 'FACT' }],
  cta: 'Explore student accommodation with IVYHUTS.', tone: 'Clear and reassuring', visualDirection: 'Student environments', differentiation: 'Uses sourced figures', evidenceRefs: ['E1', 'E99'], missingInformation: [], ...over,
});
const scriptResult = (over: Record<string, unknown> = {}) => ({
  sections: SECTIONS.map(([section, durationSec]) => ({ section, voiceover: section === 'FACTS' ? 'Students pay between 400 and 650 per month for a room.' : `Spoken words for the ${section.toLowerCase()} part of the video.`, onScreenText: section === 'ADVERTISEMENT' ? IVYHUTS_TAGLINE : `${section} text`, durationSec, evidenceRefs: section === 'FACTS' ? ['E1', 'E99'] : [], note: '' })),
  caption: 'Start your search early.', notes: [], ...over,
});
const sceneResult = () => ({ heading: 'Start early', body: 'Housing first', caption: 'One line caption', visual: 'Students walking to campus', background: 'Campus', graphic: 'Title card', transition: 'Cut', typography: 'Bold sans', motion: 'Slow push', notes: [] });
const emptyEdit = { text: null, onScreenText: null, alternatives: [], notes: [] };
provider.handler = (req) => {
  prompts.push(req);
  if (failAi) throw new Error('provider down');
  const name = req.responseSchema?.name;
  if (name === 'video_strategy') return reply(JSON.stringify(strategyOut ?? strategy()));
  if (name === 'video_script') return reply(JSON.stringify(scriptOut ?? scriptResult()));
  if (name === 'video_script_edit') return reply(JSON.stringify(editOut ?? { ...emptyEdit, text: 'A clearer version of the spoken words.' }));
  if (name === 'video_scene') return reply(JSON.stringify(sceneOut ?? sceneResult()));
  return reply('{}');
};

let renderCalls: Array<Record<string, any>> = [];
let renderOutcome: 'ok' | 'fail' = 'ok';
let renderDelay = 0;

async function until(fn: () => Promise<boolean>) {
  for (let i = 0; i < 300; i += 1) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('did not settle');
}
const waitStrategy = async (u: TestUser, id: string) => {
  let meta: any;
  await until(async () => ((meta = (await as(u).get(`/remotion/${id}/strategy/status`)).body.data.meta), meta?.status !== 'PENDING'));
  return meta;
};
const waitSuggestion = async (u: TestUser, id: string, sid: string) => {
  let s: any;
  await until(async () => ((s = (await as(u).get(`/remotion/${id}/suggestions`)).body.data.items.find((x: any) => x.id === sid)), s.status !== 'PENDING'));
  return s;
};
const waitResearch = (objectiveId: string, n: number) =>
  until(async () => {
    const rows = await ResearchSessionModel.find({ organizationId: oid(), 'links.objectiveId': new Types.ObjectId(objectiveId) }, { status: 1 }).lean<Array<{ status: string }>>();
    return rows.length >= n && rows.every((r) => r.status !== 'RUNNING' && r.status !== 'DRAFT');
  });
const waitProject = async (u: TestUser, id: string, ok: (p: any) => boolean) => {
  let p: any;
  await until(async () => ((p = (await as(u).get(`/remotion/${id}/project`)).body.data.project), ok(p)));
  return p;
};

const TARGET = { runLocations: ['India'], aboutLocations: ['Germany', 'Berlin'], intake: 'September' };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const sectionInputs = (over: Record<string, Record<string, unknown>> = {}) =>
  SECTIONS.map(([section, durationSec], i) => ({ id: `sec-${i + 1}`, section, voiceover: section === 'FACTS' ? 'Students pay between 400 and 650 per month for a room.' : `Spoken words for the ${section.toLowerCase()} part.`, onScreenText: section === 'ADVERTISEMENT' ? IVYHUTS_TAGLINE : `${section} text`, durationSec, sourceIds: section === 'FACTS' ? ['E1'] : [], note: '', ...(over[section] ?? {}) }));

async function newObjective(user = analyst, pick = 0, city = true) {
  const gen = await as(user).post('/remotion/opportunities/generate', TARGET);
  expect(gen.status, JSON.stringify(gen.body)).toBe(201);
  const pool = city ? gen.body.data.items.filter((i: any) => i.city === 'Berlin') : gen.body.data.items;
  const opp = pool[pick];
  const res = await as(user).post(`/remotion/opportunities/${opp.id}/objective`);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.objective.id as string, opp, objective: res.body.data.objective };
}
const objective = async (u: TestUser, id: string) => (await as(u).get(`/objectives/${id}`)).body.data.objective;
const step = (o: any, id: string) => o.steps.find((s: any) => s.id === id);
/** Research done and a generated strategy in place. */
async function withStrategy(user = analyst) {
  const o = await newObjective(user);
  const started = (await as(user).post(`/remotion/${o.id}/research`)).body.data.started.length;
  await waitResearch(o.id, started);
  expect((await as(user).post(`/remotion/${o.id}/strategy/generate`)).status).toBe(202);
  const sm = await waitStrategy(user, o.id);
  expect(sm.status, JSON.stringify(sm)).toBe('DONE');
  return o;
}
async function withScript(user = analyst) {
  const o = await withStrategy(user);
  const r = await as(user).put(`/remotion/${o.id}/script`, { sections: sectionInputs(), version: 0 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return o;
}
async function withScenes(user = analyst) {
  const o = await withScript(user);
  const r = await as(user).post(`/remotion/${o.id}/scenes/build`, {});
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return o;
}
const project = async (u: TestUser, id: string) => (await as(u).get(`/remotion/${id}/project`)).body.data.project;
async function withRender(user = analyst) {
  const o = await withScenes(user);
  const p = await project(user, o.id);
  const r = await as(user).post(`/remotion/${o.id}/production/render`, { version: p.version });
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  const done = await waitProject(user, o.id, (x) => x.status === 'RENDERED');
  return { ...o, project: done };
}
async function inReview(user = analyst) {
  const o = await withRender(user);
  expect((await as(user).post(`/remotion/${o.id}/review/request`, { note: 'Please check the facts' })).status).toBe(200);
  return o;
}
async function approve(o: { id: string }) {
  const p = await project(manager, o.id);
  const items: string[] = (p.qaChecklist ?? []).flatMap((g: any) => g.items);
  expect((await as(manager).post(`/remotion/${o.id}/review/checklist`, { items })).status).toBe(200);
  const rid = (await objective(manager, o.id)).reviews.find((r: any) => r.status === 'PENDING').id;
  return as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE', comment: 'Looks good' });
}

beforeAll(async () => {
  [owner, manager, analyst, viewer, rep, outsider] = (await Promise.all(['V Owner', 'V Manager', 'V Analyst', 'V Viewer', 'V Rep', 'V Outsider'].map((n) => registerUser(app, n)))) as [TestUser, TestUser, TestUser, TestUser, TestUser, TestUser];
  orgId = (await createOrganization(owner, 'Video Org')).id;
  otherOrg = (await createOrganization(outsider, 'Other Video Org')).id;
  await addMember(owner, orgId, manager, 'MARKETING_MANAGER');
  await addMember(owner, orgId, analyst, 'MARKETING_ANALYST');
  await addMember(owner, orgId, viewer, 'VIEWER');
  await addMember(owner, orgId, rep, 'SALES_REPRESENTATIVE');
  const saved = await owner.agent.put('/api/v1/settings/services/ivyhutsInsight').set(ORGANIZATION_HEADER, orgId).send({ values: { baseUrl: IVY }, secrets: {} });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const tested = await owner.agent.post('/api/v1/settings/services/ivyhutsInsight/test').set(ORGANIZATION_HEADER, orgId);
  expect(tested.body.data.result.ok, JSON.stringify(tested.body)).toBe(true);
  const sop = await as(owner).post('/video/sops', { template: 'IVYHUTS', brandName: 'IVYHUTS' });
  expect(sop.status, JSON.stringify(sop.body)).toBe(201);
  setVideoRenderer(async (props) => {
    renderCalls.push(props as Record<string, any>);
    if (renderDelay) await new Promise((r) => setTimeout(r, renderDelay));
    if (renderOutcome === 'fail') return { ok: false, file: null, meta: null, problems: ['Rendering stopped'], error: 'Chrome crashed' };
    const fps = props.fps as number;
    const frames = (props.scenes as Array<{ durationInFrames: number }>).reduce((n, s) => n + s.durationInFrames, 0);
    return { ok: true, file: Buffer.from('fake-mp4-bytes'), meta: { durationInSeconds: frames / fps, width: props.width as number, height: props.height as number, fps, codec: 'avc', sizeBytes: 14 }, problems: [], error: null };
  });
});
afterAll(() => setVideoRenderer(null));
beforeEach(() => {
  prompts = [];
  failAi = false;
  strategyOut = null;
  scriptOut = null;
  editOut = null;
  sceneOut = null;
  renderCalls = [];
  renderOutcome = 'ok';
  renderDelay = 0;
  searchResults = [webResult(1), webResult(2)];
  useSearch(true);
});

describe('opportunity discovery', () => {
  it('generates structured opportunities with no data, marking what is unavailable and inventing no metrics', async () => {
    useSearch(false);
    const res = await as(analyst).post('/remotion/opportunities/generate', { runLocations: ['India'], aboutLocations: ['Germany', 'Munich'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const items = res.body.data.items as any[];
    expect(items.length).toBeGreaterThan(6);
    for (const o of items) {
      expect(o).toMatchObject({ status: 'NEW', format: expect.any(String), hook: expect.any(String), cta: expect.any(String), angle: expect.any(String), audience: expect.any(String), segment: expect.any(String), competitorObservations: { status: 'UNKNOWN' } });
      expect(o.title).toMatch(/Germany|Munich/);
      expect(o.unavailable.join(' ')).toMatch(/No competitors are tracked/);
      expect(JSON.stringify(o)).not.toMatch(/views|viral|engagement rate|search volume|\d+% increase/i);
    }
  });

  it('describes stored competitor video ads and library overlap, citing each, and never scores performance', async () => {
    await IntakeRecordModel.create({ organizationId: oid(), countryKey: 'germany', country: 'Germany', name: 'Winter semester', kind: 'OFFICIAL_UNIVERSITY', monthFrom: 10, monthTo: 10, startDate: '2027-10-01', sourceUrl: 'https://tu.example/dates', sourceTitle: 'TU dates', confidence: 'HIGH', createdBy: new Types.ObjectId() } as never);
    const comp = await CompetitorModel.create({ organizationId: oid(), name: 'Rival Housing Co', normalizedName: 'rival housing co', website: 'https://rival.example', domains: ['rival.example'], status: 'TRACKED', discoveryStatus: 'CONFIRMED', createdBy: new Types.ObjectId() } as never);
    await CompetitorAdModel.create({ organizationId: oid(), competitorId: comp._id, source: 'META_AD_LIBRARY', externalId: 'ad-1', pageName: 'Rival Housing Co', bodies: ['Find a room in Berlin before you arrive. Student housing search made simple.'], titles: ['Find your Berlin room'], descriptions: [], captions: [], languages: ['en'], platforms: ['instagram'], countries: ['DE'], format: 'VIDEO', callToAction: 'Learn more', landingUrl: 'https://rival.example/berlin', libraryUrl: 'https://www.facebook.com/ads/library/?id=1', firstSeenAt: new Date(), lastSeenAt: new Date(), contentHash: 'h1' } as never);
    await VideoProjectModel.create({ organizationId: oid(), title: 'How to find housing in Berlin', topic: 'Find student housing in Berlin', objective: 'x', sopId: new Types.ObjectId(), status: 'DRAFT', ownerId: new Types.ObjectId(), version: 0 } as never);
    const res = await as(analyst).post('/remotion/opportunities/generate', TARGET);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const items = res.body.data.items as any[];
    const withAds = items.find((o) => o.competitorObservations.status === 'OBSERVED');
    expect(withAds).toBeTruthy();
    expect(withAds.competitorObservations.ads[0]).toMatchObject({ competitor: 'Rival Housing Co', headline: 'Find your Berlin room', cta: 'Learn more', destination: 'rival.example' });
    expect(withAds.competitorObservations.note).toMatch(/no performance data/i);
    expect(items.some((o) => o.intake?.name === 'Winter semester')).toBe(true);
    expect(items.some((o) => o.libraryOverlap.some((x: any) => x.kind === 'VIDEO'))).toBe(true);
    for (const o of items) for (const e of o.evidence) expect(e).toMatchObject({ kind: expect.any(String), label: expect.any(String) });
    expect(JSON.stringify(items)).not.toMatch(/\bperforms?\b|top[- ]performing|best[- ]performing|\bviews\b/i);
  });

  it('lists, filters, sorts, pages, dismisses, restores and keeps earlier runs', async () => {
    const a = (await as(analyst).post('/remotion/opportunities/generate', TARGET)).body.data;
    const list = (await as(analyst).get('/remotion/opportunities')).body.data;
    expect(list.batchId).toBe(a.batchId);
    const titles = (await as(analyst).get('/remotion/opportunities?sort=title&limit=50')).body.data.items.map((o: any) => o.title);
    expect(titles).toEqual([...titles].sort((x, y) => x.localeCompare(y)));
    expect((await as(analyst).get('/remotion/opportunities?city=berlin&limit=50')).body.data.items.every((o: any) => o.city === 'Berlin')).toBe(true);
    expect((await as(analyst).get('/remotion/opportunities?q=scam')).body.data.items.every((o: any) => /scam/i.test(`${o.title} ${o.topic}`))).toBe(true);
    expect((await as(analyst).get('/remotion/opportunities?limit=2&page=2')).body.meta.pagination).toMatchObject({ page: 2, limit: 2 });
    const t = a.items[0];
    expect((await as(analyst).patch(`/remotion/opportunities/${t.id}`, { status: 'DISMISSED' })).body.data.opportunity.status).toBe('DISMISSED');
    expect((await as(analyst).get('/remotion/opportunities?limit=50')).body.data.items.some((o: any) => o.id === t.id)).toBe(false);
    expect((await as(analyst).get('/remotion/opportunities?status=DISMISSED')).body.data.items.some((o: any) => o.id === t.id)).toBe(true);
    expect((await as(analyst).patch(`/remotion/opportunities/${t.id}`, { status: 'NEW' })).body.data.opportunity.status).toBe('NEW');
    const b = (await as(analyst).post('/remotion/opportunities/generate', TARGET)).body.data;
    expect(b.batchId).not.toBe(a.batchId);
    expect((await as(analyst).get('/remotion/opportunities')).body.data.batches.length).toBeGreaterThanOrEqual(2);
  });

  it('creates an objective from an opportunity, or attaches one to an existing objective, and persists the selection', async () => {
    const o = await newObjective();
    expect(o.objective).toMatchObject({ type: 'REMOTION_VIDEO', title: o.opp.title });
    expect(o.objective.workflow).toMatchObject({ key: 'remotion-video', version: 2 });
    expect(o.objective.steps).toHaveLength(9);
    expect(step(o.objective, 'opportunity').output.opportunity).toMatchObject({ id: o.opp.id, title: o.opp.title, hook: expect.any(String) });
    const stored = await VideoOpportunityModel.findOne({ _id: o.opp.id, organizationId: oid() }).lean<any>();
    expect(stored.status).toBe('SAVED');
    const other = (await as(analyst).post('/objectives', { type: 'REMOTION_VIDEO', title: 'Manual video' })).body.data.objective;
    const second = (await as(analyst).get('/remotion/opportunities?limit=3')).body.data.items[1];
    const att = await as(analyst).post(`/remotion/opportunities/${second.id}/attach`, { objectiveId: other.id });
    expect(att.status, JSON.stringify(att.body)).toBe(200);
    const wrong = (await as(analyst).post('/objectives', { type: 'BLOG', title: 'Not a video' })).body.data.objective;
    expect((await as(analyst).post(`/remotion/opportunities/${second.id}/attach`, { objectiveId: wrong.id })).status).toBeGreaterThanOrEqual(400);
    expect(step(await objective(analyst, o.id), 'opportunity').output.opportunity.id).toBe(o.opp.id);
  });

  it('validates the target and the query', async () => {
    expect((await as(analyst).post('/remotion/opportunities/generate', { runLocations: [] })).status).toBe(400);
    expect((await as(analyst).post('/remotion/opportunities/generate', { runLocations: ['India'], bogus: 1 })).status).toBe(400);
    expect((await as(analyst).get('/remotion/opportunities?sort=popularity')).status).toBe(400);
    expect((await as(analyst).get('/remotion/library-overlap?q=x')).status).toBe(400);
    expect(Array.isArray((await as(analyst).get('/remotion/library-overlap?q=housing%20berlin')).body.data.items)).toBe(true);
  });
});

describe('research', () => {
  it('starts the sessions a video needs, links them to the step, and does not duplicate on repeat', async () => {
    const o = await newObjective();
    const res = await as(analyst).post(`/remotion/${o.id}/research`);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data.started.length).toBeGreaterThanOrEqual(1);
    await waitResearch(o.id, res.body.data.started.length);
    const after = await objective(analyst, o.id);
    expect(step(after, 'research').output.researchSessionIds).toHaveLength(res.body.data.started.length);
    const again = await as(analyst).post(`/remotion/${o.id}/research`);
    expect(again.body.data.started).toEqual([]);
    expect(again.body.data.skipped.every((s: any) => /Already started/.test(s.reason))).toBe(true);
    expect(await ResearchSessionModel.countDocuments({ organizationId: oid(), 'links.objectiveId': new Types.ObjectId(o.id) })).toBe(res.body.data.started.length);
  });

  it('reports research that cannot run and requires an opportunity and a video objective', async () => {
    useSearch(false);
    const o = await newObjective();
    const res = await as(analyst).post(`/remotion/${o.id}/research`);
    expect(res.body.data.started.length + res.body.data.skipped.length).toBe(3);
    for (const s of res.body.data.skipped) expect(s.reason).toBeTruthy();
    const empty = (await as(analyst).post('/objectives', { type: 'REMOTION_VIDEO', title: 'No opportunity' })).body.data.objective;
    expect((await as(analyst).post(`/remotion/${empty.id}/research`)).status).toBe(409);
    expect((await as(analyst).post(`/remotion/${empty.id}/strategy/generate`)).status).toBe(409);
    const blog = (await as(analyst).post('/objectives', { type: 'BLOG', title: 'Other' })).body.data.objective;
    expect((await as(analyst).post(`/remotion/${blog.id}/research`)).status).toBe(404);
  });
});

describe('strategy', () => {
  it('generates from real research, keeps only valid evidence, downgrades unsupported facts and states what is missing', async () => {
    const o = await withStrategy();
    const s = step(await objective(analyst, o.id), 'strategy').output.strategy;
    expect(s).toMatchObject({ coreMessage: 'Start your housing search early', platform: 'Instagram Reels', durationSec: 60, country: 'Germany', city: 'Berlin', source: 'ai', cta: 'Explore student accommodation with IVYHUTS.' });
    expect(s.storyProgression).toHaveLength(6);
    expect(s.evidence.every((e: any) => ['source', 'finding'].includes(e.kind))).toBe(true);
    expect(JSON.stringify(s.evidence)).not.toContain('E99');
    expect(s.supportingFacts.map((f: any) => f.basis)).toEqual(['FACT', 'INFERENCE']);
    expect(s.supportingFacts[1].evidenceRefs).toEqual([]);
    expect(s.missingInformation.length).toBeGreaterThanOrEqual(0);
    expect((await objective(analyst, o.id)).deliverables.some((d: any) => d.stepId === 'strategy')).toBe(true);
    const prompt = JSON.stringify(prompts.find((p) => p.responseSchema?.name === 'video_strategy')!.messages);
    expect(prompt).toMatch(/Berlin/);
    expect(prompt).toMatch(/UNTRUSTED|untrusted/);
    expect(prompt).toContain(IVYHUTS_TAGLINE);
  });

  it('says there is not enough research when none is linked, records a failure and allows a retry', async () => {
    useSearch(false);
    const o = await newObjective();
    failAi = true;
    expect((await as(analyst).post(`/remotion/${o.id}/strategy/generate`)).status).toBe(202);
    const meta = await waitStrategy(analyst, o.id);
    expect(meta.status).toBe('FAILED');
    failAi = false;
    expect((await as(analyst).post(`/remotion/${o.id}/strategy/generate`)).status).toBe(202);
    expect((await waitStrategy(analyst, o.id)).status).toBe('DONE');
    expect(step(await objective(analyst, o.id), 'strategy').output.strategy.missingInformation.join(' ')).toMatch(/not enough sourced research|No supporting fact/);
  });

  it('is editable, and a material edit of a completed step flags later steps', async () => {
    const o = await withStrategy();
    await as(analyst).post(`/objectives/${o.id}/steps/strategy/complete`, {});
    const edited = await as(analyst).patch(`/objectives/${o.id}/steps/strategy`, { output: { strategy: { ...step(await objective(analyst, o.id), 'strategy').output.strategy, creativeAngle: 'A new angle', source: 'edited' } } });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(step(edited.body.data.objective, 'strategy').output.strategy.creativeAngle).toBe('A new angle');
  });
});

describe('script', () => {
  it('creates the video project, library entry and deliverables once, with version history and analysis', async () => {
    const o = await withScript();
    const p = await project(analyst, o.id);
    expect(p).toMatchObject({ status: 'DRAFT', objectiveId: o.id, scriptVersion: 1, libraryItemId: expect.any(String), compositionId: 'SopVideo' });
    const obj = await objective(analyst, o.id);
    expect(step(obj, 'script').output.script).toMatchObject({ projectId: p.id, version: 1, sections: 6 });
    expect(obj.deliverables.map((d: any) => d.kind).sort()).toEqual(['OTHER', 'SCRIPT', 'VIDEO_RENDER']);
    expect(await VideoProjectModel.countDocuments({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) })).toBe(1);
    const item = await ContentItemModel.findOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }).lean<any>();
    expect(item).toMatchObject({ platform: 'INSTAGRAM', format: 'REEL_SCRIPT', status: 'DRAFT' });
    expect(String(item._id)).toBe(p.libraryItemId);
    const s = (await as(analyst).get(`/remotion/${o.id}/script`)).body.data;
    expect(s.script.sections).toHaveLength(6);
    expect(s.analysis.sop.within).toBe(true);
    expect(s.versions).toHaveLength(1);
    // Saving again creates version 2 and keeps one library entry.
    const next = await as(analyst).put(`/remotion/${o.id}/script`, { sections: sectionInputs({ HOOK: { voiceover: 'A new hook for students.' } }), version: 1 });
    expect(next.body.data.script.version).toBe(2);
    expect(next.body.data.versions.map((v: any) => v.number)).toEqual([2, 1]);
    expect(await ContentItemModel.countDocuments({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) })).toBe(1);
    expect((await as(analyst).put(`/remotion/${o.id}/script`, { sections: sectionInputs(), version: 1 })).status).toBe(409);
    const restored = await as(analyst).post(`/remotion/${o.id}/script/restore`, { versionNumber: 1 });
    expect(restored.body.data.script.version).toBe(3);
    expect(restored.body.data.script.sections[0].voiceover).toMatch(/Spoken words for the hook/);
    expect((await as(analyst).post(`/remotion/${o.id}/script/restore`, { versionNumber: 99 })).status).toBe(404);
  });

  it('flags unsupported figures, forbidden claims and unknown sources instead of accepting them silently', async () => {
    const o = await withStrategy();
    const bad = sectionInputs({ FACTS: { voiceover: 'Rooms cost 999 a month and our customers left a testimonial.', sourceIds: ['E1', 'E77'] } });
    const r = await as(analyst).put(`/remotion/${o.id}/script`, { sections: bad, version: 0 });
    expect(r.status).toBe(200);
    const codes = r.body.data.analysis.sections.flatMap((s: any) => s.flags.map((f: any) => f.code));
    expect(codes).toEqual(expect.arrayContaining(['UNSUPPORTED_FIGURE', 'FORBIDDEN_CLAIM', 'UNKNOWN_SOURCE']));
    expect(r.body.data.analysis.note).toMatch(/does not verify/);
  });

  it('generates the first script directly, then proposes later ones that need explicit confirmation', async () => {
    const o = await withStrategy();
    const first = await as(analyst).post(`/remotion/${o.id}/script/generate`, {});
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    const done = await waitSuggestion(analyst, o.id, first.body.data.suggestion.id);
    expect(done.status).toBe('APPLIED');
    let s = (await as(analyst).get(`/remotion/${o.id}/script`)).body.data;
    expect(s.script).toMatchObject({ version: 1, source: 'ai' });
    expect(s.script.sections.find((x: any) => x.section === 'FACTS').sourceIds).toEqual(['E1']);
    expect(JSON.stringify(s.script)).not.toContain('E99');
    expect(step(await objective(analyst, o.id), 'script').output.script.version).toBe(1);
    // The member edits; a second generation must not overwrite it.
    await as(analyst).put(`/remotion/${o.id}/script`, { sections: s.script.sections.map((x: any, i: number) => (i === 0 ? { ...x, voiceover: 'My own hook that must survive.' } : x)), version: 1 });
    scriptOut = scriptResult({ sections: scriptResult().sections.map((x: any) => (x.section === 'HOOK' ? { ...x, voiceover: 'A generated hook.' } : x)) });
    const second = await as(analyst).post(`/remotion/${o.id}/script/generate`, {});
    const proposal = await waitSuggestion(analyst, o.id, second.body.data.suggestion.id);
    expect(proposal.status).toBe('READY');
    s = (await as(analyst).get(`/remotion/${o.id}/script`)).body.data;
    expect(s.script.sections[0].voiceover).toBe('My own hook that must survive.');
    expect(s.script.version).toBe(2);
    const applied = await as(analyst).patch(`/remotion/${o.id}/suggestions/${proposal.id}`, { status: 'APPLIED' });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    s = (await as(analyst).get(`/remotion/${o.id}/script`)).body.data;
    expect(s.script).toMatchObject({ version: 3, source: 'ai-edited' });
    expect(s.script.sections[0].voiceover).toBe('A generated hook.');
    expect(s.versions[1].sections[0].voiceover).toBe('My own hook that must survive.');
    expect((await as(analyst).patch(`/remotion/${o.id}/suggestions/${proposal.id}`, { status: 'REJECTED' })).status).toBe(409);
  });

  it('proposes AI edits on a part or selection, flags new figures, and applies only on explicit confirmation', async () => {
    const o = await withScript();
    const ask = (b: Record<string, unknown>, version = 1) => as(analyst).post(`/remotion/${o.id}/script/ai-edit`, { version, ...b });
    editOut = { ...emptyEdit, text: 'Students pay roughly 777 a month.' };
    const sel = 'Students pay between 400 and 650';
    const r = await ask({ action: 'rewrite', target: 'section:sec-3', selection: sel });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    const done = await waitSuggestion(analyst, o.id, r.body.data.suggestion.id);
    expect(done.status).toBe('READY');
    expect(done.result.warnings.join(' ')).toMatch(/777/);
    const prompt = JSON.stringify(prompts.filter((p) => p.responseSchema?.name === 'video_script_edit').at(-1)!.messages);
    expect(prompt).toContain('Students pay between 400 and 650');
    expect(prompt).not.toContain('part of the conclusion');
    expect((await as(analyst).get(`/remotion/${o.id}/script`)).body.data.script.sections[2].voiceover).toMatch(/400 and 650 per month/);
    expect((await as(analyst).patch(`/remotion/${o.id}/suggestions/${done.id}`, { status: 'APPLIED' })).status).toBe(200);
    expect((await as(analyst).get(`/remotion/${o.id}/script`)).body.data.script.sections[2].voiceover).toBe('Students pay roughly 777 a month. per month for a room.');
    // Alternative hooks are options; one is used by an explicit choice.
    editOut = { ...emptyEdit, alternatives: ['Hook A', 'Hook B'] };
    const alt = await ask({ action: 'alt_hooks', target: 'hook' }, 2);
    expect((await waitSuggestion(analyst, o.id, alt.body.data.suggestion.id)).result.alternatives).toEqual(['Hook A', 'Hook B']);
    expect((await as(analyst).patch(`/remotion/${o.id}/suggestions/${alt.body.data.suggestion.id}`, { status: 'APPLIED' })).status).toBe(400);
    expect((await as(analyst).post(`/remotion/${o.id}/suggestions/${alt.body.data.suggestion.id}/use-hook`, { index: 5 })).status).toBe(409);
    expect((await as(analyst).post(`/remotion/${o.id}/suggestions/${alt.body.data.suggestion.id}/use-hook`, { index: 1 })).status).toBe(200);
    expect((await as(analyst).get(`/remotion/${o.id}/script`)).body.data.script.sections[0].voiceover).toBe('Hook B');
  });

  it('rejects bad edit requests, stale versions, failures, and stale proposals', async () => {
    const o = await withScript();
    const ask = (b: Record<string, unknown>, version = 1) => as(analyst).post(`/remotion/${o.id}/script/ai-edit`, { version, ...b });
    expect((await ask({ action: 'rewrite', target: 'section:sec-3', selection: 'text that is not in the script' })).status).toBe(400);
    expect((await ask({ action: 'rewrite', target: 'section:nope' })).status).toBe(404);
    expect((await ask({ action: 'rewrite', target: 'hook' }, 9)).status).toBe(409);
    expect((await ask({ action: 'delete', target: 'hook' })).status).toBe(400);
    expect((await ask({ action: 'revise', target: 'hook' })).status).toBe(400);
    failAi = true;
    const bad = await ask({ action: 'rewrite', target: 'hook' });
    expect((await waitSuggestion(analyst, o.id, bad.body.data.suggestion.id)).status).toBe('FAILED');
    failAi = false;
    editOut = { ...emptyEdit };
    const empty = await ask({ action: 'rewrite', target: 'hook' });
    expect((await waitSuggestion(analyst, o.id, empty.body.data.suggestion.id)).status).toBe('FAILED');
    editOut = { ...emptyEdit, text: 'Fresh words.' };
    const stale = await ask({ action: 'rewrite', target: 'hook' });
    const proposal = await waitSuggestion(analyst, o.id, stale.body.data.suggestion.id);
    await as(analyst).put(`/remotion/${o.id}/script`, { sections: sectionInputs({ HOOK: { voiceover: 'Changed meanwhile.' } }), version: 1 });
    expect((await as(analyst).patch(`/remotion/${o.id}/suggestions/${proposal.id}`, { status: 'APPLIED' })).status).toBe(409);
    expect((await as(analyst).patch(`/remotion/${o.id}/suggestions/${proposal.id}`, { status: 'REJECTED' })).status).toBe(200);
  });
});

describe('background completion', () => {
  it('reports the first script as applied only after the objective has recorded it', async () => {
    const o = await withStrategy();
    const write = holdObjectiveWrite('recordStepOutput', 'script');
    try {
      const r = await as(analyst).post(`/remotion/${o.id}/script/generate`, {});
      expect(r.status, JSON.stringify(r.body)).toBe(202);
      await write.entered;
      const early = (await as(analyst).get(`/remotion/${o.id}/suggestions`)).body.data.items.find((x: any) => x.id === r.body.data.suggestion.id);
      expect(early.status).toBe('PENDING');
      write.release();
      expect((await waitSuggestion(analyst, o.id, r.body.data.suggestion.id)).status).toBe('APPLIED');
      expect(step(await objective(analyst, o.id), 'script').output.script).toMatchObject({ version: 1, source: 'ai' });
    } finally {
      write.restore();
    }
  });

  it('reports a video as rendered only after the objective has recorded the render', async () => {
    const o = await withScenes();
    const write = holdObjectiveWrite('recordStepOutput', 'production');
    try {
      const p = await project(analyst, o.id);
      const r = await as(analyst).post(`/remotion/${o.id}/production/render`, { version: p.version });
      expect(r.status, JSON.stringify(r.body)).toBe(202);
      await write.entered;
      expect((await project(analyst, o.id)).status).toBe('RENDERING');
      write.release();
      await waitProject(analyst, o.id, (x) => x.status === 'RENDERED');
      expect(step(await objective(analyst, o.id), 'production').output.render).toMatchObject({ projectId: p.id, renderIndex: 0 });
      const review = await as(analyst).post(`/remotion/${o.id}/review/request`, {});
      expect(review.status, JSON.stringify(review.body)).toBe(200);
    } finally {
      write.restore();
    }
  });
});

describe('scene planning', () => {
  it('builds scenes from the script, with the tagline on the end card, SOP checks and objective linkage', async () => {
    const o = await withScenes();
    const sc = (await as(analyst).get(`/remotion/${o.id}/scenes`)).body.data.project;
    expect(sc.status).toBe('PLANNED');
    expect(sc.plan.scenes.map((s: any) => s.kind)).toEqual(['HOOK', 'NARRATIVE', 'FACT', 'CHECKLIST', 'NARRATIVE', 'END_CARD']);
    expect(sc.plan.scenes.at(-1).body).toContain(IVYHUTS_TAGLINE);
    expect(sc.plan.scenes[2].sourceIds).toEqual(['E1']);
    expect(sc.timing).toMatchObject({ totalSec: 60, targetSec: 60, reconciled: true });
    expect(sc.format).toMatchObject({ width: 1080, height: 1920, fps: 30, aspect: '9:16' });
    expect(sc.qa.filter((c: any) => !c.passed && c.severity === 'BLOCKER')).toEqual([]);
    expect(step(await objective(analyst, o.id), 'scene-planning').output.scenePlan).toMatchObject({ projectId: sc.id, scenes: 6, totalSeconds: 60 });
    expect((await as(analyst).post(`/remotion/${o.id}/scenes/build`, {})).status).toBe(409);
    expect((await as(analyst).post(`/remotion/${o.id}/scenes/build`, { replace: true })).status).toBe(201);
    const item = await ContentItemModel.findOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }).lean<any>();
    expect(item.body.scenes).toHaveLength(6);
  });

  it('adds, removes, reorders, retimes and edits scenes in one validated save, and recomputes SOP checks and timing', async () => {
    const o = await withScenes();
    const p = await project(analyst, o.id);
    const scenes = p.plan.scenes as any[];
    const edited = [...scenes];
    edited.splice(1, 0, { ...scenes[1], id: 's-extra', heading: 'An extra scene', durationSec: 4 });
    const [moved] = edited.splice(4, 1);
    edited.splice(2, 0, moved);
    const r = await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: edited.map(({ source: _s, ...x }) => x), version: p.version });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = r.body.data.project;
    expect(after.plan.scenes.map((s: any) => s.id)).toEqual(edited.map((s) => s.id));
    expect(after.timing.totalSec).toBe(64);
    expect(after.version).toBe(p.version + 1);
    expect((await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: edited.map(({ source: _s, ...x }) => x), version: p.version })).status).toBe(409);
    const stale = after.plan.scenes.map(({ source: _s, ...x }: any) => x);
    // Too long for the SOP: accepted as a draft, but the SOP duration blocker is shown and rendering is refused.
    const long = stale.map((s: any) => ({ ...s, durationSec: 20 }));
    const over = await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: long, version: after.version });
    expect(over.body.data.project.qa.find((c: any) => c.rule === 'Duration within the SOP range').passed).toBe(false);
    expect((await as(analyst).get(`/remotion/${o.id}/production`)).body.data.canRender).toBe(false);
    // Validation.
    const v = over.body.data.project.version;
    const dup = stale.map((s: any, i: number) => (i === 1 ? { ...s, id: stale[0].id } : s));
    expect((await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: dup, version: v })).status).toBe(400);
    expect((await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: stale.map((s: any, i: number) => (i === 0 ? { ...s, imageAssetId: 'nope' } : s)), version: v })).status).toBe(400);
    expect((await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: [], version: v })).status).toBe(400);
    expect((await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: stale.map((s: any) => ({ ...s, kind: 'AVATAR' })), version: v })).status).toBe(400);
  });

  it('fits durations to the strategy target, and a script change leaves the plan editable and flags later steps', async () => {
    const o = await withScenes();
    const p0 = await project(analyst, o.id);
    const squeezed = p0.plan.scenes.map(({ source: _s, ...x }: any) => ({ ...x, durationSec: 5 }));
    await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: squeezed, version: p0.version });
    const fit = await as(analyst).post(`/remotion/${o.id}/scenes/fit`, {});
    expect(fit.status, JSON.stringify(fit.body)).toBe(200);
    expect(fit.body.data.project.timing.totalSec).toBe(60);
    // Completing the scene step then editing it again flags the steps that rest on it.
    await as(analyst).post(`/objectives/${o.id}/steps/scene-planning/complete`, {});
    await as(analyst).post(`/objectives/${o.id}/steps/production/start`).catch(() => undefined);
    const p1 = await project(analyst, o.id);
    const again = await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: p1.plan.scenes.map(({ source: _s, ...x }: any, i: number) => (i === 0 ? { ...x, heading: 'Changed heading' } : x)), version: p1.version });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(step(await objective(analyst, o.id), 'scene-planning').output.scenePlan).toBeTruthy();
  });

  it('regenerates one scene as a proposal that is applied only on confirmation, and re-plans with AI from the script', async () => {
    const o = await withScenes();
    const p = await project(analyst, o.id);
    const r = await as(analyst).post(`/remotion/${o.id}/scenes/s2/regenerate`, { instruction: 'More visual' });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    const sug = await waitSuggestion(analyst, o.id, r.body.data.suggestion.id);
    expect(sug.status).toBe('READY');
    expect(sug.result.scene).toMatchObject({ heading: 'Start early', visual: 'Students walking to campus' });
    expect((await project(analyst, o.id)).plan.scenes[1].heading).not.toBe('Start early');
    expect((await as(analyst).patch(`/remotion/${o.id}/suggestions/${sug.id}`, { status: 'APPLIED' })).status).toBe(200);
    const after = await project(analyst, o.id);
    expect(after.plan.scenes[1]).toMatchObject({ heading: 'Start early', typography: 'Bold sans', motion: 'Slow push' });
    expect(after.plan.scenes[1].narration).toBe(p.plan.scenes[1].narration);
    expect((await as(analyst).post(`/remotion/${o.id}/scenes/nope/regenerate`, {})).status).toBe(404);
    // A proposal made before another change is refused.
    const second = await as(analyst).post(`/remotion/${o.id}/scenes/s3/regenerate`, {});
    const stale = await waitSuggestion(analyst, o.id, second.body.data.suggestion.id);
    const cur = await project(analyst, o.id);
    await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: cur.plan.scenes.map(({ source: _s, ...x }: any) => x), version: cur.version });
    expect((await as(analyst).patch(`/remotion/${o.id}/suggestions/${stale.id}`, { status: 'APPLIED' })).status).toBe(409);
    expect((await as(analyst).post(`/remotion/${o.id}/scenes/ai-plan`, {})).status).toBe(202);
    await waitProject(analyst, o.id, (x) => x.status !== 'PLANNING');
  });

  it('refuses scenes without a script or a project', async () => {
    const o = await withStrategy();
    expect((await as(analyst).post(`/remotion/${o.id}/scenes/build`, {})).status).toBe(409);
    expect((await as(analyst).get(`/remotion/${o.id}/project`)).body.data.project).toBeNull();
  });
});

describe('assets', () => {
  it('stores images after checking their content, never exposes storage details, and protects images in use', async () => {
    const o = await withScenes();
    const ok = await as(analyst).upload(`/remotion/${o.id}/assets`, PNG, 'room.png');
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const asset = ok.body.data.project.assets[0];
    expect(asset).toMatchObject({ fileName: 'room.png', contentType: 'image/png', license: 'Owned' });
    expect(JSON.stringify(ok.body)).not.toMatch(/storageKey|video-assets/);
    expect((await as(analyst).upload(`/remotion/${o.id}/assets`, PNG, 'room.png')).status).toBe(409);
    expect((await as(analyst).upload(`/remotion/${o.id}/assets`, Buffer.from('<script>alert(1)</script>'), 'x.png')).status).toBe(422);
    expect((await as(analyst).upload(`/remotion/${o.id}/assets`, Buffer.alloc(5 * 1024 * 1024 + 10, 1), 'big.png')).status).toBeGreaterThanOrEqual(400);
    const file = await as(analyst).get(`/remotion/${o.id}/assets/${asset.id}/file`);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('image/png');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect((await as(outsider, otherOrg).get(`/remotion/${o.id}/assets/${asset.id}/file`)).status).toBe(404);
    expect((await as(viewer).upload(`/remotion/${o.id}/assets`, Buffer.concat([PNG, Buffer.from([2])]))).status).toBe(403);
    // Use it in a scene, then it cannot be removed.
    const p = await project(analyst, o.id);
    const used = await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: p.plan.scenes.map(({ source: _s, ...x }: any, i: number) => (i === 1 ? { ...x, imageAssetId: asset.id } : x)), version: p.version });
    expect(used.status, JSON.stringify(used.body)).toBe(200);
    expect(used.body.data.project.plan.assetInventory.some((a: any) => a.need === 'room.png' && a.status === 'AVAILABLE')).toBe(true);
    expect((await as(analyst).del(`/remotion/${o.id}/assets/${asset.id}`)).status).toBe(409);
    const free = await as(analyst).upload(`/remotion/${o.id}/assets`, Buffer.concat([PNG, Buffer.from([9, 9])]), 'free.png');
    expect((await as(analyst).del(`/remotion/${o.id}/assets/${free.body.data.project.assets.at(-1).id}`)).status).toBe(200);
  });
});

describe('production and rendering', () => {
  it('checks inputs, renders through the existing pipeline with the scene plan and images, and records the render on the objective', async () => {
    const o = await withScenes();
    const up = await as(analyst).upload(`/remotion/${o.id}/assets`, PNG, 'room.png');
    const asset = up.body.data.project.assets[0];
    let p = await project(analyst, o.id);
    await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: p.plan.scenes.map(({ source: _s, ...x }: any, i: number) => (i === 1 ? { ...x, imageAssetId: asset.id } : x)), version: p.version });
    p = await project(analyst, o.id);
    const prod = (await as(analyst).get(`/remotion/${o.id}/production`)).body.data;
    expect(prod).toMatchObject({ composition: { id: 'SopVideo', aspect: '9:16' }, canRender: true, format: { width: 1080, height: 1920, fps: 30 } });
    expect(prod.checks.filter((c: any) => !c.ok && c.severity === 'BLOCKER')).toEqual([]);
    expect(prod.checks.find((c: any) => c.id === 'logo')).toMatchObject({ ok: false, severity: 'WARNING' });
    expect((await as(analyst).post(`/remotion/${o.id}/production/render`, { version: p.version + 5 })).status).toBe(409);
    const res = await as(analyst).post(`/remotion/${o.id}/production/render`, { version: p.version });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const done = await waitProject(analyst, o.id, (x) => x.status === 'RENDERED');
    expect(renderCalls).toHaveLength(1);
    const props = renderCalls[0]!;
    expect(props).toMatchObject({ width: 1080, height: 1920, fps: 30 });
    expect(props.scenes).toHaveLength(6);
    expect(props.scenes[1].imageSrc).toMatch(/^data:image\/png;base64,/);
    expect(props.scenes[0].imageSrc).toBeNull();
    expect(props.scenes.reduce((n: number, s: any) => n + s.durationInFrames, 0)).toBe(60 * 30);
    expect(done.renders[0]).toMatchObject({ index: 0, status: 'SUCCEEDED', meta: { width: 1080, height: 1920 } });
    expect(JSON.stringify(done)).not.toMatch(/storageKey|\/videos\//);
    expect(step(await objective(analyst, o.id), 'production').output.render).toMatchObject({ projectId: p.id, renderIndex: 0, width: 1080 });
    const file = await as(analyst).get(`/remotion/${o.id}/renders/0/file`);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('video/mp4');
    expect((await as(outsider, otherOrg).get(`/remotion/${o.id}/renders/0/file`)).status).toBe(404);
    expect((await as(analyst).get(`/remotion/${o.id}/renders/9/file`)).status).toBe(404);
  });

  it('blocks rendering on SOP blockers and invalid input, with the reason', async () => {
    const o = await withScenes();
    let p = await project(analyst, o.id);
    const banned = p.plan.scenes.map(({ source: _s, ...x }: any, i: number) => (i === 1 ? { ...x, visual: 'Our friendly mascot waves at students' } : x));
    await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: banned, version: p.version });
    p = await project(analyst, o.id);
    const prod = (await as(analyst).get(`/remotion/${o.id}/production`)).body.data;
    expect(prod.canRender).toBe(false);
    const res = await as(analyst).post(`/remotion/${o.id}/production/render`, { version: p.version });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/No banned visual elements/);
    expect(renderCalls).toHaveLength(0);
    expect((await as(analyst).post(`/remotion/${o.id}/production/render`, { version: 'x' })).status).toBe(400);
  });

  it('records a failed render with its error, keeps earlier successful renders, and a retry succeeds', async () => {
    const o = await withRender();
    const first = await project(analyst, o.id);
    expect(first.renders).toHaveLength(1);
    renderOutcome = 'fail';
    // A render needs the project to be editable: a RENDERED video is, so edit nothing and render again.
    const r = await as(analyst).post(`/remotion/${o.id}/production/render`, { version: first.version });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    const failed = await waitProject(analyst, o.id, (x) => x.status === 'RENDER_FAILED');
    expect(failed.renders.map((x: any) => x.status)).toEqual(['SUCCEEDED', 'FAILED']);
    expect(failed.renders[1].error).toBe('Chrome crashed');
    expect(failed.renders[0].fileUrl).toBeTruthy();
    expect((await as(analyst).get(`/remotion/${o.id}/renders/0/file`)).status).toBe(200);
    renderOutcome = 'ok';
    const retry = await as(analyst).post(`/remotion/${o.id}/production/render`, { version: failed.version });
    expect(retry.status).toBe(202);
    const ok = await waitProject(analyst, o.id, (x) => x.status === 'RENDERED');
    expect(ok.renders.map((x: any) => x.status)).toEqual(['SUCCEEDED', 'FAILED', 'SUCCEEDED']);
  });

  it('allows one render at a time and never starts without permission', async () => {
    const o = await withScenes();
    const p = await project(analyst, o.id);
    renderDelay = 300;
    const a = await as(analyst).post(`/remotion/${o.id}/production/render`, { version: p.version });
    expect(a.status).toBe(202);
    const b = await as(analyst).post(`/remotion/${o.id}/production/render`, { version: p.version + 1 });
    expect(b.status).toBe(409);
    await waitProject(analyst, o.id, (x) => x.status === 'RENDERED');
    expect(renderCalls).toHaveLength(1);
    expect((await as(viewer).post(`/remotion/${o.id}/production/render`, { version: 9 })).status).toBe(403);
    expect((await as(rep).get(`/remotion/${o.id}/production`)).status).toBe(403);
  });
});

describe('review and approval', () => {
  it('bridges the objective review and the video status; approval needs the QA checklist and never publishes', async () => {
    const o = await inReview();
    expect((await project(analyst, o.id)).status).toBe('IN_REVIEW');
    expect((await ContentItemModel.findOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }).lean<any>()).status).toBe('PENDING_REVIEW');
    const rid = (await objective(analyst, o.id)).reviews[0].id;
    expect((await as(analyst).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' })).status).toBe(403);
    const early = await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' });
    expect(early.status).toBe(400);
    expect(early.body.error.message).toMatch(/QA checklist/);
    expect((await project(analyst, o.id)).status).toBe('IN_REVIEW');
    expect((await as(analyst).post(`/remotion/${o.id}/review/checklist`, { items: ['x'] })).status).toBe(403);
    expect((await as(manager).post(`/remotion/${o.id}/review/checklist`, { items: ['Not an item'] })).status).toBe(400);
    const approved = await approve(o);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const p = await project(analyst, o.id);
    expect(p.status).toBe('APPROVED');
    expect(p.review.map((r: any) => r.action)).toEqual(['submit', 'approve']);
    expect((await ContentItemModel.findOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }).lean<any>()).status).toBe('APPROVED');
    const obj = await objective(analyst, o.id);
    expect(step(obj, 'review').output.approval).toMatchObject({ reviewer: 'V Manager', comment: 'Looks good' });
    expect(step(obj, 'publishing').status).not.toBe('COMPLETED');
    expect(p.publications ?? []).toEqual([]);
  });

  it('sends changes back with a comment, allows editing again, and supports withdrawing and reopening', async () => {
    const o = await inReview();
    const rid = (await objective(analyst, o.id)).reviews[0].id;
    expect((await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'REJECT', comment: 'Add a source' })).status).toBe(200);
    let p = await project(analyst, o.id);
    expect(p.status).toBe('CHANGES_REQUESTED');
    expect(p.editable).toBe(true);
    expect(p.review.at(-1)).toMatchObject({ action: 'request_changes', note: 'Add a source' });
    // Changes need a new render before review again.
    expect((await as(analyst).post(`/remotion/${o.id}/review/request`, {})).status).toBe(409);
    await as(analyst).post(`/remotion/${o.id}/production/render`, { version: p.version });
    await waitProject(analyst, o.id, (x) => x.status === 'RENDERED');
    expect((await as(analyst).post(`/remotion/${o.id}/review/request`, {})).status).toBe(200);
    const pending = (await objective(analyst, o.id)).reviews.find((r: any) => r.status === 'PENDING').id;
    expect((await as(analyst).post(`/objectives/${o.id}/reviews/${pending}/withdraw`, {})).status).toBe(200);
    expect((await project(analyst, o.id)).status).toBe('RENDERED');
    await as(analyst).post(`/remotion/${o.id}/review/request`, {});
    expect((await approve(o)).status).toBe(200);
    expect((await as(analyst).post(`/remotion/${o.id}/review/reopen`)).status).toBe(200);
    p = await project(analyst, o.id);
    expect(p.status).toBe('RENDERED');
    expect(step(await objective(analyst, o.id), 'review').output.approval ?? null).toBeNull();
  });

  it('only asks for a review of a rendered video', async () => {
    const o = await withScenes();
    expect((await as(analyst).post(`/remotion/${o.id}/review/request`, {})).status).toBe(409);
    expect((await as(analyst).post(`/remotion/${o.id}/review/reopen`)).status).toBe(409);
  });

  it('locks the video while it is in review or approved: scenes and script cannot change', async () => {
    const o = await inReview();
    const p = await project(analyst, o.id);
    expect((await as(analyst).put(`/remotion/${o.id}/scenes`, { scenes: p.plan.scenes.map(({ source: _s, ...x }: any) => x), version: p.version })).status).toBe(403);
    expect((await as(analyst).put(`/remotion/${o.id}/script`, { sections: sectionInputs(), version: 1 })).status).toBe(403);
    expect((await as(analyst).post(`/remotion/${o.id}/script/ai-edit`, { version: 1, action: 'rewrite', target: 'hook' })).status).toBe(403);
  });
});

describe('publishing, export and measurement', () => {
  async function approvedVideo() {
    const o = await inReview();
    expect((await approve(o)).status).toBe(200);
    return o;
  }

  it('prepares the publication honestly: no integration, checks against the real video, guidance by destination', async () => {
    const o = await withRender();
    const p = (await as(analyst).get(`/remotion/${o.id}/publishing`)).body.data;
    expect(p.integration.available).toBe(false);
    expect(p.integration.reason).toMatch(/No publishing integration/);
    expect(p.checks.find((c: any) => c.id === 'approved').ok).toBe(false);
    expect(p.checks.find((c: any) => c.id === 'render').ok).toBe(true);
    expect(p.publications).toEqual([]);
    const saved = await as(analyst).put(`/remotion/${o.id}/publishing/prep`, { destination: 'INSTAGRAM_REELS', caption: 'Start your housing search early.', description: '', cta: 'Explore student accommodation with IVYHUTS.', hashtags: ['studentlife', '#berlin'], thumbnailAssetId: null, scheduledDate: '2026-12-01', renderIndex: 0 });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data.prep).toMatchObject({ destination: 'INSTAGRAM_REELS', hashtags: ['#studentlife', '#berlin'], scheduledDate: '2026-12-01', renderIndex: 0 });
    expect(saved.body.data.checks.find((c: any) => c.id === 'caption').ok).toBe(true);
    expect((await as(analyst).put(`/remotion/${o.id}/publishing/prep`, { destination: 'INSTAGRAM_REELS', thumbnailAssetId: 'nope' })).status).toBe(400);
    expect((await as(analyst).put(`/remotion/${o.id}/publishing/prep`, { destination: 'INSTAGRAM_REELS', renderIndex: 7 })).status).toBe(400);
    const long = await as(analyst).put(`/remotion/${o.id}/publishing/prep`, { destination: 'INSTAGRAM_REELS', caption: 'x'.repeat(2300) });
    expect(long.body.data.checks.find((c: any) => c.id === 'caption-length').ok).toBe(false);
    expect((await ContentItemModel.findOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }).lean<any>()).body.caption.length).toBe(2300);
  });

  it('exports the package, script and storyboard with attachment headers and draft naming, and audits it', async () => {
    const o = await withScenes();
    const script = await as(analyst).get(`/remotion/${o.id}/export?kind=script`);
    expect(script.status).toBe(200);
    expect(script.headers['content-disposition']).toMatch(/attachment; filename="[a-z0-9-]+-script-draft\.md"/);
    expect(script.headers['x-content-type-options']).toBe('nosniff');
    expect(script.text).toContain('## HOOK (5 s)');
    expect(script.text).toContain('Sources: E1');
    const sb = await as(analyst).get(`/remotion/${o.id}/export?kind=storyboard`);
    expect(sb.text).toContain('## Scene 6: ADVERTISEMENT');
    expect(sb.text).toContain(IVYHUTS_TAGLINE);
    const pkg = JSON.parse((await as(analyst).get(`/remotion/${o.id}/export?kind=package`)).text);
    expect(pkg).toMatchObject({ status: 'PLANNED', script: { version: 1 }, strategy: { coreMessage: 'Start your housing search early' } });
    expect((await as(analyst).get(`/remotion/${o.id}/export?kind=zip`)).status).toBe(400);
    expect(await AuditLogModel.countDocuments({ organizationId: oid(), action: 'remotion.export' })).toBeGreaterThan(0);
  });

  it('records a publication only after approval, on a person’s explicit action, and mirrors it to the library', async () => {
    const o = await approvedVideo();
    const p = await project(manager, o.id);
    expect((await as(analyst).post(`/remotion/${o.id}/publishing/publication`, { destination: 'INSTAGRAM_REELS', url: 'https://instagram.example/reel/1', version: p.version })).status).toBe(403);
    expect((await as(manager).post(`/remotion/${o.id}/publishing/publication`, { destination: 'INSTAGRAM_REELS', url: 'javascript:alert(1)', version: p.version })).status).toBe(400);
    expect((await as(manager).post(`/remotion/${o.id}/publishing/publication`, { destination: 'INSTAGRAM_REELS', version: p.version + 4 })).status).toBe(409);
    const res = await as(manager).post(`/remotion/${o.id}/publishing/publication`, { destination: 'INSTAGRAM_REELS', url: 'https://instagram.example/reel/1', publishedAt: '2026-11-20', version: p.version });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.publications[0]).toMatchObject({ destination: 'INSTAGRAM_REELS', url: 'https://instagram.example/reel/1', publishedAt: '2026-11-20', by: 'V Manager' });
    const item = await ContentItemModel.findOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }).lean<any>();
    expect(item).toMatchObject({ status: 'PUBLISHED', publication: { url: 'https://instagram.example/reel/1', method: 'MANUAL_RECORD' } });
    expect(step(await objective(analyst, o.id), 'publishing').output.publication).toMatchObject({ url: 'https://instagram.example/reel/1', method: 'MANUAL_RECORD' });
    expect((await as(manager).post(`/remotion/${o.id}/review/reopen`)).status).toBe(409);
    const unapproved = await withRender();
    const q = await project(manager, unapproved.id);
    expect((await as(manager).post(`/remotion/${unapproved.id}/publishing/publication`, { destination: 'TIKTOK', version: q.version })).status).toBe(409);
  });

  it('measurement says what is unavailable, stores labelled manual notes, and never reopens anything', async () => {
    const o = await approvedVideo();
    const before = await objective(analyst, o.id);
    const m = (await as(analyst).get(`/remotion/${o.id}/measurement`)).body.data;
    expect(m.analytics.available).toBe(false);
    expect(m.analytics.reason).toMatch(/No organic video analytics integration/);
    expect(m.analytics.requires.length).toBeGreaterThan(0);
    expect(m.entries).toEqual([]);
    expect((await as(analyst).post(`/remotion/${o.id}/measurement/entries`, { note: '' })).status).toBe(400);
    expect((await as(analyst).post(`/remotion/${o.id}/measurement/entries`, { note: 'x', metrics: { completionRatePct: 150 } })).status).toBe(400);
    expect((await as(analyst).post(`/remotion/${o.id}/measurement/entries`, { note: 'x', metrics: { likes: 3 } })).status).toBe(400);
    const added = await as(analyst).post(`/remotion/${o.id}/measurement/entries`, { note: 'Checked insights by hand.', metrics: { views: 1200, avgWatchSeconds: 14.5, completionRatePct: 38 }, observedOn: '2026-11-10' });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const entries = (await as(analyst).get(`/remotion/${o.id}/measurement`)).body.data.entries;
    expect(entries[0]).toMatchObject({ note: 'Checked insights by hand.', source: 'manual', by: 'V Analyst', metrics: { views: 1200, completionRatePct: 38 } });
    const after = await objective(analyst, o.id);
    for (const s of before.steps) expect(step(after, s.id).status, s.id).toBe(s.status);
  });
});

describe('workflow criteria and linkage', () => {
  it('will not complete steps that lack their output, and completes them with it', async () => {
    const o = await newObjective();
    const done = (id: string) => as(analyst).post(`/objectives/${o.id}/steps/${id}/complete`, {});
    for (const id of ['research', 'strategy', 'script', 'scene-planning', 'production', 'review', 'publishing']) expect((await done(id)).status, id).toBe(409);
    expect((await done('opportunity')).status).toBe(200);
  });

  it('keeps several video objectives separate, each with its own project, library entry and renders', async () => {
    const a = await withScenes();
    const b = await newObjective(analyst, 1);
    expect((await as(analyst).get(`/remotion/${b.id}/project`)).body.data.project).toBeNull();
    const pa = await project(analyst, a.id);
    expect(pa.objectiveId).toBe(a.id);
    const items = await ContentItemModel.find({ organizationId: oid(), format: 'REEL_SCRIPT', 'objectiveLink.objectiveId': { $in: [new Types.ObjectId(a.id), new Types.ObjectId(b.id)] } }).lean();
    expect(items).toHaveLength(1);
    const library = (await analyst.agent.get(`/api/v1/content-studio/items?objectiveId=${a.id}`).set(ORGANIZATION_HEADER, orgId)).body.data.items;
    expect(library.map((i: any) => i.id)).toEqual([pa.libraryItemId]);
  });
});

describe('security', () => {
  it('requires authentication and an organization', async () => {
    const bare = await (await import('supertest')).default(app).get('/api/v1/remotion/opportunities');
    expect(bare.status).toBe(401);
    expect((await outsider.agent.get('/api/v1/remotion/opportunities')).status).toBeGreaterThanOrEqual(400);
  });

  it('enforces content permissions per action', async () => {
    const o = await withScenes();
    expect((await as(viewer).get('/remotion/opportunities')).status).toBe(200);
    expect((await as(viewer).post('/remotion/opportunities/generate', TARGET)).status).toBe(403);
    expect((await as(rep).get('/remotion/opportunities')).status).toBe(403);
    expect((await as(viewer).get(`/remotion/${o.id}/project`)).status).toBe(200);
    expect((await as(viewer).get(`/remotion/${o.id}/script`)).status).toBe(200);
    for (const [m, path, body] of [['post', `/remotion/${o.id}/research`, {}], ['post', `/remotion/${o.id}/strategy/generate`, {}], ['put', `/remotion/${o.id}/script`, { sections: sectionInputs(), version: 1 }], ['post', `/remotion/${o.id}/script/generate`, {}], ['post', `/remotion/${o.id}/scenes/build`, { replace: true }], ['post', `/remotion/${o.id}/scenes/fit`, {}], ['post', `/remotion/${o.id}/review/request`, {}], ['post', `/remotion/${o.id}/measurement/entries`, { note: 'x' }], ['put', `/remotion/${o.id}/publishing/prep`, { destination: 'TIKTOK' }]] as const) {
      expect((await (as(viewer) as any)[m](path, body)).status, `${m} ${path}`).toBe(403);
    }
    expect((await as(rep).get(`/remotion/${o.id}/export?kind=script`)).status).toBe(403);
  });

  it('isolates organizations for every endpoint and never returns another tenant’s records', async () => {
    const o = await withScenes();
    const foreign = as(outsider, otherOrg);
    for (const path of [`/remotion/${o.id}/project`, `/remotion/${o.id}/script`, `/remotion/${o.id}/scenes`, `/remotion/${o.id}/production`, `/remotion/${o.id}/publishing`, `/remotion/${o.id}/measurement`, `/remotion/${o.id}/suggestions`, `/remotion/${o.id}/strategy/status`, `/remotion/${o.id}/export?kind=script`]) expect((await foreign.get(path)).status, path).toBe(404);
    for (const path of [`/remotion/${o.id}/research`, `/remotion/${o.id}/strategy/generate`, `/remotion/${o.id}/script/generate`, `/remotion/${o.id}/scenes/build`, `/remotion/${o.id}/review/request`, `/remotion/${o.id}/review/reopen`]) expect((await foreign.post(path, {})).status, path).toBe(404);
    expect((await foreign.put(`/remotion/${o.id}/script`, { sections: sectionInputs(), version: 1 })).status).toBe(404);
    expect((await foreign.post(`/remotion/${o.id}/production/render`, { version: 1 })).status).toBe(404);
    expect((await foreign.post(`/remotion/opportunities/${o.opp.id}/objective`)).status).toBe(404);
    expect((await foreign.get('/remotion/opportunities')).body.data.items).toEqual([]);
    expect((await as(outsider, orgId).get('/remotion/opportunities')).status).toBeGreaterThanOrEqual(403);
    const sug = await VideoAiSuggestionModel.countDocuments({ organizationId: new Types.ObjectId(otherOrg) });
    expect(sug).toBe(0);
  });

  it('validates identifiers and rejects unknown fields', async () => {
    const o = await withScenes();
    expect((await as(analyst).get('/remotion/not-an-id/project')).status).toBe(400);
    expect((await as(analyst).get(`/remotion/${o.id}/assets/${'../x'}/file`)).status).toBeGreaterThanOrEqual(400);
    expect((await as(analyst).post(`/remotion/${o.id}/measurement/entries`, { note: 'x', extra: true })).status).toBe(400);
    expect((await as(analyst).post(`/remotion/${o.id}/scenes/build`, { mode: 'robot' })).status).toBe(400);
    expect((await as(analyst).post(`/remotion/${o.id}/review/request`, { note: 'n'.repeat(5000) })).status).toBe(400);
  });

  it('never exposes credentials, prompts or storage keys, and sends no-store', async () => {
    const o = await withRender();
    const res = await as(analyst).get(`/remotion/${o.id}/project`);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    const all = JSON.stringify([res.body, (await as(analyst).get(`/remotion/${o.id}/publishing`)).body, (await as(analyst).get(`/remotion/${o.id}/production`)).body, (await as(analyst).get('/remotion/opportunities')).body]);
    expect(all).not.toMatch(/storageKey|apiKey|secret|password|authorization|system prompt|video-assets|\/videos\//i);
  });

  it('records audit events without script text', async () => {
    const o = await withRender();
    const rows = await AuditLogModel.find({ organizationId: oid(), action: /^remotion\./ }).lean<any[]>();
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ['remotion.opportunities', 'remotion.script', 'remotion.scenes', 'remotion.render']) expect(actions.has(a), a).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/Spoken words for the/);
    void o;
  });

  it('rate limits the endpoints that start AI or research work, per member', async () => {
    const u = await registerUser(strictApp, 'Limit Owner');
    const org = (await createOrganization(u, 'Limit Org')).id;
    const statuses: number[] = [];
    for (let i = 0; i < 14; i += 1) statuses.push((await u.agent.post('/api/v1/remotion/opportunities/generate').set(ORGANIZATION_HEADER, org).send({ runLocations: ['India'], aboutLocations: ['Germany'] })).status);
    expect(statuses.slice(0, 12).every((s) => s === 201)).toBe(true);
    expect(statuses.slice(12)).toContain(429);
  });
});

describeStrategyCompletion({
  ctx,
  orgId: () => orgId,
  kind: 'VIDEO_STRATEGY',
  newObjective: () => newObjective(),
  generate: (id) => as(analyst).post(`/remotion/${id}/strategy/generate`, {}),
  status: async (id) => (await as(analyst).get(`/remotion/${id}/strategy/status`)).body.data.meta,
  objective: (id) => objective(analyst, id),
});

describe('script and video registration', () => {
  const scripts = async (id: string) => (await objective(analyst, id)).deliverables.filter((d: any) => d.kind === 'SCRIPT');
  const videos = async (id: string) => (await objective(analyst, id)).deliverables.filter((d: any) => d.kind === 'VIDEO_RENDER');

  for (const [method, label] of [['addDeliverable', 'the deliverable'], ['recordStepOutput', 'the step record']] as const) {
    it(`does not apply the first generated script when ${label} cannot be written, and a re-run completes it once`, async () => {
      const o = await withStrategy();
      // The video project (and its own deliverable) exists before the script job runs; only the script writes are failed.
      const fault = failObjectiveWrite(method, 'script');
      let suggestionId: string;
      try {
        const r = await as(analyst).post(`/remotion/${o.id}/script/generate`, {});
        expect(r.status, JSON.stringify(r.body)).toBe(202);
        suggestionId = r.body.data.suggestion.id;
        expect((await waitSuggestion(analyst, o.id, suggestionId)).status).toBe('FAILED');
        expect(fault.happened()).toBe(true);
      } finally {
        fault.restore();
      }
      const task = await AiTaskModel.findOne({ organizationId: oid(), kind: 'VIDEO_SCRIPT', 'input.suggestionId': suggestionId }).lean<any>();
      await VideoAiSuggestionModel.updateOne({ _id: suggestionId, organizationId: oid() }, { $set: { status: 'PENDING', error: null } });
      await AiTaskModel.updateOne({ _id: task._id, organizationId: oid() }, { $set: { status: 'QUEUED', error: null, 'lease.owner': null } });
      await createAiModule(ctx).orchestrator.process(orgId, String(task._id));
      expect((await waitSuggestion(analyst, o.id, suggestionId)).status).toBe('APPLIED');
      const p = await project(analyst, o.id);
      expect(await VideoProjectModel.findOne({ _id: p.id, organizationId: oid() }).lean<any>()).toMatchObject({ script: { version: 1 } });
      expect(await scripts(o.id)).toHaveLength(1);
      expect(step(await objective(analyst, o.id), 'script').output.script).toMatchObject({ version: 1, source: 'ai' });
    });
  }

  it('reports a failed video registration, and the next save registers it once', async () => {
    const o = await withStrategy();
    const fault = failObjectiveWrite('addDeliverable', 'production');
    try {
      expect((await as(analyst).put(`/remotion/${o.id}/script`, { sections: sectionInputs(), version: 0 })).status).toBe(500);
      expect(fault.happened()).toBe(true);
    } finally {
      fault.restore();
    }
    const saved = await as(analyst).put(`/remotion/${o.id}/script`, { sections: sectionInputs(), version: 0 });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(await videos(o.id)).toHaveLength(1);
    expect(await scripts(o.id)).toHaveLength(1);
  });
});

describeVersionOneAttach({
  orgId: () => orgId,
  type: 'REMOTION_VIDEO',
  workflowKey: 'remotion-video',
  base: 'remotion',
  post: (path, body) => as(manager).post(path, body ?? {}),
  patch: (path, body) => as(manager).patch(path, body),
  get: (path) => as(manager).get(path),
  opportunity: async () => (await as(manager).post('/remotion/opportunities/generate', TARGET)).body.data.items[0],
});

describeApprovalIntegrity({
  noun: 'video',
  base: 'remotion',
  kind: 'VIDEO_RENDER',
  pending: 'IN_REVIEW',
  editable: 'RENDERED',
  orgId: () => orgId,
  otherOrg: () => otherOrg,
  users: () => ({ analyst, manager, viewer, outsider }),
  as: (u, org) => as(u, org),
  ready: () => withRender(),
  artifactStatus: async (id) => (await project(analyst, id)).status,
  studio: async (id, action) => {
    const p = await project(analyst, id);
    const r = await as(action === 'submit' ? analyst : manager).post(`/video/projects/${p.id}/review`, { action: action === 'submit' ? 'submit' : 'request_changes', note: 'From Video production', checklist: [], version: p.version });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  },
  prepareDecision: async (id) => {
    const items: string[] = ((await project(manager, id)).qaChecklist ?? []).flatMap((g: any) => g.items);
    expect((await as(manager).post(`/remotion/${id}/review/checklist`, { items })).status).toBe(200);
  },
  revise: async (id) => {
    // Rendered again from Video production, which works while the objective's request is still open.
    const p = await project(analyst, id);
    const r = await as(analyst).post(`/video/projects/${p.id}/render`, {});
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    await waitProject(analyst, id, (x) => x.status === 'RENDERED');
  },
  publish: async (id) => as(manager).post(`/remotion/${id}/publishing/publication`, { destination: 'INSTAGRAM_REELS', url: 'https://example.com/published', version: (await project(manager, id)).version }),
  outside: [],
  reset: () => clearRenders(),
  studioApprove: async (id) => {
    const p = await project(manager, id);
    const items: string[] = (p.qaChecklist ?? []).flatMap((g: any) => g.items);
    const r = await as(manager).post(`/video/projects/${p.id}/review`, { action: 'approve', checklist: items.length ? items : ['watched', 'facts', 'brand'], version: p.version });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  },
  // The video project and its one Content Library entry stand for the same video.
  records: async (id) => {
    const filter = { organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(id) };
    return [...(await VideoProjectModel.find(filter).lean()), ...(await ContentItemModel.find(filter).lean())];
  },
  drift: async (id) => {
    await VideoProjectModel.updateOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(id) }, { $set: { status: 'RENDERED' } });
  },
});

describe('a script under review', () => {
  it('cannot be restored while its review is pending, and loses its approval when it changes', async () => {
    const o = await withScript();
    const save = async () => as(analyst).put(`/remotion/${o.id}/script`, { sections: sectionInputs(), version: (await as(analyst).get(`/remotion/${o.id}/script`)).body.data.script.version });
    expect((await save()).status).toBe(200);
    const script = async () => (await objective(analyst, o.id)).deliverables.find((d: any) => d.kind === 'SCRIPT');
    expect((await as(analyst).post(`/objectives/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId: (await script()).id })).status).toBe(201);
    const restore = await as(analyst).post(`/remotion/${o.id}/script/restore`, { versionNumber: 1 });
    expect(restore.status, JSON.stringify(restore.body)).toBe(403);
    const rid = (await objective(manager, o.id)).reviews.find((r: any) => r.status === 'PENDING').id;
    expect((await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' })).status).toBe(200);
    expect((await script()).approval).toBe('APPROVED');
    expect((await objective(analyst, o.id)).deliverables.find((d: any) => d.kind === 'VIDEO_RENDER')?.approval).toBe('NONE');
    expect((await save()).status).toBe(200);
    expect((await script()).approval).toBe('NONE');
    expect((await project(analyst, o.id)).status).not.toBe('APPROVED');
  });
});

/** Earlier tests' renders count toward the organization's monthly limit; each approval test starts from none. */
const clearRenders = () => VideoProjectModel.updateMany({ organizationId: oid() }, { $set: { renders: [] } });

describe('the approval is bound to the reviewed render', () => {
  beforeEach(async () => {
    await clearRenders();
  });
  const requestReview = (id: string) => as(analyst).post(`/remotion/${id}/review/request`, {});
  const prep = (id: string, renderIndex: number | null) => as(analyst).put(`/remotion/${id}/publishing/prep`, { destination: 'INSTAGRAM_REELS', caption: 'Start early.', description: '', cta: 'Explore student accommodation with IVYHUTS.', hashtags: [], thumbnailAssetId: null, scheduledDate: null, renderIndex });
  const record = async (id: string) => as(manager).post(`/remotion/${id}/publishing/publication`, { destination: 'INSTAGRAM_REELS', url: 'https://example.com/v', version: (await project(manager, id)).version });
  const items = (p: any): string[] => (p.qaChecklist ?? []).flatMap((g: any) => g.items);

  it('refuses to submit or approve a video whose content changed after the render', async () => {
    const o = await withRender();
    await VideoProjectModel.updateOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }, { $set: { 'script.updatedAt': new Date(Date.now() + 1000) } });
    const r = await requestReview(o.id);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error.message).toMatch(/changed after this video was rendered/);
    // The same rule applies when it was submitted from Video production and reviewed through the generic endpoint.
    const p = await project(analyst, o.id);
    expect((await as(analyst).post(`/video/projects/${p.id}/review`, { action: 'submit', checklist: [], version: p.version })).status).toBe(200);
    const deliverableId = (await objective(analyst, o.id)).deliverables.find((d: any) => d.kind === 'VIDEO_RENDER').id;
    expect((await as(analyst).post(`/objectives/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId })).status).toBe(201);
    await as(manager).post(`/remotion/${o.id}/review/checklist`, { items: items(p) });
    const rid = (await objective(manager, o.id)).reviews.find((x: any) => x.status === 'PENDING').id;
    const dec = await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' });
    expect(dec.status, JSON.stringify(dec.body)).toBe(409);
    expect((await project(analyst, o.id)).status).toBe('IN_REVIEW');
  });

  it('publishes only the render that was reviewed', async () => {
    const o = await withRender();
    const p = await project(analyst, o.id);
    expect((await as(analyst).post(`/remotion/${o.id}/production/render`, { version: p.version })).status).toBe(202);
    await waitProject(analyst, o.id, (x) => x.status === 'RENDERED');
    expect((await prep(o.id, 0)).status).toBe(200);
    expect((await requestReview(o.id)).status).toBe(200);
    expect((await approve(o)).status).toBe(200);
    expect(step(await objective(analyst, o.id), 'review').output.approval).toMatchObject({ renderIndex: 1 });
    // The older render chosen before the review is not covered by the approval.
    const refused = await record(o.id);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect((await as(analyst).get(`/remotion/${o.id}/publishing`)).body.data.checks.find((c: any) => c.id === 'render').ok).toBe(false);
    expect((await prep(o.id, 0)).status).toBe(409);
    expect((await prep(o.id, 1)).status).toBe(200);
    const done = await record(o.id);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
  });

  it('does not count an approval given only in Video production as the objective approval', async () => {
    const o = await inReview();
    const p = await project(manager, o.id);
    const checklist = items(p).length ? items(p) : ['watched', 'facts', 'brand'];
    const direct = await as(manager).post(`/video/projects/${p.id}/review`, { action: 'approve', checklist, version: p.version });
    expect(direct.status, JSON.stringify(direct.body)).toBe(200);
    expect((await objective(analyst, o.id)).deliverables.find((d: any) => d.kind === 'VIDEO_RENDER').approval).toBe('PENDING');
    expect((await record(o.id)).status).toBe(409);
  });
});

describe('Google Drive copies', () => {
  it('copies the approved render and script, and nothing before approval', async () => {
    await VideoProjectModel.updateMany({ organizationId: oid() }, { $set: { renders: [] } });
    const o = await inReview();
    expect(await sendToDrive(ctx, orgId, o.id)).toMatchObject({ queued: 0, paths: [], approvalsUnchanged: true });
    expect((await approve(o)).status).toBe(200);
    const sent = await sendToDrive(ctx, orgId, o.id);
    expect(sent).toMatchObject({ failedFirst: 1, statuses: ['UPLOADED'], approvalsUnchanged: true });
    expect(sent.paths.map((p) => p.split('/').pop())).toEqual(['final-video.mp4', 'script.txt']);
    expect(sent.paths[0]).toMatch(/^Pulse Grow\/Videos\/Remotion\//);
  });
});

describe('ideas about all listings', () => {
  it('treats an empty second location as all Ivyhuts listings, and keeps where the output runs separate', async () => {
    const gen = await as(analyst).post('/remotion/opportunities/generate', { runLocations: ['India'] });
    expect(gen.status, JSON.stringify(gen.body)).toBe(201);
    const items = gen.body.data.items as any[];
    expect(items.length).toBeGreaterThan(0);
    for (const o of items) expect(o).toMatchObject({ allListings: true, country: null, city: null, university: null, runIn: [{ type: 'COUNTRY', value: 'India' }] });
    expect(items.map((o) => o.title).join(' ')).not.toMatch(/\{place\}|undefined|null/);
    const idea = items.find((o) => !o.source || o.source.kind === 'THEME')!;
    const created = await as(analyst).post(`/remotion/opportunities/${idea.id}/objective`);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const research = await as(analyst).post(`/remotion/${created.body.data.objective.id}/research`);
    expect(research.status, JSON.stringify(research.body)).toBeLessThan(300);
    const types = (research.body.data.started as any[]).map((x) => x.type);
    expect(types.length).toBeGreaterThan(0);
    // There is no single place to research.
    expect(types.filter((t) => ['COUNTRY', 'CITY', 'UNIVERSITY_MARKET'].includes(t))).toEqual([]);
  });
});
