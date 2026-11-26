import type { Request } from 'express';
import { Types } from 'mongoose';
import { META_LIMITS, type MetaStrategy } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import { Errors } from '../../lib/errors';
import { fingerprint, ledgerState, reconcileLedger } from '../approvals/gate';
import type { Actor, ObjectiveService } from '../objectives/objective.service';
import { assetFingerprint } from './data';
import { MetaCampaignPlanModel, type MetaApprovalScope, type MetaCampaignPlan, type PlanPart } from './models';

export type PlanPartName = 'strategy' | 'audiences' | 'budget' | 'creatives' | 'configuration';
/** The objective step each part of the plan belongs to, and the output key that step's completion criterion reads. */
export const PART_STEP: Record<PlanPartName, { step: string; key: string; label: string }> = {
  strategy: { step: 'strategy', key: 'strategy', label: 'Campaign strategy' },
  audiences: { step: 'audience', key: 'audience', label: 'Audience plan' },
  budget: { step: 'budget', key: 'budget', label: 'Budget plan' },
  creatives: { step: 'creative', key: 'creatives', label: 'Creative plan' },
  configuration: { step: 'builder', key: 'configuration', label: 'Campaign configuration' },
};
export const APPROVAL_STEP: Record<MetaApprovalScope, string> = { CAMPAIGN: 'review', BUDGET: 'budget-approval' };

/** The money, its schedule and the reasoning given for it. */
export function budgetTerms(plan: MetaCampaignPlan | null) {
  const b = plan?.budget?.value;
  if (!b) return null;
  return { currency: b.currency, budgetType: b.budgetType, amount: b.amount, level: b.level, startDate: b.startDate, endDate: b.endDate, allocations: b.allocations, rationale: b.rationale, assumptions: b.assumptions, risks: b.risks };
}
/**
 * What a budget approval covers: the terms above, plus the settings that decide how and where the money is spent (campaign
 * objective, buying type and category; each ad set's audience, placements, optimization goal, conversion location, budget
 * share and dates; and where each audience is targeted). Names, ad copy, scenario comparisons and planning assumptions about
 * results do not change what is approved.
 */
export function budgetMaterial(plan: MetaCampaignPlan | null) {
  const terms = budgetTerms(plan);
  if (!terms) return null;
  const c = plan?.configuration?.value;
  return {
    ...terms,
    spending: c
      ? {
          objective: c.campaign.objective, buyingType: c.campaign.buyingType, specialAdCategory: c.campaign.specialAdCategory,
          adSets: c.adSets.map((s) => ({ key: s.key, audienceKey: s.audienceKey, placements: [...s.placements].sort(), optimizationGoal: s.optimizationGoal, conversionLocation: s.conversionLocation, budgetKey: s.budgetKey, startDate: s.startDate, endDate: s.endDate })),
        }
      : null,
    geography: plan?.audiences?.value ? plan.audiences.value.map((a) => ({ key: a.key, locations: a.locations.map((l) => ({ type: l.type, value: l.value, radiusKm: l.radiusKm })) })) : null,
  };
}
export const budgetHash = (plan: MetaCampaignPlan | null) => fingerprint(budgetMaterial(plan));
/** What a campaign review covers: everything an ad would be built from, including the budget and the linked assets. */
export const campaignHash = async (org: Types.ObjectId, plan: MetaCampaignPlan | null) =>
  fingerprint({ strategy: plan?.strategy?.value ?? null, audiences: plan?.audiences?.value ?? null, budget: budgetTerms(plan), creatives: plan?.creatives?.value ?? null, configuration: plan?.configuration?.value ?? null, assets: await assetFingerprint(org, plan?.creatives?.value ?? []) });
export const scopeHash = async (org: Types.ObjectId, scope: MetaApprovalScope, plan: MetaCampaignPlan | null) => (scope === 'BUDGET' ? budgetHash(plan) : campaignHash(org, plan));

export const getPlan = (org: Types.ObjectId, objectiveId: string) => MetaCampaignPlanModel.findOne({ organizationId: org, objectiveId: new Types.ObjectId(objectiveId) }).lean<MetaCampaignPlan>();

export async function ensurePlan(org: Types.ObjectId, objectiveId: string, userId: Types.ObjectId): Promise<MetaCampaignPlan> {
  const filter = { organizationId: org, objectiveId: new Types.ObjectId(objectiveId) };
  const found = await MetaCampaignPlanModel.findOne(filter).lean<MetaCampaignPlan>();
  if (found) return found;
  try {
    return (await MetaCampaignPlanModel.create({ ...filter, createdBy: userId, rev: 0 })).toObject() as MetaCampaignPlan;
  } catch (e) {
    const again = await MetaCampaignPlanModel.findOne(filter).lean<MetaCampaignPlan>();
    if (again) return again;
    throw e;
  }
}

export type { ApprovalState, ApprovalStatus } from '../approvals/gate';

export const approvalState = (org: Types.ObjectId, plan: MetaCampaignPlan | null, objectiveId: string, scope: MetaApprovalScope) => ledgerState(org, objectiveId, scope, () => scopeHash(org, scope, plan));

const editable = async (objectives: ObjectiveService, actor: Actor, objectiveId: string): Promise<ObjectiveDto> => {
  const o = await objectives.get(actor, objectiveId);
  if (o.status === 'WAITING_REVIEW') throw Errors.conflict('A review is pending. Decide it or withdraw it before changing the campaign.');
  if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
  return o;
};

/** Withdraws on the objective any approval the plan no longer matches, so nothing downstream keeps relying on it. */
export const reconcileApprovals = (objectives: ObjectiveService, actor: Actor, objectiveId: string, plan: MetaCampaignPlan) =>
  reconcileLedger(objectives, actor, objectiveId, APPROVAL_STEP, (scope) => approvalState(actor.tenant.organizationId, plan, objectiveId, scope));

const next = <T>(current: PlanPart<T> | null, value: T, reason: string): PlanPart<T> => {
  const number = (current?.version ?? 0) + 1;
  const at = new Date().toISOString();
  return { version: number, value, updatedAt: at, versions: [...(current?.versions ?? []), { number, at, reason, value }].slice(-META_LIMITS.versionsKept) };
};

interface WriteOptions {
  reason: string;
  /** The version the person was looking at; a mismatch means someone else changed it. */
  expectedVersion?: number | undefined;
  extra?: Record<string, unknown>;
  stepOutput?: Record<string, unknown>;
  /** The background task doing the write. If it runs again it finishes the earlier write instead of adding a version. */
  taskId?: string | undefined;
}

/**
 * Writes one part of the plan as a new version, registers it, withdraws stale approvals and then tells the objective (which
 * flags later steps). The step is saved last: a background job's "done" marker travels with it, so nothing reads as done
 * until every other write is in. A failed write is reported, never skipped.
 */
export async function writePart<T>(objectives: ObjectiveService, req: Request | null, actor: Actor, objectiveId: string, part: PlanPartName, value: T, options: WriteOptions): Promise<MetaCampaignPlan> {
  const o = await editable(objectives, actor, objectiveId);
  const org = actor.tenant.organizationId;
  const plan = await ensurePlan(org, objectiveId, actor.userId);
  const current = plan[part] as unknown as PlanPart<T> | null;
  if (options.expectedVersion !== undefined && (current?.version ?? 0) !== options.expectedVersion) throw Errors.conflict('This was changed somewhere else. Reload and try again.');
  const resumed = Boolean(options.taskId) && (current as { taskId?: string } | null)?.taskId === options.taskId;
  let record = current!;
  let updated: MetaCampaignPlan | null = plan;
  if (!resumed) {
    record = { ...next(current, value, options.reason), ...options.extra, ...(options.taskId && { taskId: options.taskId }) };
    updated = await MetaCampaignPlanModel.findOneAndUpdate({ _id: plan._id, organizationId: org, rev: plan.rev }, { $set: { [part]: record }, $inc: { rev: 1 } }, { returnDocument: 'after' }).lean<MetaCampaignPlan>();
    if (!updated) throw Errors.conflict('The campaign changed. Reload and try again.');
  }
  const meta = PART_STEP[part];
  if (!o.deliverables.some((d) => d.stepId === meta.step && d.ref?.model === 'MetaCampaignPlan')) {
    await objectives.addDeliverable(req, actor, objectiveId, { kind: part === 'configuration' ? 'CAMPAIGN_BLUEPRINT' : 'OTHER', title: meta.label, stepId: meta.step, model: 'MetaCampaignPlan', refId: String(updated!._id) } as never);
  }
  await reconcileApprovals(objectives, actor, objectiveId, updated!);
  const prev = ((await objectives.get(actor, objectiveId)).steps.find((s) => s.id === meta.step)?.output ?? {}) as Record<string, unknown>;
  await objectives.saveStep(req, actor, objectiveId, meta.step, { output: { ...prev, [meta.key]: { version: record.version, updatedAt: record.updatedAt }, ...options.stepOutput } });
  return updated!;
}

export function writeStrategy(objectives: ObjectiveService, req: Request | null, actor: Actor, objectiveId: string, value: MetaStrategy, options: { reason: string; source: string; evidence: unknown[]; expectedVersion?: number | undefined; meta?: Record<string, unknown> }) {
  return writePart(objectives, req, actor, objectiveId, 'strategy', value, { reason: options.reason, expectedVersion: options.expectedVersion, extra: { source: options.source, evidence: options.evidence }, ...(options.meta && { taskId: options.meta.taskId as string | undefined, stepOutput: { strategyMeta: options.meta } }) });
}
