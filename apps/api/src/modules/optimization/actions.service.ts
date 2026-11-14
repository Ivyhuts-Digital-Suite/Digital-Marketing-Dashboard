import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { Types } from 'mongoose';
import {
  APPROVAL_EXECUTION_WINDOW_MINUTES,
  AUDIT_ACTIONS,
  MAX_RECONCILE_ATTEMPTS,
  OPEN_ACTION_STATUSES,
  OPTIMIZATION_ACTION_LABELS,
  PERMISSIONS,
  checkActionLimits,
  inverseAction,
  roundBudgetMicros,
  stateMatches,
  type ActionEventType,
  type AuditAction,
  type CampaignChangeState,
  type ExecutionFailureCategory,
  type OptimizationActionStatus,
  type OptimizationActionType,
  type Permission,
} from '@mp/shared';
import type { OptimizationActionDto } from '@mp/types';
import type { OptimizationActionCreateInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { actorForUser, formatMicros, has, type AiActor } from '../ai/runtime/tenant';
import { AdAccountModel, type AdAccount } from '../integrations/models/ad-account.model';
import { CampaignModel, type Campaign } from '../integrations/models/ad-entities.model';
import { IntegrationModel, type Integration } from '../integrations/models/integration.model';
import { toLiveChangeState, type CampaignWriter, type LiveCampaignState, type WriteTarget } from '../integrations/providers/campaign-writer';
import { ProviderError } from '../integrations/providers/provider-error';
import { UserModel } from '../users/user.model';
import { OptimizationActionEventModel, OptimizationActionModel, OptimizationRunModel, type CampaignSnapshot, type OptimizationAction, type OptimizationActionEvent } from './models';
import { OptimizationSettingsService } from './settings.service';

const LEASE_MS = 5 * 60_000;
const P = PERMISSIONS;
const PROVIDER_LABEL = { GOOGLE_ADS: 'Google Ads', META_ADS: 'Meta Ads' } as const;

/** The campaign permission an approver needs for each action, on top of optimization:approve. */
export const ACTION_PERMISSION: Record<OptimizationActionType, Permission> = {
  PAUSE_CAMPAIGN: P.CAMPAIGNS_PAUSE_RESUME,
  RESUME_CAMPAIGN: P.CAMPAIGNS_PAUSE_RESUME,
  SET_DAILY_BUDGET: P.CAMPAIGNS_BUDGET_UPDATE,
};

/** Parses a decimal amount ("45.50") to integer micros without floating-point error. */
export function decimalToMicros(value: string): number {
  const [int, frac = ''] = value.split('.');
  return Number(int) * 1_000_000 + Number((frac + '000000').slice(0, 6));
}

const money = (micros: number | null | undefined, currency: string) => (micros === null || micros === undefined ? '—' : `${formatMicros(micros, currency)} ${currency}`);

export function describeChange(type: OptimizationActionType, before: CampaignChangeState, after: CampaignChangeState, currency: string, changePercent: number | null): string {
  if (type === 'SET_DAILY_BUDGET') return `Daily budget ${money(before.dailyBudgetMicros, currency)} → ${money(after.dailyBudgetMicros, currency)}${changePercent !== null ? ` (${changePercent > 0 ? '+' : ''}${changePercent}%)` : ''}`;
  return `Status ${before.status?.toLowerCase()} → ${after.status?.toLowerCase()}`;
}

class PrecheckFailure extends Error {
  constructor(readonly category: ExecutionFailureCategory, message: string, readonly data: Record<string, unknown> = {}) {
    super(message);
  }
}

/** Safe, non-secret summary of a provider error for the execution record. */
const providerDetails = (e: ProviderError) => ({ kind: e.kind, status: e.status, providerCode: e.providerCode, message: e.message.slice(0, 300) });

/** A provider error that proves the request was rejected (nothing changed). Everything else is uncertain. */
const definitelyRejected = (e: unknown) => e instanceof ProviderError && e.status !== null && e.status >= 400 && e.status < 500;

interface Target {
  campaign: Campaign;
  account: AdAccount;
  integration: Integration;
  writer: CampaignWriter;
}

/**
 * Proposed campaign changes and their approved execution (M7).
 *
 * Safety model: an action executes only after an authorized member approved the exact
 * before/after values. Immediately before writing, the worker re-validates the approver's
 * current permissions, tenant ownership, settings and limits, the connection, the provider's
 * capability and the campaign's LIVE state, then dry-runs the change with the provider. One
 * open action per campaign (unique lock), an atomic claim and the daily slot counter prevent
 * duplicate and conflicting executions. A write whose outcome is unknown is UNCERTAIN and is
 * reconciled against the provider — it is never reported as successful without evidence.
 */
export class OptimizationActionService {
  readonly settings: OptimizationSettingsService;
  private readonly workerId = `opt-${process.pid}-${randomUUID().slice(0, 8)}`;

  constructor(private readonly ctx: AppContext) {
    this.settings = new OptimizationSettingsService(ctx);
  }

  // ── Helpers ────────────────────────────────────────────────────────────

  private async event(action: Pick<OptimizationAction, '_id' | 'organizationId'>, type: ActionEventType, actorId: Types.ObjectId | null, message: string, data: Record<string, unknown> = {}) {
    await OptimizationActionEventModel.create({ organizationId: action.organizationId, actionId: action._id, type, actorType: actorId ? 'user' : 'system', actorId, message, data, at: new Date() });
  }

  private async audit(req: Request | null, action: OptimizationAction, auditAction: AuditAction, metadata: Record<string, unknown>, actorId: Types.ObjectId | null = null, critical = false) {
    const entry = {
      action: auditAction,
      resourceType: 'OptimizationAction' as const,
      resourceId: action._id,
      metadata: { type: action.type, campaignId: String(action.campaign.id), provider: action.campaign.provider, before: action.before, after: action.after, ...metadata },
    };
    if (req) await this.ctx.audit.recordFromRequest(req, entry, { critical });
    else await this.ctx.audit.record({ organizationId: action.organizationId, actorType: actorId ? 'user' : 'system', actorUserId: actorId, ...entry }, { critical });
  }

  private async find(organizationId: Types.ObjectId, id: string) {
    if (!Types.ObjectId.isValid(id)) throw Errors.notFound('Action');
    const action = await OptimizationActionModel.findOne({ _id: new Types.ObjectId(id), organizationId }).lean<OptimizationAction>();
    if (!action) throw Errors.notFound('Action');
    return action;
  }

  /** Re-loads the campaign, its account and connection within the tenant, and the provider writer. */
  private async target(organizationId: Types.ObjectId, snapshot: Pick<CampaignSnapshot, 'id' | 'adAccountId' | 'externalId'>): Promise<Target> {
    const campaign = await CampaignModel.findOne({ _id: snapshot.id, organizationId }).lean<Campaign>();
    if (!campaign || campaign.externalId !== snapshot.externalId || !campaign.adAccountId.equals(snapshot.adAccountId)) throw new PrecheckFailure('NOT_SUPPORTED', 'The campaign no longer exists in this organization.');
    const account = await AdAccountModel.findOne({ _id: campaign.adAccountId, organizationId, archivedAt: null }).lean<AdAccount>();
    if (!account || !account.selected) throw new PrecheckFailure('CONNECTION', 'The campaign’s ad account is no longer selected for this organization.');
    const integration = await IntegrationModel.findOne({ _id: account.integrationId, organizationId }).lean<Integration>();
    if (!integration || integration.status !== 'ACTIVE') throw new PrecheckFailure('CONNECTION', `The ${PROVIDER_LABEL[campaign.provider]} connection is not active (${integration?.status.toLowerCase().replace('_', ' ') ?? 'missing'}). Reconnect it first.`);
    const provider = await this.ctx.integrations.providers.forOrg(campaign.provider, organizationId);
    if (!provider?.writer) throw new PrecheckFailure('NOT_SUPPORTED', (await this.ctx.integrations.providers.unavailableReasonFor(campaign.provider, organizationId)) ?? `${PROVIDER_LABEL[campaign.provider]} does not support campaign changes.`);
    return { campaign, account, integration, writer: provider.writer };
  }

  private writeTarget(t: Target, accessToken: WriteTarget['accessToken']): WriteTarget {
    return { account: { externalId: t.account.externalId, loginCustomerId: t.account.loginCustomerId, currency: t.account.currency }, campaignExternalId: t.campaign.externalId, accessToken };
  }

  private async cooldownBlock(organizationId: Types.ObjectId, campaignId: Types.ObjectId, hours: number, excludeId?: Types.ObjectId): Promise<string | null> {
    if (hours <= 0) return null;
    const since = new Date(Date.now() - hours * 3_600_000);
    const recent = await OptimizationActionModel.findOne({ organizationId, 'campaign.id': campaignId, status: 'SUCCEEDED', 'execution.finishedAt': { $gte: since }, ...(excludeId && { _id: { $ne: excludeId } }) }, { 'execution.finishedAt': 1 }).lean();
    return recent ? `This campaign was changed less than ${hours} hour(s) ago (cooldown).` : null;
  }

  private dispatch(action: Pick<OptimizationAction, '_id' | 'organizationId' | 'execution'>, delayMs = 0) {
    if (this.ctx.queues) {
      return this.ctx.queues.integrations.enqueueOptimizationAction({ organizationId: String(action.organizationId), actionId: String(action._id), dispatch: action.execution?.attempts ?? 0 }, delayMs);
    }
    // Without Redis (local development, tests): run in this process, still outside the request.
    setTimeout(() => {
      this.execute(String(action.organizationId), String(action._id)).catch((error) => this.ctx.logger.error({ err: { message: (error as Error).message }, actionId: String(action._id) }, 'Optimization action failed unexpectedly'));
    }, delayMs);
    return Promise.resolve();
  }

  // ── Proposal ───────────────────────────────────────────────────────────

  /**
   * Proposes a campaign change. Validates tenant ownership, the provider's support for the
   * action and the organization's limits; the action waits for an approver. Nothing is sent to
   * the provider.
   */
  async propose(req: Request | null, actor: AiActor, input: OptimizationActionCreateInput, options: { rollbackOf?: OptimizationAction } = {}): Promise<OptimizationAction> {
    if (!has(actor.tenant, P.OPTIMIZATION_PROPOSE) || !has(actor.tenant, P.CAMPAIGNS_READ)) throw Errors.forbidden('You do not have permission to propose optimization actions');
    const orgId = actor.tenant.organizationId;
    const campaign = await CampaignModel.findOne({ _id: new Types.ObjectId(input.campaignId), organizationId: orgId }).lean<Campaign>();
    if (!campaign) throw Errors.notFound('Campaign');
    let target: Target;
    try {
      target = await this.target(orgId, { id: campaign._id, adAccountId: campaign.adAccountId, externalId: campaign.externalId });
    } catch (error) {
      if (error instanceof PrecheckFailure) throw new AppError(422, 'VALIDATION_ERROR', error.message);
      throw error;
    }
    const support = target.writer.support(input.type, { scopes: target.integration.scopes ?? [], campaign });
    if (!support.supported) throw new AppError(422, 'VALIDATION_ERROR', support.reason ?? 'This action is not supported for this campaign.');

    const currency = target.account.currency ?? 'XXX';
    const synced: CampaignChangeState = { status: campaign.status === 'ACTIVE' || campaign.status === 'PAUSED' ? campaign.status : 'UNKNOWN', dailyBudgetMicros: campaign.budget?.type === 'DAILY' && !campaign.budget.shared ? campaign.budget.amountMicros : null };
    let before: CampaignChangeState;
    let after: CampaignChangeState;
    if (input.type === 'SET_DAILY_BUDGET') {
      const micros = decimalToMicros(input.dailyBudget!);
      if (roundBudgetMicros(micros, currency) !== micros) throw new AppError(422, 'VALIDATION_ERROR', `The amount must be in whole units of the smallest ${currency} denomination.`);
      before = { dailyBudgetMicros: synced.dailyBudgetMicros ?? null };
      after = { dailyBudgetMicros: micros };
    } else {
      before = { status: synced.status };
      after = { status: input.type === 'PAUSE_CAMPAIGN' ? 'PAUSED' : 'ACTIVE' };
    }
    if (options.rollbackOf) {
      // A rollback restores exactly the values the original change replaced.
      before = options.rollbackOf.after;
      after = options.rollbackOf.before;
    }
    const limits = await this.settings.limits(orgId);
    const check = checkActionLimits(input.type, before, after, limits);
    if (!check.ok) throw new AppError(422, 'VALIDATION_ERROR', check.violations.join(' '), check.violations.map((message) => ({ path: 'body', message })));

    let source: OptimizationAction['source'] = null;
    if (input.source) {
      const run = await OptimizationRunModel.findOne({ _id: new Types.ObjectId(input.source.runId), organizationId: orgId }, { opportunities: 1 }).lean();
      const opp = run?.opportunities.find((o) => o.id === input.source!.opportunityId);
      if (!opp || !opp.campaign.id.equals(campaign._id)) throw Errors.badRequest('The opportunity does not belong to this campaign');
      source = { runId: run!._id, opportunityId: opp.id };
    }

    const now = new Date();
    const snapshot: CampaignSnapshot = { id: campaign._id, externalId: campaign.externalId, name: campaign.name, provider: campaign.provider, adAccountId: target.account._id, accountExternalId: target.account.externalId, accountName: target.account.name, integrationId: target.integration._id, currency, status: campaign.status };
    let action: OptimizationAction;
    try {
      const [created] = await OptimizationActionModel.create([
        {
          organizationId: orgId,
          type: input.type,
          status: 'PENDING_APPROVAL',
          campaign: snapshot,
          before,
          after,
          summary: describeChange(input.type, before, after, currency, check.changePercent),
          changePercent: check.changePercent,
          reason: input.reason ?? null,
          source,
          rollbackOf: options.rollbackOf?._id ?? null,
          proposedBy: actor.userId,
          proposedAt: now,
          expiresAt: new Date(now.getTime() + limits.approvalTtlHours * 3_600_000),
          openLock: String(campaign._id),
        },
      ]);
      action = created!.toObject();
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw Errors.conflict('This campaign already has an open action. Approve, reject or cancel it first.');
      throw error;
    }
    if (source) await OptimizationRunModel.updateOne({ _id: source.runId, organizationId: orgId }, { $set: { 'opportunities.$[o].actionId': action._id } }, { arrayFilters: [{ 'o.id': source.opportunityId }] });
    await this.event(action, options.rollbackOf ? 'ROLLBACK_PROPOSED' : 'PROPOSED', actor.userId, options.rollbackOf ? `Rollback of a previous change proposed: ${action.summary}` : `Proposed: ${action.summary}`, { before, after, ...(options.rollbackOf && { rollbackOf: String(options.rollbackOf._id) }) });
    await this.audit(req, action, AUDIT_ACTIONS.OPTIMIZATION_ACTION_PROPOSE, { changePercent: check.changePercent, rollbackOf: options.rollbackOf ? String(options.rollbackOf._id) : null }, actor.userId);
    return action;
  }

  async proposeRollback(req: Request, actor: AiActor, id: string, version: number) {
    const original = await this.find(actor.tenant.organizationId, id);
    if (original.version !== version) throw Errors.conflict('The action changed. Reload and try again.');
    const possible = await this.rollbackState(original);
    if (!possible.possible) throw new AppError(422, 'VALIDATION_ERROR', possible.reason ?? 'This change cannot be rolled back automatically.');
    return this.propose(req, actor, { campaignId: String(original.campaign.id), type: inverseAction(original.type), ...(original.type === 'SET_DAILY_BUDGET' && { dailyBudget: formatMicros(original.before.dailyBudgetMicros!, original.campaign.currency) }), reason: `Rollback of action ${String(original._id)}` }, { rollbackOf: original });
  }

  /** A change can be reversed automatically only if it was applied and the provider still supports the inverse. */
  private async rollbackState(action: OptimizationAction): Promise<{ possible: boolean; reason: string | null }> {
    if (action.status !== 'SUCCEEDED') return { possible: false, reason: action.status === 'UNCERTAIN' ? 'The outcome is uncertain; resolve it before reverting.' : 'Only applied changes can be rolled back.' };
    if (action.rolledBackBy) return { possible: false, reason: 'A rollback was already proposed for this change.' };
    if (action.rollbackOf) return { possible: false, reason: 'This change is itself a rollback. Propose a new change instead.' };
    try {
      const t = await this.target(action.organizationId, action.campaign);
      const s = t.writer.support(inverseAction(action.type), { scopes: t.integration.scopes ?? [], campaign: t.campaign });
      return s.supported ? { possible: true, reason: null } : { possible: false, reason: s.reason };
    } catch (error) {
      if (error instanceof PrecheckFailure) return { possible: false, reason: error.message };
      throw error;
    }
  }

  // ── Decisions ──────────────────────────────────────────────────────────

  private async assertApprover(actor: AiActor, action: OptimizationAction) {
    if (!has(actor.tenant, P.OPTIMIZATION_APPROVE)) throw Errors.forbidden('You do not have permission to approve optimization actions');
    if (!has(actor.tenant, ACTION_PERMISSION[action.type])) throw Errors.forbidden(`Approving this action also requires the ${ACTION_PERMISSION[action.type]} permission`);
  }

  /** Why the action cannot be approved right now by this actor (null when it can). */
  private async approveBlock(actor: AiActor, action: OptimizationAction): Promise<string | null> {
    if (action.status !== 'PENDING_APPROVAL') return 'Only actions awaiting approval can be approved.';
    if (action.expiresAt.getTime() <= Date.now()) return 'This proposal expired.';
    if (!has(actor.tenant, P.OPTIMIZATION_APPROVE) || !has(actor.tenant, ACTION_PERMISSION[action.type])) return 'You do not have permission to approve this action.';
    const limits = await this.settings.limits(action.organizationId);
    if (!limits.executionEnabled) return 'Execution is disabled in optimization settings. An administrator must enable it first.';
    if (limits.requireSeparateApprover && action.proposedBy && actor.userId && action.proposedBy.equals(actor.userId)) return 'Your organization requires a different member to approve actions you proposed.';
    const check = checkActionLimits(action.type, action.before, action.after, limits);
    if (!check.ok) return check.violations.join(' ');
    return this.cooldownBlock(action.organizationId, action.campaign.id, limits.campaignCooldownHours, action._id);
  }

  async approve(req: Request, actor: AiActor, id: string, input: { version: number; note?: string | undefined }) {
    const action = await this.find(actor.tenant.organizationId, id);
    await this.assertApprover(actor, action);
    if (action.status === 'PENDING_APPROVAL' && action.expiresAt.getTime() <= Date.now()) {
      await this.expire(action, 'The proposal expired before it was approved.');
      throw Errors.conflict('This proposal expired. Propose the change again.');
    }
    if (action.version !== input.version) throw Errors.conflict('The action changed since you opened it. Review it again before approving.');
    const block = await this.approveBlock(actor, action);
    if (block) throw Errors.conflict(block);
    const now = new Date();
    const approved = await OptimizationActionModel.findOneAndUpdate(
      { _id: action._id, organizationId: action.organizationId, status: 'PENDING_APPROVAL', version: input.version },
      { $set: { status: 'APPROVED', approval: { by: actor.userId, at: now, note: input.note ?? null }, executeBy: new Date(now.getTime() + APPROVAL_EXECUTION_WINDOW_MINUTES * 60_000) }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    ).lean<OptimizationAction>();
    if (!approved) throw Errors.conflict('The action was changed or decided by someone else. Reload it.');
    // The approval is the authorization for a live change: fail the request if it cannot be audited.
    await this.audit(req, approved, AUDIT_ACTIONS.OPTIMIZATION_ACTION_APPROVE, { note: Boolean(input.note) }, actor.userId, true);
    await this.event(approved, 'APPROVED', actor.userId, `Approved for execution: ${approved.summary}`, { note: input.note ?? null });
    await this.dispatch(approved);
    return approved;
  }

  async reject(req: Request, actor: AiActor, id: string, input: { version: number; note?: string | undefined }) {
    const action = await this.find(actor.tenant.organizationId, id);
    await this.assertApprover(actor, action);
    const updated = await OptimizationActionModel.findOneAndUpdate(
      { _id: action._id, organizationId: action.organizationId, status: 'PENDING_APPROVAL', version: input.version },
      { $set: { status: 'REJECTED', decision: { kind: 'REJECTED', by: actor.userId, at: new Date(), note: input.note ?? null }, openLock: null }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    ).lean<OptimizationAction>();
    if (!updated) throw Errors.conflict('Only actions awaiting approval can be rejected (or the action changed — reload it).');
    await this.event(updated, 'REJECTED', actor.userId, 'Rejected', { note: input.note ?? null });
    await this.audit(req, updated, AUDIT_ACTIONS.OPTIMIZATION_ACTION_REJECT, {}, actor.userId);
    return updated;
  }

  /** Cancels an action that has not started executing (proposer or approver). */
  async cancel(req: Request, actor: AiActor, id: string, input: { version: number; note?: string | undefined }) {
    const action = await this.find(actor.tenant.organizationId, id);
    const isProposer = Boolean(action.proposedBy && actor.userId && action.proposedBy.equals(actor.userId) && has(actor.tenant, P.OPTIMIZATION_PROPOSE));
    if (!isProposer && !has(actor.tenant, P.OPTIMIZATION_APPROVE)) throw Errors.forbidden('Only the proposer or an approver can cancel this action');
    const updated = await OptimizationActionModel.findOneAndUpdate(
      { _id: action._id, organizationId: action.organizationId, status: { $in: ['PENDING_APPROVAL', 'APPROVED'] }, version: input.version },
      { $set: { status: 'CANCELLED', decision: { kind: 'CANCELLED', by: actor.userId, at: new Date(), note: input.note ?? null }, openLock: null }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    ).lean<OptimizationAction>();
    if (!updated) throw Errors.conflict('The action can no longer be cancelled (it may already be executing). Reload it.');
    await this.event(updated, 'CANCELLED', actor.userId, 'Cancelled before execution', { note: input.note ?? null });
    await this.audit(req, updated, AUDIT_ACTIONS.OPTIMIZATION_ACTION_CANCEL, {}, actor.userId);
    return updated;
  }

  private async expire(action: Pick<OptimizationAction, '_id' | 'organizationId' | 'status'> & Partial<OptimizationAction>, message: string) {
    const updated = await OptimizationActionModel.findOneAndUpdate(
      { _id: action._id, organizationId: action.organizationId, status: action.status },
      { $set: { status: 'EXPIRED', openLock: null, failure: action.status === 'APPROVED' ? { category: 'APPROVAL_EXPIRED', message } : null }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    ).lean<OptimizationAction>();
    if (!updated) return;
    await this.event(updated, 'EXPIRED', null, message);
    await this.audit(null, updated, AUDIT_ACTIONS.OPTIMIZATION_ACTION_EXPIRE, { from: action.status });
  }

  // ── Execution (worker) ─────────────────────────────────────────────────

  /** Claims and executes one approved action. Safe to call repeatedly: only one claim succeeds. */
  async execute(organizationId: string, actionId: string): Promise<{ status: OptimizationActionStatus } | null> {
    const orgId = new Types.ObjectId(organizationId);
    const now = new Date();
    const action = await OptimizationActionModel.findOneAndUpdate(
      { _id: new Types.ObjectId(actionId), organizationId: orgId, status: 'APPROVED' },
      { $set: { status: 'EXECUTING', 'execution.leaseOwner': this.workerId, 'execution.leaseExpiresAt': new Date(now.getTime() + LEASE_MS), 'execution.startedAt': now, failure: null }, $inc: { 'execution.attempts': 1, version: 1 } },
      { returnDocument: 'after' },
    ).lean<OptimizationAction>();
    if (!action) return null;
    await this.event(action, 'EXECUTION_STARTED', null, `Execution started (attempt ${action.execution.attempts})`);
    let slotTaken = false;
    try {
      // 1. The approval must still be fresh.
      if (!action.executeBy || action.executeBy.getTime() < now.getTime()) throw new PrecheckFailure('APPROVAL_EXPIRED', 'The approval is older than the execution window. Approve the change again.');
      // 2. The approver must still be a member with the required permissions.
      let approver: AiActor;
      try {
        approver = await actorForUser(orgId, action.approval!.by!);
      } catch {
        throw new PrecheckFailure('PERMISSION', 'The approver no longer has access to this organization.');
      }
      if (!has(approver.tenant, P.OPTIMIZATION_APPROVE) || !has(approver.tenant, ACTION_PERMISSION[action.type])) throw new PrecheckFailure('PERMISSION', 'The approver no longer has permission for this action.');
      // 3. Settings and limits as they are now.
      const limits = await this.settings.limits(orgId);
      if (!limits.executionEnabled) throw new PrecheckFailure('DISABLED', 'Execution was disabled in optimization settings after approval.');
      const check = checkActionLimits(action.type, action.before, action.after, limits);
      if (!check.ok) throw new PrecheckFailure('LIMIT', check.violations.join(' '));
      const cooldown = await this.cooldownBlock(orgId, action.campaign.id, limits.campaignCooldownHours, action._id);
      if (cooldown) throw new PrecheckFailure('LIMIT', cooldown);
      // 4. Tenant ownership, connection and provider capability.
      const target = await this.target(orgId, action.campaign);
      const support = target.writer.support(action.type, { scopes: target.integration.scopes ?? [], campaign: target.campaign });
      if (!support.supported) throw new PrecheckFailure('NOT_SUPPORTED', support.reason ?? 'The provider does not support this action for this campaign.');
      // 5. Daily execution limit (atomic).
      slotTaken = await this.settings.takeDailySlot(orgId, limits.maxActionsPerDay);
      if (!slotTaken) throw new PrecheckFailure('LIMIT', `The daily limit of ${limits.maxActionsPerDay} executed actions was reached.`);
      // 6. Connectivity and the campaign's LIVE state, which must equal the approved "before".
      let accessToken: WriteTarget['accessToken'];
      try {
        accessToken = await this.ctx.integrations.tokens.getAccessToken({ organizationId: orgId }, target.integration);
      } catch (error) {
        throw new PrecheckFailure('CONNECTION', error instanceof ProviderError ? error.message : 'Could not obtain access to the ad platform.');
      }
      const wt = this.writeTarget(target, accessToken);
      let live: LiveCampaignState;
      try {
        live = await target.writer.readState(wt);
      } catch (error) {
        throw new PrecheckFailure(error instanceof ProviderError && error.kind === 'RATE_LIMIT' ? 'RATE_LIMIT' : 'CONNECTION', `Could not read the campaign’s current state: ${error instanceof ProviderError ? error.message : 'provider unreachable'}`, error instanceof ProviderError ? providerDetails(error) : {});
      }
      const liveBefore = toLiveChangeState(live);
      await OptimizationActionModel.updateOne({ _id: action._id, organizationId: orgId }, { $set: { 'execution.liveBefore': liveBefore } });
      if (live.status === 'REMOVED' || !stateMatches(action.type, liveBefore, action.before)) {
        throw new PrecheckFailure('STALE_STATE', `The campaign changed since the proposal (now: ${describeLive(action.type, liveBefore, action.campaign.currency)}; approved from: ${describeLive(action.type, action.before, action.campaign.currency)}). Nothing was changed.`, { live: liveBefore });
      }
      // 7. Provider-side dry run.
      try {
        await target.writer.apply(wt, action.type, action.after, live, { validateOnly: true });
      } catch (error) {
        const pe = error instanceof ProviderError ? error : null;
        throw new PrecheckFailure(pe?.kind === 'RATE_LIMIT' ? 'RATE_LIMIT' : pe && definitelyRejected(pe) ? 'PROVIDER_REJECTED' : 'CONNECTION', `The provider’s validation failed: ${pe?.message ?? 'unknown error'}`, pe ? providerDetails(pe) : {});
      }
      await OptimizationActionModel.updateOne({ _id: action._id, organizationId: orgId }, { $set: { 'execution.validated': true } });
      await this.event(action, 'VALIDATED', null, 'Live state matches the approval and the provider accepted a validate-only request', { live: liveBefore });

      // 8. Apply. From here on, a failure without a definite rejection is UNCERTAIN.
      const sent = await OptimizationActionModel.updateOne({ _id: action._id, organizationId: orgId, status: 'EXECUTING', 'execution.leaseOwner': this.workerId }, { $set: { 'execution.applySentAt': new Date() } });
      if (!sent.modifiedCount) throw new PrecheckFailure('UNKNOWN', 'The execution lease was lost before the change was sent. Nothing was changed.');
      await this.audit(null, action, AUDIT_ACTIONS.OPTIMIZATION_EXECUTION_ATTEMPT, { approvedBy: String(action.approval!.by), attempt: action.execution.attempts }, null, true);
      await this.event(action, 'APPLY_SENT', null, `Change sent to ${PROVIDER_LABEL[action.campaign.provider]}`);
      let requestId: string | null = null;
      try {
        requestId = (await target.writer.apply(wt, action.type, action.after, live, { validateOnly: false })).requestId;
      } catch (error) {
        if (definitelyRejected(error)) {
          const pe = error as ProviderError;
          return this.finish(action, 'FAILED', { category: pe.kind === 'RATE_LIMIT' ? 'RATE_LIMIT' : pe.kind === 'PERMISSION' || pe.kind === 'AUTH' ? 'PERMISSION' : 'PROVIDER_REJECTED', message: `${PROVIDER_LABEL[action.campaign.provider]} rejected the change: ${pe.message}` }, { provider: providerDetails(pe) });
        }
        await OptimizationActionModel.updateOne({ _id: action._id, organizationId: orgId }, { $set: { status: 'UNCERTAIN', failure: { category: 'UNKNOWN', message: 'The provider did not confirm the change (timeout or server error). Checking the campaign’s live state.' }, 'execution.leaseOwner': null, 'execution.leaseExpiresAt': null } });
        await this.event(action, 'UNCERTAIN', null, 'The provider did not confirm the change; the outcome is being checked against the live campaign', error instanceof ProviderError ? { provider: providerDetails(error) } : {});
        await this.audit(null, action, AUDIT_ACTIONS.OPTIMIZATION_EXECUTION_RESULT, { outcome: 'UNCERTAIN' });
        return this.reconcile(orgId, action._id);
      }
      // 9. Verify by reading the campaign back.
      let liveAfter: CampaignChangeState | null = null;
      try {
        liveAfter = toLiveChangeState(await target.writer.readState(wt));
      } catch {
        liveAfter = null;
      }
      if (liveAfter && !stateMatches(action.type, liveAfter, action.after)) {
        await OptimizationActionModel.updateOne({ _id: action._id, organizationId: orgId }, { $set: { status: 'UNCERTAIN', 'execution.providerRequestId': requestId, 'execution.liveAfter': liveAfter, 'execution.leaseOwner': null, failure: { category: 'UNKNOWN', message: 'The provider accepted the change but the campaign does not show it yet. It will be checked again.' } } });
        await this.event(action, 'UNCERTAIN', null, 'Accepted by the provider but not yet visible on the campaign', { liveAfter, requestId });
        await this.audit(null, action, AUDIT_ACTIONS.OPTIMIZATION_EXECUTION_RESULT, { outcome: 'UNCERTAIN', requestId });
        return { status: 'UNCERTAIN' };
      }
      return this.finish(action, 'SUCCEEDED', null, { requestId, liveAfter, verified: Boolean(liveAfter) });
    } catch (error) {
      if (error instanceof PrecheckFailure) {
        if (slotTaken) await this.settings.releaseDailySlot(orgId);
        await this.event(action, 'PRECHECK_FAILED', null, error.message, error.data);
        return this.finish(action, 'FAILED', { category: error.category, message: error.message }, {});
      }
      // Unexpected error before the write was sent: nothing changed.
      this.ctx.logger.error({ err: { message: (error as Error).message }, actionId }, 'Optimization execution error');
      const current = await OptimizationActionModel.findOne({ _id: action._id, organizationId: orgId }, { 'execution.applySentAt': 1, status: 1 }).lean<Pick<OptimizationAction, 'status' | 'execution'>>();
      if (current?.status === 'EXECUTING' && !current.execution?.applySentAt) {
        if (slotTaken) await this.settings.releaseDailySlot(orgId);
        return this.finish(action, 'FAILED', { category: 'UNKNOWN', message: 'An internal error occurred before the change was sent. Nothing was changed.' }, {});
      }
      if (current?.status === 'EXECUTING') {
        await OptimizationActionModel.updateOne({ _id: action._id, organizationId: orgId, status: 'EXECUTING' }, { $set: { status: 'UNCERTAIN', 'execution.leaseOwner': null } });
        await this.event(action, 'UNCERTAIN', null, 'An internal error occurred after the change was sent; the outcome will be checked');
      }
      return null;
    }
  }

  /** Records a terminal outcome, releases the campaign lock and updates the local campaign on success. */
  private async finish(action: OptimizationAction, status: 'SUCCEEDED' | 'FAILED', failure: { category: ExecutionFailureCategory; message: string } | null, details: { requestId?: string | null; liveAfter?: CampaignChangeState | null; verified?: boolean; provider?: Record<string, unknown> }) {
    const orgId = action.organizationId;
    const finishedAt = new Date();
    // History first, then the status: anyone who sees the terminal status also sees its event.
    // A crash in between leaves the action EXECUTING/UNCERTAIN, which recovery reconciles.
    if (status === 'SUCCEEDED') {
      await this.applyLocally(action);
      if (action.rollbackOf) await OptimizationActionModel.updateOne({ _id: action.rollbackOf, organizationId: orgId }, { $set: { rolledBackBy: action._id } });
      await this.event(action, 'SUCCEEDED', null, `Applied on ${PROVIDER_LABEL[action.campaign.provider]}${details.verified ? ' and verified on the live campaign' : ' (confirmed by the provider; the verification read failed)'}`, { requestId: details.requestId ?? null, liveAfter: details.liveAfter ?? null });
    } else {
      await this.event(action, 'FAILED', null, failure!.message, { category: failure!.category, ...(details.provider && { provider: details.provider }) });
    }
    await this.audit(null, action, AUDIT_ACTIONS.OPTIMIZATION_EXECUTION_RESULT, { outcome: status, category: failure?.category ?? null, requestId: details.requestId ?? null, verified: details.verified ?? false });
    await OptimizationActionModel.updateOne(
      { _id: action._id, organizationId: orgId },
      {
        $set: {
          status,
          failure,
          openLock: null,
          'execution.finishedAt': finishedAt,
          'execution.leaseOwner': null,
          'execution.leaseExpiresAt': null,
          ...(details.requestId !== undefined && { 'execution.providerRequestId': details.requestId }),
          ...(details.liveAfter !== undefined && { 'execution.liveAfter': details.liveAfter }),
          ...(details.verified !== undefined && { 'execution.verified': details.verified }),
        },
        $inc: { version: 1 },
      },
    );
    return { status };
  }

  /** Mirrors an applied change in the synced campaign record (the next sync confirms it). */
  private async applyLocally(action: OptimizationAction) {
    const set = action.type === 'SET_DAILY_BUDGET' ? { 'budget.amountMicros': action.after.dailyBudgetMicros } : { status: action.after.status };
    await CampaignModel.updateOne({ _id: action.campaign.id, organizationId: action.organizationId }, { $set: set });
    await this.ctx.analyticsCache.invalidate(String(action.organizationId));
  }

  /**
   * Determines the outcome of an UNCERTAIN action from the provider's live state: the approved
   * "after" → SUCCEEDED; the "before" → FAILED (not applied); anything else stays UNCERTAIN for
   * manual review. Never retries the write.
   */
  async reconcile(organizationId: Types.ObjectId, actionId: Types.ObjectId): Promise<{ status: OptimizationActionStatus }> {
    const action = await OptimizationActionModel.findOneAndUpdate(
      { _id: actionId, organizationId, status: 'UNCERTAIN' },
      { $set: { 'execution.lastReconcileAt': new Date() }, $inc: { 'execution.reconcileAttempts': 1 } },
      { returnDocument: 'after' },
    ).lean<OptimizationAction>();
    if (!action) return { status: (await OptimizationActionModel.findOne({ _id: actionId, organizationId }, { status: 1 }).lean())?.status ?? 'FAILED' };
    let live: CampaignChangeState;
    try {
      const target = await this.target(organizationId, action.campaign);
      const token = await this.ctx.integrations.tokens.getAccessToken({ organizationId }, target.integration);
      live = toLiveChangeState(await target.writer.readState(this.writeTarget(target, token)));
    } catch (error) {
      await this.event(action, 'RECONCILED', null, `Could not read the campaign to determine the outcome (attempt ${action.execution.reconcileAttempts}); will retry.`, error instanceof ProviderError ? { provider: providerDetails(error) } : {});
      return { status: 'UNCERTAIN' };
    }
    await this.audit(null, action, AUDIT_ACTIONS.OPTIMIZATION_EXECUTION_RECONCILE, { live, attempt: action.execution.reconcileAttempts });
    if (stateMatches(action.type, live, action.after)) {
      await this.event(action, 'RECONCILED', null, 'The live campaign shows the approved change', { live });
      return this.finish(action, 'SUCCEEDED', null, { liveAfter: live, verified: true });
    }
    if (stateMatches(action.type, live, action.before)) {
      await this.event(action, 'RECONCILED', null, 'The live campaign still shows the previous value: the change was not applied', { live });
      return this.finish(action, 'FAILED', { category: 'NOT_APPLIED', message: 'The provider did not apply the change (verified against the live campaign).' }, { liveAfter: live, verified: true });
    }
    await OptimizationActionModel.updateOne({ _id: action._id, organizationId }, { $set: { 'execution.liveAfter': live } });
    await this.event(action, 'RECONCILED', null, 'The live campaign shows neither the previous nor the approved value (it may have been changed on the platform). Manual review is required.', { live });
    return { status: 'UNCERTAIN' };
  }

  /** Member-triggered re-check of an UNCERTAIN action. */
  async recheck(req: Request, actor: AiActor, id: string) {
    const action = await this.find(actor.tenant.organizationId, id);
    await this.assertApprover(actor, action);
    if (action.status !== 'UNCERTAIN') throw Errors.conflict('Only actions with an uncertain outcome can be re-checked.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.OPTIMIZATION_EXECUTION_RECONCILE, resourceType: 'OptimizationAction', resourceId: action._id, metadata: { requestedBy: 'member' } });
    return this.reconcile(action.organizationId, action._id);
  }

  /**
   * After manual review of an UNCERTAIN action on the platform, an approver releases the
   * campaign lock. The action stays UNCERTAIN in history (its outcome was never proven).
   */
  async releaseUncertain(req: Request, actor: AiActor, id: string, input: { version: number; note?: string | undefined }) {
    const action = await this.find(actor.tenant.organizationId, id);
    await this.assertApprover(actor, action);
    if (!input.note) throw Errors.badRequest('Describe what you verified on the platform');
    const updated = await OptimizationActionModel.findOneAndUpdate(
      { _id: action._id, organizationId: action.organizationId, status: 'UNCERTAIN', version: input.version, openLock: { $ne: null } },
      { $set: { openLock: null, decision: { kind: 'CANCELLED', by: actor.userId, at: new Date(), note: input.note } }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    ).lean<OptimizationAction>();
    if (!updated) throw Errors.conflict('The action is not an open uncertain action (or it changed — reload it).');
    await this.event(updated, 'RECONCILED', actor.userId, `Reviewed manually; campaign lock released: ${input.note}`);
    await this.audit(req, updated, AUDIT_ACTIONS.OPTIMIZATION_EXECUTION_RECONCILE, { manualReview: true }, actor.userId);
    return updated;
  }

  /**
   * Maintenance (every few minutes and at worker start): expire stale proposals and approvals,
   * re-dispatch approved actions whose job was lost, recover executions from crashed workers
   * (UNCERTAIN if the write may have been sent), and reconcile UNCERTAIN actions.
   */
  async recover(now = new Date()) {
    const out = { expired: 0, redispatched: 0, uncertain: 0, reconciled: 0 };
    const scan = <T>(filter: Record<string, unknown>) => OptimizationActionModel.find(filter).setOptions({ skipTenantGuard: true }).limit(200).lean<T[]>();

    for (const a of await scan<OptimizationAction>({ status: 'PENDING_APPROVAL', expiresAt: { $lt: now } })) {
      await this.expire(a, 'The proposal expired without a decision.');
      out.expired += 1;
    }
    for (const a of await scan<OptimizationAction>({ status: 'APPROVED' })) {
      if (!a.executeBy || a.executeBy < now) {
        await this.expire(a, 'The approved change did not start within the execution window and was not applied.');
        out.expired += 1;
      } else if (a.updatedAt < new Date(now.getTime() - 2 * 60_000)) {
        await OptimizationActionModel.updateOne({ _id: a._id, organizationId: a.organizationId, status: 'APPROVED' }, { $set: { updatedAt: now } });
        await this.dispatch(a);
        out.redispatched += 1;
      }
    }
    for (const a of await scan<OptimizationAction>({ status: 'EXECUTING', 'execution.leaseExpiresAt': { $lt: now } })) {
      if (a.execution.applySentAt) {
        const r = await OptimizationActionModel.updateOne({ _id: a._id, organizationId: a.organizationId, status: 'EXECUTING' }, { $set: { status: 'UNCERTAIN', 'execution.leaseOwner': null } });
        if (r.modifiedCount) {
          await this.event(a, 'UNCERTAIN', null, 'The worker stopped after sending the change; the outcome will be checked against the live campaign');
          out.uncertain += 1;
        }
      } else {
        // Nothing was sent: safe to run the pre-checks again within the execution window.
        const r = await OptimizationActionModel.updateOne({ _id: a._id, organizationId: a.organizationId, status: 'EXECUTING', 'execution.applySentAt': null }, { $set: { status: 'APPROVED', 'execution.leaseOwner': null, 'execution.leaseExpiresAt': null } });
        if (r.modifiedCount) {
          await this.dispatch(a);
          out.redispatched += 1;
        }
      }
    }
    for (const a of await scan<OptimizationAction>({ status: 'UNCERTAIN', 'execution.reconcileAttempts': { $lt: MAX_RECONCILE_ATTEMPTS }, $or: [{ 'execution.lastReconcileAt': null }, { 'execution.lastReconcileAt': { $lt: new Date(now.getTime() - 4 * 60_000) } }] })) {
      await this.reconcile(a.organizationId, a._id);
      out.reconciled += 1;
    }
    return out;
  }

  // ── Read ───────────────────────────────────────────────────────────────

  async list(actor: AiActor, q: { status?: OptimizationActionStatus | undefined; group?: 'open' | 'history' | undefined; campaignId?: string | undefined; page: number; limit: number }) {
    const filter: Record<string, unknown> = { organizationId: actor.tenant.organizationId };
    if (q.status) filter.status = q.status;
    else if (q.group === 'open') filter.status = { $in: OPEN_ACTION_STATUSES };
    else if (q.group === 'history') filter.status = { $nin: ['PENDING_APPROVAL', 'APPROVED', 'EXECUTING'] };
    if (q.campaignId) filter['campaign.id'] = new Types.ObjectId(q.campaignId);
    const [items, total] = await Promise.all([
      OptimizationActionModel.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<OptimizationAction[]>(),
      OptimizationActionModel.countDocuments(filter),
    ]);
    return { items: await Promise.all(items.map((a) => this.toDto(actor, a, false))), total, page: q.page, limit: q.limit };
  }

  async get(actor: AiActor, id: string) {
    return this.toDto(actor, await this.find(actor.tenant.organizationId, id), true);
  }

  async counts(organizationId: Types.ObjectId) {
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [pendingApproval, inProgress, succeeded30d, failed30d, uncertain] = await Promise.all([
      OptimizationActionModel.countDocuments({ organizationId, status: 'PENDING_APPROVAL' }),
      OptimizationActionModel.countDocuments({ organizationId, status: { $in: ['APPROVED', 'EXECUTING'] } }),
      OptimizationActionModel.countDocuments({ organizationId, status: 'SUCCEEDED', 'execution.finishedAt': { $gte: since } }),
      OptimizationActionModel.countDocuments({ organizationId, status: 'FAILED', 'execution.finishedAt': { $gte: since } }),
      OptimizationActionModel.countDocuments({ organizationId, status: 'UNCERTAIN' }),
    ]);
    return { pendingApproval, inProgress, succeeded30d, failed30d, uncertain };
  }

  private async toDto(actor: AiActor, a: OptimizationAction, withEvents: boolean): Promise<OptimizationActionDto> {
    const events = withEvents ? await OptimizationActionEventModel.find({ organizationId: a.organizationId, actionId: a._id }).sort({ at: 1, _id: 1 }).limit(200).lean<OptimizationActionEvent[]>() : [];
    const userIds = [a.proposedBy, a.approval?.by, a.decision?.by, ...events.map((e) => e.actorId)].filter(Boolean) as Types.ObjectId[];
    const users = userIds.length ? await UserModel.find({ _id: { $in: userIds } }, { name: 1 }).lean() : [];
    const user = (id: Types.ObjectId | null | undefined) => {
      if (!id) return null;
      const u = users.find((x) => x._id.equals(id));
      return { id: String(id), name: u?.name ?? 'Former member' };
    };
    const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
    const isProposer = Boolean(a.proposedBy && actor.userId && a.proposedBy.equals(actor.userId));
    const approver = has(actor.tenant, P.OPTIMIZATION_APPROVE) && has(actor.tenant, ACTION_PERMISSION[a.type]);
    const approveBlockedReason = a.status === 'PENDING_APPROVAL' ? await this.approveBlock(actor, a) : null;
    const rollback = withEvents ? await this.rollbackState(a) : { possible: false, reason: null };
    const provider = PROVIDER_LABEL[a.campaign.provider];
    const manualRecovery =
      a.status === 'UNCERTAIN'
        ? `Open the campaign “${a.campaign.name}” in ${provider} (account ${a.campaign.accountName || a.campaign.accountExternalId}). If it shows ${describeLive(a.type, a.after, a.campaign.currency)}, the change was applied; if it shows ${describeLive(a.type, a.before, a.campaign.currency)}, it was not. Correct it there if needed, then release the lock here with a note.`
        : a.status === 'SUCCEEDED' && !rollback.possible && withEvents && !a.rolledBackBy
          ? `To revert, set ${describeLive(a.type, a.before, a.campaign.currency)} manually in ${provider}.`
          : null;
    return {
      id: String(a._id),
      type: a.type,
      status: a.status,
      campaign: { id: String(a.campaign.id), externalId: a.campaign.externalId, name: a.campaign.name, provider: a.campaign.provider, adAccountId: String(a.campaign.adAccountId), accountName: a.campaign.accountName, accountExternalId: a.campaign.accountExternalId, currency: a.campaign.currency, status: a.campaign.status },
      before: a.before,
      after: a.after,
      summary: a.summary,
      changePercent: a.changePercent,
      reason: a.reason,
      source: a.source ? { runId: String(a.source.runId), opportunityId: a.source.opportunityId } : null,
      rollbackOf: a.rollbackOf ? String(a.rollbackOf) : null,
      rolledBackBy: a.rolledBackBy ? String(a.rolledBackBy) : null,
      proposedBy: user(a.proposedBy),
      proposedAt: a.proposedAt.toISOString(),
      expiresAt: a.expiresAt.toISOString(),
      approval: a.approval ? { by: user(a.approval.by), at: a.approval.at.toISOString(), note: a.approval.note } : null,
      decision: a.decision ? { by: user(a.decision.by), at: a.decision.at.toISOString(), note: a.decision.note, kind: a.decision.kind } : null,
      execution: {
        attempts: a.execution?.attempts ?? 0,
        startedAt: iso(a.execution?.startedAt),
        finishedAt: iso(a.execution?.finishedAt),
        validated: Boolean(a.execution?.validated),
        verified: Boolean(a.execution?.verified),
        liveBefore: a.execution?.liveBefore ?? null,
        liveAfter: a.execution?.liveAfter ?? null,
        providerRequestId: a.execution?.providerRequestId ?? null,
        reconcileAttempts: a.execution?.reconcileAttempts ?? 0,
      },
      failure: a.failure,
      manualRecovery,
      allowed: {
        approve: a.status === 'PENDING_APPROVAL' && approver && !approveBlockedReason,
        reject: a.status === 'PENDING_APPROVAL' && approver,
        cancel: ['PENDING_APPROVAL', 'APPROVED'].includes(a.status) && ((isProposer && has(actor.tenant, P.OPTIMIZATION_PROPOSE)) || has(actor.tenant, P.OPTIMIZATION_APPROVE)),
        recheck: a.status === 'UNCERTAIN' && approver,
        rollback: rollback.possible && has(actor.tenant, P.OPTIMIZATION_PROPOSE),
      },
      approveBlockedReason,
      rollback,
      events: events.map((e) => ({ type: e.type, at: e.at.toISOString(), actor: { type: e.actorType, id: e.actorId ? String(e.actorId) : null, name: user(e.actorId)?.name ?? null }, message: e.message, data: e.data ?? {} })),
      version: a.version,
    };
  }
}

function describeLive(type: OptimizationActionType, state: CampaignChangeState, currency: string): string {
  if (type === 'SET_DAILY_BUDGET') return `a daily budget of ${money(state.dailyBudgetMicros, currency)}`;
  return `status ${state.status?.toLowerCase() ?? 'unknown'}`;
}

export const ACTION_LABELS = OPTIMIZATION_ACTION_LABELS;
