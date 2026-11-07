import { model, Schema, type Types } from 'mongoose';
import { REPORT_DELIVERY_STATUSES, REPORT_FORMATS, REPORT_FREQUENCIES, REPORT_RUN_STATUSES, type ReportDeliveryStatus, type ReportFormat, type ReportFrequency, type ReportRunStatus } from '@mp/shared';
import type { ReportConfigInput } from '@mp/validators';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';

/** Saved custom report configuration. */
export interface ReportDefinition {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  config: ReportConfigInput;
  description: string | null;
  createdBy: Types.ObjectId | null;
  archivedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const definitionSchema = createSchema<ReportDefinition>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  config: { type: Schema.Types.Mixed, required: true },
  description: { type: String, default: null },
  createdBy: { type: Schema.Types.ObjectId, default: null },
  archivedAt: { type: Date, default: null },
  version: { type: Number, default: 0 },
});
definitionSchema.plugin(tenantGuardPlugin);
definitionSchema.index({ organizationId: 1, archivedAt: 1, updatedAt: -1 });
export const ReportDefinitionModel = model<ReportDefinition>('ReportDefinition', definitionSchema);

/**
 * A recurring report. Generated with the OWNER's current permissions and delivered only to
 * recipients who are active members allowed to see every included section.
 */
export interface ReportSchedule {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  name: string;
  config: ReportConfigInput;
  frequency: ReportFrequency;
  hour: number;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  timezone: string;
  recipientIds: Types.ObjectId[];
  formats: ReportFormat[];
  enabled: boolean;
  ownerId: Types.ObjectId;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
  archivedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const scheduleSchema = createSchema<ReportSchedule>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  name: { type: String, required: true, maxlength: 150 },
  config: { type: Schema.Types.Mixed, required: true },
  frequency: { type: String, enum: REPORT_FREQUENCIES, required: true },
  hour: { type: Number, required: true },
  dayOfWeek: { type: Number, default: null },
  dayOfMonth: { type: Number, default: null },
  timezone: { type: String, required: true },
  recipientIds: { type: [Schema.Types.ObjectId], default: [] },
  formats: { type: [String], enum: REPORT_FORMATS, default: ['PDF'] },
  enabled: { type: Boolean, default: true },
  ownerId: { type: Schema.Types.ObjectId, required: true },
  nextRunAt: { type: Date, default: null },
  lastRunAt: { type: Date, default: null },
  archivedAt: { type: Date, default: null },
  version: { type: Number, default: 0 },
});
scheduleSchema.plugin(tenantGuardPlugin);
scheduleSchema.index({ organizationId: 1, archivedAt: 1, createdAt: -1 });
scheduleSchema.index({ enabled: 1, archivedAt: 1, nextRunAt: 1 });
export const ReportScheduleModel = model<ReportSchedule>('ReportSchedule', scheduleSchema);

export interface ReportDelivery {
  userId: Types.ObjectId;
  status: ReportDeliveryStatus;
  at: Date;
  reason: string | null;
}

/**
 * One generation of a scheduled report (or a manual "run now"). Unique per schedule and
 * scheduled time, so a repeated scheduler tick or job never generates or delivers twice.
 * Files are kept for download for a limited time.
 */
export interface ReportRun {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  scheduleId: Types.ObjectId | null;
  idempotencyKey: string;
  title: string;
  status: ReportRunStatus;
  scheduledFor: Date | null;
  requestedBy: Types.ObjectId | null;
  attempts: number;
  lease: { owner: string | null; expiresAt: Date | null };
  startedAt: Date | null;
  finishedAt: Date | null;
  range: { from: string; to: string } | null;
  sections: string[];
  crmScope: 'ORG' | 'OWN' | 'NONE';
  formats: ReportFormat[];
  files: { pdf: Buffer | null; csv: string | null };
  filesExpireAt: Date | null;
  deliveries: ReportDelivery[];
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
}
const runSchema = createSchema<ReportRun>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  scheduleId: { type: Schema.Types.ObjectId, default: null },
  idempotencyKey: { type: String, required: true },
  title: { type: String, required: true },
  status: { type: String, enum: REPORT_RUN_STATUSES, default: 'QUEUED' },
  scheduledFor: { type: Date, default: null },
  requestedBy: { type: Schema.Types.ObjectId, default: null },
  attempts: { type: Number, default: 0 },
  lease: { type: new Schema({ owner: { type: String, default: null }, expiresAt: { type: Date, default: null } }, { _id: false }), default: () => ({}) },
  startedAt: { type: Date, default: null },
  finishedAt: { type: Date, default: null },
  range: { type: new Schema({ from: String, to: String }, { _id: false }), default: null },
  sections: { type: [String], default: [] },
  crmScope: { type: String, enum: ['ORG', 'OWN', 'NONE'], default: 'NONE' },
  formats: { type: [String], enum: REPORT_FORMATS, default: [] },
  files: { type: new Schema({ pdf: { type: Buffer, default: null }, csv: { type: String, default: null } }, { _id: false }), default: () => ({ pdf: null, csv: null }), select: false },
  filesExpireAt: { type: Date, default: null },
  deliveries: { type: [new Schema({ userId: Schema.Types.ObjectId, status: { type: String, enum: REPORT_DELIVERY_STATUSES }, at: Date, reason: { type: String, default: null } }, { _id: false })], default: [] },
  error: { type: String, default: null },
});
runSchema.plugin(tenantGuardPlugin);
runSchema.index({ organizationId: 1, idempotencyKey: 1 }, { unique: true });
runSchema.index({ organizationId: 1, createdAt: -1 });
runSchema.index({ organizationId: 1, scheduleId: 1, createdAt: -1 });
runSchema.index({ status: 1, 'lease.expiresAt': 1 });
runSchema.index({ filesExpireAt: 1 });
// Run history is kept for a year.
runSchema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 86_400 });
export const ReportRunModel = model<ReportRun>('ReportRun', runSchema);
