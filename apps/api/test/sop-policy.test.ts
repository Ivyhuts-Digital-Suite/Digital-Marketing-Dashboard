import type { Express } from 'express';
import { zlibSync, strToU8 } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import { IVYHUTS_TAGLINE, IVYHUTS_VIDEO_SOP_TEMPLATE, ORGANIZATION_HEADER } from '@mp/shared';
import type { AppContext } from '../src/app-context';
import { VideoProjectModel } from '../src/modules/video/models';
import type { PlanScene, VideoPlan } from '../src/modules/video/models';
import { blockers, validatePlan, workflowStatus } from '../src/modules/video/sop';
import { checkSopDocument, probePdfText } from '../src/modules/video/sop-document';
import { addMember, buildApp, buildContext, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';

/** M14 — IVYHUTS SOP v2.0 policy enforcement. Plans here are hand-written fixtures, not AI output. */
useTestDatabase();

const policy = IVYHUTS_VIDEO_SOP_TEMPLATE.policy;
const sop = { ...IVYHUTS_VIDEO_SOP_TEMPLATE, brand: { name: 'IVYHUTS', primary: '#17345B', secondary: '#D8AF56', text: '#172C49', background: '#FFF1D2', fontFamily: 'Arial' }, policy };

const scene = (id: number, section: string, over: Partial<PlanScene> = {}): PlanScene => ({
  id: `s${id}`, section, kind: 'NARRATIVE', durationSec: 10, heading: `Heading ${id}`, body: `Body ${id}`, items: [], data: [], caption: `Caption ${id}`, visual: 'A student at a desk', narration: `Narration ${id}`, sourceIds: [], source: null,
  framing: 'MEDIUM', camera: 'STATIC', background: 'Flat', grade: 'Natural', graphic: 'None', sound: 'Room tone', transition: 'Cut', claim: '', ...over,
});
const goodPlan = (): VideoPlan => ({
  concept: 'Why the cheapest room may not be the cheapest option',
  productConnection: 'IVYHUTS helps students compare accommodation options',
  researchLog: [{ fact: 'Utilities are often billed separately', sourceIds: ['C1'], source: 'Regulator guide', url: 'https://example.gov/guide', publisher: 'example.gov', publishedAt: '2026-01-10', accessedAt: '2026-11-14T00:00:00Z', status: 'VERIFIED', qualification: 'Varies by landlord', plannedUse: 'Facts scene' }],
  scenes: [
    scene(1, 'HOOK', { durationSec: 5, kind: 'HOOK', heading: 'That room looks cheap. What will it really cost?' }),
    scene(2, 'STORY', { durationSec: 12 }),
    scene(3, 'FACTS', { durationSec: 12, kind: 'FACT', sourceIds: ['C1'], source: 'Regulator guide', data: [{ label: 'Bills', value: 60 }] }),
    scene(4, 'PRACTICAL EXPLANATION', { durationSec: 12, kind: 'CHECKLIST', items: ['Ask what the bills include', 'Check the deposit'] }),
    scene(5, 'CONCLUSION', { durationSec: 8 }),
    scene(6, 'ADVERTISEMENT', { durationSec: 10, kind: 'END_CARD', heading: 'Explore student accommodation with IVYHUTS.', body: IVYHUTS_TAGLINE, caption: 'ivyhuts.com' }),
  ],
  assetInventory: [{ need: 'Official IVYHUTS logo', type: 'logo', source: 'OFFICIAL', status: 'AVAILABLE', license: 'Brand-owned' }],
  narrationScript: '',
  renderInstructions: [],
});
const failing = (plan: VideoPlan) => validatePlan(plan, sop as never).filter((c) => !c.passed).map((c) => `${c.severity}:${c.rule}`);

describe('IVYHUTS SOP v2.0 policy (deterministic checks)', () => {
  it('encodes the exact tagline, platform, format, palette and structure from the SOP', () => {
    expect(IVYHUTS_TAGLINE).toBe("Housing to Hiring, we've got you covered.");
    expect(policy.tagline).toBe(IVYHUTS_TAGLINE);
    expect(IVYHUTS_VIDEO_SOP_TEMPLATE.format).toEqual({ width: 1080, height: 1920, fps: 30 });
    expect(IVYHUTS_VIDEO_SOP_TEMPLATE.durationRange).toEqual({ min: 45, max: 75 });
    expect(IVYHUTS_VIDEO_SOP_TEMPLATE.structure).toEqual(['HOOK', 'STORY', 'FACTS', 'PRACTICAL EXPLANATION', 'CONCLUSION', 'ADVERTISEMENT']);
    expect(policy.palette.map((p) => p.hex)).toEqual(['#17345B', '#102746', '#FFF1D2', '#D8AF56', '#E9C66D', '#B64B45', '#172C49']);
    expect(policy.workflow).toHaveLength(10);
    expect(policy.qaChecklist.flatMap((g) => g.items)).toHaveLength(22);
    expect(policy.workflow.find((w) => w.id === 'audio')?.automated).toBe(false);
  });

  it('a compliant plan passes every blocker', () => {
    const qa = validatePlan(goodPlan(), sop as never);
    expect(blockers(qa).map((c) => c.rule)).toEqual([]);
  });

  it('requires the exact tagline (curly and straight apostrophes are equal, paraphrases are not)', () => {
    const curly = goodPlan();
    curly.scenes[5]!.body = 'Housing to Hiring, we’ve got you covered.';
    expect(failing(curly)).not.toContain('BLOCKER:Exact tagline on the closing end card');
    const paraphrase = goodPlan();
    paraphrase.scenes[5]!.body = 'From housing to hiring, we have you covered';
    expect(failing(paraphrase)).toContain('BLOCKER:Exact tagline on the closing end card');
    const missing = goodPlan();
    missing.scenes[5]!.body = 'Visit us';
    expect(failing(missing)).toContain('BLOCKER:Exact tagline on the closing end card');
  });

  it('blocks mascots and invented testimonials, partnerships, counts, discounts and guarantees', () => {
    const cases: Array<[string, string]> = [
      ['a pirate mascot waves', 'BLOCKER:No banned visual elements'],
      ['Our students love it — testimonials from happy tenants', 'BLOCKER:No testimonials or reviews'],
      ['In partnership with City University', 'BLOCKER:No partnerships'],
      ['Trusted by 12,000 students', 'BLOCKER:No customer counts'],
      ['Guaranteed savings every month', 'BLOCKER:No guaranteed savings or safety'],
      ['Get 20% off your first booking', 'BLOCKER:No discounts or offers'],
    ];
    for (const [text, expected] of cases) {
      const plan = goodPlan();
      plan.scenes[1]!.body = text;
      expect(failing(plan), text).toContain(expected);
    }
    const area = goodPlan();
    area.scenes[1]!.body = 'Sants is the cheapest and safest area';
    expect(failing(area)).toContain('WARNING:No unqualified area claims');
    area.scenes[1]!.sourceIds = ['C1'];
    expect(failing(area)).not.toContain('WARNING:No unqualified area claims');
    expect(failing(goodPlan()).filter((f) => f.startsWith('BLOCKER'))).toEqual([]);
  });

  it('requires hypothetical figures to be labelled illustrative and disclosed', () => {
    const plan = goodPlan();
    plan.scenes[2] = scene(3, 'FACTS', { kind: 'COST_BREAKDOWN', items: ['Rent | 450', 'Bills | 90'] });
    expect(failing(plan)).toContain('BLOCKER:Hypothetical figures are labelled illustrative');
    plan.scenes[2]!.caption = 'Illustrative example, not current market data';
    expect(failing(plan)).not.toContain('BLOCKER:Hypothetical figures are labelled illustrative');
    const hypo = goodPlan();
    hypo.researchLog.push({ ...hypo.researchLog[0]!, fact: 'Student A pays 450', status: 'HYPOTHETICAL', url: null, source: null, sourceIds: [] });
    expect(failing(hypo)).toContain('BLOCKER:Hypothetical examples are disclosed');
    hypo.scenes[1]!.body = 'A fictional student — an illustrative example';
    expect(failing(hypo)).not.toContain('BLOCKER:Hypothetical examples are disclosed');
  });

  it('never accepts a generated logo and flags a missing official one', () => {
    const gen = goodPlan();
    gen.assetInventory = [{ need: 'IVYHUTS logo', type: 'logo', source: 'GENERATE', status: 'NEEDED', license: '' }];
    expect(failing(gen)).toContain('BLOCKER:Only the approved logo is used');
    const missing = goodPlan();
    missing.assetInventory = [{ need: 'Official IVYHUTS logo', type: 'logo', source: 'OFFICIAL', status: 'NEEDED', license: '' }];
    const detail = validatePlan(missing, sop as never).find((c) => c.rule === 'Only the approved logo is used')!;
    expect(detail.passed).toBe(true);
    expect(detail.detail).toMatch(/text-only/);
  });

  it('warns about slow hooks, repeated captions, undated sources and unlicensed footage', () => {
    const plan = goodPlan();
    plan.scenes[0]!.durationSec = 9;
    plan.scenes[1]!.caption = plan.scenes[1]!.body;
    plan.researchLog[0]!.publishedAt = null;
    plan.assetInventory.push({ need: 'Campus footage', type: 'footage', source: 'STOCK', status: 'AVAILABLE', license: '' });
    const f = failing(plan);
    expect(f).toEqual(expect.arrayContaining(['WARNING:Hook within the first 5 seconds', 'WARNING:One integrated caption system', 'WARNING:Sources carry a publication date', 'WARNING:Footage and stock assets record their licence']));
  });

  it('derives workflow phases from the project and keeps voice-over manual', () => {
    const plan = goodPlan();
    const steps = workflowStatus({ plan, qa: validatePlan(plan, sop as never), status: 'PLANNED', renders: [] }, policy);
    const by = Object.fromEntries(steps.map((s) => [s.id, s.status]));
    expect(by).toMatchObject({ research: 'DONE', script: 'PENDING', storyboard: 'DONE', audio: 'MANUAL', render: 'PENDING', review: 'PENDING', delivery: 'PENDING' });
    const rendered = workflowStatus({ plan, qa: [], status: 'RENDERED', renders: [{ status: 'SUCCEEDED' }] }, policy);
    expect(rendered.find((s) => s.id === 'render')?.status).toBe('DONE');
    expect(rendered.find((s) => s.id === 'review')?.status).toBe('MANUAL');
  });
});

const pdf = (text: string[], extra = '') => {
  const content = zlibSync(strToU8(`BT /F1 12 Tf ${text.map((t) => `(${t.replace(/[()\\]/g, '\\$&')}) Tj`).join(' ')} ET`));
  return Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length ' + content.length + ' >>\nstream\n'), Buffer.from(content), Buffer.from(`\nendstream\nendobj\n${extra}%%EOF`)]);
};

describe('SOP source document', () => {
  it('extracts text from simple PDFs and compares it with the SOP, never claiming a match without text', () => {
    const doc = pdf(['IVYHUTS VIDEO PRODUCTION SOP', 'Version 2.0', "Housing to Hiring, we've got you covered."]);
    const text = probePdfText(doc);
    expect(text).toContain('Housing to Hiring');
    expect(checkSopDocument(text, { tagline: IVYHUTS_TAGLINE, marker: 'video production sop' }).status).toBe('MATCHED');
    expect(checkSopDocument(probePdfText(pdf(['Some other document about nothing in particular, with enough text to count as readable'])), { tagline: IVYHUTS_TAGLINE, marker: 'video production sop' }).status).toBe('NOT_CONFIRMED');
    expect(checkSopDocument('', { tagline: null, marker: 'x' }).status).toBe('NOT_CONFIRMED');
  });
});

let ctx: AppContext;
let app: Express;
let owner: TestUser;
let admin: TestUser;
let manager: TestUser;
let viewer: TestUser;
let org: string;
const as = (user: TestUser) => ({
  get: (p: string) => user.agent.get(`/api/v1${p}`).set(ORGANIZATION_HEADER, org),
  post: (p: string, b?: unknown) => user.agent.post(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  raw: (p: string, body: Buffer, name: string) => user.agent.post(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).set('Content-Type', 'application/pdf').set('X-File-Name', encodeURIComponent(name)).send(body),
});
async function ok<T = Record<string, unknown>>(res: { status: number; body: { data: T } }, status = 200): Promise<T> {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
}

describe('IVYHUTS SOP through the API', () => {
  beforeAll(async () => {
    ctx = buildContext(testConfig({ AI_TEST_PROVIDER_ENABLED: 'true' }));
    app = buildApp(ctx);
    [owner, admin, manager, viewer] = (await Promise.all(['Owner', 'Admin', 'Manager', 'Viewer'].map((n) => registerUser(app, n)))) as [TestUser, TestUser, TestUser, TestUser];
    org = (await createOrganization(owner, 'Ivy Org')).id;
    await addMember(owner, org, admin, 'ADMIN');
    await addMember(owner, org, manager, 'MARKETING_MANAGER');
    await addMember(owner, org, viewer, 'VIEWER');
  });

  it('creates the IVYHUTS SOP for this organization only, with the PDF palette and policy', async () => {
    const { sop: created } = await ok<{ sop: { id: string; policy: { tagline: string } | null; brand: { primary: string; background: string }; document: unknown } }>(await as(admin).post('/video/sops', { template: 'IVYHUTS', brandName: 'IVYHUTS' }), 201);
    expect(created.policy?.tagline).toBe(IVYHUTS_TAGLINE);
    expect(created.brand).toMatchObject({ primary: '#17345B', background: '#FFF1D2' });
    expect(created.document).toBeNull();
    const generic = await ok<{ sop: { policy: unknown } }>(await as(admin).post('/video/sops', { template: 'DEFAULT', brandName: 'Generic Co' }), 201);
    expect(generic.sop.policy).toBeNull();
  });

  it('stores the PDF unchanged with its checksum and reports whether its text matches', async () => {
    const sops = await ok<{ items: Array<{ id: string; name: string }> }>(await as(admin).get('/video/sops'));
    const ivy = sops.items.find((s) => /IVYHUTS/.test(s.name))!;
    const good = pdf(['IVYHUTS VIDEO PRODUCTION SOP', 'Version 2.0', "Housing to Hiring, we've got you covered."]);
    const { sop } = await ok<{ sop: { document: { fileName: string; sha256: string; sizeBytes: number; contentCheck: string } } }>(await as(admin).raw(`/video/sops/${ivy.id}/document`, good, 'IVYHUTS_VIDEO_PRODUCTION_SOP_v2.0.pdf'), 201);
    expect(sop.document).toMatchObject({ fileName: 'IVYHUTS_VIDEO_PRODUCTION_SOP_v2.0.pdf', sizeBytes: good.length, contentCheck: 'MATCHED' });
    expect(sop.document.sha256).toMatch(/^[a-f0-9]{64}$/);
    const dl = await as(manager).get(`/video/sops/${ivy.id}/document`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(dl.status).toBe(200);
    expect((dl.body as Buffer).equals(good)).toBe(true);
    // Rejections: not a PDF, scripts inside, wrong role.
    expect((await as(admin).raw(`/video/sops/${ivy.id}/document`, Buffer.from('not a pdf'), 'x.pdf')).status).toBe(422);
    expect((await as(admin).raw(`/video/sops/${ivy.id}/document`, pdf(['x'], '/JavaScript (app.alert(1))\n'), 'x.pdf')).status).toBe(422);
    expect((await as(viewer).raw(`/video/sops/${ivy.id}/document`, good, 'x.pdf')).status).toBe(403);
    const other = await ok<{ sop: { document: { contentCheck: string } } }>(await as(admin).raw(`/video/sops/${ivy.id}/document`, pdf(['An unrelated document with plenty of readable words in it for the probe']), 'other.pdf'), 201);
    expect(other.sop.document.contentCheck).toBe('NOT_CONFIRMED');
  });

  it('a project snapshots the policy; approval needs every SOP checklist item and a rendered video', async () => {
    const sops = await ok<{ items: Array<{ id: string; name: string }> }>(await as(admin).get('/video/sops'));
    const ivy = sops.items.find((s) => /IVYHUTS/.test(s.name))!;
    const { project } = await ok<{ project: { id: string; version: number; qaChecklist: Array<{ group: string; items: string[] }> | null; workflow: Array<{ id: string }> | null } }>(await as(manager).post('/video/projects', { title: 'Policy video', topic: 'Hidden costs of student housing', objective: 'Drive listing views', sopId: ivy.id }), 201);
    expect(project.workflow?.map((w) => w.id)).toHaveLength(10);
    expect(project.qaChecklist?.flatMap((g) => g.items)).toHaveLength(22);
    // Force an IN_REVIEW state with a render so the checklist rule is what is being tested.
    await VideoProjectModel.updateOne({ _id: project.id }, { $set: { status: 'IN_REVIEW', renders: [{ status: 'SUCCEEDED', startedAt: new Date(), finishedAt: new Date(), storageKey: 'k', meta: null, problems: [], error: null, requestedBy: owner.user.id }] } }).setOptions({ skipTenantGuard: true });
    const items = project.qaChecklist!.flatMap((g) => g.items);
    const three = await as(admin).post(`/video/projects/${project.id}/review`, { action: 'approve', checklist: items.slice(0, 3), version: project.version });
    expect(three.status).toBe(400);
    expect(three.body.error.message).toMatch(/QA checklist/);
    const full = await ok<{ project: { status: string } }>(await as(admin).post(`/video/projects/${project.id}/review`, { action: 'approve', checklist: items, version: project.version }));
    expect(full.project.status).toBe('APPROVED');
  });
});
