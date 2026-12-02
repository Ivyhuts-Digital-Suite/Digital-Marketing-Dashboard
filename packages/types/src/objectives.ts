import type { ApprovalReadiness,
  ApprovalState,
  DeliverableKind,
  ObjectiveActivityType,
  ObjectiveRefModel,
  ObjectiveStatus,
  ObjectiveType,
  ReviewStatus,
  ReviewSubjectKind,
  StepStatus,
  WorkflowStepDef,
} from '@mp/shared';
import type { IsoDate } from './domain';

/** A pointer to an existing record (or a note / link). The record itself is never copied. */
export interface ObjectiveRefDto {
  id: string;
  model: ObjectiveRefModel;
  /** Null for NOTE and URL references. */
  refId: string | null;
  label: string;
  url: string | null;
  note: string | null;
  addedBy: string | null;
  addedAt: IsoDate;
  /** False when the referenced record no longer exists (it is kept so history stays readable). */
  exists: boolean;
}

export interface ObjectiveStepDto {
  /** Step definition, snapshotted from the workflow version the instance started with. */
  id: string;
  label: string;
  description: string;
  required: boolean;
  dependsOn: string[];
  criteria: string[];
  surface: WorkflowStepDef['surface'] | null;
  status: StepStatus;
  /** Saved decisions and settings for this step (specialised editors in later phases write here). */
  config: Record<string, unknown>;
  output: Record<string, unknown>;
  /** Increments each time config or output changes. */
  revision: number;
  evidence: ObjectiveRefDto[];
  startedAt: IsoDate | null;
  completedAt: IsoDate | null;
  /** Set while the step needs a second look because something upstream changed. */
  staleBecause: { stepId: string; stepLabel: string; at: IsoDate; reason: string } | null;
  error: { message: string; at: IsoDate } | null;
  /** True when every dependency is done so the step can be completed. */
  ready: boolean;
  /** Why it cannot be completed yet, when it cannot. */
  blockedBy: string[];
  history: Array<{ revision: number; at: IsoDate; by: string | null; config: Record<string, unknown>; output: Record<string, unknown> }>;
}

export interface ObjectiveDeliverableDto {
  id: string;
  kind: DeliverableKind;
  title: string;
  stepId: string | null;
  ref: { model: ObjectiveRefModel; refId: string | null; url: string | null; exists: boolean } | null;
  approval: ApprovalState;
  createdBy: string | null;
  createdAt: IsoDate;
}

export interface ObjectiveProgressDto {
  completedSteps: number;
  totalSteps: number;
  requiredCompleted: number;
  requiredTotal: number;
  /** 0-100, from required steps only. */
  percent: number;
  needsReview: number;
}

export interface ObjectiveListItemDto {
  id: string;
  type: ObjectiveType;
  title: string;
  description: string | null;
  status: ObjectiveStatus;
  progress: ObjectiveProgressDto;
  currentStepId: string | null;
  currentStepLabel: string | null;
  owner: { id: string; name: string } | null;
  pendingReviews: number;
  hasError: boolean;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  completedAt: IsoDate | null;
}

export interface ObjectiveReviewDto {
  id: string;
  objectiveId: string;
  subject: { kind: ReviewSubjectKind; stepId: string | null; deliverableId: string | null; label: string };
  status: ReviewStatus;
  /** 1 for the first request for a subject, then 2, 3 ... (the revision history). */
  revision: number;
  requestedBy: { id: string; name: string } | null;
  requestedAt: IsoDate;
  requestNote: string | null;
  reviewer: { id: string; name: string } | null;
  reviewedAt: IsoDate | null;
  comment: string | null;
  /** What this member may do with it right now. */
  canDecide: boolean;
  canWithdraw: boolean;
}

export interface ObjectiveDto extends ObjectiveListItemDto {
  workflow: { key: string; version: number; label: string; latestVersion: number; outdated: boolean };
  steps: ObjectiveStepDto[];
  deliverables: ObjectiveDeliverableDto[];
  reviews: ObjectiveReviewDto[];
  /** Evidence attached to the objective as a whole (steps carry their own). */
  evidence: ObjectiveRefDto[];
  error: { message: string; at: IsoDate } | null;
  /** The moves this member may make right now (the UI shows only these). */
  allowed: {
    edit: boolean;
    actions: Array<'start' | 'pause' | 'resume' | 'complete' | 'cancel' | 'archive' | 'restore'>;
    requestReview: boolean;
    review: boolean;
  };
  cancelledAt: IsoDate | null;
  archivedAt: IsoDate | null;
  /** Optimistic-concurrency token: send it back with edits. */
  version: number;
  /** The approvals this objective needs, computed by the server from the records that hold them. */
  readiness: {
    /** Empty for older workflow versions, which have no linked deliverables to check. */
    requirements: Array<{ key: 'content' | 'campaign' | 'budget'; label: string; state: ApprovalReadiness }>;
    /** Every requirement is approved. It never authorizes publishing, launching or spending. */
    approved: boolean;
  };
}

export interface ObjectiveActivityDto {
  id: string;
  type: ObjectiveActivityType;
  stepId: string | null;
  summary: string;
  actor: { id: string; name: string } | null;
  createdAt: IsoDate;
}

export interface ObjectiveSummaryDto {
  types: Array<{
    type: ObjectiveType;
    active: number;
    completed: number;
    waitingReview: number;
    needsAttention: number;
    recent: ObjectiveListItemDto[];
  }>;
}

export interface ObjectiveDefinitionDto {
  type: ObjectiveType;
  key: string;
  version: number;
  label: string;
  steps: Array<Pick<WorkflowStepDef, 'id' | 'label' | 'description' | 'required'>>;
}
