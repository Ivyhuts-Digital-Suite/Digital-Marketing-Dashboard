import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, PERMISSIONS, type ApprovalReadiness, type AuditAction, type ObjectiveType } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import type { TenantContext } from '../../middleware/organization-context';
import { has } from '../ai/runtime/tenant';
import { ObjectiveService, type Actor } from '../objectives/objective.service';
import { UserModel } from '../users/user.model';
import { CampaignApprovalModel, type ApprovalScope, type CampaignApproval } from './ledger';

/** Stable JSON, so the same content always has the same fingerprint. */
const stable = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v as object).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v ?? null);
export const fingerprint = (v: unknown) => createHash('sha256').update(stable(v)).digest('hex');

export type ApprovalStatus = 'NONE' | 'REQUESTED' | 'APPROVED' | 'STALE' | 'REJECTED';
export interface ApprovalState {
  status: ApprovalStatus;
  record: CampaignApproval | null;
}

/**
 * Whether something is approved right now: the latest decision that was not withdrawn, and only if the content it covered
 * is still exactly what `hash` says it is.
 */
export async function ledgerState(org: Types.ObjectId, objectiveId: string, scope: ApprovalScope, hash: () => Promise<string>): Promise<ApprovalState> {
  const record = await CampaignApprovalModel.findOne({ organizationId: org, objectiveId: new Types.ObjectId(objectiveId), scope, status: { $ne: 'WITHDRAWN' } }).sort({ createdAt: -1, _id: -1 }).lean<CampaignApproval>();
  if (!record) return { status: 'NONE', record: null };
  if (record.status === 'REQUESTED') return { status: 'REQUESTED', record };
  if (record.status === 'REJECTED') return { status: 'REJECTED', record };
  return { status: record.hash === (await hash()) ? 'APPROVED' : 'STALE', record };
}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
export function approvalDto(s: ApprovalState) {
  const r = s.record;
  return {
    status: s.status,
    record: r ? { version: r.version, requestedAt: iso(r.requestedAt), requestedBy: String(r.requestedBy), decidedAt: iso(r.decidedAt), approverName: r.approverName, comment: r.comment, snapshot: r.snapshot, acknowledgedBy: r.acknowledgements.map((x) => String(x.by)) } : null,
  };
}

/** What one advertising objective tells the gate about its own plan. */
export interface GateAdapter<Plan extends { _id: Types.ObjectId }> {
  type: ObjectiveType;
  load(org: Types.ObjectId, objectiveId: string): Promise<Plan | null>;
  /** The fingerprint of everything a decision of this scope covers. */
  hash(org: Types.ObjectId, scope: ApprovalScope, plan: Plan | null): Promise<string>;
  /** The step whose plan deliverable is reviewed, and the step that records the decision, per scope. */
  deliverableStep: Record<ApprovalScope, string>;
  approvalStep: Record<ApprovalScope, string>;
  /** The version being decided, or null when there is nothing to decide yet. */
  version(scope: ApprovalScope, plan: Plan): number | null;
  nothingToApprove: Record<ApprovalScope, string>;
  /** Labels of the problems that stop a request or a decision of this scope. */
  blockers(tenant: TenantContext, objectiveId: string, plan: Plan, scope: ApprovalScope): Promise<string[]>;
  /** What the decision records for a reader. */
  snapshot(scope: ApprovalScope, plan: Plan): Record<string, unknown>;
  audit: { actions: Record<ApprovalScope, AuditAction>; resourceType: string };
}

/**
 * The two server-enforced gates of an advertising objective: a campaign review, then a separate budget approval by another
 * authorized person who acknowledged the risks of exactly that version. It plugs into the Phase 2 review through its
 * approval guard, review listener and completion guard, so the generic objective routes cannot go around it. Approving
 * records a decision only; nothing here talks to an advertising platform.
 */
export class CampaignApprovalGate<Plan extends { _id: Types.ObjectId }> {
  private static readonly registered = new Set<ObjectiveType>();

  constructor(private readonly ctx: AppContext, private readonly objectives: ObjectiveService, private readonly a: GateAdapter<Plan>) {}

  /** Connects the gate to the objective engine, once per objective type. */
  register() {
    if (CampaignApprovalGate.registered.has(this.a.type)) return;
    CampaignApprovalGate.registered.add(this.a.type);
    const readiness: Record<ApprovalStatus, ApprovalReadiness> = { NONE: 'NOT_APPROVED', REQUESTED: 'PENDING', APPROVED: 'APPROVED', STALE: 'OUTDATED', REJECTED: 'REJECTED' };
    ObjectiveService.readinessProviders.set(this.a.type, async (org, doc) => {
      const s = await this.states(org, await this.a.load(org, String(doc._id)), String(doc._id));
      return { campaign: readiness[s.campaign.status], budget: readiness[s.budget.status] };
    });
    ObjectiveService.readReconcilers.push(async (actor, objectiveId) => {
      const plan = await this.a.load(actor.tenant.organizationId, objectiveId);
      if (plan) await this.reconcile(actor, objectiveId, plan, true);
    });
    ObjectiveService.approvalGuards.push(async (e) => {
      if (e.type !== this.a.type || e.subject.kind !== 'DELIVERABLE') return;
      await this.guardApproval(e.objectiveId, e.subject.deliverableId!, e.actor);
    });
    ObjectiveService.reviewListeners.push(async (e) => {
      if (e.type !== this.a.type || e.subject.kind !== 'DELIVERABLE') return;
      await this.onReview(e.objectiveId, e.subject.deliverableId!, e.outcome, e.comment, e.actor);
    });
    ObjectiveService.withdrawalListeners.push(async (e) => {
      if (e.type !== this.a.type || !e.deliverableIds.length) return;
      await CampaignApprovalModel.updateMany(
        { organizationId: e.actor.tenant.organizationId, objectiveId: new Types.ObjectId(e.objectiveId), deliverableId: { $in: e.deliverableIds }, status: 'REQUESTED' },
        { $set: { status: 'WITHDRAWN', decidedAt: new Date(), comment: e.comment } },
      );
    });
    ObjectiveService.completionGuards.push(async (e) => {
      if (e.type !== this.a.type) return;
      await this.guardCompletion(e.objectiveId, e.stepId, e.actor);
    });
  }

  state(org: Types.ObjectId, plan: Plan | null, objectiveId: string, scope: ApprovalScope) {
    return ledgerState(org, objectiveId, scope, () => this.a.hash(org, scope, plan));
  }

  async states(org: Types.ObjectId, plan: Plan | null, objectiveId: string) {
    const [campaign, budget] = await Promise.all([this.state(org, plan, objectiveId, 'CAMPAIGN'), this.state(org, plan, objectiveId, 'BUDGET')]);
    return { campaign, budget };
  }

  /** The caller has already checked that this person may change the objective. */
  async request(req: Request, actor: Actor, o: ObjectiveDto, scope: ApprovalScope, note?: string) {
    const org = actor.tenant.organizationId;
    const plan = await this.a.load(org, o.id);
    const version = plan ? this.a.version(scope, plan) : null;
    if (!plan || version === null) throw Errors.conflict(this.a.nothingToApprove[scope]);
    if ((await this.state(org, plan, o.id, scope)).status === 'APPROVED') throw Errors.conflict('This version is already approved.');
    const blockers = await this.a.blockers(actor.tenant, o.id, plan, scope);
    if (blockers.length) throw Errors.conflict(`Fix these before asking for approval: ${blockers.slice(0, 5).join('; ')}${blockers.length > 5 ? ` and ${blockers.length - 5} more` : ''}.`);
    if (scope === 'BUDGET' && (await this.state(org, plan, o.id, 'CAMPAIGN')).status !== 'APPROVED') throw Errors.conflict('The campaign review must approve this version before the budget is submitted for approval.');
    const deliverable = o.deliverables.find((d) => d.stepId === this.a.deliverableStep[scope] && d.ref?.refId === String(plan._id));
    if (!deliverable) throw Errors.conflict('The plan is not registered as a deliverable. Save it again.');
    const dto = await this.objectives.requestReview(req, actor, o.id, { kind: 'DELIVERABLE', deliverableId: deliverable.id, ...(note && { note }) } as never);
    const snapshot = this.a.snapshot(scope, plan);
    await CampaignApprovalModel.create({ organizationId: org, objectiveId: new Types.ObjectId(o.id), scope, deliverableId: deliverable.id, hash: await this.a.hash(org, scope, plan), version, snapshot, status: 'REQUESTED', requestedBy: actor.userId, requestedAt: new Date() });
    await this.ctx.audit.recordFromRequest(req, { action: this.a.audit.actions[scope], resourceType: this.a.audit.resourceType as never, resourceId: plan._id, metadata: { event: 'requested', version, ...(scope === 'BUDGET' && { totalMinor: snapshot.totalMinor as number, currency: snapshot.currency as string }) } });
    return dto;
  }

  /** The approver states they have read the risks of exactly this budget version. Required before they can approve it. */
  async acknowledge(req: Request, actor: Actor, objectiveId: string, budgetVersion: number) {
    if (!has(actor.tenant, PERMISSIONS.CAMPAIGNS_BUDGET_UPDATE)) throw Errors.forbidden('You do not have permission for this');
    const org = actor.tenant.organizationId;
    const record = await CampaignApprovalModel.findOne({ organizationId: org, objectiveId: new Types.ObjectId(objectiveId), scope: 'BUDGET', status: 'REQUESTED' }).sort({ createdAt: -1 }).lean<CampaignApproval>();
    if (!record) throw Errors.conflict('No budget approval is waiting.');
    if (record.version !== budgetVersion) throw Errors.conflict('The budget version changed. Reload and read it again.');
    if (String(record.requestedBy) === String(actor.userId)) throw Errors.forbidden('Someone other than the requester must approve a budget.');
    if (!record.acknowledgements.some((x) => String(x.by) === String(actor.userId))) await CampaignApprovalModel.updateOne({ _id: record._id, organizationId: org }, { $set: { acknowledgements: [...record.acknowledgements, { by: actor.userId, at: new Date() }] } });
    await this.ctx.audit.recordFromRequest(req, { action: this.a.audit.actions.BUDGET, resourceType: this.a.audit.resourceType as never, resourceId: record._id, metadata: { event: 'risks_acknowledged', version: budgetVersion } });
  }

  /** Runs inside the Phase 2 decision, whoever calls it: an approval stands only if every rule holds right now. */
  private async guardApproval(objectiveId: string, deliverableId: string, actor: Actor) {
    const org = actor.tenant.organizationId;
    const o = await this.objectives.get(actor, objectiveId);
    const d = o.deliverables.find((x) => x.id === deliverableId);
    if (!d || !Object.values(this.a.deliverableStep).includes(d.stepId ?? '')) return;
    const record = await CampaignApprovalModel.findOne({ organizationId: org, objectiveId: new Types.ObjectId(objectiveId), deliverableId, status: 'REQUESTED' }).sort({ createdAt: -1 }).lean<CampaignApproval>();
    if (!record) throw Errors.conflict('Request approval from the Review or Budget approval step; this request cannot be approved.');
    if (!has(actor.tenant, PERMISSIONS.CAMPAIGNS_BUDGET_UPDATE)) throw Errors.forbidden('You cannot approve campaigns or budgets.');
    const plan = await this.a.load(org, objectiveId);
    if (!plan || (await this.a.hash(org, record.scope, plan)) !== record.hash) throw Errors.conflict('The plan changed after approval was requested. Withdraw the request and ask again.');
    if (record.scope === 'BUDGET') {
      if (String(record.requestedBy) === String(actor.userId)) throw Errors.forbidden('Someone other than the requester must approve a budget.');
      if (!record.acknowledgements.some((x) => String(x.by) === String(actor.userId))) throw Errors.conflict('Acknowledge the budget risks in the Budget approval step before approving.');
      if ((await this.state(org, plan, objectiveId, 'CAMPAIGN')).status !== 'APPROVED') throw Errors.conflict('The campaign review no longer covers this version. Review it again first.');
    }
    const blockers = await this.a.blockers(actor.tenant, objectiveId, plan, record.scope);
    if (blockers.length) throw Errors.conflict(`${record.scope === 'BUDGET' ? 'The budget' : 'The campaign'} cannot be approved: ${blockers.slice(0, 5).join('; ')}.`);
  }

  private async onReview(objectiveId: string, deliverableId: string, outcome: 'approved' | 'rejected' | 'withdrawn', comment: string | null, actor: Actor) {
    const org = actor.tenant.organizationId;
    const user = await UserModel.findById(actor.userId, { name: 1 }).lean<{ name: string }>();
    const record = await CampaignApprovalModel.findOneAndUpdate(
      { organizationId: org, objectiveId: new Types.ObjectId(objectiveId), deliverableId, status: 'REQUESTED' },
      { $set: { status: outcome === 'approved' ? 'APPROVED' : outcome === 'rejected' ? 'REJECTED' : 'WITHDRAWN', approver: outcome === 'withdrawn' ? null : actor.userId, approverName: outcome === 'withdrawn' ? null : (user?.name ?? null), decidedAt: new Date(), comment } },
      { returnDocument: 'after', sort: { createdAt: -1 } },
    ).lean<CampaignApproval>();
    if (!record) return;
    const approval = outcome === 'approved' ? { approvedAt: record.decidedAt!.toISOString(), approver: record.approverName, version: record.version, comment } : null;
    await this.objectives.recordStepOutput(null, actor, objectiveId, this.a.approvalStep[record.scope], { approval }).catch(() => undefined);
    await this.ctx.audit.record({ organizationId: org, actorUserId: actor.userId, actorType: 'user', action: this.a.audit.actions[record.scope], resourceType: this.a.audit.resourceType as never, resourceId: record._id, metadata: { event: outcome, version: record.version, ...(record.scope === 'BUDGET' && { totalMinor: record.snapshot.totalMinor as number, currency: record.snapshot.currency as string }) } });
  }

  /** The two approval steps can be completed or confirmed only while their approval holds. */
  private async guardCompletion(objectiveId: string, stepId: string, actor: Actor) {
    const scope = (Object.keys(this.a.approvalStep) as ApprovalScope[]).find((s) => this.a.approvalStep[s] === stepId);
    if (!scope) return;
    const org = actor.tenant.organizationId;
    if ((await this.state(org, await this.a.load(org, objectiveId), objectiveId, scope)).status !== 'APPROVED') throw Errors.conflict(`The ${scope === 'BUDGET' ? 'budget' : 'campaign'} has not been approved in its current form.`);
  }

  /** Withdraws on the objective any approval the plan no longer matches. */
  reconcile(actor: Actor, objectiveId: string, plan: Plan, bySystem = false) {
    return reconcileLedger(this.objectives, actor, objectiveId, this.a.approvalStep, (scope) => this.state(actor.tenant.organizationId, plan, objectiveId, scope), bySystem);
  }
}

/** The audit action each advertising objective records when a change outdates an approval. */
const INVALIDATION_AUDIT: Partial<Record<ObjectiveType, { actions: Record<ApprovalScope, AuditAction>; resourceType: 'MetaCampaignPlan' | 'GoogleCampaignPlan' }>> = {
  META_CAMPAIGN: { actions: { CAMPAIGN: AUDIT_ACTIONS.META_REVIEW, BUDGET: AUDIT_ACTIONS.META_BUDGET_APPROVAL }, resourceType: 'MetaCampaignPlan' },
  GOOGLE_ADS: { actions: { CAMPAIGN: AUDIT_ACTIONS.GOOGLE_REVIEW, BUDGET: AUDIT_ACTIONS.GOOGLE_BUDGET_APPROVAL }, resourceType: 'GoogleCampaignPlan' },
};

/**
 * Withdraws on the objective any approval that has gone stale, so nothing downstream keeps relying on it. A failure is
 * reported to the caller; the approval itself already reads as outdated, because it is computed from the content.
 */
export async function reconcileLedger(objectives: ObjectiveService, actor: Actor, objectiveId: string, approvalStep: Record<ApprovalScope, string>, state: (scope: ApprovalScope) => Promise<ApprovalState>, bySystem = false) {
  for (const scope of ['CAMPAIGN', 'BUDGET'] as const) {
    const s = await state(scope);
    if (s.status !== 'STALE' || !s.record) continue;
    const o = await objectives.get(actor, objectiveId);
    const step = o.steps.find((x) => x.id === approvalStep[scope]);
    if (!(step?.output as { approval?: unknown } | undefined)?.approval) continue;
    const kind = INVALIDATION_AUDIT[o.type];
    if (kind) await objectives.recordAudit({ organizationId: actor.tenant.organizationId, actorUserId: bySystem ? null : actor.userId, actorType: bySystem ? 'system' : 'user', action: kind.actions[scope], resourceType: kind.resourceType, resourceId: s.record._id, metadata: { event: 'invalidated', version: s.record.version, objectiveId } });
    await objectives.invalidateApproval(actor, objectiveId, [s.record.deliverableId], `the ${scope === 'BUDGET' ? 'budget' : 'campaign'}, or content it uses, changed after it was approved`, bySystem, approvalStep[scope]);
  }
}
