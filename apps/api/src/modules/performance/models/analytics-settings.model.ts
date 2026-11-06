import { model, Schema, type Types } from 'mongoose';
import type { AlertThresholds, AttributionModel, ConversionSettings } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/**
 * Per-organization analytics configuration: which provider events count as conversions /
 * leads / value, and alert thresholds. Absent fields fall back to platform defaults.
 */
export interface AnalyticsSettings {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  conversions: ConversionSettings;
  alertThresholds: AlertThresholds;
  /** CRM lead attribution (M4). Absent → DEFAULT_LEAD_ATTRIBUTION. */
  leadAttribution?: { model: AttributionModel; lookbackDays: number } | null;
  updatedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const settingsSchema = createSchema<AnalyticsSettings>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  conversions: { type: Schema.Types.Mixed, required: true },
  alertThresholds: { type: Schema.Types.Mixed, required: true },
  leadAttribution: { type: Schema.Types.Mixed, default: null },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
});

settingsSchema.plugin(tenantGuardPlugin);
settingsSchema.index({ organizationId: 1 }, { unique: true });

export const AnalyticsSettingsModel = model<AnalyticsSettings>('AnalyticsSettings', settingsSchema);
