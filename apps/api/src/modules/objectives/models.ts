import { model, Schema, type Types } from 'mongoose';
import {
  APPROVAL_STATES,
  DELIVERABLE_KINDS,
  OBJECTIVE_ACTIVITY_TYPES,
  OBJECTIVE_REF_MODELS,
  OBJECTIVE_STATUSES,
  OBJECTIVE_TYPES,
  REVIEW_STATUSES,
  REVIEW_SUBJECT_KINDS,
  STEP_STATUSES,
  type ApprovalState,
  type DeliverableKind,
  type ObjectiveActivityType,
  type ObjectiveRefModel,
  type ObjectiveStatus,
  type ObjectiveType,
  type ReviewStatus,
  type ReviewSubjectKind,
  type StepStatus,
  type WorkflowStepDef,
} from '@mp/shared';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';

/**
 * Objective instances (Phase 2).
 *
 * One document per instance holds its steps, evidence pointers and deliverable pointers, so a
 * step transition and the instance status change together in one atomic, version-checked write.
 * Unbounded things live in their own collections: the activity history (append-only) and the
 * review/approval records. Content, research and media are only ever referenced, never copied.
 */

/** A pointer to an existing record (or a free note / link). */
export interface StoredRef {
  id: string;
  model: ObjectiveRefModel;
  refId: Types.ObjectId | null;
  label: string;
  url: string | null;
  note: string | null;
  addedBy: Types.ObjectId | null;
  addedAt: Date;
}
const refSchema = new Schema<StoredRef>(
  {
    id: { type: String, required: true },
    model: { type: String, enum: OBJECTIVE_REF_MODELS, required: true },
    refId: { type: Schema.Types.ObjectId, default: null },
    label: { type: String, required: true, maxlength: 200 },
    url: { type: String, default: null, maxlength: 2000 },
    note: { type: String, default: null, maxlength: 1000 },
    addedBy: { type: Schema.Types.ObjectId, default: null },
    addedAt: { type: Date, required: true },
  },
  { _id: false },
);

export interface StepRevision {
  revision: number;
  at: Date;
  by: Types.ObjectId | null;
  config: Record<string, unknown>;
  output: Record<string, unknown>;
}

export interface StoredStep {
  /** Snapshot of the definition this instance started with, so later definition versions never rewrite it. */
  id: string;
  label: string;
  description: string;
  required: boolean;
  dependsOn: string[];
  criteria: string[];
  surface: WorkflowStepDef['surface'] | null;
  status: StepStatus;
  config: Record<string, unknown>;
  output: Record<string, unknown>;
  revision: number;
  history: StepRevision[];
  evidence: StoredRef[];
  startedAt: Date | null;
  completedAt: Date | null;
  staleBecause: { stepId: string; stepLabel: string; at: Date; reason: string } | null;
  error: { message: string; at: Date } | null;
}
const stepSchema = new Schema<StoredStep>(
  {
    id: { type: String, required: true },
    label: { type: String, required: true },
    description: { type: String, default: '' },
    required: { type: Boolean, default: true },
    dependsOn: { type: [String], default: [] },
    criteria: { type: [String], default: [] },
    surface: { type: String, default: null },
    status: { type: String, enum: STEP_STATUSES, default: 'PENDING' },
    config: { type: Schema.Types.Mixed, default: {} },
    output: { type: Schema.Types.Mixed, default: {} },
    revision: { type: Number, default: 0 },
    history: { type: Schema.Types.Mixed, default: [] },
    evidence: { type: [refSchema], default: [] },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    staleBecause: { type: Schema.Types.Mixed, default: null },
    error: { type: Schema.Types.Mixed, default: null },
  },
  { _id: false, minimize: false },
);

export interface StoredDeliverable {
  id: string;
  kind: DeliverableKind;
  title: string;
  stepId: string | null;
  ref: { model: ObjectiveRefModel; refId: Types.ObjectId | null; url: string | null } | null;
  approval: ApprovalState;
  createdBy: Types.ObjectId | null;
  createdAt: Date;
}
const deliverableSchema = new Schema<StoredDeliverable>(
  {
    id: { type: String, required: true },
    kind: { type: String, enum: DELIVERABLE_KINDS, required: true },
    title: { type: String, required: true, maxlength: 200 },
    stepId: { type: String, default: null },
    ref: { type: Schema.Types.Mixed, default: null },
    approval: { type: String, enum: APPROVAL_STATES, default: 'NONE' },
    createdBy: { type: Schema.Types.ObjectId, default: null },
    createdAt: { type: Date, required: true },
  },
  { _id: false, minimize: false },
);

export interface ObjectiveInstance {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  type: ObjectiveType;
  title: string;
  description: string | null;
  status: ObjectiveStatus;
  /** Where to return to on resume (from PAUSED) or restore (from ARCHIVED). */
  resumeStatus: ObjectiveStatus | null;
  workflow: { key: string; version: number; label: string };
  steps: StoredStep[];
  currentStepId: string | null;
  evidence: StoredRef[];
  deliverables: StoredDeliverable[];
  error: { message: string; at: Date } | null;
  /** Denormalized for lists; recomputed on every write. */
  progress: { completedSteps: number; totalSteps: number; requiredCompleted: number; requiredTotal: number; percent: number; needsReview: number };
  pendingReviews: number;
  createdBy: Types.ObjectId;
  completedAt: Date | null;
  cancelledAt: Date | null;
  archivedAt: Date | null;
  /** Optimistic-concurrency token. */
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const instanceSchema = createSchema<ObjectiveInstance>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    type: { type: String, enum: OBJECTIVE_TYPES, required: true },
    title: { type: String, required: true, maxlength: 160 },
    description: { type: String, default: null, maxlength: 2000 },
    status: { type: String, enum: OBJECTIVE_STATUSES, default: 'DRAFT' },
    resumeStatus: { type: String, enum: [...OBJECTIVE_STATUSES, null], default: null },
    workflow: { type: new Schema({ key: String, version: Number, label: String }, { _id: false }), required: true },
    steps: { type: [stepSchema], default: [] },
    currentStepId: { type: String, default: null },
    evidence: { type: [refSchema], default: [] },
    deliverables: { type: [deliverableSchema], default: [] },
    error: { type: Schema.Types.Mixed, default: null },
    progress: { type: Schema.Types.Mixed, required: true },
    pendingReviews: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, required: true },
    completedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    archivedAt: { type: Date, default: null },
    version: { type: Number, default: 0 },
  },
  { minimize: false },
);
instanceSchema.plugin(tenantGuardPlugin);
instanceSchema.index({ organizationId: 1, type: 1, status: 1, updatedAt: -1 });
instanceSchema.index({ organizationId: 1, updatedAt: -1 });
export const ObjectiveInstanceModel = model<ObjectiveInstance>('ObjectiveInstance', instanceSchema);

/** Append-only history. Holds summaries, never step outputs or credentials. */
export interface ObjectiveActivity {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  objectiveId: Types.ObjectId;
  type: ObjectiveActivityType;
  stepId: string | null;
  summary: string;
  actorId: Types.ObjectId | null;
  createdAt: Date;
}
const activitySchema = createSchema<ObjectiveActivity>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    objectiveId: { type: Schema.Types.ObjectId, ref: 'ObjectiveInstance', required: true },
    type: { type: String, enum: OBJECTIVE_ACTIVITY_TYPES, required: true },
    stepId: { type: String, default: null },
    summary: { type: String, required: true, maxlength: 400 },
    actorId: { type: Schema.Types.ObjectId, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
activitySchema.plugin(tenantGuardPlugin);
activitySchema.index({ organizationId: 1, objectiveId: 1, createdAt: -1 });
export const ObjectiveActivityModel = model<ObjectiveActivity>('ObjectiveActivity', activitySchema);

/** A request for a person to approve an objective, a step or a deliverable. Approval never executes anything. */
export interface ObjectiveReview {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  objectiveId: Types.ObjectId;
  subject: { kind: ReviewSubjectKind; stepId: string | null; deliverableId: string | null; label: string };
  status: ReviewStatus;
  revision: number;
  requestedBy: Types.ObjectId;
  requestedAt: Date;
  requestNote: string | null;
  reviewer: Types.ObjectId | null;
  reviewedAt: Date | null;
  comment: string | null;
  createdAt: Date;
  updatedAt: Date;
}
const reviewSchema = createSchema<ObjectiveReview>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    objectiveId: { type: Schema.Types.ObjectId, ref: 'ObjectiveInstance', required: true },
    subject: {
      type: new Schema({ kind: { type: String, enum: REVIEW_SUBJECT_KINDS, required: true }, stepId: { type: String, default: null }, deliverableId: { type: String, default: null }, label: { type: String, required: true } }, { _id: false }),
      required: true,
    },
    status: { type: String, enum: REVIEW_STATUSES, default: 'PENDING' },
    revision: { type: Number, required: true },
    requestedBy: { type: Schema.Types.ObjectId, required: true },
    requestedAt: { type: Date, required: true },
    requestNote: { type: String, default: null, maxlength: 2000 },
    reviewer: { type: Schema.Types.ObjectId, default: null },
    reviewedAt: { type: Date, default: null },
    comment: { type: String, default: null, maxlength: 2000 },
  },
  {},
);
reviewSchema.plugin(tenantGuardPlugin);
reviewSchema.index({ organizationId: 1, objectiveId: 1, createdAt: 1 });
reviewSchema.index({ organizationId: 1, status: 1, requestedAt: -1 });
export const ObjectiveReviewModel = model<ObjectiveReview>('ObjectiveReview', reviewSchema);
