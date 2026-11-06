import { model, Schema, type Types } from 'mongoose';
import { CRM_RECORD_TYPES, MEETING_STATUSES, NOTE_VISIBILITIES, TASK_PRIORITIES, TASK_STATUSES, TASK_TYPES, type CrmRecordType, type MeetingStatus, type NoteVisibility, type TaskPriority, type TaskStatus, type TaskType } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

const objectId = (ref: string) => ({ type: Schema.Types.ObjectId, ref, default: null });
const str = { type: String, default: null };

// ── Tasks ───────────────────────────────────────────────────────────────────

export interface Task {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  title: string;
  description: string | null;
  type: TaskType;
  contactId: Types.ObjectId | null;
  companyId: Types.ObjectId | null;
  dealId: Types.ObjectId | null;
  leadId: Types.ObjectId | null;
  assignedTo: Types.ObjectId;
  createdBy: Types.ObjectId;
  dueAt: Date | null;
  timezone: string;
  priority: TaskPriority;
  status: TaskStatus;
  completedAt: Date | null;
  reminderAt: Date | null;
  /** Set when the in-app reminder was delivered (prevents duplicates). */
  reminderSentAt: Date | null;
  notes: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const taskSchema = createSchema<Task>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  title: { type: String, required: true, maxlength: 200 },
  description: str,
  type: { type: String, enum: TASK_TYPES, default: 'GENERAL' },
  contactId: objectId('Contact'),
  companyId: objectId('Company'),
  dealId: objectId('Deal'),
  leadId: objectId('Lead'),
  assignedTo: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  dueAt: { type: Date, default: null },
  timezone: { type: String, default: 'UTC' },
  priority: { type: String, enum: TASK_PRIORITIES, default: 'NORMAL' },
  status: { type: String, enum: TASK_STATUSES, default: 'OPEN' },
  completedAt: { type: Date, default: null },
  reminderAt: { type: Date, default: null },
  reminderSentAt: { type: Date, default: null },
  notes: str,
  version: { type: Number, default: 0 },
});
taskSchema.plugin(tenantGuardPlugin);
taskSchema.index({ organizationId: 1, assignedTo: 1, status: 1, dueAt: 1 });
taskSchema.index({ organizationId: 1, status: 1, dueAt: 1 });
taskSchema.index({ organizationId: 1, createdBy: 1 });
taskSchema.index({ organizationId: 1, dealId: 1 });
taskSchema.index({ organizationId: 1, contactId: 1 });
taskSchema.index({ organizationId: 1, companyId: 1 });
taskSchema.index({ organizationId: 1, leadId: 1 });
// Reminder scan (platform-wide, by the worker).
taskSchema.index({ reminderSentAt: 1, reminderAt: 1, status: 1 });

export const TaskModel = model<Task>('Task', taskSchema);

// ── Meetings ────────────────────────────────────────────────────────────────

export interface Meeting {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  title: string;
  description: string | null;
  startAt: Date;
  endAt: Date;
  timezone: string;
  location: string | null;
  meetingUrl: string | null;
  organizerId: Types.ObjectId;
  attendeeUserIds: Types.ObjectId[];
  contactIds: Types.ObjectId[];
  companyId: Types.ObjectId | null;
  dealId: Types.ObjectId | null;
  leadId: Types.ObjectId | null;
  status: MeetingStatus;
  notes: string | null;
  outcome: string | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const meetingSchema = createSchema<Meeting>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  title: { type: String, required: true, maxlength: 200 },
  description: str,
  startAt: { type: Date, required: true },
  endAt: { type: Date, required: true },
  timezone: { type: String, default: 'UTC' },
  location: str,
  meetingUrl: str,
  organizerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  attendeeUserIds: { type: [Schema.Types.ObjectId], ref: 'User', default: [] },
  contactIds: { type: [Schema.Types.ObjectId], ref: 'Contact', default: [] },
  companyId: objectId('Company'),
  dealId: objectId('Deal'),
  leadId: objectId('Lead'),
  status: { type: String, enum: MEETING_STATUSES, default: 'SCHEDULED' },
  notes: str,
  outcome: str,
  completedAt: { type: Date, default: null },
  cancelledAt: { type: Date, default: null },
  version: { type: Number, default: 0 },
});
meetingSchema.plugin(tenantGuardPlugin);
meetingSchema.index({ organizationId: 1, startAt: 1 });
meetingSchema.index({ organizationId: 1, organizerId: 1, startAt: 1 });
meetingSchema.index({ organizationId: 1, attendeeUserIds: 1, startAt: 1 });
meetingSchema.index({ organizationId: 1, dealId: 1 });
meetingSchema.index({ organizationId: 1, contactIds: 1 });
meetingSchema.index({ organizationId: 1, companyId: 1 });

export const MeetingModel = model<Meeting>('Meeting', meetingSchema);

// ── Notes ───────────────────────────────────────────────────────────────────

export interface RecordLink {
  type: CrmRecordType;
  id: Types.ObjectId;
}

export interface Note {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  authorId: Types.ObjectId;
  content: string;
  /** RECORD: visible to whoever can see the first linked record. PRIVATE: author only. */
  visibility: NoteVisibility;
  links: RecordLink[];
  editedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export const recordLinkSchema = new Schema<RecordLink>({ type: { type: String, enum: CRM_RECORD_TYPES, required: true }, id: { type: Schema.Types.ObjectId, required: true } }, { _id: false });

const noteSchema = createSchema<Note>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  content: { type: String, required: true, maxlength: 10_000 },
  visibility: { type: String, enum: NOTE_VISIBILITIES, default: 'RECORD' },
  links: { type: [recordLinkSchema], default: [] },
  editedAt: { type: Date, default: null },
  version: { type: Number, default: 0 },
});
noteSchema.plugin(tenantGuardPlugin);
noteSchema.index({ organizationId: 1, 'links.type': 1, 'links.id': 1, createdAt: -1 });

export const NoteModel = model<Note>('Note', noteSchema);
