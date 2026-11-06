import { createHash } from 'node:crypto';
import { model, Schema, type Types } from 'mongoose';
import { CRM_ACTIVITY_TYPES, type CrmActivityType } from '@mp/shared';
import { appendOnlyPlugin } from '../../../lib/mongoose/append-only.plugin';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';
import { recordLinkSchema, type RecordLink } from './work.models';

/**
 * System-generated CRM activity (the timeline). Append-only: members cannot edit or delete
 * entries — notes are a separate, editable collection. `primary` decides visibility: an
 * entry is shown only to members who can see its primary record. `data` holds non-personal
 * summaries (stage names, statuses, counts), never contact details.
 */
export interface CrmActivity {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  type: CrmActivityType;
  actorId: Types.ObjectId | null;
  occurredAt: Date;
  primary: RecordLink;
  links: RecordLink[];
  data: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const activitySchema = createSchema<CrmActivity>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  type: { type: String, enum: CRM_ACTIVITY_TYPES, required: true },
  actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  occurredAt: { type: Date, required: true },
  primary: { type: recordLinkSchema, required: true },
  links: { type: [recordLinkSchema], default: [] },
  data: { type: Schema.Types.Mixed, default: () => ({}) },
});
activitySchema.plugin(tenantGuardPlugin);
activitySchema.plugin(appendOnlyPlugin);
activitySchema.index({ organizationId: 1, 'links.type': 1, 'links.id': 1, occurredAt: -1 });
activitySchema.index({ organizationId: 1, occurredAt: -1 });

export const CrmActivityModel = model<CrmActivity>('CrmActivity', activitySchema);

// ── In-app notifications (task reminders) ───────────────────────────────────

export interface CrmNotification {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  userId: Types.ObjectId;
  type: 'TASK_REMINDER';
  title: string;
  taskId: Types.ObjectId;
  dueAt: Date | null;
  readAt: Date | null;
  /** One notification per task reminder time (unique). */
  dedupeKey: string;
  createdAt: Date;
  updatedAt: Date;
}

const notificationSchema = createSchema<CrmNotification>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  type: { type: String, enum: ['TASK_REMINDER'], required: true },
  title: { type: String, required: true, maxlength: 200 },
  taskId: { type: Schema.Types.ObjectId, ref: 'Task', required: true },
  dueAt: { type: Date, default: null },
  readAt: { type: Date, default: null },
  dedupeKey: { type: String, required: true },
});
notificationSchema.plugin(tenantGuardPlugin);
notificationSchema.index({ organizationId: 1, dedupeKey: 1 }, { unique: true });
notificationSchema.index({ organizationId: 1, userId: 1, readAt: 1, createdAt: -1 });
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86_400 });

export const CrmNotificationModel = model<CrmNotification>('CrmNotification', notificationSchema);

// ── Identities and settings ─────────────────────────────────────────────────

/**
 * Unique identifiers for duplicate prevention: contact emails (SHA-256, no readable value).
 * Company domains are unique through the company collection's own index.
 */
export interface CrmIdentity {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  kind: 'contact_email';
  valueHash: string;
  recordId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export const crmIdentityHash = (value: string) => createHash('sha256').update(`contact_email:${value}`).digest('hex');

const identitySchema = createSchema<CrmIdentity>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  kind: { type: String, enum: ['contact_email'], required: true },
  valueHash: { type: String, required: true },
  recordId: { type: Schema.Types.ObjectId, required: true },
});
identitySchema.plugin(tenantGuardPlugin);
identitySchema.index({ organizationId: 1, kind: 1, valueHash: 1 }, { unique: true });
identitySchema.index({ organizationId: 1, recordId: 1 });

export const CrmIdentityModel = model<CrmIdentity>('CrmIdentity', identitySchema);

export interface CrmSettings {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  retention: { inactiveMonths: number | null; anonymizeAfterMonths: number | null };
  lastRetentionRunAt: Date | null;
  lastRetentionResult: { archived: number; anonymized: number } | null;
  updatedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const settingsSchema = createSchema<CrmSettings>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  retention: {
    type: new Schema({ inactiveMonths: { type: Number, default: null }, anonymizeAfterMonths: { type: Number, default: null } }, { _id: false }),
    default: () => ({}),
  },
  lastRetentionRunAt: { type: Date, default: null },
  lastRetentionResult: { type: Schema.Types.Mixed, default: null },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
});
settingsSchema.plugin(tenantGuardPlugin);
settingsSchema.index({ organizationId: 1 }, { unique: true });

export const CrmSettingsModel = model<CrmSettings>('CrmSettings', settingsSchema);
