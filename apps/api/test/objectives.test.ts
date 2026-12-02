/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are untyped JSON in these HTTP tests */
import { beforeAll, describe, expect, it } from 'vitest';
import { ORGANIZATION_HEADER } from '@mp/shared';
import { ObjectiveActivityModel, ObjectiveInstanceModel, ObjectiveReviewModel } from '../src/models';
import { addMember, buildApp, createOrganization, registerUser, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();
const app = buildApp();

let owner: TestUser;
let manager: TestUser;
let analyst: TestUser;
let analyst2: TestUser;
let viewer: TestUser;
let rep: TestUser;
let outsider: TestUser;
let orgId: string;
let otherOrg: string;

const as = (u: TestUser, org = orgId) => ({
  get: (p: string) => u.agent.get(`/api/v1/objectives${p}`).set(ORGANIZATION_HEADER, org),
  post: (p: string, b?: unknown) => u.agent.post(`/api/v1/objectives${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  patch: (p: string, b?: unknown) => u.agent.patch(`/api/v1/objectives${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  put: (p: string, b?: unknown) => u.agent.put(`/api/v1/objectives${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  del: (p: string) => u.agent.delete(`/api/v1/objectives${p}`).set(ORGANIZATION_HEADER, org),
});

async function make(user: TestUser, type = 'LINKEDIN_CONTENT', title = 'How to find student accommodation in Berlin', extra: Record<string, unknown> = {}, org = orgId) {
  const res = await as(user, org).post('/', { type, title, ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.objective as Record<string, any>;
}
const step = (o: Record<string, any>, id: string) => (o.steps as Array<Record<string, any>>).find((s) => s.id === id)!;
/** Output that satisfies a step's completion criteria (the LinkedIn version 2 workflow requires it); passed only when the test gives none. */
const CRITERIA_OUTPUT: Record<string, Record<string, unknown>> = { opportunity: { opportunity: { id: 'o1' } }, research: { researchSessionIds: ['r1'] }, strategy: { strategy: { version: 1 } }, creation: { contentId: 'c1' }, review: { approval: { by: 'a reviewer' } }, publishing: { publication: { url: 'https://example.test/post' } } };
async function complete(user: TestUser, id: string, stepId: string, output?: unknown) {
  const res = await as(user).post(`/${id}/steps/${stepId}/complete`, { output: { ...CRITERIA_OUTPUT[stepId], ...(output as object | undefined) } });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.objective as Record<string, any>;
}

beforeAll(async () => {
  [owner, manager, analyst, analyst2, viewer, rep, outsider] = (await Promise.all(['Obj Owner', 'Obj Manager', 'Obj Analyst', 'Obj Analyst Two', 'Obj Viewer', 'Obj Rep', 'Obj Outsider'].map((n) => registerUser(app, n)))) as [TestUser, TestUser, TestUser, TestUser, TestUser, TestUser, TestUser];
  orgId = (await createOrganization(owner, 'Objective Org')).id;
  otherOrg = (await createOrganization(outsider, 'Other Objective Org')).id;
  await addMember(owner, orgId, manager, 'MARKETING_MANAGER');
  await addMember(owner, orgId, analyst, 'MARKETING_ANALYST');
  await addMember(owner, orgId, analyst2, 'MARKETING_ANALYST');
  await addMember(owner, orgId, viewer, 'VIEWER');
  await addMember(owner, orgId, rep, 'SALES_REPRESENTATIVE');
});

describe('creating and listing objective instances', () => {
  it('creates an instance with its workflow initialised from the latest definition', async () => {
    const o = await make(owner, 'LINKEDIN_CONTENT', 'How to Find Student Accommodation in Berlin', { description: 'Evergreen guide' });
    expect(o).toMatchObject({ type: 'LINKEDIN_CONTENT', title: 'How to Find Student Accommodation in Berlin', description: 'Evergreen guide', status: 'DRAFT', workflow: { key: 'linkedin-content', version: 2, outdated: false }, version: 0, currentStepId: 'opportunity' });
    expect(o.steps.map((s: any) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'creation', 'design', 'review', 'publishing', 'measurement']);
    expect(o.steps.every((s: any) => s.status === 'PENDING' && s.revision === 0)).toBe(true);
    expect(step(o, 'strategy').dependsOn).toEqual(['research']);
    expect(o.progress).toMatchObject({ completedSteps: 0, totalSteps: 8, requiredTotal: 6, percent: 0 });
    expect(o.owner.name).toBe('Obj Owner');
    expect(o.allowed.actions).toEqual(expect.arrayContaining(['start', 'pause', 'cancel', 'archive']));
  });

  it('supports several instances of the same objective type and several types', async () => {
    const a = await make(owner, 'REMOTION_VIDEO', 'Berlin Housing Tips');
    const b = await make(owner, 'REMOTION_VIDEO', 'Student Accommodation in Germany');
    const c = await make(owner, 'META_CAMPAIGN', 'Germany Winter Intake');
    const d = await make(owner, 'GOOGLE_ADS', 'Germany Student Housing Search');
    const e = await make(owner, 'LINKEDIN_CONTENT', 'November Student Housing Campaign');
    const f = await make(owner, 'UGC_VIDEO', 'Roommate stories');
    expect(new Set([a.id, b.id]).size).toBe(2);
    expect(a.steps.map((s: any) => s.id)).toContain('scene-planning');
    expect(c.steps.map((s: any) => s.id)).toContain('budget-approval');
    expect(d.steps.map((s: any) => s.id)).toContain('keywords');
    expect(e.type).toBe('LINKEDIN_CONTENT');
    expect(f.steps.map((s: any) => s.id)).toContain('footage');

    const videos = (await as(owner).get('/?type=REMOTION_VIDEO')).body.data.items;
    expect(videos.map((v: any) => v.title).sort()).toEqual(['Berlin Housing Tips', 'Student Accommodation in Germany']);
    expect(videos[0]).toMatchObject({ status: 'DRAFT', progress: { percent: 0 }, currentStepLabel: 'Opportunity discovery' });
  });

  it('filters by lane, status and title and paginates', async () => {
    const done = await make(owner, 'LINKEDIN_CONTENT', 'Archive me later');
    await as(owner).post(`/${done.id}/actions`, { action: 'archive' });
    expect((await as(owner).get('/?lane=archived')).body.data.items.map((i: any) => i.title)).toContain('Archive me later');
    expect((await as(owner).get('/?lane=active')).body.data.items.map((i: any) => i.title)).not.toContain('Archive me later');
    expect((await as(owner).get('/?q=berlin')).body.data.items.every((i: any) => /berlin/i.test(i.title))).toBe(true);
    expect((await as(owner).get('/?status=ARCHIVED&type=LINKEDIN_CONTENT')).body.data.items).toHaveLength(1);
    const page = await as(owner).get('/?limit=2&page=2');
    expect(page.body.meta.pagination).toMatchObject({ page: 2, limit: 2 });
    expect(page.body.data.items.length).toBeLessThanOrEqual(2);
  });

  it('summarises active, completed and waiting counts per type', async () => {
    const s = (await as(owner).get('/summary')).body.data.types as Array<Record<string, any>>;
    expect(s.map((t) => t.type)).toEqual(['REMOTION_VIDEO', 'UGC_VIDEO', 'BLOG', 'META_CAMPAIGN', 'LINKEDIN_CONTENT', 'GOOGLE_ADS']);
    const video = s.find((t) => t.type === 'REMOTION_VIDEO')!;
    expect(video.active).toBe(2);
    expect(video.recent.length).toBe(2);
  });

  it('exposes the workflow definitions', async () => {
    const defs = (await as(owner).get('/definitions')).body.data.items as Array<Record<string, any>>;
    expect(defs).toHaveLength(6);
    expect(defs.find((d) => d.type === 'BLOG')).toMatchObject({ key: 'blog', version: 2 });
    expect(defs.find((d) => d.type === 'LINKEDIN_CONTENT')).toMatchObject({ key: 'linkedin-content', version: 2 });
  });
});

describe('editing, opening and resuming', () => {
  it('edits the title and description, and refuses a stale version or an empty title', async () => {
    const o = await make(owner, 'LINKEDIN_CONTENT', 'Original title');
    const ok = await as(owner).patch(`/${o.id}`, { title: 'New title', description: 'Why it matters', version: o.version });
    expect(ok.status).toBe(200);
    expect(ok.body.data.objective).toMatchObject({ title: 'New title', description: 'Why it matters', version: 1 });
    expect((await as(owner).patch(`/${o.id}`, { title: 'Again', version: 0 })).status).toBe(409);
    expect((await as(owner).patch(`/${o.id}`, { title: '  ', version: 1 })).status).toBe(400);
    expect((await as(owner).patch(`/${o.id}`, { version: 1 })).status).toBe(400);
    const cleared = await as(owner).patch(`/${o.id}`, { description: null, version: 1 });
    expect(cleared.body.data.objective.description).toBeNull();
  });

  it('persists progress and resumes where the work stopped', async () => {
    const o = await make(owner, 'LINKEDIN_CONTENT', 'Resume me');
    await as(owner).post(`/${o.id}/steps/opportunity/start`);
    await as(owner).patch(`/${o.id}/steps/opportunity`, { output: { goal: 'Rank for berlin housing' }, config: { audience: 'students' } });
    await complete(owner, o.id, 'opportunity', { goal: 'Rank for berlin housing' });
    await as(owner).put(`/${o.id}/current-step`, { stepId: 'strategy' });
    expect((await as(owner).post(`/${o.id}/actions`, { action: 'pause' })).body.data.objective.status).toBe('PAUSED');
    // Persistence: read it back from the database, not from a response.
    const stored = await ObjectiveInstanceModel.findOne({ _id: o.id, organizationId: orgId }).lean();
    expect(stored).toMatchObject({ status: 'PAUSED', resumeStatus: 'IN_PROGRESS', currentStepId: 'strategy' });
    const resumed = (await as(owner).post(`/${o.id}/actions`, { action: 'resume' })).body.data.objective;
    expect(resumed).toMatchObject({ status: 'IN_PROGRESS', currentStepId: 'strategy' });
    expect(step(resumed, 'opportunity')).toMatchObject({ status: 'COMPLETED', output: { goal: 'Rank for berlin housing' }, config: { audience: 'students' } });
    expect(resumed.progress.completedSteps).toBe(1);
  });

  it('cancels, archives and restores', async () => {
    const o = await make(owner, 'LINKEDIN_CONTENT', 'Cancel me');
    const cancelled = (await as(owner).post(`/${o.id}/actions`, { action: 'cancel', note: 'Out of scope' })).body.data.objective;
    expect(cancelled).toMatchObject({ status: 'CANCELLED' });
    expect(cancelled.cancelledAt).toBeTruthy();
    expect((await as(owner).post(`/${o.id}/steps/opportunity/start`)).status).toBe(409);
    expect((await as(owner).post(`/${o.id}/actions`, { action: 'resume' })).status).toBe(409);
    expect((await as(owner).post(`/${o.id}/actions`, { action: 'archive' })).body.data.objective.status).toBe('ARCHIVED');
    expect((await as(owner).post(`/${o.id}/actions`, { action: 'restore' })).body.data.objective.status).toBe('CANCELLED');
  });
});

describe('workflow steps over the API', () => {
  it('enforces order, saves data, retains previous outputs and shows blockers', async () => {
    const o = await make(owner, 'LINKEDIN_CONTENT', 'Step flow');
    const blocked = await as(owner).post(`/${o.id}/steps/strategy/complete`, {});
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toMatch(/Research is not done/);
    const saved = (await as(owner).patch(`/${o.id}/steps/research`, { output: { facts: ['a'] } })).body.data.objective;
    expect(step(saved, 'research')).toMatchObject({ status: 'IN_PROGRESS', revision: 1, ready: false, blockedBy: ['Opportunity discovery is not done'] });
    expect(saved.status).toBe('IN_PROGRESS');
    const second = (await as(owner).patch(`/${o.id}/steps/research`, { output: { facts: ['a', 'b'] }, expectedRevision: 1 })).body.data.objective;
    expect(step(second, 'research')).toMatchObject({ revision: 2 });
    expect(step(second, 'research').history[0]).toMatchObject({ revision: 0, by: 'Obj Owner' });
    expect(step(second, 'research').history[1]).toMatchObject({ revision: 1, output: { facts: ['a'] } });
    expect((await as(owner).patch(`/${o.id}/steps/research`, { output: { facts: [] }, expectedRevision: 1 })).status).toBe(409);
  });

  it('reopening a decision flags dependent steps for review and keeps their work', async () => {
    const o = await make(owner, 'LINKEDIN_CONTENT', 'Invalidate me');
    await complete(owner, o.id, 'opportunity', { goal: 'g' });
    await complete(owner, o.id, 'research', { facts: ['x'] });
    await complete(owner, o.id, 'strategy', { angle: 'cost' });
    const reopened = (await as(owner).post(`/${o.id}/steps/research/reopen`)).body.data.objective;
    expect(step(reopened, 'research').status).toBe('IN_PROGRESS');
    expect(step(reopened, 'strategy')).toMatchObject({ status: 'NEEDS_REVIEW', output: { angle: 'cost' }, staleBecause: { stepId: 'research', stepLabel: 'Research' } });
    expect(reopened.progress.needsReview).toBe(1);
    // The flagged step cannot be silently completed past, and the objective cannot finish.
    expect((await as(owner).post(`/${o.id}/steps/strategy/confirm`)).status).toBe(409);
    await complete(owner, o.id, 'research');
    const confirmed = (await as(owner).post(`/${o.id}/steps/strategy/confirm`)).body.data.objective;
    expect(step(confirmed, 'strategy')).toMatchObject({ status: 'COMPLETED', staleBecause: null, output: { angle: 'cost' } });
    // Editing a finished decision is material by default; material:false opts out.
    const changed = (await as(owner).patch(`/${o.id}/steps/research`, { output: { facts: ['y'], researchSessionIds: ['r1'] } })).body.data.objective;
    expect(step(changed, 'strategy').status).toBe('NEEDS_REVIEW');
    await as(owner).post(`/${o.id}/steps/strategy/confirm`);
    const minor = (await as(owner).patch(`/${o.id}/steps/research`, { output: { facts: ['y', 'z'], researchSessionIds: ['r1'] }, material: false })).body.data.objective;
    expect(step(minor, 'strategy').status).toBe('COMPLETED');
  });

  it('refuses invalid moves with 409 and invalid input with 400', async () => {
    const o = await make(owner, 'LINKEDIN_CONTENT', 'Invalid moves');
    expect((await as(owner).post(`/${o.id}/actions`, { action: 'complete' })).status).toBe(409);
    expect((await as(owner).post(`/${o.id}/actions`, { action: 'restore' })).status).toBe(409);
    expect((await as(owner).post(`/${o.id}/actions`, { action: 'resume' })).status).toBe(409);
    expect((await as(owner).post(`/${o.id}/steps/measurement/complete`, {})).status).toBe(409);
    expect((await as(owner).post(`/${o.id}/steps/opportunity/skip`)).status).toBe(409);
    expect((await as(owner).post(`/${o.id}/steps/opportunity/reopen`)).status).toBe(409);
    expect((await as(owner).post(`/${o.id}/actions`, { action: 'explode' })).status).toBe(400);
    expect((await as(owner).post(`/${o.id}/steps/nope/start`)).status).toBe(404);
    expect((await as(owner).post(`/${o.id}/steps/BAD_ID!/start`)).status).toBe(400);
    expect((await as(owner).get('/not-an-id')).status).toBe(400);
    expect((await as(owner).post('/', { type: 'PODCAST', title: 'x' })).status).toBe(400);
    expect((await as(owner).post('/', { type: 'LINKEDIN_CONTENT', title: 'x', extra: 1 })).status).toBe(400);
    expect((await as(owner).post('/', { type: 'LINKEDIN_CONTENT' })).status).toBe(400);
    expect((await as(owner).post('/', { type: 'LINKEDIN_CONTENT', title: 'a'.repeat(161) })).status).toBe(400);
    expect((await as(owner).patch(`/${o.id}/steps/research`, {})).status).toBe(400);
    expect((await as(owner).patch(`/${o.id}/steps/research`, { output: { big: 'x'.repeat(40_000) } })).status).toBe(400);
    expect((await as(owner).patch(`/${o.id}/steps/research`, { output: { $where: 'x' } })).status).toBe(400);
    expect((await as(owner).get('/?limit=500')).status).toBe(400);
    // Skipping an optional step is allowed; completing the objective still needs the required ones.
    expect((await as(owner).post(`/${o.id}/steps/measurement/skip`)).status).toBe(200);
  });

  it('completes an objective once every required step is done', async () => {
    const o = await make(owner, 'LINKEDIN_CONTENT', 'Finish me');
    for (const id of ['opportunity', 'research', 'strategy', 'creation']) await complete(owner, o.id, id);
    // The optional Visual design step is skipped, not completed, so it does not hold up review.
    expect((await as(owner).post(`/${o.id}/steps/design/skip`)).status).toBe(200);
    // Made-up approvals and publications cannot finish a content workflow (see the approval integrity tests).
    expect((await as(owner).post(`/${o.id}/steps/review/complete`, { output: CRITERIA_OUTPUT.review })).status).toBe(409);
    // The engine's own completion rules are exercised on a version 1 record, which has no linked content to check.
    await ObjectiveInstanceModel.updateOne({ _id: o.id, organizationId: orgId }, { $set: { 'workflow.version': 1 } });
    for (const id of ['review', 'publishing']) await complete(owner, o.id, id);
    const finished = (await as(owner).post(`/${o.id}/actions`, { action: 'complete' })).body.data.objective;
    expect(finished).toMatchObject({ status: 'COMPLETED', progress: { percent: 100 } });
    expect(finished.completedAt).toBeTruthy();
    // Changing finished work reopens it instead of locking it.
    const reopened = (await as(owner).post(`/${o.id}/steps/creation/reopen`)).body.data.objective;
    expect(reopened.status).toBe('IN_PROGRESS');
    expect(reopened.completedAt).toBeTruthy();
    expect((await as(owner).get('/?lane=done')).body.data.items.map((i: any) => i.title)).not.toContain('Finish me');
  });
});

describe('evidence and deliverables', () => {
  it('attaches references without copying them and keeps them readable if the record disappears', async () => {
    const created = await owner.agent.post('/api/v1/intelligence/competitors').set(ORGANIZATION_HEADER, orgId).send({ name: 'Rival Housing Co' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const competitorId = created.body.data.competitor.id as string;
    const o = await make(owner, 'LINKEDIN_CONTENT', 'Evidence flow');

    const withRef = (await as(owner).post(`/${o.id}/steps/research/evidence`, { model: 'Competitor', refId: competitorId, label: 'Rival Housing Co profile' })).body.data.objective;
    expect(step(withRef, 'research').evidence[0]).toMatchObject({ model: 'Competitor', refId: competitorId, label: 'Rival Housing Co profile', exists: true });
    expect((await as(owner).post(`/${o.id}/steps/research/evidence`, { model: 'Competitor', refId: competitorId, label: 'dup' })).status).toBe(409);
    const withUrl = (await as(owner).post(`/${o.id}/evidence`, { model: 'URL', url: 'https://example.com/report', label: 'Market report' })).body.data.objective;
    expect(withUrl.evidence).toHaveLength(1);
    expect((await as(owner).post(`/${o.id}/evidence`, { model: 'NOTE', label: 'Note' })).status).toBe(400);
    expect((await as(owner).post(`/${o.id}/evidence`, { model: 'URL', url: 'javascript:alert(1)', label: 'x' })).status).toBe(400);

    // A record from another organization cannot be attached, and a missing one is a 404.
    const foreign = await outsider.agent.post('/api/v1/intelligence/competitors').set(ORGANIZATION_HEADER, otherOrg).send({ name: 'Foreign Rival' });
    expect((await as(owner).post(`/${o.id}/steps/research/evidence`, { model: 'Competitor', refId: foreign.body.data.competitor.id, label: 'Foreign' })).status).toBe(404);
    expect((await as(owner).post(`/${o.id}/steps/research/evidence`, { model: 'Strategy', refId: '0123456789abcdef01234567', label: 'Nope' })).status).toBe(404);

    await owner.agent.delete(`/api/v1/intelligence/competitors/${competitorId}`).set(ORGANIZATION_HEADER, orgId);
    const after = (await as(owner).get(`/${o.id}`)).body.data.objective;
    expect(step(after, 'research').evidence[0]).toMatchObject({ label: 'Rival Housing Co profile' });

    const evidenceId = step(withRef, 'research').evidence[0].id;
    const removed = (await as(owner).del(`/${o.id}/steps/research/evidence/${evidenceId}`)).body.data.objective;
    expect(step(removed, 'research').evidence).toHaveLength(0);
    expect((await as(owner).del(`/${o.id}/steps/research/evidence/${evidenceId}`)).status).toBe(404);
  });

  it('records deliverables as references', async () => {
    const o = await make(owner, 'REMOTION_VIDEO', 'Deliverables');
    const added = (await as(owner).post(`/${o.id}/deliverables`, { kind: 'SCRIPT', title: 'Script v1', stepId: 'script', url: 'https://example.com/script' })).body.data.objective;
    expect(added.deliverables[0]).toMatchObject({ kind: 'SCRIPT', title: 'Script v1', stepId: 'script', approval: 'NONE', ref: { model: 'URL', url: 'https://example.com/script' }, createdBy: 'Obj Owner' });
    expect((await as(owner).post(`/${o.id}/deliverables`, { kind: 'SCRIPT', title: 'x', stepId: 'nope' })).status).toBe(404);
    expect((await as(owner).post(`/${o.id}/deliverables`, { kind: 'SONG', title: 'x' })).status).toBe(400);
    expect((await as(owner).post(`/${o.id}/deliverables`, { kind: 'OTHER', title: 'x', model: 'ContentItem' })).status).toBe(400);
    const removed = (await as(owner).del(`/${o.id}/deliverables/${added.deliverables[0].id}`)).body.data.objective;
    expect(removed.deliverables).toEqual([]);
  });
});

describe('approvals', () => {
  it('records requests, decisions, feedback and revision history without executing anything', async () => {
    const o = await make(analyst, 'LINKEDIN_CONTENT', 'Needs approval');
    await complete(analyst, o.id, 'opportunity');
    const withDeliverable = (await as(analyst).post(`/${o.id}/deliverables`, { kind: 'BLOG_ARTICLE', title: 'Draft 1', stepId: 'creation' })).body.data.objective;
    const deliverableId = withDeliverable.deliverables[0].id as string;

    const requested = (await as(analyst).post(`/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId, note: 'Ready for you' })).body.data.objective;
    expect(requested).toMatchObject({ status: 'WAITING_REVIEW', pendingReviews: 1 });
    expect(requested.deliverables[0].approval).toBe('PENDING');
    expect(requested.reviews[0]).toMatchObject({ status: 'PENDING', revision: 1, requestNote: 'Ready for you', requestedBy: { name: 'Obj Analyst' }, subject: { kind: 'DELIVERABLE', label: 'Draft 1' }, canDecide: false, canWithdraw: true });
    // Work cannot change under a pending review, and the same subject cannot be requested twice.
    expect((await as(analyst).patch(`/${o.id}/steps/research`, { output: { x: 1 } })).status).toBe(409);
    expect((await as(analyst).post(`/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId })).status).toBe(409);

    const reviewId = requested.reviews[0].id as string;
    expect((await as(analyst).post(`/${o.id}/reviews/${reviewId}/decision`, { decision: 'APPROVE' })).status).toBe(403);
    expect((await as(viewer).post(`/${o.id}/reviews/${reviewId}/decision`, { decision: 'APPROVE' })).status).toBe(403);
    expect((await as(manager).post(`/${o.id}/reviews/${reviewId}/decision`, { decision: 'REJECT' })).status).toBe(400);

    const rejected = (await as(manager).post(`/${o.id}/reviews/${reviewId}/decision`, { decision: 'REJECT', comment: 'Add sources' })).body.data.objective;
    expect(rejected).toMatchObject({ status: 'IN_PROGRESS', pendingReviews: 0 });
    expect(rejected.deliverables[0].approval).toBe('REJECTED');
    expect(rejected.reviews[0]).toMatchObject({ status: 'REJECTED', comment: 'Add sources', reviewer: { name: 'Obj Manager' } });
    expect(rejected.reviews[0].reviewedAt).toBeTruthy();
    expect((await as(manager).post(`/${o.id}/reviews/${reviewId}/decision`, { decision: 'APPROVE' })).status).toBe(409);

    // A second request is revision 2; approving it records approval and nothing else.
    const again = (await as(analyst).post(`/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId })).body.data.objective;
    expect(again.reviews.map((r: any) => r.revision)).toEqual([1, 2]);
    const approved = (await as(manager).post(`/${o.id}/reviews/${again.reviews[1].id}/decision`, { decision: 'APPROVE', comment: 'Good' })).body.data.objective;
    // This deliverable is not the post the workflow requires, so its approval is recorded without approving the objective.
    expect(approved).toMatchObject({ status: 'IN_PROGRESS', pendingReviews: 0, readiness: { approved: false, requirements: [{ key: 'content', state: 'NOT_APPROVED' }] } });
    expect(approved.deliverables[0].approval).toBe('APPROVED');
    expect(approved.completedAt).toBeNull();
    expect(approved.steps.filter((s: any) => s.status === 'COMPLETED').map((s: any) => s.id)).toEqual(['opportunity']);
    expect(approved.deliverables[0].ref).toBeNull();

    // Reopening an earlier decision means an approval that rested on it no longer stands.
    const reopened = (await as(analyst).post(`/${o.id}/steps/opportunity/reopen`)).body.data.objective;
    expect(reopened.status).toBe('IN_PROGRESS');
    expect(reopened.deliverables[0].approval).toBe('NONE');
    expect(reopened.reviews.find((r: any) => r.status === 'APPROVED')).toBeTruthy();
  });

  it('lets the requester withdraw, and closing an objective withdraws what is pending', async () => {
    const o = await make(analyst, 'LINKEDIN_CONTENT', 'Withdraw');
    await as(analyst).post(`/${o.id}/steps/opportunity/start`);
    const asked = (await as(analyst).post(`/${o.id}/reviews`, { kind: 'STEP', stepId: 'opportunity' })).body.data.objective;
    expect((await as(analyst2).post(`/${o.id}/reviews/${asked.reviews[0].id}/withdraw`)).status).toBe(403);
    const back = (await as(analyst).post(`/${o.id}/reviews/${asked.reviews[0].id}/withdraw`)).body.data.objective;
    expect(back).toMatchObject({ status: 'IN_PROGRESS', pendingReviews: 0 });
    expect(back.reviews[0].status).toBe('WITHDRAWN');

    await as(analyst).post(`/${o.id}/reviews`, { kind: 'OBJECTIVE' });
    const cancelled = (await as(analyst).post(`/${o.id}/actions`, { action: 'cancel' })).body.data.objective;
    expect(cancelled).toMatchObject({ status: 'CANCELLED', pendingReviews: 0 });
    expect(cancelled.reviews.at(-1).status).toBe('WITHDRAWN');
  });

  it('flags a step that was sent back and refuses completing the objective until it is addressed', async () => {
    const o = await make(owner, 'LINKEDIN_CONTENT', 'Sent back');
    await complete(owner, o.id, 'opportunity');
    const asked = (await as(owner).post(`/${o.id}/reviews`, { kind: 'STEP', stepId: 'opportunity' })).body.data.objective;
    const out = (await as(manager).post(`/${o.id}/reviews/${asked.reviews[0].id}/decision`, { decision: 'REJECT', comment: 'Too vague' })).body.data.objective;
    expect(step(out, 'opportunity').staleBecause).toMatchObject({ reason: expect.stringContaining('Too vague') });
    expect(step(out, 'opportunity').status).toBe('COMPLETED');
    expect((await as(owner).post(`/${o.id}/steps/opportunity/confirm`)).status).toBe(200);
  });
});

describe('activity history', () => {
  it('records the important events in order, with who and when, and never the step contents', async () => {
    const o = await make(owner, 'LINKEDIN_CONTENT', 'History');
    const secret = 'sk-live-should-never-appear-in-history';
    await as(owner).post(`/${o.id}/steps/opportunity/start`);
    await as(owner).patch(`/${o.id}/steps/opportunity`, { output: { token: secret } });
    await complete(owner, o.id, 'opportunity');
    await as(owner).post(`/${o.id}/evidence`, { model: 'NOTE', label: 'Interview', note: 'private note' });
    await as(owner).post(`/${o.id}/actions`, { action: 'pause' });
    await as(owner).post(`/${o.id}/actions`, { action: 'resume' });
    const res = await as(owner).get(`/${o.id}/activity`);
    const types = res.body.data.items.map((i: any) => i.type) as string[];
    expect(types.at(-1)).toBe('CREATED');
    expect(types).toEqual(expect.arrayContaining(['STARTED', 'STEP_STARTED', 'STEP_SAVED', 'STEP_COMPLETED', 'EVIDENCE_ATTACHED', 'PAUSED', 'RESUMED']));
    expect(types[0]).toBe('RESUMED');
    expect(res.body.data.items[0].actor.name).toBe('Obj Owner');
    expect(JSON.stringify(res.body)).not.toContain(secret);
    expect(JSON.stringify(res.body)).not.toContain('private note');
    const first = (await as(owner).get(`/${o.id}/activity?limit=3`)).body.data;
    expect(first.items).toHaveLength(3);
    expect(first.nextBefore).toBeTruthy();
    const next = (await as(owner).get(`/${o.id}/activity?limit=50&before=${encodeURIComponent(first.nextBefore)}`)).body.data.items;
    expect(next.length).toBeGreaterThan(0);
    expect(next.every((i: any) => !first.items.some((f: any) => f.id === i.id))).toBe(true);
  });

  it('writes audit log entries for creation, transitions and reviews', async () => {
    for (const action of ['objective.create', 'objective.transition', 'objective.review', 'objective.update']) {
      const logs = await owner.agent.get(`/api/v1/audit-logs?action=${action}&limit=5`).set(ORGANIZATION_HEADER, orgId);
      expect(logs.body.data.auditLogs.length, action).toBeGreaterThan(0);
      expect(logs.body.data.auditLogs[0]).toMatchObject({ resourceType: 'ObjectiveInstance' });
    }
  });
});

describe('permissions', () => {
  it('uses existing permissions per objective type', async () => {
    // Analysts create content objectives but cannot create campaign objectives (campaigns:update).
    expect((await as(analyst).post('/', { type: 'LINKEDIN_CONTENT', title: 'By analyst' })).status).toBe(201);
    expect((await as(analyst).post('/', { type: 'META_CAMPAIGN', title: 'Nope' })).status).toBe(403);
    expect((await as(manager).post('/', { type: 'META_CAMPAIGN', title: 'By manager' })).status).toBe(201);
    // Viewers can read, never write.
    expect((await as(viewer).get('/?type=META_CAMPAIGN')).status).toBe(200);
    expect((await as(viewer).post('/', { type: 'LINKEDIN_CONTENT', title: 'No' })).status).toBe(403);
  });

  it('lets only the creator or a manager change an objective', async () => {
    const o = await make(analyst, 'LINKEDIN_CONTENT', 'Analyst owns this');
    expect((await as(analyst2).post(`/${o.id}/steps/opportunity/start`)).status).toBe(403);
    expect((await as(analyst2).patch(`/${o.id}`, { title: 'Hijack', version: 0 })).status).toBe(403);
    expect((await as(analyst2).post(`/${o.id}/actions`, { action: 'cancel' })).status).toBe(403);
    expect((await as(viewer).post(`/${o.id}/steps/opportunity/start`)).status).toBe(403);
    expect((await as(analyst2).get(`/${o.id}`)).status).toBe(200);
    const asViewer = (await as(viewer).get(`/${o.id}`)).body.data.objective;
    expect(asViewer.allowed).toMatchObject({ edit: false, actions: [], requestReview: false, review: false });
    expect((await as(manager).post(`/${o.id}/steps/opportunity/start`)).status).toBe(200);
    const asManager = (await as(manager).get(`/${o.id}`)).body.data.objective;
    expect(asManager.allowed.edit).toBe(true);
    expect(asManager.allowed.review).toBe(true);
  });

  it('hides objective types a role cannot read', async () => {
    const blog = await make(owner, 'LINKEDIN_CONTENT', 'Hidden from reps');
    const summary = (await as(rep).get('/summary')).body.data.types.map((t: any) => t.type);
    expect(summary).not.toContain('LINKEDIN_CONTENT');
    expect((await as(rep).get('/?type=LINKEDIN_CONTENT')).status).toBe(403);
    expect((await as(rep).get(`/${blog.id}`)).status).toBe(403);
    expect((await as(rep).get('/')).body.data.items.every((i: any) => i.type !== 'LINKEDIN_CONTENT')).toBe(true);
  });

  it('requires authentication and an organization', async () => {
    const anon = await buildAnon();
    expect(anon.status).toBe(401);
    expect((await owner.agent.get('/api/v1/objectives')).status).toBe(400);
  });
});

async function buildAnon() {
  const { default: request } = await import('supertest');
  return request(app).get('/api/v1/objectives').set(ORGANIZATION_HEADER, orgId);
}

describe('tenant isolation', () => {
  it('never lets another organization read or change an instance', async () => {
    const mine = await make(owner, 'LINKEDIN_CONTENT', 'Private to org one');
    // The outsider in their own organization sees nothing and gets 404 for foreign ids.
    expect((await as(outsider, otherOrg).get('/')).body.data.items).toEqual([]);
    for (const [method, path, body] of [
      ['get', `/${mine.id}`, undefined],
      ['patch', `/${mine.id}`, { title: 'x', version: 0 }],
      ['post', `/${mine.id}/actions`, { action: 'cancel' }],
      ['post', `/${mine.id}/steps/opportunity/start`, undefined],
      ['post', `/${mine.id}/reviews`, { kind: 'OBJECTIVE' }],
      ['get', `/${mine.id}/activity`, undefined],
      ['post', `/${mine.id}/evidence`, { model: 'NOTE', label: 'x', note: 'y' }],
    ] as const) {
      const res = await (as(outsider, otherOrg) as any)[method](path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    // Claiming another organization's header is refused at the membership check.
    expect((await as(outsider, orgId).get(`/${mine.id}`)).status).toBe(403);
    expect((await as(outsider, orgId).post('/', { type: 'LINKEDIN_CONTENT', title: 'x' })).status).toBe(403);
    const stored = await ObjectiveInstanceModel.findOne({ _id: mine.id, organizationId: orgId }).lean();
    expect(stored).toMatchObject({ title: 'Private to org one', status: 'DRAFT', version: 0 });
  });

  it('keeps summaries, reviews and activity per organization', async () => {
    const theirs = await make(outsider, 'LINKEDIN_CONTENT', 'Their blog', {}, otherOrg);
    const sum = (await as(outsider, otherOrg).get('/summary')).body.data.types.find((t: any) => t.type === 'LINKEDIN_CONTENT');
    expect(sum.active).toBe(1);
    expect(sum.recent[0].title).toBe('Their blog');
    expect(await ObjectiveActivityModel.countDocuments({ organizationId: orgId, objectiveId: theirs.id })).toBe(0);
    expect(await ObjectiveReviewModel.countDocuments({ organizationId: orgId, objectiveId: theirs.id })).toBe(0);
  });

  it('is a real tenant-guarded collection', async () => {
    await expect(ObjectiveInstanceModel.find({}).limit(1).exec()).rejects.toThrow(/Tenant guard/);
    await expect(ObjectiveActivityModel.countDocuments({}).exec()).rejects.toThrow(/Tenant guard/);
    await expect(ObjectiveReviewModel.find({}).exec()).rejects.toThrow(/Tenant guard/);
  });
});

describe('concurrency', () => {
  it('reports a conflict instead of overwriting a concurrent change', async () => {
    const o = await make(owner, 'LINKEDIN_CONTENT', 'Race');
    const results = await Promise.all([1, 2, 3, 4].map((n) => as(owner).patch(`/${o.id}/steps/research`, { output: { n } })));
    const codes = results.map((r) => r.status).sort();
    expect(codes.filter((c) => c === 200).length).toBeGreaterThanOrEqual(1);
    expect(codes.every((c) => c === 200 || c === 409)).toBe(true);
    const stored = await ObjectiveInstanceModel.findOne({ _id: o.id, organizationId: orgId }).lean();
    const research = stored!.steps.find((s) => s.id === 'research')!;
    expect(research.revision).toBe(codes.filter((c) => c === 200).length);
  });
});
