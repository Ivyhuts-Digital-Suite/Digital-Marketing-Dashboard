import type { Request } from 'express';
import type { Types } from 'mongoose';
import { AUDIT_ACTIONS, DEFAULT_OPTIMIZATION_LIMITS, INTEGRATION_PROVIDERS, type OptimizationLimits } from '@mp/shared';
import type { OptimizationSettingsDto } from '@mp/types';
import type { OptimizationSettingsInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError } from '../../lib/errors';
import { META_MANAGEMENT_SCOPE } from '../integrations/providers/campaign-writer';
import { OptimizationSettingsModel, type OptimizationSettings } from './models';

export const utcDay = (d = new Date()) => d.toISOString().slice(0, 10);

/** Organization-level safety limits for optimization execution. */
export class OptimizationSettingsService {
  constructor(private readonly ctx: AppContext) {}

  async get(organizationId: Types.ObjectId): Promise<OptimizationSettings> {
    try {
      return (await OptimizationSettingsModel.findOneAndUpdate({ organizationId }, { $setOnInsert: { organizationId } }, { upsert: true, returnDocument: 'after' }).lean<OptimizationSettings>())!;
    } catch (error) {
      // Two first requests raced on the unique index: read the winner.
      if ((error as { code?: number }).code === 11000) return (await OptimizationSettingsModel.findOne({ organizationId }).lean<OptimizationSettings>())!;
      throw error;
    }
  }

  async limits(organizationId: Types.ObjectId): Promise<OptimizationLimits> {
    const s = await this.get(organizationId);
    return {
      executionEnabled: s.executionEnabled,
      allowedActions: s.allowedActions?.length || s.allowedActions ? s.allowedActions : DEFAULT_OPTIMIZATION_LIMITS.allowedActions,
      maxBudgetIncreasePercent: s.maxBudgetIncreasePercent,
      maxBudgetDecreasePercent: s.maxBudgetDecreasePercent,
      maxActionsPerDay: s.maxActionsPerDay,
      campaignCooldownHours: s.campaignCooldownHours,
      approvalTtlHours: s.approvalTtlHours,
      requireSeparateApprover: s.requireSeparateApprover,
    };
  }

  async dto(organizationId: Types.ObjectId): Promise<OptimizationSettingsDto> {
    const s = await this.get(organizationId);
    const writeScopes = { GOOGLE_ADS: 'Uses the existing Google Ads connection (adwords scope).', META_ADS: this.ctx.config.integrations.metaAdsManagementEnabled ? `Requests ${META_MANAGEMENT_SCOPE} on (re)connection.` : `Read-only: set META_ADS_MANAGEMENT_ENABLED=true and reconnect Meta to grant ${META_MANAGEMENT_SCOPE}.` } as const;
    return {
      executionEnabled: s.executionEnabled,
      allowedActions: s.allowedActions,
      maxBudgetIncreasePercent: s.maxBudgetIncreasePercent,
      maxBudgetDecreasePercent: s.maxBudgetDecreasePercent,
      maxActionsPerDay: s.maxActionsPerDay,
      campaignCooldownHours: s.campaignCooldownHours,
      approvalTtlHours: s.approvalTtlHours,
      requireSeparateApprover: s.requireSeparateApprover,
      version: s.version,
      updatedAt: s.updatedAt ? new Date(s.updatedAt).toISOString() : null,
      actionsToday: s.counter?.day === utcDay() ? s.counter.count : 0,
      providers: await Promise.all(INTEGRATION_PROVIDERS.map(async (provider) => {
        const reason = await this.ctx.integrations.providers.unavailableReasonFor(provider, organizationId);
        const p = await this.ctx.integrations.providers.forOrg(provider, organizationId);
        return { provider, available: Boolean(p?.writer) && !reason, reason: reason ?? (p?.writer ? null : 'This provider does not support campaign changes.'), writeScopes: writeScopes[provider] };
      })),
    };
  }

  async update(req: Request, organizationId: Types.ObjectId, userId: Types.ObjectId, input: OptimizationSettingsInput): Promise<OptimizationSettingsDto> {
    const before = await this.get(organizationId);
    const { version, ...fields } = input;
    const updated = await OptimizationSettingsModel.findOneAndUpdate(
      { organizationId, version },
      { $set: { ...fields, allowedActions: [...new Set(fields.allowedActions)], updatedBy: userId }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) throw new AppError(409, 'CONFLICT', 'The settings were changed by someone else. Reload and try again.');
    const changed = (Object.keys(fields) as Array<keyof typeof fields>).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(fields[k]));
    await this.ctx.audit.recordFromRequest(req, {
      action: AUDIT_ACTIONS.OPTIMIZATION_SETTINGS_UPDATE,
      resourceType: 'OptimizationSettings',
      resourceId: updated._id,
      metadata: { changed, executionEnabled: fields.executionEnabled, allowedActions: fields.allowedActions, maxBudgetIncreasePercent: fields.maxBudgetIncreasePercent, maxBudgetDecreasePercent: fields.maxBudgetDecreasePercent, maxActionsPerDay: fields.maxActionsPerDay },
    });
    return this.dto(organizationId);
  }

  /**
   * Atomically takes one execution slot for today (compare-and-set), so concurrent approvals
   * can never exceed maxActionsPerDay. Returns false when the limit is reached.
   */
  async takeDailySlot(organizationId: Types.ObjectId, max: number): Promise<boolean> {
    const day = utcDay();
    const sameDay = await OptimizationSettingsModel.updateOne({ organizationId, 'counter.day': day, 'counter.count': { $lt: max } }, { $inc: { 'counter.count': 1 } });
    if (sameDay.modifiedCount) return true;
    const reset = await OptimizationSettingsModel.updateOne({ organizationId, 'counter.day': { $ne: day } }, { $set: { counter: { day, count: 1 } } });
    return reset.modifiedCount > 0 && max >= 1;
  }

  /** Returns a slot taken by an execution that did not reach the provider (pre-check failure). */
  async releaseDailySlot(organizationId: Types.ObjectId) {
    await OptimizationSettingsModel.updateOne({ organizationId, 'counter.day': utcDay(), 'counter.count': { $gt: 0 } }, { $inc: { 'counter.count': -1 } });
  }
}
