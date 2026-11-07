import { model, Schema, type Types } from 'mongoose';
import { INTEGRATION_PROVIDERS, type IntegrationProvider } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

export const PERFORMANCE_SYNC_MODES = ['backfill', 'incremental', 'manual'] as const;
export type PerformanceSyncMode = (typeof PERFORMANCE_SYNC_MODES)[number];

export const SYNC_RUN_STATUSES = ['RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED', 'RATE_LIMITED'] as const;
export type SyncRunStatus = (typeof SYNC_RUN_STATUSES)[number];

export interface SyncRunChunk {
  from: string;
  to: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  records: number;
  /** Report parts (level/breakdown) that failed in an otherwise successful chunk. */
  failedParts: string[];
}

export interface SyncRunError {
  part: string | null;
  code: string;
  message: string;
  occurredAt: Date;
}

/**
 * History of performance synchronization runs: what range was requested, which chunks
 * completed, how many records were written, and which provider errors occurred. Kept for
 * auditability of the numbers shown in analytics (TTL: 180 days).
 */
export interface PerformanceSyncRun {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  integrationId: Types.ObjectId;
  adAccountId: Types.ObjectId;
  provider: IntegrationProvider;
  mode: PerformanceSyncMode;
  trigger: 'initial' | 'scheduled' | 'manual';
  requestedFrom: string;
  requestedTo: string;
  completedFrom: string | null;
  completedTo: string | null;
  status: SyncRunStatus;
  chunks: SyncRunChunk[];
  recordsImported: number;
  recordsFailed: number;
  errors: SyncRunError[];
  apiVersion: string;
  startedAt: Date;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const performanceSyncRunSchema = createSchema<PerformanceSyncRun>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  integrationId: { type: Schema.Types.ObjectId, ref: 'Integration', required: true },
  adAccountId: { type: Schema.Types.ObjectId, ref: 'AdAccount', required: true },
  provider: { type: String, enum: INTEGRATION_PROVIDERS, required: true },
  mode: { type: String, enum: PERFORMANCE_SYNC_MODES, required: true },
  trigger: { type: String, enum: ['initial', 'scheduled', 'manual'], required: true },
  requestedFrom: { type: String, required: true },
  requestedTo: { type: String, required: true },
  completedFrom: { type: String, default: null },
  completedTo: { type: String, default: null },
  status: { type: String, enum: SYNC_RUN_STATUSES, default: 'RUNNING' },
  chunks: {
    type: [
      new Schema<SyncRunChunk>(
        {
          from: String,
          to: String,
          status: { type: String, enum: ['PENDING', 'SUCCEEDED', 'FAILED'] },
          records: { type: Number, default: 0 },
          failedParts: { type: [String], default: [] },
        },
        { _id: false },
      ),
    ],
    default: [],
  },
  recordsImported: { type: Number, default: 0 },
  recordsFailed: { type: Number, default: 0 },
  errors: {
    type: [
      new Schema<SyncRunError>(
        { part: { type: String, default: null }, code: String, message: { type: String, maxlength: 1000 }, occurredAt: Date },
        { _id: false },
      ),
    ],
    default: [],
  },
  apiVersion: { type: String, required: true },
  startedAt: { type: Date, required: true },
  finishedAt: { type: Date, default: null },
}, { suppressReservedKeysWarning: true }); // `errors` is a plain field here, never Mongoose validation state

performanceSyncRunSchema.plugin(tenantGuardPlugin);
performanceSyncRunSchema.index({ organizationId: 1, adAccountId: 1, startedAt: -1 });
performanceSyncRunSchema.index({ organizationId: 1, status: 1, startedAt: -1 });
performanceSyncRunSchema.index({ startedAt: 1 }, { expireAfterSeconds: 180 * 86_400 });

export const PerformanceSyncRunModel = model<PerformanceSyncRun>('PerformanceSyncRun', performanceSyncRunSchema);
