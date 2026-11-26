import { model, Schema, type Types } from 'mongoose';
import { AI_AGENT_IDS, AI_ERROR_CATEGORIES, AI_EXECUTION_STATUSES, AI_TASK_KINDS, AI_TASK_STATUSES, type AiAgentId, type AiErrorCategory, type AiExecutionStatus, type AiTaskKind, type AiTaskStatus } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/**
 * A unit of AI work requested by a member (or the scheduler). Long operations never run in
 * the request: the API stores a task and the worker claims it with a lease.
 */
export interface AiTask {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  kind: AiTaskKind;
  agentId: AiAgentId;
  status: AiTaskStatus;
  input: Record<string, unknown>;
  requestedBy: Types.ObjectId | null;
  /** Prevents duplicate tasks for the same request (e.g. double submit). */
  idempotencyKey: string;
  progress: { stage: string; percent: number; message: string | null };
  resultRef: { type: string; id: Types.ObjectId } | null;
  executionId: Types.ObjectId | null;
  error: { category: AiErrorCategory; message: string } | null;
  attempts: number;
  lease: { owner: string | null; expiresAt: Date | null };
  cancelRequested: boolean;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const taskSchema = createSchema<AiTask>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  kind: { type: String, enum: AI_TASK_KINDS, required: true },
  agentId: { type: String, enum: AI_AGENT_IDS, required: true },
  status: { type: String, enum: AI_TASK_STATUSES, default: 'QUEUED' },
  input: { type: Schema.Types.Mixed, default: () => ({}) },
  requestedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  idempotencyKey: { type: String, required: true },
  progress: { type: new Schema({ stage: String, percent: Number, message: { type: String, default: null } }, { _id: false }), default: () => ({ stage: 'queued', percent: 0, message: null }) },
  resultRef: { type: new Schema({ type: String, id: Schema.Types.ObjectId }, { _id: false }), default: null },
  executionId: { type: Schema.Types.ObjectId, default: null },
  error: { type: new Schema({ category: { type: String, enum: AI_ERROR_CATEGORIES }, message: String }, { _id: false }), default: null },
  attempts: { type: Number, default: 0 },
  lease: { type: new Schema({ owner: { type: String, default: null }, expiresAt: { type: Date, default: null } }, { _id: false }), default: () => ({}) },
  cancelRequested: { type: Boolean, default: false },
  startedAt: { type: Date, default: null },
  finishedAt: { type: Date, default: null },
});
taskSchema.plugin(tenantGuardPlugin);
taskSchema.index({ organizationId: 1, idempotencyKey: 1 }, { unique: true });
taskSchema.index({ organizationId: 1, status: 1, createdAt: -1 });
taskSchema.index({ organizationId: 1, kind: 1, createdAt: -1 });
taskSchema.index({ status: 1, 'lease.expiresAt': 1 });
taskSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 86_400 });
export const AiTaskModel = model<AiTask>('AiTask', taskSchema);

/** One agent run: who, which agent/provider/model, tokens, cost, tools, outcome. No prompt text. */
export interface AiExecution {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  taskId: Types.ObjectId | null;
  agentId: AiAgentId;
  agentVersion: string;
  operation: string;
  actor: { type: 'user' | 'system'; userId: Types.ObjectId | null };
  provider: string | null;
  model: string | null;
  fallbackFrom: string | null;
  status: AiExecutionStatus;
  startedAt: Date;
  finishedAt: Date | null;
  durationMs: number | null;
  attempts: number;
  usage: { inputTokens: number; outputTokens: number };
  costMicros: number | null;
  priceAsOf: string | null;
  reservation: { tokens: number; costMicros: number; settled: boolean };
  contextVersion: number | null;
  toolCalls: Array<{ name: string; ok: boolean; durationMs: number; resultChars: number; error: string | null }>;
  outputRef: { type: string; id: Types.ObjectId } | null;
  error: { category: AiErrorCategory; message: string } | null;
  createdAt: Date;
}

const executionSchema = createSchema<AiExecution>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  taskId: { type: Schema.Types.ObjectId, default: null },
  agentId: { type: String, enum: AI_AGENT_IDS, required: true },
  agentVersion: { type: String, required: true },
  operation: { type: String, required: true },
  actor: { type: new Schema({ type: { type: String, enum: ['user', 'system'] }, userId: { type: Schema.Types.ObjectId, default: null } }, { _id: false }), required: true },
  provider: { type: String, default: null },
  model: { type: String, default: null },
  fallbackFrom: { type: String, default: null },
  status: { type: String, enum: AI_EXECUTION_STATUSES, default: 'RUNNING' },
  startedAt: { type: Date, required: true },
  finishedAt: { type: Date, default: null },
  durationMs: { type: Number, default: null },
  attempts: { type: Number, default: 0 },
  usage: { type: new Schema({ inputTokens: { type: Number, default: 0 }, outputTokens: { type: Number, default: 0 } }, { _id: false }), default: () => ({}) },
  costMicros: { type: Number, default: null },
  priceAsOf: { type: String, default: null },
  reservation: { type: new Schema({ tokens: { type: Number, default: 0 }, costMicros: { type: Number, default: 0 }, settled: { type: Boolean, default: false } }, { _id: false }), default: () => ({}) },
  contextVersion: { type: Number, default: null },
  toolCalls: { type: [new Schema({ name: String, ok: Boolean, durationMs: Number, resultChars: Number, error: { type: String, default: null } }, { _id: false })], default: [] },
  outputRef: { type: new Schema({ type: String, id: Schema.Types.ObjectId }, { _id: false }), default: null },
  error: { type: new Schema({ category: { type: String, enum: AI_ERROR_CATEGORIES }, message: String }, { _id: false }), default: null },
});
executionSchema.plugin(tenantGuardPlugin);
executionSchema.index({ organizationId: 1, startedAt: -1 });
executionSchema.index({ organizationId: 1, agentId: 1, startedAt: -1 });
executionSchema.index({ organizationId: 1, status: 1, startedAt: -1 });
executionSchema.index({ 'reservation.settled': 1, status: 1, startedAt: 1 });
executionSchema.index({ createdAt: 1 }, { expireAfterSeconds: 400 * 86_400 });
export const AiExecutionModel = model<AiExecution>('AiExecution', executionSchema);

/** Redacted prompt/response excerpts for administrator inspection; kept 30 days. */
export interface AiExecutionTrace {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  executionId: Types.ObjectId;
  prompt: string;
  response: string;
  createdAt: Date;
}

const traceSchema = createSchema<AiExecutionTrace>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  executionId: { type: Schema.Types.ObjectId, required: true },
  prompt: { type: String, default: '' },
  response: { type: String, default: '' },
});
traceSchema.plugin(tenantGuardPlugin);
traceSchema.index({ organizationId: 1, executionId: 1 }, { unique: true });
traceSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 86_400 });
export const AiExecutionTraceModel = model<AiExecutionTrace>('AiExecutionTrace', traceSchema);

/**
 * Monthly usage ledger per organization. `reserved*` holds budget claimed by in-flight
 * executions; reservation and settlement are single atomic updates, so concurrent or repeated
 * requests cannot overspend.
 */
export interface AiUsageMonth {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  month: string;
  usedTokens: number;
  usedCostMicros: number;
  unpricedTokens: number;
  reservedTokens: number;
  reservedCostMicros: number;
  /** Keyed "provider:model" and agent id. */
  byModel: Record<string, { tokens: number; costMicros: number | null; runs: number }>;
  byAgent: Record<string, { tokens: number; runs: number; failures: number }>;
  running: number;
  updatedAt: Date;
  createdAt: Date;
}

const usageSchema = createSchema<AiUsageMonth>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  month: { type: String, required: true },
  usedTokens: { type: Number, default: 0 },
  usedCostMicros: { type: Number, default: 0 },
  unpricedTokens: { type: Number, default: 0 },
  reservedTokens: { type: Number, default: 0 },
  reservedCostMicros: { type: Number, default: 0 },
  byModel: { type: Schema.Types.Mixed, default: () => ({}) },
  byAgent: { type: Schema.Types.Mixed, default: () => ({}) },
  running: { type: Number, default: 0 },
});
usageSchema.plugin(tenantGuardPlugin);
usageSchema.index({ organizationId: 1, month: 1 }, { unique: true });
export const AiUsageMonthModel = model<AiUsageMonth>('AiUsageMonth', usageSchema);

/**
 * One Autopilot cycle for one organization: what it decided to do, what it skipped and why, and how
 * long it took. Kept for 90 days; powers "last successful run" and the activity feed.
 */
export interface AutopilotRun {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  trigger: 'SCHEDULE' | 'MANUAL';
  status: 'RUNNING' | 'SUCCEEDED' | 'PARTIAL' | 'FAILED';
  requestedBy: Types.ObjectId | null;
  startedAt: Date;
  finishedAt: Date | null;
  durationMs: number | null;
  steps: Array<{ step: string; outcome: 'started' | 'skipped' | 'failed'; reason: string | null; taskId: Types.ObjectId | null }>;
  /** Result of the evidence-to-recommendation step (counts only). */
  opportunities: { candidates: number; created: number; refreshed: number; expired: number } | null;
  error: string | null;
  createdAt: Date;
}
const autopilotRunSchema = createSchema<AutopilotRun>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  trigger: { type: String, enum: ['SCHEDULE', 'MANUAL'], required: true },
  status: { type: String, enum: ['RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED'], default: 'RUNNING' },
  requestedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  startedAt: { type: Date, required: true },
  finishedAt: { type: Date, default: null },
  durationMs: { type: Number, default: null },
  steps: { type: Schema.Types.Mixed, default: () => [] },
  opportunities: { type: Schema.Types.Mixed, default: null },
  error: { type: String, default: null, maxlength: 500 },
});
autopilotRunSchema.plugin(tenantGuardPlugin);
autopilotRunSchema.index({ organizationId: 1, startedAt: -1 });
autopilotRunSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86_400 });
export const AutopilotRunModel = model<AutopilotRun>('AutopilotRun', autopilotRunSchema);
