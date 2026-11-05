import { model, Schema, type Types } from 'mongoose';
import {
  ALERT_SEVERITIES,
  ALERT_STATUSES,
  ALERT_TYPES,
  INTEGRATION_PROVIDERS,
  type AlertSeverity,
  type AlertStatus,
  type AlertType,
  type IntegrationProvider,
} from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/**
 * A rule-based performance alert. At most one OPEN/ACKNOWLEDGED alert exists per
 * (organization, account, campaign, type); it is updated while the condition persists and
 * RESOLVED automatically once it clears.
 */
export interface PerformanceAlert {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  adAccountId: Types.ObjectId | null;
  campaignId: Types.ObjectId | null;
  provider: IntegrationProvider | null;
  type: AlertType;
  severity: AlertSeverity;
  status: AlertStatus;
  metric: string | null;
  observedValue: number | null;
  baselineValue: number | null;
  threshold: number | null;
  currency: string | null;
  /** Day the condition was evaluated for (account time zone). */
  evaluatedDate: string | null;
  message: string;
  detectedAt: Date;
  lastObservedAt: Date;
  acknowledgedAt: Date | null;
  acknowledgedBy: Types.ObjectId | null;
  resolvedAt: Date | null;
  /** Dedup key: account + campaign + type. Unique among open alerts. */
  dedupeKey: string;
  createdAt: Date;
  updatedAt: Date;
}

const alertSchema = createSchema<PerformanceAlert>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  adAccountId: { type: Schema.Types.ObjectId, ref: 'AdAccount', default: null },
  campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign', default: null },
  provider: { type: String, enum: [...INTEGRATION_PROVIDERS, null], default: null },
  type: { type: String, enum: ALERT_TYPES, required: true },
  severity: { type: String, enum: ALERT_SEVERITIES, required: true },
  status: { type: String, enum: ALERT_STATUSES, default: 'OPEN' },
  metric: { type: String, default: null },
  observedValue: { type: Number, default: null },
  baselineValue: { type: Number, default: null },
  threshold: { type: Number, default: null },
  currency: { type: String, default: null },
  evaluatedDate: { type: String, default: null },
  message: { type: String, required: true, maxlength: 500 },
  detectedAt: { type: Date, required: true },
  lastObservedAt: { type: Date, required: true },
  acknowledgedAt: { type: Date, default: null },
  acknowledgedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  resolvedAt: { type: Date, default: null },
  dedupeKey: { type: String, required: true },
});

alertSchema.plugin(tenantGuardPlugin);
alertSchema.index({ organizationId: 1, status: 1, detectedAt: -1 });
alertSchema.index({ organizationId: 1, campaignId: 1, detectedAt: -1 });
alertSchema.index(
  { organizationId: 1, dedupeKey: 1 },
  { unique: true, name: 'one_active_alert', partialFilterExpression: { status: { $in: ['OPEN', 'ACKNOWLEDGED'] } } },
);
// Cooldown lookups: recently resolved alerts of a key.
alertSchema.index({ organizationId: 1, dedupeKey: 1, resolvedAt: -1 });

export const PerformanceAlertModel = model<PerformanceAlert>('PerformanceAlert', alertSchema);
