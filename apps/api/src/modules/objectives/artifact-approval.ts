import { Types } from 'mongoose';
import type { ApprovalReadiness, DeliverableKind, ObjectiveType } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import { Errors } from '../../lib/errors';
import { stable } from './engine';
import { ObjectiveReviewModel } from './models';
import { ObjectiveService, type Actor, type ReviewDecisionEvent } from './objective.service';

/**
 * What an approval of a content objective covers: one artifact (the article, the post or the video), in the form it was
 * submitted for that review request. Reviews of anything else (strategy, script, brief, a step) never touch it. The
 * source of truth stays where it was: the artifact's own status and submission history, and the objective's review records.
 */
export interface Artifact {
  /** The record the artifact deliverable points at. */
  refId: string;
  /** The record is in an approved state. */
  approved: boolean;
  /** Submitted and waiting for a decision. */
  pending: boolean;
  /** When it was last submitted for review. Changing it at all requires leaving review and submitting again. */
  submittedAt: Date | null;
  /** A publication is recorded on the record itself. */
  published: boolean;
}

export interface ArtifactApproval {
  type: ObjectiveType;
  kind: DeliverableKind;
  noun: 'article' | 'post' | 'video';
  /** Workflows older than this have no linked artifact: their reviews work as they always did. */
  minDecisionVersion: number;
  load(actor: Actor, objectiveId: string): Promise<Artifact | null>;
  /** Type-specific conditions for approving; throws to refuse. */
  check(actor: Actor, objectiveId: string): Promise<void>;
  /** Mirrors a decision onto the artifact. */
  decided(e: Pick<ReviewDecisionEvent, 'objectiveId' | 'outcome' | 'comment' | 'actor'>): Promise<void>;
}

/** The first workflow version whose review and publishing steps are about a linked artifact. */
const LINKED_VERSION = 2;

type Tracked = Array<{ id: string; kind: string; approval: string; ref: { refId: unknown } | null }>;
const latestDecision = (org: Types.ObjectId, objectiveId: string, deliverableIds: string[]) =>
  ObjectiveReviewModel.findOne({ organizationId: org, objectiveId: new Types.ObjectId(objectiveId), 'subject.deliverableId': { $in: deliverableIds }, status: { $in: ['APPROVED', 'REJECTED'] } })
    .sort({ requestedAt: -1, _id: -1 })
    .lean<{ status: string; requestedAt: Date }>();

/**
 * The state of an objective's approval of its artifact. APPROVED means: the artifact is approved, its deliverable is
 * approved, the latest decision on it is an approval, and it was not submitted again after that request.
 */
export async function artifactApprovalState(org: Types.ObjectId, objectiveId: string, deliverables: Tracked, kind: DeliverableKind, a: Artifact | null): Promise<ApprovalReadiness> {
  const mine = deliverables.filter((x) => x.kind === kind);
  if (mine.some((x) => x.approval === 'PENDING')) return 'PENDING';
  if (!mine.length) return 'NOT_APPROVED';
  const latest = await latestDecision(org, objectiveId, mine.map((x) => x.id));
  if (!latest) return 'NOT_APPROVED';
  if (latest.status === 'REJECTED') return 'REJECTED';
  const current = a ? mine.filter((x) => x.ref && String(x.ref.refId) === a.refId) : [];
  const holds = Boolean(a?.approved && a.submittedAt && current.some((x) => x.approval === 'APPROVED') && a.submittedAt <= latest.requestedAt);
  return holds ? 'APPROVED' : 'OUTDATED';
}

export class ArtifactApprovals {
  private static readonly byType = new Map<ObjectiveType, ArtifactApproval>();
  private static installed = false;

  constructor(private readonly objectives: ObjectiveService) {}

  /** Called once per objective type, by the module that owns it. */
  register(def: ArtifactApproval) {
    if (ArtifactApprovals.byType.has(def.type)) return;
    ArtifactApprovals.byType.set(def.type, def);
    this.provideReadiness(def);
    if (ArtifactApprovals.installed) return;
    ArtifactApprovals.installed = true;
    const defs = ArtifactApprovals.byType;

    ObjectiveService.approvalGuards.push(async (e) => {
      const d = defs.get(e.type);
      if (!d || e.subject.kind !== 'DELIVERABLE') return;
      const o = await this.objectives.get(e.actor, e.objectiveId);
      const target = this.artifactDeliverable(d, o, e.subject.deliverableId);
      if (!target) return;
      const a = await d.load(e.actor, e.objectiveId);
      // An older objective may track a deliverable with no linked record behind it: nothing to bind the decision to.
      if (!a && o.workflow.version < LINKED_VERSION) return;
      if (!a || a.refId !== target.ref?.refId) throw Errors.conflict(`The ${d.noun} this review is about is no longer available.`);
      await d.check(e.actor, e.objectiveId);
      if (!a.pending && !a.approved) throw Errors.conflict(`The ${d.noun} is not waiting for review. Withdraw this request and ask for a review again.`);
      if (!a.submittedAt || a.submittedAt > e.requestedAt) throw Errors.conflict(`The ${d.noun} changed after this review was requested. Withdraw the request and ask for a review again.`);
    });

    ObjectiveService.reviewListeners.push(async (e) => {
      const d = defs.get(e.type);
      if (!d || e.subject.kind !== 'DELIVERABLE') return;
      const o = await this.objectives.get(e.actor, e.objectiveId);
      if (!this.artifactDeliverable(d, o, e.subject.deliverableId)) return;
      try {
        // An approval that lost a race with a resubmission is not copied onto the newer artifact.
        const a = e.outcome === 'approved' ? await d.load(e.actor, e.objectiveId) : null;
        if (!a?.submittedAt || a.submittedAt <= e.requestedAt) await d.decided(e);
      } finally {
        if (e.outcome === 'approved') await this.reconcile(e.actor, e.objectiveId, { decided: true });
      }
    });

    ObjectiveService.withdrawalListeners.push(async (e) => {
      const d = defs.get(e.type);
      if (!d || !e.deliverableIds.length) return;
      const o = await this.objectives.get(e.actor, e.objectiveId);
      if (e.deliverableIds.some((id) => this.artifactDeliverable(d, o, id))) await d.decided({ objectiveId: e.objectiveId, outcome: 'withdrawn', comment: e.comment, actor: e.actor });
    });

    ObjectiveService.completionGuards.push(async (e) => {
      const d = defs.get(e.type);
      if (!d || (e.stepId !== 'review' && e.stepId !== 'publishing')) return;
      const o = await this.objectives.get(e.actor, e.objectiveId);
      if (o.workflow.version < LINKED_VERSION) return;
      const a = await d.load(e.actor, e.objectiveId);
      if (!(await this.covers(d, e.actor, o, a))) throw Errors.conflict(`The ${d.noun} has not been approved in its current form. Ask for a review first.`);
      if (e.stepId === 'publishing' && !a!.published) throw Errors.conflict(`Record where the approved ${d.noun} was published first.`);
    });

    ObjectiveService.outputGuards.push((doc, step, output) => {
      if (!defs.has(doc.type) || doc.workflow.version < LINKED_VERSION) return;
      const key = step.id === 'review' ? 'approval' : step.id === 'publishing' ? 'publication' : null;
      if (!key || !(key in output) || stable(output[key]) === stable(step.output[key])) return;
      throw Errors.conflict(key === 'approval' ? 'The content has not been approved in its current form: an approval is recorded only by a review decision.' : 'A publication is recorded from the publishing view, not written into the step.');
    });

    ObjectiveService.readReconcilers.push((actor, id) => this.reconcile(actor, id, { bySystem: true }));
  }

  private provideReadiness(def: ArtifactApproval) {
    ObjectiveService.readinessProviders.set(def.type, async (org, doc) => {
      const objectiveId = String(doc._id);
      const a = await def.load({ tenant: { organizationId: org } } as Actor, objectiveId);
      return { content: await artifactApprovalState(org, objectiveId, doc.deliverables, def.kind, a) };
    });
  }

  private artifactDeliverable(d: ArtifactApproval, o: ObjectiveDto, deliverableId: string | null) {
    if (o.workflow.version < d.minDecisionVersion) return null;
    return o.deliverables.find((x) => x.id === deliverableId && x.kind === d.kind) ?? null;
  }

  /** The latest decision on this artifact approved it, and it has not been submitted again or changed since. */
  private async covers(d: ArtifactApproval, actor: Actor, o: ObjectiveDto, a: Artifact | null): Promise<boolean> {
    return (await artifactApprovalState(actor.tenant.organizationId, o.id, o.deliverables, d.kind, a)) === 'APPROVED';
  }

  /** Whether the objective's approval covers its artifact as it is now. Older workflows rely on the record's own status. */
  async holds(actor: Actor, objectiveId: string): Promise<boolean> {
    const o = await this.objectives.get(actor, objectiveId);
    const d = ArtifactApprovals.byType.get(o.type);
    if (!d) return false;
    const a = await d.load(actor, objectiveId);
    return o.workflow.version < LINKED_VERSION ? Boolean(a?.approved) : this.covers(d, actor, o, a);
  }

  /** Withdraws an approval the objective still claims although it no longer covers the artifact. */
  async reconcile(actor: Actor, objectiveId: string, options: { bySystem?: boolean; decided?: boolean } = {}): Promise<void> {
    const o = await this.objectives.get(actor, objectiveId);
    const d = ArtifactApprovals.byType.get(o.type);
    if (!d || o.workflow.version < LINKED_VERSION) return;
    const mine = o.deliverables.filter((x) => x.kind === d.kind);
    // A request that is still open is the current state; its decision will settle this.
    if (mine.some((x) => x.approval === 'PENDING')) return;
    const recorded = Boolean(o.steps.find((s) => s.id === 'review')?.output.approval);
    if (!recorded && !mine.some((x) => x.approval === 'APPROVED')) return;
    const a = await d.load(actor, objectiveId);
    if (await this.covers(d, actor, o, a)) return;
    if (!options.decided && a?.pending && a.submittedAt) {
      // A decision recorded a moment ago may not have reached the artifact yet: that is not a change to it.
      const latest = await latestDecision(actor.tenant.organizationId, o.id, mine.map((x) => x.id));
      if (latest?.status === 'APPROVED' && a.submittedAt <= latest.requestedAt) return;
    }
    const reason = !a ? `the ${d.noun} was archived or removed` : `the ${d.noun} was reopened, resubmitted or replaced after it was approved`;
    await this.objectives.invalidateApproval(actor, o.id, mine.map((x) => x.id), reason, options.bySystem);
  }
}
