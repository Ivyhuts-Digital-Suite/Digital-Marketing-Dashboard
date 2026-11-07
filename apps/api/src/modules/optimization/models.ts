import { model, Schema, type Types } from 'mongoose';
import {
  ACTION_EVENT_TYPES,
  CONFIDENCE_LEVELS,
  DEFAULT_OPTIMIZATION_LIMITS,
  EXECUTION_FAILURE_CATEGORIES,
  INTEGRATION_PROVIDERS,
  OPPORTUNITY_KINDS,
  OPTIMIZATION_ACTION_STATUSES,
  OPTIMIZATION_ACTION_TYPES,
  PRIORITIES,
  SEGMENT_FIELDS,
  SEGMENT_OPERATORS,
  type ActionEventType,
  type CampaignChangeState,
  type ConfidenceLevel,
  type EntityStatus,
  type ExecutionFailureCategory,
  type IntegrationProvider,
  type OpportunityKind,
  type OptimizationActionStatus,
  type OptimizationActionType,
  type RecommendationPriority,
  type SegmentField,
  type SegmentOperator,
} from '@mp/shared';
import { appendOnlyPlugin } from '../../lib/mongoose/append-only.plugin';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';

const changeStateSchema = new Schema<CampaignChangeState>({ status: { type: String, default: undefined }, dailyBudgetMicros: { type: Number, default: undefined } }, { _id: false });

/** Snapshot of the campaign an opportunity or action is about (ids are re-validated on use). */
export interface CampaignSnapshot {
  id: Types.ObjectId;
  externalId: string;
  name: string;
  provider: IntegrationProvider;
  adAccountId: Types.ObjectId;
  accountExternalId: string;
  accountName: string;
  integrationId: Types.ObjectId;
  currency: string;
  status: EntityStatus;
}
const campaignSnapshotSchema = new Schema<CampaignSnapshot>(
  {
    id: { type: Schema.Types.ObjectId, required: true },
    externalId: { type: String, required: true },
    name: { type: String, required: true },
    provider: { type: String, enum: INTEGRATION_PROVIDERS, required: true },
    adAccountId: { type: Schema.Types.ObjectId, required: true },
    accountExternalId: { type: String, required: true },
    accountName: { type: String, default: '' },
    integrationId: { type: Schema.Types.ObjectId, required: true },
    currency: { type: String, required: true },
    status: { type: String, required: true },
  },
  { _id: false },
);

// ── Runs ─────────────────────────────────────────────────────────────────────

export interface Opportunity {
  id: string;
  kind: OpportunityKind;
  priority: RecommendationPriority;
  title: string;
  campaign: CampaignSnapshot;
  observation: string;
  metrics: Array<{ name: string; current: string | null; previous: string | null; change: number | null }>;
  evidence: Array<{ id: string; label: string; value: string; source: string }>;
  estimate: { summary: string; basis: string } | null;
  assumptions: string[];
  risks: string[];
  confidence: ConfidenceLevel;
  proposedChange: { type: OptimizationActionType; before: CampaignChangeState; after: CampaignChangeState; summary: string } | null;
  actionId: Types.ObjectId | null;
  ai: { explanation: string; hypotheses: string[]; nextStep: string; confidence: ConfidenceLevel } | null;
  magnitude: number;
}

/** One optimization analysis: deterministic opportunities computed from M3/M5 data. */
export interface OptimizationRun {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  createdBy: Types.ObjectId | null;
  taskId: Types.ObjectId | null;
  range: { from: string; to: string };
  comparison: { from: string; to: string } | null;
  crmOutcomesIncluded: boolean;
  notes: string[];
  dataQuality: string[];
  opportunities: Opportunity[];
  explanation: { summary: string; provider: string; model: string; executionId: Types.ObjectId | null; generatedAt: Date; fallbackFrom: string | null } | null;
  dataFreshness: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const opportunitySchema = new Schema<Opportunity>(
  {
    id: { type: String, required: true },
    kind: { type: String, enum: OPPORTUNITY_KINDS, required: true },
    priority: { type: String, enum: PRIORITIES, required: true },
    title: { type: String, required: true },
    campaign: { type: campaignSnapshotSchema, required: true },
    observation: { type: String, required: true },
    metrics: { type: [new Schema({ name: String, current: { type: String, default: null }, previous: { type: String, default: null }, change: { type: Number, default: null } }, { _id: false })], default: [] },
    evidence: { type: [new Schema({ id: String, label: String, value: String, source: String }, { _id: false })], default: [] },
    estimate: { type: new Schema({ summary: String, basis: String }, { _id: false }), default: null },
    assumptions: { type: [String], default: [] },
    risks: { type: [String], default: [] },
    confidence: { type: String, enum: CONFIDENCE_LEVELS, required: true },
    proposedChange: {
      type: new Schema({ type: { type: String, enum: OPTIMIZATION_ACTION_TYPES }, before: changeStateSchema, after: changeStateSchema, summary: String }, { _id: false }),
      default: null,
    },
    actionId: { type: Schema.Types.ObjectId, default: null },
    ai: { type: new Schema({ explanation: String, hypotheses: [String], nextStep: String, confidence: { type: String, enum: CONFIDENCE_LEVELS } }, { _id: false }), default: null },
    magnitude: { type: Number, default: 0 },
  },
  { _id: false },
);

const runSchema = createSchema<OptimizationRun>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  taskId: { type: Schema.Types.ObjectId, default: null },
  range: { type: new Schema({ from: String, to: String }, { _id: false }), required: true },
  comparison: { type: new Schema({ from: String, to: String }, { _id: false }), default: null },
  crmOutcomesIncluded: { type: Boolean, default: false },
  notes: { type: [String], default: [] },
  dataQuality: { type: [String], default: [] },
  opportunities: { type: [opportunitySchema], default: [] },
  explanation: {
    type: new Schema({ summary: String, provider: String, model: String, executionId: { type: Schema.Types.ObjectId, default: null }, generatedAt: Date, fallbackFrom: { type: String, default: null } }, { _id: false }),
    default: null,
  },
  dataFreshness: { type: Date, default: null },
});
runSchema.plugin(tenantGuardPlugin);
runSchema.index({ organizationId: 1, createdAt: -1 });
export const OptimizationRunModel = model<OptimizationRun>('OptimizationRun', runSchema);

// ── Actions ──────────────────────────────────────────────────────────────────

export interface ActionDecision {
  by: Types.ObjectId | null;
  at: Date;
  note: string | null;
}
const decisionSchema = new Schema<ActionDecision>({ by: { type: Schema.Types.ObjectId, default: null }, at: Date, note: { type: String, default: null } }, { _id: false });

export interface ActionExecution {
  attempts: number;
  leaseOwner: string | null;
  leaseExpiresAt: Date | null;
  startedAt: Date | null;
  /** Set immediately before the write request is sent. A crash after this point makes the outcome UNCERTAIN. */
  applySentAt: Date | null;
  finishedAt: Date | null;
  validated: boolean;
  verified: boolean;
  liveBefore: CampaignChangeState | null;
  liveAfter: CampaignChangeState | null;
  providerRequestId: string | null;
  reconcileAttempts: number;
  lastReconcileAt: Date | null;
}

/**
 * A proposed campaign change. It is executed only after an authorized member approves the
 * exact before/after values, and only if every pre-check passes at execution time.
 * `openLock` holds the campaign id while the action is open — a unique index allows one open
 * action per campaign, which prevents concurrent conflicting changes.
 */
export interface OptimizationAction {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  type: OptimizationActionType;
  status: OptimizationActionStatus;
  campaign: CampaignSnapshot;
  before: CampaignChangeState;
  after: CampaignChangeState;
  summary: string;
  changePercent: number | null;
  reason: string | null;
  source: { runId: Types.ObjectId; opportunityId: string } | null;
  rollbackOf: Types.ObjectId | null;
  rolledBackBy: Types.ObjectId | null;
  proposedBy: Types.ObjectId | null;
  proposedAt: Date;
  expiresAt: Date;
  approval: ActionDecision | null;
  /** Approved actions must start executing before this (stale approvals expire). */
  executeBy: Date | null;
  decision: (ActionDecision & { kind: 'REJECTED' | 'CANCELLED' }) | null;
  execution: ActionExecution;
  failure: { category: ExecutionFailureCategory; message: string } | null;
  openLock: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const actionSchema = createSchema<OptimizationAction>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  type: { type: String, enum: OPTIMIZATION_ACTION_TYPES, required: true },
  status: { type: String, enum: OPTIMIZATION_ACTION_STATUSES, required: true },
  campaign: { type: campaignSnapshotSchema, required: true },
  before: { type: changeStateSchema, required: true },
  after: { type: changeStateSchema, required: true },
  summary: { type: String, required: true },
  changePercent: { type: Number, default: null },
  reason: { type: String, default: null },
  source: { type: new Schema({ runId: Schema.Types.ObjectId, opportunityId: String }, { _id: false }), default: null },
  rollbackOf: { type: Schema.Types.ObjectId, default: null },
  rolledBackBy: { type: Schema.Types.ObjectId, default: null },
  proposedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  proposedAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
  approval: { type: decisionSchema, default: null },
  executeBy: { type: Date, default: null },
  decision: { type: new Schema({ by: { type: Schema.Types.ObjectId, default: null }, at: Date, note: { type: String, default: null }, kind: String }, { _id: false }), default: null },
  execution: {
    type: new Schema<ActionExecution>(
      {
        attempts: { type: Number, default: 0 },
        leaseOwner: { type: String, default: null },
        leaseExpiresAt: { type: Date, default: null },
        startedAt: { type: Date, default: null },
        applySentAt: { type: Date, default: null },
        finishedAt: { type: Date, default: null },
        validated: { type: Boolean, default: false },
        verified: { type: Boolean, default: false },
        liveBefore: { type: changeStateSchema, default: null },
        liveAfter: { type: changeStateSchema, default: null },
        providerRequestId: { type: String, default: null },
        reconcileAttempts: { type: Number, default: 0 },
        lastReconcileAt: { type: Date, default: null },
      },
      { _id: false },
    ),
    default: () => ({}),
  },
  failure: { type: new Schema({ category: { type: String, enum: EXECUTION_FAILURE_CATEGORIES }, message: String }, { _id: false }), default: null },
  openLock: { type: String, default: null },
  version: { type: Number, default: 0 },
});
actionSchema.plugin(tenantGuardPlugin);
actionSchema.index({ organizationId: 1, openLock: 1 }, { unique: true, partialFilterExpression: { openLock: { $type: 'string' } } });
actionSchema.index({ organizationId: 1, status: 1, createdAt: -1 });
actionSchema.index({ organizationId: 1, 'campaign.id': 1, createdAt: -1 });
actionSchema.index({ status: 1, 'execution.leaseExpiresAt': 1 });
actionSchema.index({ status: 1, expiresAt: 1 });
export const OptimizationActionModel = model<OptimizationAction>('OptimizationAction', actionSchema);

/** Immutable history of every step of an action (approvals, attempts, provider responses, outcomes). */
export interface OptimizationActionEvent {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  actionId: Types.ObjectId;
  type: ActionEventType;
  actorType: 'user' | 'system';
  actorId: Types.ObjectId | null;
  message: string;
  /** Non-secret details: values, provider status / error codes, request IDs. Never tokens. */
  data: Record<string, unknown>;
  at: Date;
  createdAt: Date;
  updatedAt: Date;
}
const eventSchema = createSchema<OptimizationActionEvent>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  actionId: { type: Schema.Types.ObjectId, required: true },
  type: { type: String, enum: ACTION_EVENT_TYPES, required: true },
  actorType: { type: String, enum: ['user', 'system'], required: true },
  actorId: { type: Schema.Types.ObjectId, default: null },
  message: { type: String, required: true },
  data: { type: Schema.Types.Mixed, default: () => ({}) },
  at: { type: Date, required: true },
});
eventSchema.plugin(tenantGuardPlugin);
eventSchema.plugin(appendOnlyPlugin);
eventSchema.index({ organizationId: 1, actionId: 1, at: 1 });
export const OptimizationActionEventModel = model<OptimizationActionEvent>('OptimizationActionEvent', eventSchema);

// ── Settings ─────────────────────────────────────────────────────────────────

export interface OptimizationSettings {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  executionEnabled: boolean;
  allowedActions: OptimizationActionType[];
  maxBudgetIncreasePercent: number;
  maxBudgetDecreasePercent: number;
  maxActionsPerDay: number;
  campaignCooldownHours: number;
  approvalTtlHours: number;
  requireSeparateApprover: boolean;
  /** Executions started per UTC day (compare-and-set counter enforcing maxActionsPerDay). */
  counter: { day: string; count: number };
  updatedBy: Types.ObjectId | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const d = DEFAULT_OPTIMIZATION_LIMITS;
const settingsSchema = createSchema<OptimizationSettings>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  executionEnabled: { type: Boolean, default: d.executionEnabled },
  allowedActions: { type: [String], enum: OPTIMIZATION_ACTION_TYPES, default: () => [...d.allowedActions] },
  maxBudgetIncreasePercent: { type: Number, default: d.maxBudgetIncreasePercent },
  maxBudgetDecreasePercent: { type: Number, default: d.maxBudgetDecreasePercent },
  maxActionsPerDay: { type: Number, default: d.maxActionsPerDay },
  campaignCooldownHours: { type: Number, default: d.campaignCooldownHours },
  approvalTtlHours: { type: Number, default: d.approvalTtlHours },
  requireSeparateApprover: { type: Boolean, default: d.requireSeparateApprover },
  counter: { type: new Schema({ day: { type: String, default: '' }, count: { type: Number, default: 0 } }, { _id: false }), default: () => ({ day: '', count: 0 }) },
  updatedBy: { type: Schema.Types.ObjectId, default: null },
  version: { type: Number, default: 0 },
});
settingsSchema.plugin(tenantGuardPlugin);
settingsSchema.index({ organizationId: 1 }, { unique: true });
export const OptimizationSettingsModel = model<OptimizationSettings>('OptimizationSettings', settingsSchema);

// ── Audience segments (M8) ───────────────────────────────────────────────────

export interface AudienceSegment {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  name: string;
  description: string | null;
  rules: Array<{ field: SegmentField; op: SegmentOperator; values: string[] }>;
  createdBy: Types.ObjectId | null;
  archivedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const segmentSchema = createSchema<AudienceSegment>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  name: { type: String, required: true, maxlength: 120 },
  description: { type: String, default: null, maxlength: 1000 },
  rules: { type: [new Schema({ field: { type: String, enum: SEGMENT_FIELDS }, op: { type: String, enum: SEGMENT_OPERATORS }, values: [String] }, { _id: false })], default: [] },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  archivedAt: { type: Date, default: null },
  version: { type: Number, default: 0 },
});
segmentSchema.plugin(tenantGuardPlugin);
segmentSchema.index({ organizationId: 1, archivedAt: 1, createdAt: -1 });
export const AudienceSegmentModel = model<AudienceSegment>('AudienceSegment', segmentSchema);
