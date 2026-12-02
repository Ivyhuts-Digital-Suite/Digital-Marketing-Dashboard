/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are untyped JSON in these HTTP tests */
import { Types } from 'mongoose';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogModel } from '../../src/models';
import { ObjectiveActivityModel, ObjectiveInstanceModel, ObjectiveReviewModel } from '../../src/modules/objectives/models';
import { sourceAuthorizations, type Linked } from '../../src/modules/objectives/content-eligibility';
import type { TestUser } from '../helpers';

interface Client {
  get: (p: string) => PromiseLike<{ status: number; body: any }>;
  post: (p: string, b?: unknown) => PromiseLike<{ status: number; body: any }>;
  patch: (p: string, b?: unknown) => PromiseLike<{ status: number; body: any }>;
  del: (p: string) => PromiseLike<{ status: number; body: any }>;
}

interface Harness {
  noun: 'article' | 'post' | 'video';
  /** The type's own API prefix. */
  base: string;
  kind: 'BLOG_ARTICLE' | 'POST' | 'VIDEO_RENDER';
  pending: string;
  /** The status a withdrawn request or a reopened artifact returns to. */
  editable: string;
  orgId: () => string;
  otherOrg: () => string;
  users: () => { analyst: TestUser; manager: TestUser; viewer: TestUser; outsider: TestUser };
  as: (u: TestUser, org?: string) => Client;
  /** An objective whose artifact is ready to be submitted for review. */
  ready: () => Promise<{ id: string }>;
  artifactStatus: (id: string) => Promise<string>;
  /** Acts on the artifact in its own studio (Content Studio or Video production), not through the objective. */
  studio: (id: string, action: 'submit' | 'send_back') => Promise<void>;
  /** What a reviewer must do before an approval is accepted (the video checklist). */
  prepareDecision: (id: string) => Promise<void>;
  /** A material change to an artifact that is editable again. */
  revise: (id: string) => Promise<void>;
  publish: (id: string) => Promise<{ status: number; body: any }>;
  /** Run before each test (the video types clear earlier renders so the monthly render limit is not what is tested). */
  reset?: () => Promise<unknown>;
  /** Changes made to an approved artifact outside the objective (a studio action); each must outdate the approval at once. */
  outside: Array<{ name: string; run: (id: string) => Promise<void> }>;
  /** Changes the stored record directly, like data left behind from before approvals were kept in step. */
  drift: (id: string) => Promise<void>;
  /** Approves the submitted artifact in its own studio, without any objective decision. */
  studioApprove: (id: string) => Promise<void>;
  /** The artifact record(s) other work would link to. */
  records: (id: string) => Promise<Linked[]>;
}

/** The approval rules shared by the objectives whose approval covers one article, post or video. */
export function describeApprovalIntegrity(h: Harness) {
  describe(`approval integrity: the approval covers the ${h.noun} that was submitted, and nothing else`, () => {
    let analyst: TestUser;
    let manager: TestUser;
    let viewer: TestUser;
    let outsider: TestUser;
    beforeAll(() => ({ analyst, manager, viewer, outsider } = h.users()));
    beforeEach(async () => {
      await h.reset?.();
    });

    const org = () => new Types.ObjectId(h.orgId());
    const objective = async (id: string) => (await h.as(analyst).get(`/objectives/${id}`)).body.data.objective;
    const step = (o: any, id: string) => o.steps.find((s: any) => s.id === id);
    const mine = (o: any) => o.deliverables.find((d: any) => d.kind === h.kind);
    const stored = async (id: string) => (await ObjectiveInstanceModel.findOne({ _id: id, organizationId: org() }).lean<any>())!;
    const storedApproval = async (id: string) => ({ deliverable: mine(await stored(id)).approval, recorded: step(await stored(id), 'review').output.approval ?? null });
    const activity = (id: string) => ObjectiveActivityModel.find({ organizationId: org(), objectiveId: new Types.ObjectId(id) }).sort({ createdAt: 1, _id: 1 }).lean<Array<{ type: string; summary: string; actorId: Types.ObjectId | null }>>();
    const requestReview = async (id: string) => {
      const r = await h.as(analyst).post(`/${h.base}/${id}/review/request`, {});
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return pendingReview(id);
    };
    const pendingReview = async (id: string) => (await objective(id)).reviews.find((r: any) => r.status === 'PENDING').id as string;
    const decide = (u: TestUser, id: string, reviewId: string, decision: 'APPROVE' | 'REJECT' = 'APPROVE', extra: Record<string, unknown> = {}) =>
      h.as(u).post(`/objectives/${id}/reviews/${reviewId}/decision`, { decision, ...(decision === 'REJECT' && { comment: 'Not yet' }), ...extra });
    const approve = async (id: string) => {
      const reviewId = await requestReview(id);
      await h.prepareDecision(id);
      const r = await decide(manager, id, reviewId);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return reviewId;
    };
    const askFor = async (id: string, deliverableId: string) => {
      const r = await h.as(analyst).post(`/objectives/${id}/reviews`, { kind: 'DELIVERABLE', deliverableId });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return pendingReview(id);
    };
    const addDeliverable = async (id: string, body: Record<string, unknown>) => {
      const r = await h.as(analyst).post(`/objectives/${id}/deliverables`, body);
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.data.objective.deliverables.at(-1).id as string;
    };
    const strategyDeliverable = (id: string) => addDeliverable(id, { kind: 'OTHER', title: 'Plan under review', stepId: 'strategy' });
    const changeStrategy = async (id: string) => {
      const out = step(await objective(id), 'strategy').output;
      const r = await h.as(analyst).patch(`/objectives/${id}/steps/strategy`, { output: { ...out, strategy: { ...out.strategy, angle: `A different angle ${Date.now()}` } } });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    };
    /** Marks the steps before the review as done, so completion depends on the approval alone. */
    const finishEarlier = async (id: string) => {
      const o = await stored(id);
      const upTo = o.steps.findIndex((s: any) => s.id === 'review');
      await ObjectiveInstanceModel.updateOne({ _id: id, organizationId: org() }, { $set: Object.fromEntries(Array.from({ length: upTo }, (_, i) => [`steps.${i}.status`, 'COMPLETED'])) });
    };
    const complete = (id: string, stepId: string, output?: unknown) => h.as(manager).post(`/objectives/${id}/steps/${stepId}/complete`, output ? { output } : {});

    it('a decision about the strategy, or any other deliverable or step, never moves the artifact', async () => {
      const o = await h.ready();
      const others = [await strategyDeliverable(o.id), ...(await objective(o.id)).deliverables.filter((d: any) => d.kind === 'SCRIPT').map((d: any) => d.id)];
      // The artifact is waiting in its own studio while something else is decided on the objective.
      const first = others[0]!;
      const reviews: string[] = [await askFor(o.id, first)];
      await h.studio(o.id, 'submit');
      for (const [i, deliverableId] of others.entries()) {
        const reviewId = i === 0 ? reviews[0]! : await askFor(o.id, deliverableId);
        const r = await decide(manager, o.id, reviewId);
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        expect(await h.artifactStatus(o.id)).toBe(h.pending);
      }
      const sentBack = await askFor(o.id, first);
      expect((await decide(manager, o.id, sentBack, 'REJECT')).status).toBe(200);
      expect(await h.artifactStatus(o.id)).toBe(h.pending);
      const stepReview = await h.as(analyst).post(`/objectives/${o.id}/reviews`, { kind: 'STEP', stepId: 'strategy' });
      if (stepReview.status === 201) expect((await decide(manager, o.id, await pendingReview(o.id))).status).toBe(200);
      expect(await h.artifactStatus(o.id)).toBe(h.pending);
      expect(await storedApproval(o.id)).toEqual({ deliverable: 'NONE', recorded: null });
      await finishEarlier(o.id);
      expect((await complete(o.id, 'review')).body.error.message).toMatch(/not been approved in its current form/);
      expect((await h.publish(o.id)).status).toBe(409);
    });

    it('refuses review decisions that are forged, borrowed, unauthorized or cross-organization', async () => {
      const o = await h.ready();
      const other = await h.ready();
      const reviewId = await requestReview(o.id);
      const otherReview = await requestReview(other.id);
      await h.prepareDecision(o.id);
      expect((await decide(manager, o.id, new Types.ObjectId().toString())).status).toBe(404);
      expect((await decide(manager, o.id, otherReview)).status).toBe(404);
      expect((await decide(analyst, o.id, reviewId)).status).toBe(403);
      expect((await decide(viewer, o.id, reviewId)).status).toBe(403);
      expect((await h.as(outsider, h.otherOrg()).post(`/objectives/${o.id}/reviews/${reviewId}/decision`, { decision: 'APPROVE' })).status).toBe(404);
      expect([403, 404]).toContain((await h.as(outsider).post(`/objectives/${o.id}/reviews/${reviewId}/decision`, { decision: 'APPROVE' })).status);
      // The reviewer, status and subject cannot be chosen by the request.
      for (const extra of [{ reviewer: String(analyst.user.id) }, { status: 'APPROVED' }, { subject: { deliverableId: mine(await objective(o.id)).id } }]) expect((await decide(manager, o.id, reviewId, 'APPROVE', extra)).status).toBe(400);
      expect((await h.as(analyst).post(`/objectives/${o.id}/reviews`, { kind: 'DELIVERABLE', deliverableId: 'abcdef123456' })).status).toBe(409);
      expect(await h.artifactStatus(o.id)).toBe(h.pending);
      expect(await h.artifactStatus(other.id)).toBe(h.pending);
      expect(await ObjectiveReviewModel.countDocuments({ organizationId: org(), objectiveId: { $in: [new Types.ObjectId(o.id), new Types.ObjectId(other.id)] }, status: 'PENDING' })).toBe(2);
      const ok = await decide(manager, o.id, reviewId);
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect((await decide(manager, o.id, reviewId)).status).toBe(409);
      const record = await ObjectiveReviewModel.findOne({ organizationId: org(), _id: new Types.ObjectId(reviewId) }).lean<any>();
      expect(record).toMatchObject({ status: 'APPROVED', reviewer: new Types.ObjectId(manager.user.id) });
      expect(record.reviewedAt).toBeTruthy();
      // Deciding one objective's review does nothing to the other.
      expect(await h.artifactStatus(other.id)).toBe(h.pending);
    });

    it('cannot be bypassed through the generic objective endpoints', async () => {
      const o = await h.ready();
      await finishEarlier(o.id);
      const forged = { approval: { approvedAt: new Date().toISOString(), reviewer: 'Someone' } };
      expect((await h.as(analyst).patch(`/objectives/${o.id}/steps/review`, { output: forged })).status).toBe(409);
      expect((await complete(o.id, 'review', forged)).status).toBe(409);
      expect((await h.as(analyst).patch(`/objectives/${o.id}/steps/publishing`, { output: { publication: { url: 'https://example.test/x' } } })).status).toBe(409);
      expect((await complete(o.id, 'publishing', { publication: { url: 'https://example.test/x' } })).status).toBe(409);
      expect(await storedApproval(o.id)).toEqual({ deliverable: 'NONE', recorded: null });
      // Reviewing the real artifact without submitting it, a made-up record, or a record that does not exist.
      const unsubmitted = await askFor(o.id, mine(await objective(o.id)).id);
      await h.prepareDecision(o.id).catch(() => undefined);
      expect((await decide(manager, o.id, unsubmitted)).status).toBeGreaterThanOrEqual(400);
      expect((await decide(manager, o.id, unsubmitted, 'REJECT')).status).toBe(200);
      for (const extra of [{}, { url: 'https://example.test/other' }]) {
        const fake = await askFor(o.id, await addDeliverable(o.id, { kind: h.kind, title: 'Not the artifact', ...extra }));
        const r = await decide(manager, o.id, fake);
        expect(r.status, JSON.stringify(r.body)).toBe(409);
        expect(r.body.error.message).toMatch(/no longer available/);
        expect((await decide(manager, o.id, fake, 'REJECT')).status).toBe(200);
      }
      expect((await h.as(analyst).post(`/objectives/${o.id}/deliverables`, { kind: h.kind, title: 'Missing', model: 'ContentItem', refId: new Types.ObjectId().toString() })).status).toBe(404);
      expect((await complete(o.id, 'review')).status).toBe(409);
      expect(await h.artifactStatus(o.id)).not.toBe('APPROVED');
    });

    it('does not approve a revision submitted after the review was requested', async () => {
      const o = await h.ready();
      const reviewId = await requestReview(o.id);
      await h.studio(o.id, 'send_back');
      await h.prepareDecision(o.id).catch(() => undefined);
      expect((await decide(manager, o.id, reviewId)).status).toBeGreaterThanOrEqual(400);
      await h.revise(o.id);
      await h.studio(o.id, 'submit');
      await h.prepareDecision(o.id);
      const stale = await decide(manager, o.id, reviewId);
      expect(stale.status, JSON.stringify(stale.body)).toBe(409);
      expect(stale.body.error.message).toMatch(/changed after this review was requested/);
      expect(await h.artifactStatus(o.id)).toBe(h.pending);
      expect(await storedApproval(o.id)).toEqual({ deliverable: 'PENDING', recorded: null });
      expect((await h.as(analyst).post(`/objectives/${o.id}/reviews/${reviewId}/withdraw`, {})).status).toBe(200);
    });

    it('records an approval, withdraws it everywhere when the artifact is reopened, and covers the new revision only after a new review', async () => {
      const o = await h.ready();
      await finishEarlier(o.id);
      const first = await approve(o.id);
      expect(await h.artifactStatus(o.id)).toBe('APPROVED');
      const approvedView = await objective(o.id);
      expect(approvedView.status).toBe('APPROVED');
      expect(mine(approvedView).approval).toBe('APPROVED');
      expect(step(approvedView, 'review').output.approval).toMatchObject({ reviewer: expect.any(String) });
      expect((await complete(o.id, 'review')).status).toBe(200);
      // Reading it again, from either page, changes nothing.
      expect((await h.as(analyst).get(`/${h.base}/${o.id}/publishing`)).body.data.checks.find((c: any) => c.id === 'approved').ok).toBe(true);
      expect(mine(await objective(o.id)).approval).toBe('APPROVED');
      const versionBefore = (await stored(o.id)).version;
      await objective(o.id);
      expect((await stored(o.id)).version).toBe(versionBefore);

      expect((await h.as(manager).post(`/${h.base}/${o.id}/review/reopen`)).status).toBe(200);
      // Checked in the database: nothing had to be opened for the objective to follow.
      expect(await storedApproval(o.id)).toEqual({ deliverable: 'NONE', recorded: null });
      const reopened = await stored(o.id);
      expect(reopened.status).toBe('IN_PROGRESS');
      expect(step(reopened, 'review').status).toBe('IN_PROGRESS');
      expect(step(reopened, 'review').history.some((x: any) => x.output.approval)).toBe(true);
      expect((await complete(o.id, 'review')).status).toBe(409);
      expect((await h.publish(o.id)).status).toBe(409);
      const invalidated = (await activity(o.id)).filter((a) => a.type === 'APPROVAL_INVALIDATED');
      expect(invalidated).toHaveLength(1);
      expect(invalidated[0]).toMatchObject({ actorId: new Types.ObjectId(manager.user.id), summary: expect.stringContaining('no longer stands') });
      const audit = await AuditLogModel.find({ organizationId: org(), resourceId: o.id }).lean<Array<{ metadata?: { event?: string } }>>();
      expect(audit.map((x) => x.metadata?.event)).toContain('invalidated');

      await h.revise(o.id);
      const second = await approve(o.id);
      expect(second).not.toBe(first);
      const again = await objective(o.id);
      expect(mine(again).approval).toBe('APPROVED');
      expect(again.reviews.filter((r: any) => r.subject.deliverableId === mine(again).id).map((r: any) => [r.revision, r.status])).toEqual([[1, 'APPROVED'], [2, 'APPROVED']]);
      expect((await complete(o.id, 'review')).status).toBe(200);
      const published = await h.publish(o.id);
      expect(published.status, JSON.stringify(published.body)).toBeLessThan(300);
      expect((await complete(o.id, 'publishing')).status).toBe(200);
      expect(mine(await objective(o.id)).approval).toBe('APPROVED');

      const history = await activity(o.id);
      const order = history.map((a) => a.type).filter((t) => ['REVIEW_REQUESTED', 'REVIEW_APPROVED', 'APPROVAL_INVALIDATED'].includes(t));
      expect(order).toEqual(['REVIEW_REQUESTED', 'REVIEW_APPROVED', 'APPROVAL_INVALIDATED', 'REVIEW_REQUESTED', 'REVIEW_APPROVED']);
      const decisions = history.filter((a) => a.type === 'REVIEW_APPROVED');
      expect(decisions.map((a) => String(a.actorId))).toEqual([manager.user.id, manager.user.id]);
      expect(decisions[1]!.summary).toContain(`${h.kind.toLowerCase().replace(/_/g, ' ')}, revision 2`);
    });

    for (const change of h.outside) {
      it(`follows ${change.name} without any objective page being opened`, async () => {
        const o = await h.ready();
        await finishEarlier(o.id);
        await approve(o.id);
        expect((await complete(o.id, 'review')).status).toBe(200);
        await change.run(o.id);
        expect(await storedApproval(o.id)).toEqual({ deliverable: 'NONE', recorded: null });
        expect((await stored(o.id)).status).toBe('IN_PROGRESS');
        expect(step(await stored(o.id), 'review').status).toBe('IN_PROGRESS');
        expect((await complete(o.id, 'review')).status).toBe(409);
        expect((await activity(o.id)).filter((a) => a.type === 'APPROVAL_INVALIDATED')).toHaveLength(1);
      });
    }

    it('corrects an already outdated approval when the objective itself is opened, as a system entry', async () => {
      const o = await h.ready();
      await approve(o.id);
      await h.drift(o.id);
      expect((await storedApproval(o.id)).deliverable).toBe('APPROVED');
      const view = await objective(o.id);
      expect(mine(view).approval).toBe('NONE');
      expect(step(view, 'review').output.approval ?? null).toBeNull();
      expect(view.status).toBe('IN_PROGRESS');
      expect(view.reviews.map((r: any) => r.status)).toEqual(['APPROVED']);
      expect((await activity(o.id)).find((a) => a.type === 'APPROVAL_INVALIDATED')).toMatchObject({ actorId: null });
    });

    it('drops the approval when the work it rested on changes, and a reviewed plan when the plan changes', async () => {
      const o = await h.ready();
      const plan = await strategyDeliverable(o.id);
      expect((await decide(manager, o.id, await askFor(o.id, plan))).status).toBe(200);
      const deliverable = async (id: string) => (await objective(o.id)).deliverables.find((d: any) => d.id === id);
      expect((await deliverable(plan)).approval).toBe('APPROVED');
      await changeStrategy(o.id);
      expect((await deliverable(plan)).approval).toBe('NONE');

      await finishEarlier(o.id);
      await approve(o.id);
      expect((await complete(o.id, 'review')).status).toBe(200);
      await changeStrategy(o.id);
      expect(await storedApproval(o.id)).toEqual({ deliverable: 'NONE', recorded: null });
      expect(step(await objective(o.id), 'review').status).toBe('NEEDS_REVIEW');
      expect((await h.as(manager).post(`/objectives/${o.id}/steps/review/confirm`)).status).toBe(409);
      expect((await h.publish(o.id)).status).toBe(409);
      expect((await h.as(analyst).get(`/${h.base}/${o.id}/publishing`)).body.data.checks.find((c: any) => c.id === 'approved').ok).toBe(false);
    });

    it('does not keep an approval whose deliverable was removed', async () => {
      const o = await h.ready();
      await approve(o.id);
      const r = await h.as(analyst).del(`/objectives/${o.id}/deliverables/${mine(await objective(o.id)).id}`);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(step(await stored(o.id), 'review').output.approval ?? null).toBeNull();
      expect((await h.publish(o.id)).status).toBe(409);
    });

    const readiness = (o: any) => [o.status, o.readiness.approved, o.readiness.requirements.map((r: any) => r.state)];
    const listed = async (id: string) => (await h.as(analyst).get('/objectives?lane=all&limit=50')).body.data.items.find((x: any) => x.id === id)?.status;
    const authorization = async (id: string, orgId = h.orgId()) => {
      const records = await h.records(id);
      const found = await sourceAuthorizations(new Types.ObjectId(orgId), records);
      return records.map((r) => found.get(String(r._id)));
    };

    it('reads as approved only while the required approval holds, never because something else was approved', async () => {
      const o = await h.ready();
      const plan = await strategyDeliverable(o.id);
      const planReview = await askFor(o.id, plan);
      expect(readiness(await objective(o.id))).toEqual(['WAITING_REVIEW', false, ['NOT_APPROVED']]);
      const decided = await decide(manager, o.id, planReview);
      expect(readiness(decided.body.data.objective)).toEqual(['IN_PROGRESS', false, ['NOT_APPROVED']]);
      expect(await listed(o.id)).toBe('IN_PROGRESS');

      const first = await requestReview(o.id);
      expect(readiness(await objective(o.id))).toEqual(['WAITING_REVIEW', false, ['PENDING']]);
      expect((await decide(manager, o.id, first, 'REJECT')).status).toBe(200);
      expect(readiness(await objective(o.id))).toEqual(['IN_PROGRESS', false, ['REJECTED']]);

      await h.revise(o.id);
      await approve(o.id);
      expect(readiness(await objective(o.id))).toEqual(['APPROVED', true, ['APPROVED']]);
      expect(await listed(o.id)).toBe('APPROVED');
      expect((await h.as(manager).post(`/${h.base}/${o.id}/review/reopen`)).status).toBe(200);
      expect(readiness(await objective(o.id))).toEqual(['IN_PROGRESS', false, ['OUTDATED']]);
      expect(await listed(o.id)).toBe('IN_PROGRESS');
    });

    it('does not show a stored approved status that no longer holds', async () => {
      const o = await h.ready();
      await approve(o.id);
      await h.drift(o.id);
      expect(readiness(await objective(o.id))).toEqual(['IN_PROGRESS', false, ['OUTDATED']]);
      expect(await listed(o.id)).toBe('IN_PROGRESS');
    });

    it('keeps studio approval apart from the objective approval that other work relies on', async () => {
      const o = await h.ready();
      const other = await h.ready();
      await h.studio(o.id, 'submit');
      await h.studioApprove(o.id);
      expect(await h.artifactStatus(o.id)).toBe('APPROVED');
      expect(readiness(await objective(o.id))).toEqual(['IN_PROGRESS', false, ['NOT_APPROVED']]);
      for (const a of await authorization(o.id)) expect(a).toMatchObject({ eligible: false, reason: expect.stringContaining('has not been approved in that objective'), objective: { id: o.id } });
      expect((await h.publish(o.id)).status).toBe(409);

      if (h.kind === 'VIDEO_RENDER') expect((await h.as(manager).post(`/${h.base}/${o.id}/review/reopen`)).status).toBe(200);
      await approve(o.id);
      for (const a of await authorization(o.id)) expect(a).toMatchObject({ eligible: true, reason: null });
      // The approval belongs to its own objective and organization.
      for (const a of await authorization(other.id)) expect(a!.eligible).toBe(false);
      for (const a of await authorization(o.id, h.otherOrg())) expect(a).toMatchObject({ eligible: false, objective: null });

      expect((await h.as(manager).post(`/${h.base}/${o.id}/review/reopen`)).status).toBe(200);
      for (const a of await authorization(o.id)) expect(a!.eligible).toBe(false);
    });

    it('withdraws the content from reuse when the work behind it changes or its objective is cancelled', async () => {
      const o = await h.ready();
      await finishEarlier(o.id);
      await approve(o.id);
      await changeStrategy(o.id);
      for (const a of await authorization(o.id)) expect(a).toMatchObject({ eligible: false });
      const second = await h.ready();
      await approve(second.id);
      expect((await h.as(analyst).post(`/objectives/${second.id}/actions`, { action: 'cancel' })).status).toBe(200);
      for (const a of await authorization(second.id)) expect(a).toMatchObject({ eligible: false, reason: expect.stringContaining('cancelled') });
    });

    it('returns the artifact for editing when closing the objective withdraws its review', async () => {
      const o = await h.ready();
      await requestReview(o.id);
      expect((await h.as(analyst).post(`/objectives/${o.id}/actions`, { action: 'cancel' })).status).toBe(200);
      expect(await h.artifactStatus(o.id)).toBe(h.editable);
      expect((await activity(o.id)).filter((a) => a.type === 'REVIEW_WITHDRAWN')).toHaveLength(1);
    });
  });
}
