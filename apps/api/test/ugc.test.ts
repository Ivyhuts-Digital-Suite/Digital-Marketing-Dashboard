/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are untyped JSON in these HTTP tests */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { IVYHUTS_TAGLINE, ORGANIZATION_HEADER, ugcCropGeometry } from '@mp/shared';
import { createApp } from '../src/app';
import { createAppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { createMailer } from '../src/lib/mailer';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import type { AiGenerateRequest, AiGenerateResult } from '../src/modules/ai/providers/types';
import type { SearchProvider, SearchResult } from '../src/modules/ai/search/search';
import type { RenderOptions } from '../src/modules/video/renderer';
import { setVideoRenderer } from '../src/modules/video/video.service';
import { setMediaProbe } from '../src/modules/remotion/ugc.service';
import { AuditLogModel, CompetitorAdModel, CompetitorModel, ContentItemModel, ResearchSessionModel, UgcFootageModel, VideoAiSuggestionModel, VideoOpportunityModel, VideoProjectModel } from '../src/models';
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
 * Phase 6: the UGC video objective. External services are mocked (fake search, fake Ivyhuts HTTP, the deterministic AI test
 * provider, a mocked Remotion renderer and a mocked media probe). These tests prove workflow, validation, provenance, security
 * and isolation; real rendering and real media probing are exercised in the browser review.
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
  upload: (p: string, data: Buffer, name = 'take.mp4') => u.agent.post(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).set('Content-Type', 'application/octet-stream').set('x-file-name', encodeURIComponent(name)).send(data),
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
let briefOut: Record<string, any> | null = null;
const strategy = (over: Record<string, unknown> = {}) => ({
  marketingObjective: 'Help students plan housing in Berlin', platform: 'Instagram Reels', durationSec: 24, creativeAngle: 'A student shares their search', coreMessage: 'Start your housing search early', creatorStyle: 'A relaxed international student',
  hook: 'Moving to Berlin and still no room?', storyProgression: ['Hook', 'Problem', 'What helped', 'Call to action'].map((beat) => ({ beat, description: `${beat} beat` })), talkingPoints: ['Start the search early', 'Check what is included'],
  ivyhutsSellingPoints: ['Browse student accommodation in one place'], supportingFacts: [{ fact: 'Rooms cost 400 to 650', evidenceRefs: ['E1'], basis: 'FACT' }, { fact: 'Winter is busy', evidenceRefs: ['E99'], basis: 'FACT' }], visualDirection: 'Creator in a circle on a brand background',
  cta: 'Explore student accommodation with IVYHUTS.', tone: 'Friendly and honest', evidenceRefs: ['E1', 'E99'], missingInformation: [], ...over,
});
const briefResult = (over: Record<string, any> = {}) => ({
  context: { campaignName: 'Berlin housing', objective: 'Help students', audience: 'Prospective students', location: 'Berlin', segment: 'Admitted students', platform: 'Instagram Reels', durationSec: 24 },
  direction: { creatorStyle: 'A relaxed student', deliveryStyle: 'Natural', tone: 'Friendly', framing: 'Chest-up', lighting: 'Daylight', background: 'A tidy room', orientation: 'PORTRAIT', wardrobe: 'Everyday', audio: 'Clear' },
  script: { hook: 'Moving to Berlin and still no room?', talkingPoints: ['Start early', 'Check bills'], requiredFacts: [{ fact: 'Rooms cost 400 to 650', sourceIds: ['E1', 'E99'] }], keyMessage: 'Start early', cta: 'Explore student accommodation with IVYHUTS.', talkingHeadScript: '', delivery: 'Own words' },
  recording: { orientation: 'PORTRAIT', resolution: '1080p', frameRate: '30 fps', audioQuality: 'Quiet room', length: '20 to 40 seconds', takes: 'Two', fileFormat: 'MP4', framingNotes: 'Keep the face centred' },
  restrictions: { unsupportedClaims: ['No invented prices'], brandRestrictions: ['Brand colors'], sopRestrictions: ['A model-written SOP summary that must be replaced'], disclaimers: [] },
  ...over,
});
provider.handler = (req) => {
  prompts.push(req);
  if (failAi) throw new Error('provider down');
  const name = req.responseSchema?.name;
  if (name === 'ugc_strategy') return reply(JSON.stringify(strategyOut ?? strategy()));
  if (name === 'ugc_brief') return reply(JSON.stringify({ brief: briefOut ?? briefResult(), notes: [] }));
  return reply('{}');
};

let renderCalls: Array<{ props: Record<string, any>; options: RenderOptions }> = [];
let renderOutcome: 'ok' | 'fail' = 'ok';
let renderDelay = 0;
let probeCalls = 0;
let probeFail: string | null = null;

/** Synthetic test video: a valid MP4 signature, then the metadata the mocked probe reports. Clearly not real footage. */
const video = (meta: Record<string, unknown> = {}, salt = Math.random().toString(36)) =>
  Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(8), Buffer.from(JSON.stringify({ durationInSeconds: 20, width: 1080, height: 1920, fps: 30, codec: 'avc', hasAudio: true, audioCodec: 'aac', ...meta, salt }))]);

async function until(fn: () => Promise<boolean>) {
  for (let i = 0; i < 300; i += 1) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('did not settle');
}
const waitStrategy = async (u: TestUser, id: string) => {
  let meta: any;
  await until(async () => ((meta = (await as(u).get(`/ugc/${id}/strategy/status`)).body.data.meta), meta?.status !== 'PENDING'));
  return meta;
};
const waitSuggestion = async (u: TestUser, id: string, sid: string) => {
  let s: any;
  await until(async () => ((s = (await as(u).get(`/ugc/${id}/suggestions`)).body.data.items.find((x: any) => x.id === sid)), s.status !== 'PENDING'));
  return s;
};
const waitResearch = (objectiveId: string, n: number) =>
  until(async () => {
    const rows = await ResearchSessionModel.find({ organizationId: oid(), 'links.objectiveId': new Types.ObjectId(objectiveId) }, { status: 1 }).lean<Array<{ status: string }>>();
    return rows.length >= n && rows.every((r) => r.status !== 'RUNNING' && r.status !== 'DRAFT');
  });
const waitProject = async (u: TestUser, id: string, ok: (p: any) => boolean) => {
  let p: any;
  await until(async () => ((p = (await as(u).get(`/ugc/${id}/project`)).body.data.project), ok(p)));
  return p;
};

const TARGET = { runLocations: ['India'], aboutLocations: ['Germany', 'Berlin'], intake: 'September' };
async function newObjective(user = analyst, pick = 0) {
  const gen = await as(user).post('/ugc/opportunities/generate', TARGET);
  expect(gen.status, JSON.stringify(gen.body)).toBe(201);
  const pool = gen.body.data.items.filter((i: any) => i.city === 'Berlin');
  const opp = pool[pick];
  const res = await as(user).post(`/ugc/opportunities/${opp.id}/objective`);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.objective.id as string, opp, objective: res.body.data.objective };
}
const objective = async (u: TestUser, id: string) => (await as(u).get(`/objectives/${id}`)).body.data.objective;
const step = (o: any, id: string) => o.steps.find((s: any) => s.id === id);
const project = async (u: TestUser, id: string) => (await as(u).get(`/ugc/${id}/project`)).body.data.project;
async function withStrategy(user = analyst) {
  const o = await newObjective(user);
  const started = (await as(user).post(`/ugc/${o.id}/research`)).body.data.started.length;
  await waitResearch(o.id, started);
  expect((await as(user).post(`/ugc/${o.id}/strategy/generate`)).status).toBe(202);
  const sm = await waitStrategy(user, o.id);
  expect(sm.status, JSON.stringify(sm)).toBe('DONE');
  return o;
}
async function withBrief(user = analyst) {
  const o = await withStrategy(user);
  const r = await as(user).post(`/ugc/${o.id}/brief/generate`, {});
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  expect((await waitSuggestion(user, o.id, r.body.data.suggestion.id)).status).toBe('APPLIED');
  return o;
}
async function upload(user: TestUser, meta: Record<string, unknown> = {}, name = 'take.mp4') {
  const r = await as(user).upload('/ugc/footage', video(meta), name);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data.footage as { id: string; meta: any };
}
async function withClips(user = analyst, extra: Array<Record<string, unknown>> = []) {
  const o = await withBrief(user);
  const a = await upload(user);
  const b = await upload(user, { width: 1920, height: 1080 }, 'wide.mp4');
  const p = await project(user, o.id);
  const clips = [{ footageId: a.id, startSec: 1, endSec: 9, label: 'Intro' }, { footageId: b.id, startSec: 0, endSec: 6, label: 'Tips' }, ...extra];
  const r = await as(user).put(`/ugc/${o.id}/clips`, { clips, version: p.version });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { ...o, a, b, clips };
}
async function withComposition(user = analyst) {
  const o = await withClips(user);
  const r = await as(user).post(`/ugc/${o.id}/composition/build`, {});
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return o;
}
async function withRender(user = analyst) {
  const o = await withComposition(user);
  const p = await project(user, o.id);
  const r = await as(user).post(`/ugc/${o.id}/production/render`, { version: p.version });
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  return { ...o, project: await waitProject(user, o.id, (x) => x.status === 'RENDERED') };
}
async function inReview(user = analyst) {
  const o = await withRender(user);
  expect((await as(user).post(`/ugc/${o.id}/review/request`, { note: 'Please check' })).status).toBe(200);
  return o;
}
async function approve(o: { id: string }) {
  const p = await project(manager, o.id);
  const items: string[] = (p.qaChecklist ?? []).flatMap((g: any) => g.items);
  expect((await as(manager).post(`/ugc/${o.id}/review/checklist`, { items })).status).toBe(200);
  const rid = (await objective(manager, o.id)).reviews.find((r: any) => r.status === 'PENDING').id;
  return as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE', comment: 'Good' });
}
const scenesOf = (p: any) => p.ugc.composition.scenes as any[];

beforeAll(async () => {
  [owner, manager, analyst, viewer, rep, outsider] = (await Promise.all(['U Owner', 'U Manager', 'U Analyst', 'U Viewer', 'U Rep', 'U Outsider'].map((n) => registerUser(app, n)))) as [TestUser, TestUser, TestUser, TestUser, TestUser, TestUser];
  orgId = (await createOrganization(owner, 'UGC Org')).id;
  otherOrg = (await createOrganization(outsider, 'Other UGC Org')).id;
  await addMember(owner, orgId, manager, 'MARKETING_MANAGER');
  await addMember(owner, orgId, analyst, 'MARKETING_ANALYST');
  await addMember(owner, orgId, viewer, 'VIEWER');
  await addMember(owner, orgId, rep, 'SALES_REPRESENTATIVE');
  const saved = await owner.agent.put('/api/v1/settings/services/ivyhutsInsight').set(ORGANIZATION_HEADER, orgId).send({ values: { baseUrl: IVY }, secrets: {} });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const tested = await owner.agent.post('/api/v1/settings/services/ivyhutsInsight/test').set(ORGANIZATION_HEADER, orgId);
  expect(tested.body.data.result.ok, JSON.stringify(tested.body)).toBe(true);
  expect((await as(owner).post('/video/sops', { template: 'IVYHUTS', brandName: 'IVYHUTS' })).status).toBe(201);
  setVideoRenderer(async (props, options) => {
    renderCalls.push({ props: props as Record<string, any>, options });
    if (renderDelay) await new Promise((r) => setTimeout(r, renderDelay));
    if (renderOutcome === 'fail') return { ok: false, file: null, meta: null, problems: ['Rendering stopped'], error: 'Chrome crashed' };
    const fps = props.fps as number;
    const frames = (props.scenes as Array<{ durationInFrames: number }>).reduce((n, s) => n + s.durationInFrames, 0);
    return { ok: true, file: Buffer.from('fake-mp4-bytes'), meta: { durationInSeconds: frames / fps, width: props.width as number, height: props.height as number, fps, codec: 'avc', sizeBytes: 14 }, problems: [], error: null };
  });
  setMediaProbe(async (data) => {
    probeCalls += 1;
    if (probeFail) return { ok: false, error: probeFail };
    try {
      const text = data.subarray(20).toString('utf8');
      const m = JSON.parse(text) as Record<string, any>;
      return { ok: true, meta: { durationInSeconds: m.durationInSeconds, width: m.width, height: m.height, fps: m.fps, codec: m.codec, hasAudio: m.hasAudio, audioCodec: m.audioCodec } };
    } catch {
      return { ok: false, error: 'No video track' };
    }
  });
});
afterAll(() => {
  setVideoRenderer(null);
  setMediaProbe(null);
});
beforeEach(() => {
  prompts = [];
  failAi = false;
  strategyOut = null;
  briefOut = null;
  renderCalls = [];
  renderOutcome = 'ok';
  renderDelay = 0;
  probeCalls = 0;
  probeFail = null;
  searchResults = [webResult(1), webResult(2)];
  useSearch(true);
});

describe('opportunity discovery', () => {
  it('generates UGC opportunities with creator type, message, hook and CTA, marks unavailable data and invents no metrics', async () => {
    useSearch(false);
    const res = await as(analyst).post('/ugc/opportunities/generate', { runLocations: ['India'], aboutLocations: ['Germany', 'Munich'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const items = res.body.data.items as any[];
    expect(items.length).toBeGreaterThan(6);
    for (const o of items) {
      expect(o).toMatchObject({ status: 'NEW', creatorType: expect.any(String), message: expect.any(String), hook: expect.any(String), cta: expect.any(String), format: expect.any(String), audience: expect.any(String), competitorObservations: { status: 'UNKNOWN' } });
      expect(o.title).toMatch(/Germany|Munich/);
      expect(o.unavailable.join(' ')).toMatch(/No competitors are tracked/);
      expect(JSON.stringify(o)).not.toMatch(/viral|\bviews\b|engagement rate|search volume|\d+% increase/i);
    }
  });

  it('describes stored competitor video ads and existing videos, keeps UGC and organic opportunities apart, and never scores performance', async () => {
    const comp = await CompetitorModel.create({ organizationId: oid(), name: 'Rival Housing Co', normalizedName: 'rival housing co', website: 'https://rival.example', domains: ['rival.example'], status: 'TRACKED', discoveryStatus: 'CONFIRMED', createdBy: new Types.ObjectId() } as never);
    await CompetitorAdModel.create({ organizationId: oid(), competitorId: comp._id, source: 'META_AD_LIBRARY', externalId: 'ugc-ad-1', pageName: 'Rival Housing Co', bodies: ['A student tells how they found a room in Berlin. Student housing search made simple.'], titles: ['My Berlin room search'], descriptions: [], captions: [], languages: ['en'], platforms: ['instagram'], countries: ['DE'], format: 'VIDEO', callToAction: 'Learn more', landingUrl: 'https://rival.example/berlin', libraryUrl: 'https://www.facebook.com/ads/library/?id=2', firstSeenAt: new Date(), lastSeenAt: new Date(), contentHash: 'h2' } as never);
    const res = await as(analyst).post('/ugc/opportunities/generate', TARGET);
    const items = res.body.data.items as any[];
    const seen = items.find((o) => o.competitorObservations.status === 'OBSERVED');
    expect(seen.competitorObservations.ads[0]).toMatchObject({ competitor: 'Rival Housing Co', headline: 'My Berlin room search', destination: 'rival.example' });
    expect(seen.competitorObservations.note).toMatch(/no performance data/i);
    expect(JSON.stringify(items)).not.toMatch(/top[- ]performing|best[- ]performing|\bviews\b/i);
    const organic = await as(analyst).post('/remotion/opportunities/generate', TARGET);
    expect(organic.body.data.items.every((o: any) => !o.creatorType)).toBe(true);
    expect((await as(analyst).get('/ugc/opportunities?limit=50')).body.data.items.every((o: any) => o.creatorType)).toBe(true);
    expect((await as(analyst).get('/remotion/opportunities?limit=50')).body.data.items.every((o: any) => !o.creatorType)).toBe(true);
    expect(await VideoOpportunityModel.countDocuments({ organizationId: oid(), kind: 'UGC' })).toBeGreaterThan(0);
  });

  it('lists, filters, sorts, dismisses and restores; creates a UGC objective or attaches one; refuses the wrong type', async () => {
    const a = (await as(analyst).post('/ugc/opportunities/generate', TARGET)).body.data;
    const titles = (await as(analyst).get('/ugc/opportunities?sort=title&limit=50')).body.data.items.map((o: any) => o.title);
    expect(titles).toEqual([...titles].sort((x, y) => x.localeCompare(y)));
    expect((await as(analyst).get('/ugc/opportunities?city=berlin&limit=50')).body.data.items.every((o: any) => o.city === 'Berlin')).toBe(true);
    const t = a.items[0];
    expect((await as(analyst).patch(`/ugc/opportunities/${t.id}`, { status: 'DISMISSED' })).body.data.opportunity.status).toBe('DISMISSED');
    expect((await as(analyst).get('/ugc/opportunities?limit=50')).body.data.items.some((o: any) => o.id === t.id)).toBe(false);
    expect((await as(analyst).patch(`/ugc/opportunities/${t.id}`, { status: 'NEW' })).body.data.opportunity.status).toBe('NEW');
    const o = await newObjective();
    expect(o.objective).toMatchObject({ type: 'UGC_VIDEO', title: o.opp.title });
    expect(o.objective.workflow).toMatchObject({ key: 'ugc-video', version: 2 });
    expect(o.objective.steps).toHaveLength(10);
    expect(step(o.objective, 'opportunity').output.opportunity).toMatchObject({ id: o.opp.id, creatorType: expect.any(String), message: expect.any(String) });
    const other = (await as(analyst).post('/objectives', { type: 'UGC_VIDEO', title: 'Manual UGC' })).body.data.objective;
    const second = (await as(analyst).get('/ugc/opportunities?limit=3')).body.data.items[1];
    expect((await as(analyst).post(`/ugc/opportunities/${second.id}/attach`, { objectiveId: other.id })).status).toBe(200);
    const wrong = (await as(analyst).post('/objectives', { type: 'REMOTION_VIDEO', title: 'Not UGC' })).body.data.objective;
    expect((await as(analyst).post(`/ugc/opportunities/${second.id}/attach`, { objectiveId: wrong.id })).status).toBeGreaterThanOrEqual(400);
    expect((await as(analyst).post('/ugc/opportunities/generate', { runLocations: [] })).status).toBe(400);
  });
});

describe('research and strategy', () => {
  it('starts the research a UGC video needs, links it to the step, and does not duplicate it', async () => {
    const o = await newObjective();
    const res = await as(analyst).post(`/ugc/${o.id}/research`);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data.started.length).toBeGreaterThanOrEqual(1);
    await waitResearch(o.id, res.body.data.started.length);
    expect(step(await objective(analyst, o.id), 'research').output.researchSessionIds).toHaveLength(res.body.data.started.length);
    expect((await as(analyst).post(`/ugc/${o.id}/research`)).body.data.started).toEqual([]);
    const empty = (await as(analyst).post('/objectives', { type: 'UGC_VIDEO', title: 'No opportunity' })).body.data.objective;
    expect((await as(analyst).post(`/ugc/${empty.id}/research`)).status).toBe(409);
    const blog = (await as(analyst).post('/objectives', { type: 'BLOG', title: 'Other' })).body.data.objective;
    expect((await as(analyst).post(`/ugc/${blog.id}/research`)).status).toBe(404);
    const video = (await as(analyst).post('/objectives', { type: 'REMOTION_VIDEO', title: 'Organic' })).body.data.objective;
    expect((await as(analyst).post(`/ugc/${video.id}/research`)).status).toBe(404);
  });

  it('generates a strategy from research, keeps only valid evidence, labels unsupported facts as inferences, and recovers from failure', async () => {
    const o = await withStrategy();
    const s = step(await objective(analyst, o.id), 'strategy').output.strategy;
    expect(s).toMatchObject({ coreMessage: 'Start your housing search early', creatorStyle: 'A relaxed international student', durationSec: 24, country: 'Germany', city: 'Berlin', source: 'ai' });
    expect(s.talkingPoints).toHaveLength(2);
    expect(JSON.stringify(s.evidence)).not.toContain('E99');
    expect(s.supportingFacts.map((f: any) => f.basis)).toEqual(['FACT', 'INFERENCE']);
    expect((await objective(analyst, o.id)).deliverables.some((d: any) => d.stepId === 'strategy')).toBe(true);
    const prompt = JSON.stringify(prompts.find((p) => p.responseSchema?.name === 'ugc_strategy')!.messages);
    expect(prompt).toMatch(/Berlin/);
    expect(prompt).toContain(IVYHUTS_TAGLINE);
    useSearch(false);
    const bare = await newObjective(analyst, 1);
    failAi = true;
    await as(analyst).post(`/ugc/${bare.id}/strategy/generate`);
    expect((await waitStrategy(analyst, bare.id)).status).toBe('FAILED');
    failAi = false;
    await as(analyst).post(`/ugc/${bare.id}/strategy/generate`);
    expect((await waitStrategy(analyst, bare.id)).status).toBe('DONE');
    expect(step(await objective(analyst, bare.id), 'strategy').output.strategy.missingInformation.join(' ')).toMatch(/not enough sourced research|No supporting fact/);
  });
});

describe('creator brief', () => {
  it('generates the first brief directly, with server-set SOP restrictions and only valid evidence ids, and creates the project and library entry once', async () => {
    const o = await withBrief();
    const p = await project(analyst, o.id);
    expect(p).toMatchObject({ status: 'DRAFT', objectiveId: o.id, compositionId: 'UgcVideo', libraryItemId: expect.any(String) });
    const b = (await as(analyst).get(`/ugc/${o.id}/brief`)).body.data;
    expect(b.brief).toMatchObject({ version: 1, source: 'ai' });
    expect(b.brief.brief.script.requiredFacts[0].sourceIds).toEqual(['E1']);
    expect(b.brief.brief.restrictions.sopRestrictions.join(' ')).toContain(IVYHUTS_TAGLINE);
    expect(b.brief.brief.restrictions.sopRestrictions.join(' ')).not.toMatch(/model-written/);
    expect(step(await objective(analyst, o.id), 'creator-brief').output.brief).toMatchObject({ projectId: p.id, version: 1 });
    expect((await objective(analyst, o.id)).deliverables.map((d: any) => d.kind).sort()).toEqual(['OTHER', 'SCRIPT', 'VIDEO_RENDER']);
    expect(await VideoProjectModel.countDocuments({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) })).toBe(1);
    const item = await ContentItemModel.findOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }).lean<any>();
    expect(item).toMatchObject({ platform: 'INSTAGRAM', format: 'REEL_SCRIPT', status: 'DRAFT' });
    const prompt = JSON.stringify(prompts.find((x) => x.responseSchema?.name === 'ugc_brief')!.messages);
    expect(prompt).toMatch(/circle|circular/i);
  });

  it('edits manually with versions and conflicts, regenerates a section as a proposal, and never overwrites without confirmation', async () => {
    const o = await withBrief();
    const cur = (await as(analyst).get(`/ugc/${o.id}/brief`)).body.data.brief;
    const edited = { ...cur.brief, script: { ...cur.brief.script, hook: 'My own hook that must survive.' } };
    const saved = await as(analyst).put(`/ugc/${o.id}/brief`, { brief: edited, version: 1 });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data.brief).toMatchObject({ version: 2, source: 'ai-edited' });
    expect(saved.body.data.versions.map((v: any) => v.number)).toEqual([2, 1]);
    expect((await as(analyst).put(`/ugc/${o.id}/brief`, { brief: edited, version: 1 })).status).toBe(409);
    expect((await as(analyst).put(`/ugc/${o.id}/brief`, { brief: { ...edited, extra: 1 }, version: 2 })).status).toBe(400);
    // Regenerate one section: a proposal only.
    briefOut = briefResult({ script: { ...briefResult().script, hook: 'A regenerated hook', talkingPoints: ['Rooms cost 999 a month'] } });
    const r = await as(analyst).post(`/ugc/${o.id}/brief/generate`, { section: 'script', instruction: 'Shorter' });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    const sug = await waitSuggestion(analyst, o.id, r.body.data.suggestion.id);
    expect(sug.status).toBe('READY');
    expect(sug.result.warnings.join(' ')).toMatch(/999/);
    const unchanged = (await as(analyst).get(`/ugc/${o.id}/brief`)).body.data.brief;
    expect(unchanged.version).toBe(2);
    expect(unchanged.brief.script.hook).toBe('My own hook that must survive.');
    const applied = await as(analyst).patch(`/ugc/${o.id}/suggestions/${sug.id}`, { status: 'APPLIED' });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    const after = (await as(analyst).get(`/ugc/${o.id}/brief`)).body.data;
    expect(after.brief.version).toBe(3);
    expect(after.brief.brief.script.hook).toBe('A regenerated hook');
    expect(after.brief.brief.direction).toEqual(unchanged.brief.direction);
    expect(after.versions.find((v: any) => v.number === 2).brief.script.hook).toBe('My own hook that must survive.');
    const restored = await as(analyst).post(`/ugc/${o.id}/brief/restore`, { versionNumber: 1 });
    expect(restored.body.data.brief.version).toBe(4);
    expect((await as(analyst).post(`/ugc/${o.id}/brief/restore`, { versionNumber: 99 })).status).toBe(404);
  });

  it('refuses stale proposals, section regeneration before a brief exists, and AI failures are recorded', async () => {
    const o = await withStrategy();
    expect((await as(analyst).post(`/ugc/${o.id}/brief/generate`, { section: 'recording' })).status).toBe(409);
    const seeded = await as(analyst).post(`/ugc/${o.id}/brief/seed`);
    expect(seeded.status, JSON.stringify(seeded.body)).toBe(201);
    expect(seeded.body.data.brief).toMatchObject({ version: 1, source: 'manual' });
    expect(seeded.body.data.brief.brief.recording.framingNotes).toMatch(/circle/i);
    expect((await as(analyst).post(`/ugc/${o.id}/brief/seed`)).status).toBe(409);
    const r = await as(analyst).post(`/ugc/${o.id}/brief/generate`, {});
    const proposal = await waitSuggestion(analyst, o.id, r.body.data.suggestion.id);
    expect(proposal.status).toBe('READY');
    const cur = (await as(analyst).get(`/ugc/${o.id}/brief`)).body.data.brief;
    await as(analyst).put(`/ugc/${o.id}/brief`, { brief: cur.brief, version: 1 });
    expect((await as(analyst).patch(`/ugc/${o.id}/suggestions/${proposal.id}`, { status: 'APPLIED' })).status).toBe(409);
    failAi = true;
    const bad = await as(analyst).post(`/ugc/${o.id}/brief/generate`, {});
    expect((await waitSuggestion(analyst, o.id, bad.body.data.suggestion.id)).status).toBe('FAILED');
  });

  it('exports the brief as shareable Markdown (draft naming) and requires a strategy', async () => {
    const o = await withBrief();
    const md = await as(analyst).get(`/ugc/${o.id}/export?kind=script`);
    expect(md.status).toBe(200);
    expect(md.headers['content-disposition']).toMatch(/attachment; filename="[a-z0-9-]+-creator-brief-draft\.md"/);
    expect(md.text).toContain('## Recording instructions');
    expect(md.text).toContain('## Restrictions');
    expect(md.text).toContain('Moving to Berlin and still no room?');
    const fresh = await newObjective(analyst, 1);
    expect((await as(analyst).post(`/ugc/${fresh.id}/brief/generate`, {})).status).toBe(409);
    expect((await as(analyst).get(`/ugc/${fresh.id}/brief`)).body.data.brief).toBeNull();
  });
});

describe('background completion', () => {
  it('reports the first brief as applied only after every write to the objective has landed', async () => {
    const o = await withStrategy();
    const output = holdObjectiveWrite('recordStepOutput', 'creator-brief');
    const deliverable = holdObjectiveWrite('addDeliverable', 'creator-brief');
    try {
      const r = await as(analyst).post(`/ugc/${o.id}/brief/generate`, {});
      expect(r.status, JSON.stringify(r.body)).toBe(202);
      const seen = async () => (await as(analyst).get(`/ugc/${o.id}/suggestions`)).body.data.items.find((x: any) => x.id === r.body.data.suggestion.id).status;
      for (const write of [deliverable, output]) {
        await write.entered;
        expect(await seen()).toBe('PENDING');
        write.release();
      }
      expect((await waitSuggestion(analyst, o.id, r.body.data.suggestion.id)).status).toBe('APPLIED');
      const now = await objective(analyst, o.id);
      expect(step(now, 'creator-brief').output.brief).toMatchObject({ version: 1, source: 'ai' });
      expect(now.deliverables.some((d: any) => d.stepId === 'creator-brief')).toBe(true);
      // Acting straight away must not collide with the job.
      for (const id of ['opportunity', 'research', 'strategy', 'creator-brief']) {
        const done = await as(analyst).post(`/objectives/${o.id}/steps/${id}/complete`, {});
        expect(done.status, `${id}: ${JSON.stringify(done.body)}`).toBe(200);
      }
    } finally {
      output.restore();
      deliverable.restore();
    }
  });
});

describe('footage upload', () => {
  it('stores validated footage with its metadata, hides storage details and returns duplicates instead of storing twice', async () => {
    const res = await as(analyst).upload('/ugc/footage', video({ durationInSeconds: 14.5, width: 1920, height: 1080, fps: 29.97, codec: 'hevc', hasAudio: false }), 'wide take.mov');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const f = res.body.data.footage;
    expect(f).toMatchObject({ fileName: 'wide take.mov', contentType: 'video/mp4', orientation: 'LANDSCAPE', usedBy: 0, meta: { durationInSeconds: 14.5, width: 1920, height: 1080, fps: 29.97, codec: 'hevc', hasAudio: false } });
    expect(JSON.stringify(res.body)).not.toMatch(/storageKey|ugc-footage|sha256/);
    const dup = await as(analyst).upload('/ugc/footage', video({ durationInSeconds: 14.5, width: 1920, height: 1080, fps: 29.97, codec: 'hevc', hasAudio: false }, 'x'), 'again.mp4');
    expect(dup.status).toBe(201);
    const bytes = video({ salt: 'fixed-salt' });
    const first = await as(analyst).upload('/ugc/footage', bytes);
    const before = probeCalls;
    const second = await as(analyst).upload('/ugc/footage', bytes, 'copy.mp4');
    expect(second.body.data).toMatchObject({ duplicate: true });
    expect(second.body.data.footage.id).toBe(first.body.data.footage.id);
    expect(probeCalls).toBe(before);
    const list = (await as(analyst).get('/ugc/footage')).body.data;
    expect(list.items.length).toBeGreaterThanOrEqual(3);
    expect(list.limits).toMatchObject({ maxBytes: 100 * 1024 * 1024 });
    expect(JSON.stringify(list)).not.toMatch(/storageKey/);
  });

  it('refuses unsafe, unreadable, empty, oversized and too-long files with a reason, and stores nothing for them', async () => {
    const before = await UgcFootageModel.countDocuments({ organizationId: oid() });
    const html = await as(analyst).upload('/ugc/footage', Buffer.from('<html><script>alert(1)</script></html>'), 'movie.mp4');
    expect(html.status).toBe(422);
    expect(html.body.error.message).toMatch(/Only MP4, MOV and WebM/);
    expect((await as(analyst).upload('/ugc/footage', Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(40)]), 'clip.mp4')).status).toBe(422);
    expect((await as(analyst).post('/ugc/footage').set('Content-Type', 'application/octet-stream')).status).toBe(400);
    probeFail = 'No video track';
    const unreadable = await as(analyst).upload('/ugc/footage', video({}, 'unreadable'));
    expect(unreadable.status).toBe(422);
    expect(unreadable.body.error.message).toMatch(/could not be read as a video/);
    probeFail = null;
    const long = await as(analyst).upload('/ugc/footage', video({ durationInSeconds: 3600 }, 'long'));
    expect(long.status).toBe(422);
    expect(long.body.error.message).toMatch(/at most 10 minutes/);
    const big = await as(analyst).upload('/ugc/footage', Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(100 * 1024 * 1024 + 4096, 1)]));
    expect([413, 422]).toContain(big.status);
    expect(await UgcFootageModel.countDocuments({ organizationId: oid() })).toBe(before);
    expect((await as(analyst).upload('/ugc/footage', video({ width: 0 }, 'nosize'))).status).toBe(422);
  });

  it('streams footage only to members of the owning organization, with range support, and never by storage path', async () => {
    const f = await upload(analyst);
    const res = await as(analyst).get(`/ugc/footage/${f.id}/file`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('video/mp4');
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    const part = await as(analyst).get(`/ugc/footage/${f.id}/file`).set('Range', 'bytes=0-9');
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toMatch(/^bytes 0-9\/\d+$/);
    expect(part.headers['content-length']).toBe('10');
    expect((await as(analyst).get(`/ugc/footage/${f.id}/file`).set('Range', 'bytes=99999999-')).status).toBe(416);
    expect((await as(viewer).get(`/ugc/footage/${f.id}/file`)).status).toBe(200);
    expect((await as(rep).get(`/ugc/footage/${f.id}/file`)).status).toBe(403);
    expect((await as(outsider, otherOrg).get(`/ugc/footage/${f.id}/file`)).status).toBe(404);
    expect((await as(outsider, orgId).get(`/ugc/footage/${f.id}/file`)).status).toBeGreaterThanOrEqual(403);
    expect((await as(analyst).get('/ugc/footage/../../etc/passwd/file')).status).toBeGreaterThanOrEqual(400);
    expect((await as(analyst).get('/ugc/footage/not-an-id/file')).status).toBe(400);
    expect((await as(outsider, otherOrg).get('/ugc/footage')).body.data.items).toEqual([]);
  });

  it('removes unused footage with its file, protects footage that videos use, and limits who can remove it', async () => {
    const o = await withClips();
    const free = await upload(analyst, {}, 'free.mp4');
    expect((await as(viewer).del(`/ugc/footage/${free.id}`)).status).toBe(403);
    expect((await as(manager).del(`/ugc/footage/${free.id}`)).status).toBe(200);
    expect((await as(analyst).get(`/ugc/footage/${free.id}/file`)).status).toBe(404);
    const used = await as(analyst).del(`/ugc/footage/${o.a.id}`);
    expect(used.status).toBe(409);
    expect(used.body.error.message).toMatch(/used by 1 video/);
    const other = await upload(manager, {}, 'mine.mp4');
    expect((await as(analyst).del(`/ugc/footage/${other.id}`)).status).toBe(403);
    expect((await as(outsider, otherOrg).del(`/ugc/footage/${free.id}`)).status).toBe(404);
  });
});

describe('footage inspection and clip selection', () => {
  it('saves clips whose boundaries are inside the real media, shows the footage metadata, and records the step output', async () => {
    const o = await withClips();
    const step1 = (await as(analyst).get(`/ugc/${o.id}/footage`)).body.data;
    expect(step1.clips).toHaveLength(2);
    expect(step1.clips[0]).toMatchObject({ startSec: 1, endSec: 9, label: 'Intro', footage: { id: o.a.id, meta: { durationInSeconds: 20, width: 1080, height: 1920 } } });
    expect(step1.clips[1].footage.orientation).toBe('LANDSCAPE');
    expect(step(await objective(analyst, o.id), 'footage').output.footage).toMatchObject({ clips: 2, totalSeconds: 14 });
    const p = await project(analyst, o.id);
    const bad = (clips: any[]) => as(analyst).put(`/ugc/${o.id}/clips`, { clips, version: p.version });
    const b1 = await bad([{ footageId: o.a.id, startSec: 5, endSec: 4, label: '' }]);
    expect(b1.status).toBe(400);
    const b2 = await bad([{ footageId: o.a.id, startSec: 0, endSec: 25, label: '' }]);
    expect(b2.status).toBe(400);
    expect(b2.body.error.message).toMatch(/after the end of/);
    expect((await bad([{ footageId: o.a.id, startSec: 0, endSec: 0.2, label: '' }])).status).toBe(400);
    expect((await bad([{ footageId: new Types.ObjectId().toString(), startSec: 0, endSec: 3, label: '' }])).status).toBe(400);
    expect((await bad([])).status).toBe(400);
    expect((await as(analyst).put(`/ugc/${o.id}/clips`, { clips: [{ footageId: o.a.id, startSec: 0, endSec: 3 }], version: 999 })).status).toBe(409);
    // The original footage is untouched by selecting a segment.
    expect(await UgcFootageModel.countDocuments({ organizationId: oid(), _id: new Types.ObjectId(o.a.id) })).toBe(1);
    expect((await as(analyst).get(`/ugc/footage/${o.a.id}/file`)).status).toBe(200);
  });

  it('does not accept footage that belongs to another organization, and lets footage be reused across videos', async () => {
    const o = await withBrief();
    const foreign = (await as(outsider, otherOrg).upload('/ugc/footage', video({}, 'foreign'))).body.data.footage;
    const p = await project(analyst, o.id);
    const r = await as(analyst).put(`/ugc/${o.id}/clips`, { clips: [{ footageId: foreign.id, startSec: 0, endSec: 3, label: '' }], version: p.version });
    expect(r.status).toBe(400);
    const shared = await upload(analyst, {}, 'shared.mp4');
    const o2 = await withBrief();
    const both = [];
    for (const x of [o, o2]) {
      const q = await project(analyst, x.id);
      both.push(await as(analyst).put(`/ugc/${x.id}/clips`, { clips: [{ footageId: shared.id, startSec: 0, endSec: 5, label: 'Shared' }], version: q.version }));
    }
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    const list = (await as(analyst).get('/ugc/footage')).body.data.items;
    expect(list.find((x: any) => x.id === shared.id).usedBy).toBe(2);
    expect((await as(analyst).del(`/ugc/footage/${shared.id}`)).status).toBe(409);
  });

  it('keeps the workflow open: opportunity, research, strategy and brief never need footage', async () => {
    const o = await withBrief();
    const done = (id: string) => as(analyst).post(`/objectives/${o.id}/steps/${id}/complete`, {});
    for (const id of ['opportunity', 'research', 'strategy', 'creator-brief']) {
      const r = await done(id);
      expect(r.status, `${id}: ${JSON.stringify(r.body)}`).toBe(200);
    }
    for (const id of ['footage', 'composition', 'production']) expect([400, 409]).toContain((await done(id)).status);
  });
});

describe('composition', () => {
  it('builds scenes from the clips with the tagline on the end card, and the checks pass', async () => {
    const o = await withComposition();
    const p = await project(analyst, o.id);
    const scenes = scenesOf(p);
    expect(scenes.map((s) => s.kind)).toEqual(['CREATOR', 'CREATOR', 'END_CARD']);
    expect(scenes[0]).toMatchObject({ clipIndex: 0, durationSec: 8, crop: { x: 0, y: 0, zoom: 1, size: 78 } });
    expect(scenes[2]).toMatchObject({ body: IVYHUTS_TAGLINE, cta: 'Explore student accommodation with IVYHUTS.' });
    expect(p.qa.filter((c: any) => !c.passed && c.severity === 'BLOCKER')).toEqual([]);
    expect(step(await objective(analyst, o.id), 'composition').output.composition).toMatchObject({ projectId: p.id, scenes: 3, totalSeconds: 18, version: 1 });
    expect((await as(analyst).post(`/ugc/${o.id}/composition/build`, {})).status).toBe(409);
    expect((await as(analyst).post(`/ugc/${o.id}/composition/build`, { replace: true })).status).toBe(201);
    const fresh = await withBrief();
    expect((await as(analyst).post(`/ugc/${fresh.id}/composition/build`, {})).status).toBe(409);
  });

  it('edits crop, zoom, text, graphics, audio and order in one validated save, with history and restore', async () => {
    const o = await withComposition();
    const p = await project(analyst, o.id);
    const scenes = scenesOf(p).map((s) => ({ ...s }));
    scenes[0] = { ...scenes[0], crop: { x: 25, y: -15, zoom: 1.6, size: 70 }, headline: 'Start early', keyPoints: ['Plan', 'Check'], muted: true, volume: 0.5, background: 'DEEP', graphic: 'SHAPES', entry: 'POP', exit: 'FADE', textAnimation: 'FADE', transition: 'SLIDE', caption: 'One caption' };
    scenes.splice(1, 0, { ...scenes[1], id: 's-extra', durationSec: 3, clipOffsetSec: 1 });
    const r = await as(analyst).put(`/ugc/${o.id}/composition`, { scenes, version: p.version });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = r.body.data.project;
    expect(scenesOf(after).map((s) => s.id)).toEqual(['s1', 's-extra', 's2', 's3']);
    expect(scenesOf(after)[0]).toMatchObject({ crop: { x: 25, y: -15, zoom: 1.6, size: 70 }, muted: true, volume: 0.5, background: 'DEEP', graphic: 'SHAPES', transition: 'SLIDE' });
    expect(after.ugc.composition.version).toBe(2);
    expect(after.ugc.composition.versions.map((v: any) => v.number)).toEqual([2, 1]);
    expect((await as(analyst).put(`/ugc/${o.id}/composition`, { scenes, version: p.version })).status).toBe(409);
    const restored = await as(analyst).post(`/ugc/${o.id}/composition/restore`, { versionNumber: 1 });
    expect(restored.body.data.project.ugc.composition.version).toBe(3);
    expect(scenesOf(restored.body.data.project)).toHaveLength(3);
    expect((await as(analyst).post(`/ugc/${o.id}/composition/restore`, { versionNumber: 99 })).status).toBe(404);
  });

  it('validates scene references and reports blockers for invalid crops, long scenes, wrong tagline and unsourced figures', async () => {
    const o = await withComposition();
    const p = await project(analyst, o.id);
    const base = scenesOf(p).map((s) => ({ ...s }));
    const save = (scenes: any[], version = p.version) => as(analyst).put(`/ugc/${o.id}/composition`, { scenes, version });
    expect((await save(base.map((s, i) => (i === 0 ? { ...s, clipIndex: 5 } : s)))).status).toBe(400);
    expect((await save(base.map((s, i) => (i === 0 ? { ...s, clipIndex: null } : s)))).status).toBe(400);
    expect((await save(base.map((s, i) => (i === 0 ? { ...s, imageAssetId: 'nope' } : s)))).status).toBe(400);
    expect((await save(base.map((s, i) => (i === 1 ? { ...s, id: base[0].id } : s)))).status).toBe(400);
    expect((await save(base.map((s, i) => (i === 0 ? { ...s, crop: { x: 0, y: 0, zoom: 4, size: 70 } } : s)))).status).toBe(400);
    expect((await save([])).status).toBe(400);
    const long = await save(base.map((s, i) => (i === 0 ? { ...s, durationSec: 30 } : s)));
    expect(long.status).toBe(200);
    expect(long.body.data.project.qa.find((c: any) => c.rule === 'Scenes do not run past their clip').passed).toBe(false);
    const prod = (await as(analyst).get(`/ugc/${o.id}/production`)).body.data;
    expect(prod.canRender).toBe(false);
    const v = long.body.data.project.version;
    const bad = await save(scenesOf(long.body.data.project).map((s: any, i: number) => (i === 2 ? { ...s, body: 'Learn more' } : i === 0 ? { ...s, durationSec: 8, headline: 'Rooms cost 999 a month' } : s)), v);
    const rules = bad.body.data.project.qa.filter((c: any) => !c.passed && c.severity === 'BLOCKER').map((c: any) => c.rule);
    expect(rules).toEqual(expect.arrayContaining(['Exact tagline on the closing end card', 'Figures are sourced or labelled illustrative']));
  });

  it('flags later steps instead of discarding them when a completed composition is edited', async () => {
    const o = await withComposition();
    await as(analyst).post(`/objectives/${o.id}/steps/composition/complete`, {});
    const p = await project(analyst, o.id);
    const r = await as(analyst).put(`/ugc/${o.id}/composition`, { scenes: scenesOf(p).map((s, i) => (i === 0 ? { ...s, headline: 'Changed' } : s)), version: p.version });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(step(await objective(analyst, o.id), 'composition').output.composition).toBeTruthy();
  });
});

describe('production and rendering', () => {
  it('validates inputs, renders with the footage files and per-scene crop geometry for portrait and landscape footage, and records the render', async () => {
    const o = await withComposition();
    const prod = (await as(analyst).get(`/ugc/${o.id}/production`)).body.data;
    expect(prod).toMatchObject({ composition: { id: 'UgcVideo', aspect: '9:16' }, canRender: true, format: { width: 1080, height: 1920, fps: 30 } });
    expect(prod.notApplied.join(' ')).toMatch(/organic explainer/);
    expect(prod.checks.filter((c: any) => !c.ok && c.severity === 'BLOCKER')).toEqual([]);
    expect(prod.checks.find((c: any) => c.label === 'Official logo file')).toMatchObject({ ok: false, severity: 'WARNING' });
    const p = await project(analyst, o.id);
    expect((await as(analyst).post(`/ugc/${o.id}/production/render`, { version: p.version + 5 })).status).toBe(409);
    expect((await as(analyst).post(`/ugc/${o.id}/production/render`, { version: p.version })).status).toBe(202);
    const done = await waitProject(analyst, o.id, (x) => x.status === 'RENDERED');
    expect(renderCalls).toHaveLength(1);
    const { props, options } = renderCalls[0]!;
    expect(options.compositionId).toBe('UgcVideo');
    expect(options.files!.map((f) => f.name).sort()).toEqual([`${o.a.id}.mp4`, `${o.b.id}.mp4`].sort().map((n) => n.replace(/^(.{12}).*\.mp4$/, n)));
    expect(options.files!.every((f) => f.data.length > 20)).toBe(true);
    expect(props).toMatchObject({ width: 1080, height: 1920, fps: 30 });
    expect(props.scenes.reduce((n: number, s: any) => n + s.durationInFrames, 0)).toBe(18 * 30);
    const portrait = props.scenes[0].clip;
    const landscape = props.scenes[1].clip;
    expect(portrait.geometry).toEqual(ugcCropGeometry({ width: 1080, height: 1920 }, { x: 0, y: 0, zoom: 1 }));
    expect(landscape.geometry).toEqual(ugcCropGeometry({ width: 1920, height: 1080 }, { x: 0, y: 0, zoom: 1 }));
    expect(portrait.geometry.w / portrait.geometry.h).toBeCloseTo(1080 / 1920, 6);
    expect(landscape.geometry.w / landscape.geometry.h).toBeCloseTo(1920 / 1080, 6);
    expect(portrait.trimBeforeFrames).toBe(30);
    expect(props.scenes[2].clip).toBeNull();
    expect(done.renders[0]).toMatchObject({ index: 0, status: 'SUCCEEDED', meta: { width: 1080, height: 1920 } });
    expect(JSON.stringify(done)).not.toMatch(/storageKey|ugc-footage|\/videos\//);
    expect(step(await objective(analyst, o.id), 'production').output.render).toMatchObject({ projectId: p.id, renderIndex: 0 });
    expect((await as(analyst).get(`/ugc/${o.id}/renders/0/file`)).status).toBe(200);
    expect((await as(outsider, otherOrg).get(`/ugc/${o.id}/renders/0/file`)).status).toBe(404);
  });

  it('blocks rendering on UGC blockers with the reason, refreshes checks from the footage as it is now, and never starts without a plan', async () => {
    const o = await withComposition();
    let p = await project(analyst, o.id);
    await as(analyst).put(`/ugc/${o.id}/composition`, { scenes: scenesOf(p).map((s, i) => (i === 2 ? { ...s, body: 'Learn more' } : s)), version: p.version });
    p = await project(analyst, o.id);
    const res = await as(analyst).post(`/ugc/${o.id}/production/render`, { version: p.version });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/Exact tagline on the closing end card/);
    expect(renderCalls).toHaveLength(0);
    const fresh = await withBrief();
    expect((await as(analyst).post(`/ugc/${fresh.id}/production/render`, { version: 1 })).status).toBeGreaterThanOrEqual(409);
    expect((await as(analyst).post(`/ugc/${o.id}/production/render`, { version: 'x' })).status).toBe(400);
    expect(renderCalls).toHaveLength(0);
  });

  it('records failures, keeps earlier renders, retries, runs one at a time and honours the monthly limit', async () => {
    const o = await withRender();
    const first = await project(analyst, o.id);
    renderOutcome = 'fail';
    expect((await as(analyst).post(`/ugc/${o.id}/production/render`, { version: first.version })).status).toBe(202);
    const failed = await waitProject(analyst, o.id, (x) => x.status === 'RENDER_FAILED');
    expect(failed.renders.map((x: any) => x.status)).toEqual(['SUCCEEDED', 'FAILED']);
    expect(failed.renders[1].error).toBe('Chrome crashed');
    expect((await as(analyst).get(`/ugc/${o.id}/renders/0/file`)).status).toBe(200);
    renderOutcome = 'ok';
    renderDelay = 250;
    expect((await as(analyst).post(`/ugc/${o.id}/production/render`, { version: failed.version })).status).toBe(202);
    const during = await project(analyst, o.id);
    expect((await as(analyst).post(`/ugc/${o.id}/production/render`, { version: during.version })).status).toBe(409);
    const ok = await waitProject(analyst, o.id, (x) => x.status === 'RENDERED');
    expect(ok.renders.map((x: any) => x.status)).toEqual(['SUCCEEDED', 'FAILED', 'SUCCEEDED']);
    // Monthly limit (existing rule): 20 renders this month in the organization.
    await VideoProjectModel.updateOne({ _id: new Types.ObjectId(ok.id), organizationId: oid() }, { $push: { renders: { $each: Array.from({ length: 20 }, () => ({ status: 'FAILED', startedAt: new Date(), finishedAt: new Date(), storageKey: null, meta: null, problems: [], error: 'x', requestedBy: new Types.ObjectId() })) } } });
    const now = await project(analyst, o.id);
    const limited = await as(analyst).post(`/ugc/${o.id}/production/render`, { version: now.version });
    expect(limited.status).toBe(429);
    expect(renderCalls.length).toBe(3);
    // The limit counts the whole organization for the month: put the organization back so the other tests can render.
    await VideoProjectModel.updateOne({ _id: new Types.ObjectId(ok.id), organizationId: oid() }, { $pull: { renders: { error: 'x' } } });
  });

  it('refuses a render when its footage can no longer be read, and does not allow viewers or other roles to start renders', async () => {
    const o = await withComposition();
    const p = await project(analyst, o.id);
    expect((await as(viewer).post(`/ugc/${o.id}/production/render`, { version: p.version })).status).toBe(403);
    expect((await as(rep).get(`/ugc/${o.id}/production`)).status).toBe(403);
    const footage = await UgcFootageModel.findOne({ organizationId: oid(), _id: new Types.ObjectId(o.a.id) }).lean<any>();
    await (await import('../src/modules/settings/runtime')).storageFor(ctx, oid()).then((s) => s.delete(footage.storageKey));
    const res = await as(analyst).post(`/ugc/${o.id}/production/render`, { version: p.version });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/could not be read from storage/);
  });
});

describe('review and approval', () => {
  it('bridges the objective review and the video; approval needs a render, the QA checklist and no SOP blockers, and never publishes', async () => {
    const o = await inReview();
    expect((await project(analyst, o.id)).status).toBe('IN_REVIEW');
    expect((await ContentItemModel.findOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }).lean<any>()).status).toBe('PENDING_REVIEW');
    const rid = (await objective(analyst, o.id)).reviews[0].id;
    expect((await as(analyst).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' })).status).toBe(403);
    const early = await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' });
    expect(early.status).toBe(400);
    expect(early.body.error.message).toMatch(/QA checklist/);
    // The composition drifts into a blocker after the render (tampered directly): approval must still refuse.
    const stored = await VideoProjectModel.findOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }).lean<any>();
    const scenes = stored.ugc.composition.scenes.map((s: any, i: number) => (i === 2 ? { ...s, body: 'Learn more' } : s));
    await VideoProjectModel.updateOne({ _id: stored._id, organizationId: oid() }, { $set: { 'ugc.composition.scenes': scenes } });
    const items: string[] = ((await project(manager, o.id)).qaChecklist ?? []).flatMap((g: any) => g.items);
    expect((await as(manager).post(`/ugc/${o.id}/review/checklist`, { items })).status).toBe(200);
    const blocked = await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.message).toMatch(/Fix the SOP blockers before approving/);
    await VideoProjectModel.updateOne({ _id: stored._id, organizationId: oid() }, { $set: { 'ugc.composition.scenes': stored.ugc.composition.scenes } });
    const approved = await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE', comment: 'Good' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const p = await project(analyst, o.id);
    expect(p.status).toBe('APPROVED');
    expect((await ContentItemModel.findOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }).lean<any>()).status).toBe('APPROVED');
    const obj = await objective(analyst, o.id);
    expect(step(obj, 'review').output.approval).toMatchObject({ reviewer: 'U Manager' });
    expect(step(obj, 'publishing').status).not.toBe('COMPLETED');
  });

  it('sends changes back, allows editing and re-rendering, supports withdrawing and reopening, and locks while in review', async () => {
    const o = await inReview();
    const p0 = await project(analyst, o.id);
    expect((await as(analyst).put(`/ugc/${o.id}/composition`, { scenes: scenesOf(p0), version: p0.version })).status).toBe(403);
    expect((await as(analyst).put(`/ugc/${o.id}/clips`, { clips: [{ footageId: o.a.id, startSec: 0, endSec: 3 }], version: p0.version })).status).toBe(403);
    const rid = (await objective(analyst, o.id)).reviews[0].id;
    expect((await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'REJECT', comment: 'Add a source' })).status).toBe(200);
    const p = await project(analyst, o.id);
    expect(p).toMatchObject({ status: 'CHANGES_REQUESTED', editable: true });
    expect((await as(analyst).post(`/ugc/${o.id}/review/request`, {})).status).toBe(409);
    await as(analyst).post(`/ugc/${o.id}/production/render`, { version: p.version });
    await waitProject(analyst, o.id, (x) => x.status === 'RENDERED');
    expect((await as(analyst).post(`/ugc/${o.id}/review/request`, {})).status).toBe(200);
    const pending = (await objective(analyst, o.id)).reviews.find((r: any) => r.status === 'PENDING').id;
    expect((await as(analyst).post(`/objectives/${o.id}/reviews/${pending}/withdraw`, {})).status).toBe(200);
    expect((await project(analyst, o.id)).status).toBe('RENDERED');
    await as(analyst).post(`/ugc/${o.id}/review/request`, {});
    expect((await approve(o)).status).toBe(200);
    expect((await as(analyst).post(`/ugc/${o.id}/review/reopen`)).status).toBe(200);
    expect((await project(analyst, o.id)).status).toBe('RENDERED');
    expect(step(await objective(analyst, o.id), 'review').output.approval ?? null).toBeNull();
  });
});

describe('publishing, measurement and library', () => {
  async function approvedVideo() {
    const o = await inReview();
    expect((await approve(o)).status).toBe(200);
    return o;
  }

  it('prepares publication honestly, exports the composition and package, records a publication only after approval, and mirrors it to the library', async () => {
    const o = await approvedVideo();
    const p = (await as(analyst).get(`/ugc/${o.id}/publishing`)).body.data;
    expect(p.integration.available).toBe(false);
    expect(p.integration.reason).toMatch(/No publishing integration/);
    expect(p.checks.find((c: any) => c.id === 'approved').ok).toBe(true);
    const saved = await as(analyst).put(`/ugc/${o.id}/publishing/prep`, { destination: 'INSTAGRAM_REELS', caption: 'Start early.', description: '', cta: 'Explore student accommodation with IVYHUTS.', hashtags: ['berlin', '#studenthousing'], thumbnailAssetId: null, scheduledDate: '2026-12-01', renderIndex: 0 });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data.prep.hashtags).toEqual(['#berlin', '#studenthousing']);
    const sb = await as(analyst).get(`/ugc/${o.id}/export?kind=storyboard`);
    expect(sb.text).toContain('## Scene 1: creator');
    expect(sb.text).toContain('circle 78% wide');
    const pkg = JSON.parse((await as(analyst).get(`/ugc/${o.id}/export?kind=package`)).text);
    expect(pkg).toMatchObject({ status: 'APPROVED', composition: expect.any(Array), brief: { script: { hook: 'Moving to Berlin and still no room?' } } });
    expect(pkg.clips[0]).toMatchObject({ fileName: 'take.mp4' });
    const q = await project(manager, o.id);
    expect((await as(analyst).post(`/ugc/${o.id}/publishing/publication`, { destination: 'INSTAGRAM_REELS', url: 'https://instagram.example/reel/1', version: q.version })).status).toBe(403);
    expect((await as(manager).post(`/ugc/${o.id}/publishing/publication`, { destination: 'INSTAGRAM_REELS', url: 'javascript:alert(1)', version: q.version })).status).toBe(400);
    const res = await as(manager).post(`/ugc/${o.id}/publishing/publication`, { destination: 'INSTAGRAM_REELS', url: 'https://instagram.example/reel/1', publishedAt: '2026-11-20', version: q.version });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.publications[0]).toMatchObject({ url: 'https://instagram.example/reel/1', by: 'U Manager' });
    expect(await ContentItemModel.findOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }).lean<any>()).toMatchObject({ status: 'PUBLISHED', publication: { url: 'https://instagram.example/reel/1', method: 'MANUAL_RECORD' } });
    expect((await as(manager).post(`/ugc/${o.id}/review/reopen`)).status).toBe(409);
    const unapproved = await withRender();
    const u = await project(manager, unapproved.id);
    expect((await as(manager).post(`/ugc/${unapproved.id}/publishing/publication`, { destination: 'TIKTOK', version: u.version })).status).toBe(409);
  });

  it('measurement shows what is unavailable, stores labelled manual figures, keeps history and reopens nothing', async () => {
    const o = await approvedVideo();
    const before = await objective(analyst, o.id);
    const m = (await as(analyst).get(`/ugc/${o.id}/measurement`)).body.data;
    expect(m.analytics.available).toBe(false);
    expect(m.analytics.requires.length).toBeGreaterThan(0);
    expect((await as(analyst).post(`/ugc/${o.id}/measurement/entries`, { note: 'x', metrics: { completionRatePct: 150 } })).status).toBe(400);
    expect((await as(analyst).post(`/ugc/${o.id}/measurement/entries`, { note: '' })).status).toBe(400);
    for (const n of [1, 2]) expect((await as(analyst).post(`/ugc/${o.id}/measurement/entries`, { note: `Entry ${n}`, metrics: { views: 100 * n, watchTimeSeconds: 900 } })).status).toBe(201);
    const entries = (await as(analyst).get(`/ugc/${o.id}/measurement`)).body.data.entries;
    expect(entries.map((e: any) => e.note)).toEqual(['Entry 1', 'Entry 2']);
    expect(entries[0]).toMatchObject({ source: 'manual', by: 'U Analyst', metrics: { views: 100 } });
    const after = await objective(analyst, o.id);
    for (const s of before.steps) expect(step(after, s.id).status, s.id).toBe(s.status);
  });

  it('links one library entry to the objective, the video project and the composition, without duplicates', async () => {
    const o = await withComposition();
    const p = await project(analyst, o.id);
    const items = await ContentItemModel.find({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }).lean<any[]>();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ format: 'REEL_SCRIPT', platform: 'INSTAGRAM' });
    expect(String(items[0]._id)).toBe(p.libraryItemId);
    expect(items[0].body.scenes).toHaveLength(3);
    expect(items[0].body.hook).toContain('Moving to Berlin');
    await as(analyst).put(`/ugc/${o.id}/composition`, { scenes: scenesOf(p).map((s) => ({ ...s, headline: 'New headline' })), version: p.version });
    expect(await ContentItemModel.countDocuments({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) })).toBe(1);
    const library = (await analyst.agent.get(`/api/v1/content-studio/items?objectiveId=${o.id}`).set(ORGANIZATION_HEADER, orgId)).body.data.items;
    expect(library.map((i: any) => i.id)).toEqual([p.libraryItemId]);
    expect(await VideoProjectModel.countDocuments({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) })).toBe(1);
  });
});

describe('security', () => {
  it('requires authentication and an organization', async () => {
    expect((await (await import('supertest')).default(app).get('/api/v1/ugc/opportunities')).status).toBe(401);
    expect((await outsider.agent.get('/api/v1/ugc/footage')).status).toBeGreaterThanOrEqual(400);
  });

  it('enforces content permissions per action', async () => {
    const o = await withComposition();
    expect((await as(viewer).get('/ugc/opportunities')).status).toBe(200);
    expect((await as(viewer).get('/ugc/footage')).status).toBe(200);
    expect((await as(viewer).get(`/ugc/${o.id}/brief`)).status).toBe(200);
    expect((await as(viewer).post('/ugc/opportunities/generate', TARGET)).status).toBe(403);
    expect((await as(viewer).upload('/ugc/footage', video({}, 'viewer'))).status).toBe(403);
    expect((await as(rep).get('/ugc/opportunities')).status).toBe(403);
    expect((await as(rep).get('/ugc/footage')).status).toBe(403);
    const p = await project(analyst, o.id);
    for (const [m, path, body] of [['post', `/ugc/${o.id}/research`, {}], ['post', `/ugc/${o.id}/strategy/generate`, {}], ['put', `/ugc/${o.id}/brief`, { brief: briefResult(), version: 1 }], ['post', `/ugc/${o.id}/brief/generate`, {}], ['post', `/ugc/${o.id}/brief/seed`, {}], ['put', `/ugc/${o.id}/clips`, { clips: [{ footageId: o.a.id, startSec: 0, endSec: 2 }], version: p.version }], ['post', `/ugc/${o.id}/composition/build`, { replace: true }], ['put', `/ugc/${o.id}/composition`, { scenes: scenesOf(p), version: p.version }], ['post', `/ugc/${o.id}/review/request`, {}], ['post', `/ugc/${o.id}/measurement/entries`, { note: 'x' }], ['put', `/ugc/${o.id}/publishing/prep`, { destination: 'TIKTOK' }]] as const) {
      expect((await (as(viewer) as any)[m](path, body)).status, `${m} ${path}`).toBe(403);
    }
    expect((await as(rep).get(`/ugc/${o.id}/export?kind=script`)).status).toBe(403);
  });

  it('isolates organizations for every endpoint and never returns another tenant’s footage, briefs or renders', async () => {
    const o = await withRender();
    const foreign = as(outsider, otherOrg);
    for (const path of [`/ugc/${o.id}/project`, `/ugc/${o.id}/brief`, `/ugc/${o.id}/footage`, `/ugc/${o.id}/production`, `/ugc/${o.id}/publishing`, `/ugc/${o.id}/measurement`, `/ugc/${o.id}/suggestions`, `/ugc/${o.id}/strategy/status`, `/ugc/${o.id}/export?kind=package`, `/ugc/footage/${o.a.id}/file`]) expect((await foreign.get(path)).status, path).toBe(404);
    for (const path of [`/ugc/${o.id}/research`, `/ugc/${o.id}/strategy/generate`, `/ugc/${o.id}/brief/generate`, `/ugc/${o.id}/brief/seed`, `/ugc/${o.id}/composition/build`, `/ugc/${o.id}/review/request`, `/ugc/${o.id}/review/reopen`]) expect((await foreign.post(path, {})).status, path).toBe(404);
    expect((await foreign.put(`/ugc/${o.id}/clips`, { clips: [{ footageId: o.a.id, startSec: 0, endSec: 2 }], version: 1 })).status).toBe(404);
    expect((await foreign.post(`/ugc/${o.id}/production/render`, { version: 1 })).status).toBe(404);
    expect((await foreign.del(`/ugc/footage/${o.a.id}`)).status).toBe(404);
    expect((await foreign.get('/ugc/footage')).body.data.items.map((x: any) => x.id)).not.toEqual(expect.arrayContaining([o.a.id]));
    expect((await foreign.get('/ugc/opportunities')).body.data.items).toEqual([]);
    expect(await UgcFootageModel.countDocuments({ organizationId: new Types.ObjectId(otherOrg) })).toBeGreaterThanOrEqual(0);
  });

  it('validates identifiers and rejects unknown fields, and never exposes storage details, prompts or credentials', async () => {
    const o = await withRender();
    expect((await as(analyst).get('/ugc/not-an-id/project')).status).toBe(400);
    expect((await as(analyst).post(`/ugc/${o.id}/measurement/entries`, { note: 'x', extra: true })).status).toBe(400);
    expect((await as(analyst).post(`/ugc/${o.id}/composition/build`, { mode: 'robot' })).status).toBe(400);
    expect((await as(analyst).post(`/ugc/${o.id}/brief/generate`, { section: 'nonsense' })).status).toBe(400);
    expect((await as(analyst).post(`/ugc/${o.id}/review/request`, { note: 'n'.repeat(5000) })).status).toBe(400);
    const res = await as(analyst).get(`/ugc/${o.id}/project`);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    const all = JSON.stringify([res.body, (await as(analyst).get(`/ugc/${o.id}/footage`)).body, (await as(analyst).get(`/ugc/${o.id}/production`)).body, (await as(analyst).get(`/ugc/${o.id}/publishing`)).body, (await as(analyst).get('/ugc/opportunities')).body]);
    expect(all).not.toMatch(/storageKey|sha256|apiKey|secret|password|authorization|system prompt|ugc-footage|\/videos\//i);
  });

  it('records audit events without brief text or file contents', async () => {
    await withRender();
    const rows = await AuditLogModel.find({ organizationId: oid(), action: /^(ugc|video)\./ }).lean<any[]>();
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ['ugc.opportunities', 'ugc.brief', 'ugc.footage', 'ugc.composition']) expect(actions.has(a), a).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/Moving to Berlin and still no room|ftypisom/);
  });

  it('rate limits footage uploads, AI starters and renders per member', async () => {
    const u = await registerUser(strictApp, 'Limit Owner');
    const org = (await createOrganization(u, 'Limit Org')).id;
    const gen: number[] = [];
    for (let i = 0; i < 14; i += 1) gen.push((await u.agent.post('/api/v1/ugc/opportunities/generate').set(ORGANIZATION_HEADER, org).send({ runLocations: ['India'], aboutLocations: ['Germany'] })).status);
    expect(gen.slice(0, 12).every((s) => s === 201)).toBe(true);
    expect(gen.slice(12)).toContain(429);
    const up: number[] = [];
    for (let i = 0; i < 12; i += 1) up.push((await u.agent.post('/api/v1/ugc/footage').set(ORGANIZATION_HEADER, org).set('Content-Type', 'application/octet-stream').send(Buffer.from(`not a video ${i}`))).status);
    expect(up.slice(0, 10).every((s) => s === 422)).toBe(true);
    expect(up.slice(10)).toContain(429);
    const r: number[] = [];
    for (let i = 0; i < 7; i += 1) r.push((await u.agent.post(`/api/v1/ugc/${new Types.ObjectId().toString()}/production/render`).set(ORGANIZATION_HEADER, org).send({ version: 0 })).status);
    expect(r.slice(0, 5).every((s) => s !== 429)).toBe(true);
    expect(r.slice(5)).toContain(429);
  });
});

describeStrategyCompletion({
  ctx,
  orgId: () => orgId,
  kind: 'UGC_STRATEGY',
  newObjective: () => newObjective(),
  generate: (id) => as(analyst).post(`/ugc/${id}/strategy/generate`, {}),
  status: async (id) => (await as(analyst).get(`/ugc/${id}/strategy/status`)).body.data.meta,
  objective: (id) => objective(analyst, id),
});

describe('creator brief and video registration', () => {
  const briefs = async (id: string) => (await objective(analyst, id)).deliverables.filter((d: any) => d.stepId === 'creator-brief');

  for (const [method, label] of [['addDeliverable', 'the deliverable'], ['recordStepOutput', 'the step record']] as const) {
    it(`does not apply the first brief when ${label} cannot be written, and a re-run completes it once`, async () => {
      const o = await withStrategy();
      const fault = failObjectiveWrite(method, 'creator-brief');
      let suggestionId: string;
      try {
        const r = await as(analyst).post(`/ugc/${o.id}/brief/generate`, {});
        expect(r.status, JSON.stringify(r.body)).toBe(202);
        suggestionId = r.body.data.suggestion.id;
        expect((await waitSuggestion(analyst, o.id, suggestionId)).status).toBe('FAILED');
        expect(fault.happened()).toBe(true);
      } finally {
        fault.restore();
      }
      const task = await AiTaskModel.findOne({ organizationId: oid(), 'input.suggestionId': suggestionId }).lean<any>();
      await VideoAiSuggestionModel.updateOne({ _id: suggestionId, organizationId: oid() }, { $set: { status: 'PENDING', error: null } });
      await AiTaskModel.updateOne({ _id: task._id, organizationId: oid() }, { $set: { status: 'QUEUED', error: null, 'lease.owner': null } });
      await createAiModule(ctx).orchestrator.process(orgId, String(task._id));
      expect((await waitSuggestion(analyst, o.id, suggestionId)).status).toBe('APPLIED');
      const p = await project(analyst, o.id);
      expect(await VideoProjectModel.findOne({ _id: p.id, organizationId: oid() }).lean<any>()).toMatchObject({ ugc: { brief: { version: 1 } } });
      expect(await briefs(o.id)).toHaveLength(1);
      expect(step(await objective(analyst, o.id), 'creator-brief').output.brief).toMatchObject({ version: 1, source: 'ai' });
    });
  }
});

describeVersionOneAttach({
  orgId: () => orgId,
  type: 'UGC_VIDEO',
  workflowKey: 'ugc-video',
  base: 'ugc',
  post: (path, body) => as(manager).post(path, body ?? {}),
  patch: (path, body) => as(manager).patch(path, body),
  get: (path) => as(manager).get(path),
  opportunity: async () => (await as(manager).post('/ugc/opportunities/generate', TARGET)).body.data.items[0],
});

describeApprovalIntegrity({
  noun: 'video',
  base: 'ugc',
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
    expect((await as(manager).post(`/ugc/${id}/review/checklist`, { items })).status).toBe(200);
  },
  revise: async (id) => {
    // Rendered again from Video production, which works while the objective's request is still open.
    const p = await project(analyst, id);
    const r = await as(analyst).post(`/video/projects/${p.id}/render`, {});
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    await waitProject(analyst, id, (x) => x.status === 'RENDERED');
  },
  publish: async (id) => as(manager).post(`/ugc/${id}/publishing/publication`, { destination: 'INSTAGRAM_REELS', url: 'https://example.com/published', version: (await project(manager, id)).version }),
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

/** Earlier tests' renders count toward the organization's monthly limit; each approval test starts from none. */
const clearRenders = () => VideoProjectModel.updateMany({ organizationId: oid() }, { $set: { renders: [] } });

describe('the approval is bound to the reviewed render', () => {
  beforeEach(async () => {
    await clearRenders();
  });
  const requestReview = (id: string) => as(analyst).post(`/ugc/${id}/review/request`, {});
  const prep = (id: string, renderIndex: number | null) => as(analyst).put(`/ugc/${id}/publishing/prep`, { destination: 'INSTAGRAM_REELS', caption: 'Start early.', description: '', cta: 'Explore student accommodation with IVYHUTS.', hashtags: [], thumbnailAssetId: null, scheduledDate: null, renderIndex });
  const record = async (id: string) => as(manager).post(`/ugc/${id}/publishing/publication`, { destination: 'INSTAGRAM_REELS', url: 'https://example.com/v', version: (await project(manager, id)).version });
  const items = (p: any): string[] => (p.qaChecklist ?? []).flatMap((g: any) => g.items);

  it('refuses to submit or approve a video whose content changed after the render', async () => {
    const o = await withRender();
    await VideoProjectModel.updateOne({ organizationId: oid(), 'objectiveLink.objectiveId': new Types.ObjectId(o.id) }, { $set: { 'ugc.clipsUpdatedAt': new Date(Date.now() + 1000) } });
    const r = await requestReview(o.id);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error.message).toMatch(/changed after this video was rendered/);
    // The same rule applies when it was submitted from Video production and reviewed through the generic endpoint.
    const p = await project(analyst, o.id);
    expect((await as(analyst).post(`/video/projects/${p.id}/review`, { action: 'submit', checklist: [], version: p.version })).status).toBe(200);
    const deliverableId = (await objective(analyst, o.id)).deliverables.find((d: any) => d.kind === 'VIDEO_RENDER').id;
    expect((await as(analyst).post(`/objectives/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId })).status).toBe(201);
    await as(manager).post(`/ugc/${o.id}/review/checklist`, { items: items(p) });
    const rid = (await objective(manager, o.id)).reviews.find((x: any) => x.status === 'PENDING').id;
    const dec = await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' });
    expect(dec.status, JSON.stringify(dec.body)).toBe(409);
    expect((await project(analyst, o.id)).status).toBe('IN_REVIEW');
  });

  it('publishes only the render that was reviewed', async () => {
    const o = await withRender();
    const p = await project(analyst, o.id);
    expect((await as(analyst).post(`/ugc/${o.id}/production/render`, { version: p.version })).status).toBe(202);
    await waitProject(analyst, o.id, (x) => x.status === 'RENDERED');
    expect((await prep(o.id, 0)).status).toBe(200);
    expect((await requestReview(o.id)).status).toBe(200);
    expect((await approve(o)).status).toBe(200);
    expect(step(await objective(analyst, o.id), 'review').output.approval).toMatchObject({ renderIndex: 1 });
    // The older render chosen before the review is not covered by the approval.
    const refused = await record(o.id);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect((await as(analyst).get(`/ugc/${o.id}/publishing`)).body.data.checks.find((c: any) => c.id === 'render').ok).toBe(false);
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
  it('copies the approved UGC render only, never footage or intermediates', async () => {
    await VideoProjectModel.updateMany({ organizationId: oid() }, { $set: { renders: [] } });
    const o = await inReview();
    expect(await sendToDrive(ctx, orgId, o.id)).toMatchObject({ queued: 0, paths: [], approvalsUnchanged: true });
    const items: string[] = ((await project(manager, o.id)).qaChecklist ?? []).flatMap((g: any) => g.items);
    await as(manager).post(`/ugc/${o.id}/review/checklist`, { items });
    const rid = (await objective(analyst, o.id)).reviews[0].id;
    expect((await as(manager).post(`/objectives/${o.id}/reviews/${rid}/decision`, { decision: 'APPROVE' })).status).toBe(200);
    const sent = await sendToDrive(ctx, orgId, o.id);
    expect(sent).toMatchObject({ failedFirst: 1, statuses: ['UPLOADED'], approvalsUnchanged: true });
    expect(sent.paths.map((p) => p.split('/').pop())).toEqual(['final-video.mp4']);
    expect(sent.paths[0]).toMatch(/^Pulse Grow\/Videos\/UGC\//);
  });
});

describe('ideas about all listings', () => {
  it('treats an empty second location as all Ivyhuts listings, and keeps where the output runs separate', async () => {
    const gen = await as(analyst).post('/ugc/opportunities/generate', { runLocations: ['India'] });
    expect(gen.status, JSON.stringify(gen.body)).toBe(201);
    const items = gen.body.data.items as any[];
    expect(items.length).toBeGreaterThan(0);
    for (const o of items) expect(o).toMatchObject({ allListings: true, country: null, city: null, university: null, runIn: [{ type: 'COUNTRY', value: 'India' }] });
    expect(items.map((o) => o.title).join(' ')).not.toMatch(/\{place\}|undefined|null/);
    const idea = items.find((o) => !o.source || o.source.kind === 'THEME')!;
    const created = await as(analyst).post(`/ugc/opportunities/${idea.id}/objective`);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const research = await as(analyst).post(`/ugc/${created.body.data.objective.id}/research`);
    expect(research.status, JSON.stringify(research.body)).toBeLessThan(300);
    const types = (research.body.data.started as any[]).map((x) => x.type);
    expect(types.length).toBeGreaterThan(0);
    // There is no single place to research.
    expect(types.filter((t) => ['COUNTRY', 'CITY', 'UNIVERSITY_MARKET'].includes(t))).toEqual([]);
  });
});
