import type { Request } from 'express';
import { Types } from 'mongoose';
import { allocationsMinor, durationDays, GOOGLE_LIMITS, totalPlannedMinor, type GoogleStrategy } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import { fingerprint, ledgerState, reconcileLedger } from '../approvals/gate';
import type { ApprovalScope } from '../approvals/ledger';
import { Errors } from '../../lib/errors';
import type { Actor, ObjectiveService } from '../objectives/objective.service';
import { linkedContent } from './data';
import { GoogleCampaignPlanModel, type GoogleCampaignPlan, type PlanPart } from './models';

export const GOOGLE_PARTS = ['strategy', 'keywords', 'grouping', 'audience', 'budget', 'landing', 'ads', 'configuration'] as const;
export type GooglePartName = (typeof GOOGLE_PARTS)[number];
/** The objective step each part belongs to, and the output key that step's completion criterion reads. */
export const PART_STEP: Record<GooglePartName, { step: string; key: string; label: string }> = {
  strategy: { step: 'strategy', key: 'strategy', label: 'Search strategy' },
  keywords: { step: 'keywords', key: 'keywords', label: 'Keyword research' },
  grouping: { step: 'grouping', key: 'grouping', label: 'Ad groups and negative keywords' },
  audience: { step: 'audience', key: 'audience', label: 'Audience and geography' },
  budget: { step: 'budget', key: 'budget', label: 'Budget plan' },
  landing: { step: 'landing', key: 'landing', label: 'Landing page plan' },
  ads: { step: 'ads', key: 'ads', label: 'Responsive search ads' },
  configuration: { step: 'builder', key: 'configuration', label: 'Campaign configuration' },
};
export const APPROVAL_STEP: Record<ApprovalScope, string> = { CAMPAIGN: 'review', BUDGET: 'budget-approval' };

/**
 * What a budget approval covers: the money and its schedule, plus the campaign settings that decide how it is spent
 * (bidding, bid limits, networks and where the ads show). Scenarios and forecast assumptions are not part of it.
 */
export function budgetMaterial(plan: GoogleCampaignPlan | null) {
  const b = plan?.budget?.value;
  if (!b) return null;
  const c = plan?.configuration?.value;
  const a = plan?.audience?.value;
  return {
    currency: b.currency, budgetType: b.budgetType, amount: b.amount, startDate: b.startDate, endDate: b.endDate, allocations: b.allocations, rationale: b.rationale, assumptions: b.assumptions, risks: b.risks,
    spending: c ? { bidding: c.campaign.bidding, networks: c.campaign.networks, bidLimits: c.adGroups.filter((g) => g.maxCpc).map((g) => ({ groupKey: g.groupKey, maxCpc: g.maxCpc })) } : null,
    geography: a ? { locations: a.locations.map((l) => ({ type: l.type, value: l.value, radiusKm: l.radiusKm, excluded: l.excluded })), presence: a.presence } : null,
  };
}
export const budgetHash = (plan: GoogleCampaignPlan | null) => fingerprint(budgetMaterial(plan));
/** What a campaign review covers: everything the campaign would be built from, including the budget and linked content. */
export const campaignHash = async (org: Types.ObjectId, plan: GoogleCampaignPlan | null) =>
  fingerprint({
    ...Object.fromEntries(GOOGLE_PARTS.filter((p) => p !== 'budget').map((p) => [p, plan?.[p]?.value ?? null])),
    budget: budgetMaterial(plan),
    content: (await linkedContent(org, plan?.landing?.value ?? [])).print,
  });
export const scopeHash = async (org: Types.ObjectId, scope: ApprovalScope, plan: GoogleCampaignPlan | null) => (scope === 'BUDGET' ? budgetHash(plan) : campaignHash(org, plan));
export const approvalState = (org: Types.ObjectId, plan: GoogleCampaignPlan | null, objectiveId: string, scope: ApprovalScope) => ledgerState(org, objectiveId, scope, () => scopeHash(org, scope, plan));

export function budgetSnapshot(plan: GoogleCampaignPlan) {
  const b = plan.budget!.value;
  const total = totalPlannedMinor(b);
  return { ...budgetMaterial(plan)!, totalMinor: total, days: durationDays(b.startDate, b.endDate), allocationAmounts: total ? allocationsMinor(total, b.allocations) : [], budgetVersion: plan.budget!.version, configurationVersion: plan.configuration?.version ?? 0 };
}

export const getPlan = (org: Types.ObjectId, objectiveId: string) => GoogleCampaignPlanModel.findOne({ organizationId: org, objectiveId: new Types.ObjectId(objectiveId) }).lean<GoogleCampaignPlan>();

export async function ensurePlan(org: Types.ObjectId, objectiveId: string, userId: Types.ObjectId): Promise<GoogleCampaignPlan> {
  const filter = { organizationId: org, objectiveId: new Types.ObjectId(objectiveId) };
  const found = await GoogleCampaignPlanModel.findOne(filter).lean<GoogleCampaignPlan>();
  if (found) return found;
  try {
    return (await GoogleCampaignPlanModel.create({ ...filter, createdBy: userId, rev: 0 })).toObject() as GoogleCampaignPlan;
  } catch (e) {
    const again = await GoogleCampaignPlanModel.findOne(filter).lean<GoogleCampaignPlan>();
    if (again) return again;
    throw e;
  }
}

/** Changes server-held lists of the plan (page checks, proposals, records) without losing a concurrent change. */
export async function changePlan(org: Types.ObjectId, objectiveId: string, userId: Types.ObjectId, change: (plan: GoogleCampaignPlan) => Record<string, unknown>): Promise<GoogleCampaignPlan> {
  for (let attempt = 0; ; attempt += 1) {
    const plan = await ensurePlan(org, objectiveId, userId);
    const updated = await GoogleCampaignPlanModel.findOneAndUpdate({ _id: plan._id, organizationId: org, rev: plan.rev }, { $set: change(plan), $inc: { rev: 1 } }, { returnDocument: 'after' }).lean<GoogleCampaignPlan>();
    if (updated) return updated;
    if (attempt >= 4) throw Errors.conflict('The campaign changed. Reload and try again.');
  }
}

const editable = async (objectives: ObjectiveService, actor: Actor, objectiveId: string): Promise<ObjectiveDto> => {
  const o = await objectives.get(actor, objectiveId);
  if (o.status === 'WAITING_REVIEW') throw Errors.conflict('A review is pending. Decide it or withdraw it before changing the campaign.');
  if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
  return o;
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
 * Writes one part of the plan as a new version, registers it, withdraws stale approvals and then tells the objective.
 * The step is saved last: a background job's "done" marker travels with it, so a client that sees it finds everything else
 * already in place. A failed write is reported, never skipped.
 */
export async function writePart<T>(objectives: ObjectiveService, req: Request | null, actor: Actor, objectiveId: string, part: GooglePartName, value: T, options: WriteOptions): Promise<GoogleCampaignPlan> {
  const o = await editable(objectives, actor, objectiveId);
  const org = actor.tenant.organizationId;
  const plan = await ensurePlan(org, objectiveId, actor.userId);
  const current = plan[part] as unknown as PlanPart<T> | null;
  if (options.expectedVersion !== undefined && (current?.version ?? 0) !== options.expectedVersion) throw Errors.conflict('This was changed somewhere else. Reload and try again.');
  const resumed = Boolean(options.taskId) && (current as { taskId?: string } | null)?.taskId === options.taskId;
  const number = resumed ? current!.version : (current?.version ?? 0) + 1;
  const at = resumed ? current!.updatedAt : new Date().toISOString();
  let updated: GoogleCampaignPlan | null = plan;
  if (!resumed) {
    const record = { version: number, value, updatedAt: at, versions: [...(current?.versions ?? []), { number, at, reason: options.reason, value }].slice(-GOOGLE_LIMITS.versionsKept), ...options.extra, ...(options.taskId && { taskId: options.taskId }) };
    updated = await GoogleCampaignPlanModel.findOneAndUpdate({ _id: plan._id, organizationId: org, rev: plan.rev }, { $set: { [part]: record }, $inc: { rev: 1 } }, { returnDocument: 'after' }).lean<GoogleCampaignPlan>();
    if (!updated) throw Errors.conflict('The campaign changed. Reload and try again.');
  }
  const meta = PART_STEP[part];
  if (!o.deliverables.some((d) => d.stepId === meta.step && d.ref?.model === 'GoogleCampaignPlan')) {
    await objectives.addDeliverable(req, actor, objectiveId, { kind: part === 'configuration' ? 'CAMPAIGN_BLUEPRINT' : 'OTHER', title: meta.label, stepId: meta.step, model: 'GoogleCampaignPlan', refId: String(updated!._id) } as never);
  }
  await reconcileLedger(objectives, actor, objectiveId, APPROVAL_STEP, (scope) => approvalState(org, updated, objectiveId, scope));
  const prev = ((await objectives.get(actor, objectiveId)).steps.find((s) => s.id === meta.step)?.output ?? {}) as Record<string, unknown>;
  await objectives.saveStep(req, actor, objectiveId, meta.step, { output: { ...prev, [meta.key]: { version: number, updatedAt: at }, ...options.stepOutput } });
  return updated!;
}

export function writeStrategy(objectives: ObjectiveService, req: Request | null, actor: Actor, objectiveId: string, value: GoogleStrategy, options: { reason: string; source: string; evidence: unknown[]; expectedVersion?: number | undefined; meta?: Record<string, unknown> }) {
  return writePart(objectives, req, actor, objectiveId, 'strategy', value, { reason: options.reason, expectedVersion: options.expectedVersion, extra: { source: options.source, evidence: options.evidence }, ...(options.meta && { taskId: options.meta.taskId as string | undefined, stepOutput: { strategyMeta: options.meta } }) });
}
