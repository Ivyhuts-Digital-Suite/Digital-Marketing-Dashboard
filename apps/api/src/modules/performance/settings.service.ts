import type { Request } from 'express';
import type { AnyBulkWriteOperation, Types } from 'mongoose';
import {
  AUDIT_ACTIONS,
  DEFAULT_ALERT_THRESHOLDS,
  DEFAULT_CONVERSION_SETTINGS,
  type AlertThresholds,
  type ConversionSettings,
} from '@mp/shared';
import type { AnalyticsSettingsDto } from '@mp/types';
import type { AnalyticsSettingsInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import type { TenantScope } from '../../lib/mongoose/tenant-repository';
import { applyConversionSettings } from './conversion-mapping';
import { AnalyticsSettingsModel } from './models/analytics-settings.model';
import { PerformanceMetricModel, type PerformanceMetric } from './models/performance-metric.model';

export interface ResolvedSettings {
  conversions: ConversionSettings;
  alertThresholds: AlertThresholds;
  updatedAt: Date | null;
}

const RECOMPUTE_BATCH = 1_000;

/** Organization analytics settings with platform defaults for anything not configured. */
export async function loadSettings(scope: TenantScope): Promise<ResolvedSettings> {
  const doc = await AnalyticsSettingsModel.findOne({ organizationId: scope.organizationId }).lean();
  return {
    conversions: {
      meta: { ...DEFAULT_CONVERSION_SETTINGS.meta, ...(doc?.conversions?.meta ?? {}) },
      google: { ...DEFAULT_CONVERSION_SETTINGS.google, ...(doc?.conversions?.google ?? {}) },
    },
    alertThresholds: { ...DEFAULT_ALERT_THRESHOLDS, ...(doc?.alertThresholds ?? {}) },
    updatedAt: doc?.updatedAt ?? null,
  };
}

export function toSettingsDto(settings: ResolvedSettings): AnalyticsSettingsDto {
  return { conversions: settings.conversions, alertThresholds: settings.alertThresholds, updatedAt: settings.updatedAt?.toISOString() ?? null };
}

export class AnalyticsSettingsService {
  constructor(private readonly ctx: AppContext) {}

  async update(req: Request, scope: TenantScope, actorId: Types.ObjectId, input: AnalyticsSettingsInput): Promise<{ settings: AnalyticsSettingsDto; recomputedRows: number }> {
    const current = await loadSettings(scope);
    const next = {
      conversions: input.conversions ?? current.conversions,
      alertThresholds: { ...current.alertThresholds, ...(input.alertThresholds ?? {}) },
    };
    await AnalyticsSettingsModel.updateOne(
      { organizationId: scope.organizationId },
      { $set: { ...next, updatedBy: actorId } },
      { upsert: true },
    );

    const conversionsChanged = JSON.stringify(current.conversions) !== JSON.stringify(next.conversions);
    const recomputedRows = conversionsChanged ? await recomputeConversions(scope, next.conversions) : 0;
    await this.ctx.analyticsCache.invalidate(String(scope.organizationId));

    await this.ctx.audit.recordFromRequest(req, {
      action: AUDIT_ACTIONS.ANALYTICS_SETTINGS_UPDATE,
      resourceType: 'AnalyticsSettings',
      metadata: { conversionsChanged, thresholdsChanged: Boolean(input.alertThresholds), recomputedRows },
    });
    return { settings: toSettingsDto(await loadSettings(scope)), recomputedRows };
  }
}

/**
 * Re-applies conversion definitions to stored history using the raw Meta actions and Google
 * conversion categories kept on each row — no provider calls, so changing what counts as a
 * lead takes effect for the whole history immediately.
 */
export async function recomputeConversions(scope: TenantScope, settings: ConversionSettings): Promise<number> {
  let updated = 0;
  let batch: AnyBulkWriteOperation<PerformanceMetric>[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    await PerformanceMetricModel.bulkWrite(batch, { ordered: false });
    updated += batch.length;
    batch = [];
  };

  const cursor = PerformanceMetricModel.find(
    { organizationId: scope.organizationId, $or: [{ actions: { $ne: null } }, { conversionCategories: { $ne: null } }] },
    { provider: 1, metrics: 1, actions: 1, actionValuesMicros: 1, conversionCategories: 1 },
  )
    .lean()
    .cursor();
  for await (const row of cursor) {
    const metrics = applyConversionSettings(row.provider, row, settings);
    batch.push({
      updateOne: {
        filter: { _id: row._id, organizationId: scope.organizationId },
        update: {
          $set: {
            'metrics.conversions': metrics.conversions,
            'metrics.leads': metrics.leads,
            'metrics.purchases': metrics.purchases,
            'metrics.conversionValueMicros': metrics.conversionValueMicros,
          },
        },
      },
    });
    if (batch.length >= RECOMPUTE_BATCH) await flush();
  }
  await flush();
  return updated;
}
