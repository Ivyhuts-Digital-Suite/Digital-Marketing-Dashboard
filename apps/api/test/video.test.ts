import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { ORGANIZATION_HEADER } from '@mp/shared';
import { BrainItemModel } from '../src/modules/ai/models/brain.models';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import type { AiGenerateRequest, AiGenerateResult } from '../src/modules/ai/providers/types';
import { setVideoRenderer } from '../src/modules/video/video.service';
import { addMember, buildApp, buildContext, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();
const provider = new TestAiProvider();
const config = testConfig({ AI_TEST_PROVIDER_ENABLED: 'true', VIDEO_RENDER_ENABLED: 'true' });
const ctx = buildContext(config);
ctx.ai = { providers: new AiProviderRegistry(config.ai, { test: provider }), search: null };
const app = buildApp(ctx);
const noRenderConfig = testConfig({ AI_TEST_PROVIDER_ENABLED: 'true' });
const noRenderCtx = buildContext(noRenderConfig);
noRenderCtx.ai = { providers: new AiProviderRegistry(noRenderConfig.ai, { test: new TestAiProvider() }), search: null };
const noRenderApp = buildApp(noRenderCtx);

let owner: TestUser;
let manager: TestUser;
let analyst: TestUser;
let outsider: TestUser;
let orgId: string;
let otherOrg: string;
const as = (u: TestUser, org = orgId) => ({
  get: (p: string) => u.agent.get(`/api/v1/video${p}`).set(ORGANIZATION_HEADER, org),
  post: (p: string, b?: unknown) => u.agent.post(`/api/v1/video${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  patch: (p: string, b?: unknown) => u.agent.patch(`/api/v1/video${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
});
const reply = (text: string): AiGenerateResult => ({ text, toolCalls: [], usage: { inputTokens: 100, outputTokens: 50 }, stopReason: 'end', raw: null, model: 'test-model' });
let renderCalls: Array<Record<string, unknown>> = [];
let renderOutcome: 'ok' | 'mismatch' = 'ok';

const scene = (section: string, kind: string, durationSec: number, extra: Record<string, unknown> = {}) => ({ section, kind, durationSec, heading: section, body: '', items: [], data: [], caption: `${section} caption`, visual: 'Real student in a shared kitchen', narration: `${section} narration`, sourceIds: [], framing: 'MEDIUM', camera: 'STATIC', background: 'Flat', grade: 'Natural', graphic: 'None', sound: 'Room tone', transition: 'Cut', claim: '', ...extra });
function plan(brainId: string, opts: { mascot?: boolean } = {}) {
  return {
    concept: 'A first week in shared housing',
    productConnection: 'IVYHUTS verified listings show bills included.',
    researchLog: [{ fact: 'Students compare total monthly cost.', sourceIds: [brainId], status: 'VERIFIED', qualification: '', plannedUse: 'Facts' }, { fact: 'Invented: 80% overpay.', sourceIds: ['C99'], status: 'VERIFIED', qualification: '', plannedUse: 'Facts' }],
    scenes: [
      scene('HOOK', 'HOOK', 3),
      scene('STORY', 'NARRATIVE', 12, opts.mascot ? { visual: 'Our mascot waves' } : {}),
      scene('FACTS', 'CHART', 10, { data: [{ label: 'Rent', value: 500 }], sourceIds: [brainId] }),
      scene('FACTS', 'COST_BREAKDOWN', 8, { items: ['Bills | 120'], sourceIds: [] }),
      scene('PRACTICAL EXPLANATION', 'CHECKLIST', 15, { items: ['Ask what is included', 'Check the contract length'] }),
      scene('CONCLUSION', 'NARRATIVE', 6),
      scene('ADVERTISEMENT', 'END_CARD', 6),
    ],
    assetInventory: [{ need: 'Kitchen footage', type: 'FOOTAGE', source: 'FILM', license: 'Filmed in-house' }],
    renderInstructions: [],
  };
}

async function settle(user: TestUser, projectId: string, until: (s: string) => boolean) {
  for (let i = 0; i < 200; i += 1) {
    const p = (await as(user).get(`/projects/${projectId}`)).body.data.project;
    if (until(p.status)) return p;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('project did not settle');
}

beforeAll(async () => {
  owner = await registerUser(app, 'Video Owner');
  manager = await registerUser(app, 'Video Manager');
  analyst = await registerUser(app, 'Video Analyst');
  outsider = await registerUser(app, 'Video Outsider');
  orgId = (await createOrganization(owner, 'IVYHUTS Test Org')).id;
  otherOrg = (await createOrganization(outsider, 'Other Video Org')).id;
  await addMember(owner, orgId, manager, 'MARKETING_MANAGER');
  await addMember(owner, orgId, analyst, 'MARKETING_ANALYST');
  await BrainItemModel.create({ organizationId: new Types.ObjectId(orgId), kind: 'PRODUCT', title: 'Student housing listings', description: 'Verified listings with bills included', origin: 'USER', verification: 'VERIFIED' });
  setVideoRenderer(async (props) => {
    renderCalls.push(props);
    const fps = props.fps as number;
    const frames = (props.scenes as Array<{ durationInFrames: number }>).reduce((n, s) => n + s.durationInFrames, 0);
    if (renderOutcome === 'mismatch') return { ok: false, file: Buffer.from('x'), meta: { durationInSeconds: 3, width: 1920, height: 1080, fps: 25, codec: 'avc', sizeBytes: 1 }, problems: ['Dimensions 1920x1080, expected 1080x1920.'], error: null };
    return { ok: true, file: Buffer.from('fake-mp4-bytes'), meta: { durationInSeconds: frames / fps, width: props.width as number, height: props.height as number, fps, codec: 'avc', sizeBytes: 14 }, problems: [], error: null };
  });
});
afterAll(() => setVideoRenderer(null));
beforeEach(() => {
  renderCalls = [];
  renderOutcome = 'ok';
});

describe('video production', () => {
  it('applies the IVYHUTS SOP template only to the organization that chooses it', async () => {
    expect((await as(analyst).post('/sops', { template: 'IVYHUTS', brandName: 'IVYHUTS' })).status).toBe(403);
    const sop = await as(manager).post('/sops', { template: 'IVYHUTS', brandName: 'IVYHUTS' });
    expect(sop.status).toBe(201);
    expect(sop.body.data.sop).toMatchObject({ isDefault: true, format: { width: 1080, height: 1920, fps: 30 }, durationRange: { min: 45, max: 75 }, structure: ['HOOK', 'STORY', 'FACTS', 'PRACTICAL EXPLANATION', 'CONCLUSION', 'ADVERTISEMENT'] });
    expect(sop.body.data.sop.sourceNote).toMatch(/Encoded from IVYHUTS_VIDEO_PRODUCTION_SOP_v2.0/);
    expect(sop.body.data.sop.policy.tagline).toBe("Housing to Hiring, we've got you covered.");
    expect((await as(outsider, otherOrg).get('/sops')).body.data.items).toEqual([]);
  });

  it('plans with sourced facts only, runs SOP QA, renders, and needs a human review', async () => {
    const sopId = (await as(manager).get('/sops')).body.data.items[0].id;
    const p = (await as(manager).post('/projects', { title: 'Hidden costs of student housing', topic: 'Bills included vs not', objective: 'Drive listing views', sopId })).body.data.project;
    expect(p.status).toBe('DRAFT');
    let prompt = '';
    provider.handler = (req: AiGenerateRequest) => {
      prompt = JSON.stringify(req.messages);
      const brainId = /(C\d+) \[BRAIN/.exec(prompt)?.[1] ?? 'C1';
      return reply(JSON.stringify(plan(brainId, { mascot: true })));
    };
    const started = await as(manager).post(`/projects/${p.id}/plan`);
    expect(started.status).toBe(202);
    let project = await settle(manager, p.id, (s) => s !== 'PLANNING');
    expect(project.status).toBe('PLANNED');
    expect(prompt).toContain('HOOK → STORY → FACTS → PRACTICAL EXPLANATION → CONCLUSION → ADVERTISEMENT');
    expect(prompt).toContain('mascot');
    // Unsourced research and unsourced figures are removed before QA.
    expect(project.plan.researchLog).toHaveLength(1);
    const cost = project.plan.scenes.find((s: { id: string }) => s.id === 's4');
    expect(cost).toMatchObject({ kind: 'NARRATIVE', items: [] });
    expect(project.plan.scenes.find((s: { id: string }) => s.id === 's3').data).toEqual([{ label: 'Rent', value: 500 }]);
    expect(project.plan.totalSeconds).toBe(60);
    const failing = project.qa.filter((c: { passed: boolean; severity: string }) => !c.passed && c.severity === 'BLOCKER').map((c: { rule: string }) => c.rule);
    // The IVYHUTS policy also requires the exact tagline on the closing end card, which this scripted plan lacks.
    expect(failing).toEqual(['No banned visual elements', 'Exact tagline on the closing end card']);
    expect(project.allowed.render).toBe(false);
    expect((await as(manager).post(`/projects/${p.id}/render`)).status).toBe(409);
    // A human edit fixes the blocker; QA is recomputed.
    const editRes = await as(manager).patch(`/projects/${p.id}/plan`, { scenes: [{ id: 's2', visual: 'A student unpacking in a real flat' }, { id: project.plan.scenes.at(-1).id, body: "Housing to Hiring, we've got you covered." }], version: project.version });
    expect(editRes.status, JSON.stringify(editRes.body)).toBe(200);
    project = editRes.body.data.project;
    expect(project.qa.every((c: { passed: boolean; severity: string }) => c.passed || c.severity !== 'BLOCKER')).toBe(true);
    // Rendering uses the SOP format and stores the inspected MP4.
    const rendering = await as(manager).post(`/projects/${p.id}/render`);
    expect(rendering.status).toBe(202);
    project = await settle(manager, p.id, (s) => s !== 'RENDERING');
    expect(project.status).toBe('RENDERED');
    expect(renderCalls[0]).toMatchObject({ width: 1080, height: 1920, fps: 30 });
    expect((renderCalls[0]!.scenes as unknown[]).length).toBe(7);
    expect(project.renders[0]).toMatchObject({ status: 'SUCCEEDED', meta: { width: 1080, height: 1920, fps: 30, durationInSeconds: 60 } });
    const file = await manager.agent.get(`/api/v1${project.renders[0].fileUrl}`).set(ORGANIZATION_HEADER, orgId);
    expect(file.headers['content-type']).toBe('video/mp4');
    expect((await outsider.agent.get(`/api/v1${project.renders[0].fileUrl}`).set(ORGANIZATION_HEADER, otherOrg)).status).toBe(404);
    // Review: owner submits; approval needs content:approve and the QA checklist; never published.
    project = (await as(manager).post(`/projects/${p.id}/review`, { action: 'submit', version: project.version })).body.data.project;
    expect(project.status).toBe('IN_REVIEW');
    expect((await as(analyst).post(`/projects/${p.id}/review`, { action: 'approve', checklist: ['a', 'b', 'c'], version: project.version })).status).toBe(403);
    expect((await as(owner).post(`/projects/${p.id}/review`, { action: 'approve', checklist: ['watched'], version: project.version })).status).toBe(400);
    const approved = await as(owner).post(`/projects/${p.id}/review`, { action: 'approve', checklist: project.qaChecklist.flatMap((g: { items: string[] }) => g.items), version: project.version });
    expect(approved.body.data.project.status).toBe('APPROVED');
    const pkg = (await as(analyst).get(`/projects/${p.id}/package`)).body.data;
    expect(pkg).toMatchObject({ sop: 'IVYHUTS video production SOP v2.0', productConnection: 'IVYHUTS verified listings show bills included.' });
    expect(pkg.renderInstructions.join(' ')).toMatch(/Voice-over is not generated/);
  });

  it('rejects renders whose output does not match the plan, and refuses when rendering is disabled', async () => {
    const sopId = (await as(manager).get('/sops')).body.data.items[0].id;
    const p = (await as(manager).post('/projects', { title: 'Second video', topic: 'Contracts', objective: 'Educate', sopId })).body.data.project;
    provider.handler = (req) => reply(JSON.stringify(plan(/(C\d+) \[BRAIN/.exec(JSON.stringify(req.messages))?.[1] ?? 'C1')));
    await as(manager).post(`/projects/${p.id}/plan`);
    let project = await settle(manager, p.id, (s) => s !== 'PLANNING');
    // A person fixes the SOP blockers (banned element, exact tagline) so the render can start.
    const fix = await as(manager).patch(`/projects/${p.id}/plan`, { scenes: [{ id: 's2', visual: 'A student unpacking in a real flat' }, { id: project.plan.scenes.at(-1).id, body: "Housing to Hiring, we've got you covered." }], version: project.version });
    project = fix.body.data.project;
    renderOutcome = 'mismatch';
    await as(manager).post(`/projects/${p.id}/render`);
    project = await settle(manager, p.id, (s) => s !== 'RENDERING');
    expect(project.status).toBe('RENDER_FAILED');
    expect(project.renders[0]).toMatchObject({ status: 'FAILED', fileUrl: null, problems: ['Dimensions 1920x1080, expected 1080x1920.'] });
    expect((await as(manager).post(`/projects/${p.id}/review`, { action: 'submit', version: project.version })).status).toBe(409);
    const other = await registerUser(noRenderApp, 'No Render Manager');
    await addMember(owner, orgId, other, 'MARKETING_MANAGER');
    const refused = await other.agent.get(`/api/v1/video/projects/${p.id}`).set(ORGANIZATION_HEADER, orgId);
    expect(refused.body.data.project.capabilities.rendering).toMatchObject({ available: false, reason: expect.stringMatching(/VIDEO_RENDER_ENABLED/) });
    expect((await as(outsider, otherOrg).get(`/projects/${p.id}`)).status).toBe(404);
  });
});

// Real render through the isolated Remotion process (slow: bundles and launches headless Chrome).
describe.skipIf(!process.env.TEST_REAL_RENDER)('real Remotion render', () => {
  it('renders an MP4 that matches the SOP format', async () => {
    const { createProcessRenderer, rendererDir } = await import('../src/modules/video/renderer');
    const dir = rendererDir(null)!;
    const props = { width: 1080, height: 1920, fps: 30, brand: { name: 'Test', primary: '#1f6feb', secondary: '#93c5fd', text: '#0f172a', background: '#f8fafc', fontFamily: 'Arial' }, safeArea: { top: 160, bottom: 220, sides: 80 }, captionMaxChars: 30, scenes: [{ id: 's1', section: 'HOOK', kind: 'HOOK', durationInFrames: 45, heading: 'Real render', body: '', items: [], data: [], source: null, caption: 'Integration test', imageSrc: null }] };
    const r = await createProcessRenderer(dir)(props, { timeoutMs: 10 * 60_000 });
    expect(r.error).toBeNull();
    expect(r.ok).toBe(true);
    expect(r.meta).toMatchObject({ width: 1080, height: 1920, fps: 30, codec: 'avc', durationInSeconds: 1.5 });
  }, 600_000);
});
