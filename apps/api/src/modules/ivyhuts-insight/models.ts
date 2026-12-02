import { model, Schema, type Types } from 'mongoose';
import { INSIGHT_DATASET_STATUSES, INSIGHT_DATASETS, INSIGHT_RUN_STATUSES, INSIGHT_RUN_TRIGGERS, INSIGHT_SYNC_DATASETS, type InsightConnectionStatus, type InsightDataset, type InsightDatasetStatus, type InsightRunStatus, type InsightRunTrigger, type InsightSyncDataset } from '@mp/shared';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';

const M = Schema.Types.Mixed;
const org = { type: Schema.Types.ObjectId, ref: 'Organization', required: true } as const;
const date = { type: Date, default: null } as const;
const str = { type: String, default: null } as const;

export interface InsightError {
  code: string;
  message: string;
  at: Date;
}

/**
 * How one organization uses the integration. The address and the API secret are not here: they live in the
 * organization's encrypted service configuration (service `insightApi`).
 */
export interface InsightConnection {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  enabled: boolean;
  autoSync: boolean;
  intervals: Partial<Record<InsightSyncDataset, number>>;
  connection: { status: InsightConnectionStatus; message: string | null; checkedAt: Date | null; apiVersion: string | null; databaseStatus: string | null } | null;
  lastSuccessfulSyncAt: Date | null;
  /** The address the copied data came from. */
  sourceOrigin?: string | null;
  createdAt: Date;
  updatedAt: Date;
}
const connectionSchema = createSchema<InsightConnection>({
  organizationId: org,
  enabled: { type: Boolean, default: false },
  autoSync: { type: Boolean, default: false },
  intervals: { type: M, default: {} },
  connection: { type: M, default: null },
  lastSuccessfulSyncAt: date,
  sourceOrigin: str,
}, { minimize: false });
connectionSchema.plugin(tenantGuardPlugin);
connectionSchema.index({ organizationId: 1 }, { unique: true });
connectionSchema.index({ enabled: 1, autoSync: 1 });
export const InsightConnectionModel = model<InsightConnection>('InsightConnection', connectionSchema);

export interface InsightDatasetState {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  dataset: InsightDataset;
  status: InsightDatasetStatus;
  available: boolean | null;
  unavailableReason: string | null;
  /** The copy of the data that readers use. A new one replaces it only after every page was stored. */
  generation: string | null;
  recordCount: number;
  sourceCapturedAt: Date | null;
  snapshotDate: string | null;
  /** The provider's own staleness flag at the last synchronization, and its threshold. */
  sourceStale: boolean | null;
  staleAfterHours: number | null;
  apiVersion: string | null;
  completeness: Record<string, unknown> | null;
  note: string | null;
  syncedAt: Date | null;
  lastAttemptAt: Date | null;
  error: InsightError | null;
  createdAt: Date;
  updatedAt: Date;
}
const stateSchema = createSchema<InsightDatasetState>({
  organizationId: org,
  dataset: { type: String, enum: INSIGHT_DATASETS, required: true },
  status: { type: String, enum: INSIGHT_DATASET_STATUSES, default: 'AVAILABLE' },
  available: { type: Boolean, default: null },
  unavailableReason: str,
  generation: str,
  recordCount: { type: Number, default: 0 },
  sourceCapturedAt: date,
  snapshotDate: str,
  sourceStale: { type: Boolean, default: null },
  staleAfterHours: { type: Number, default: null },
  apiVersion: str,
  completeness: { type: M, default: null },
  note: str,
  syncedAt: date,
  lastAttemptAt: date,
  error: { type: M, default: null },
});
stateSchema.plugin(tenantGuardPlugin);
stateSchema.index({ organizationId: 1, dataset: 1 }, { unique: true });
export const InsightDatasetStateModel = model<InsightDatasetState>('InsightDatasetState', stateSchema);

/** One row as the provider sent it. Daily history keeps one row per day; other datasets keep the current copy only. */
export interface InsightRecord {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  source: string;
  dataset: InsightSyncDataset;
  generation: string;
  key: string;
  country: string | null;
  countryKey: string;
  city: string | null;
  cityKey: string;
  postcode: string | null;
  available: boolean | null;
  /** For daily history: the day the figures are for. */
  date: string | null;
  data: Record<string, unknown>;
  sourceCapturedAt: Date | null;
  snapshotDate: string | null;
  syncedAt: Date;
  apiVersion: string | null;
  createdAt: Date;
  updatedAt: Date;
}
const recordSchema = createSchema<InsightRecord>({
  organizationId: org,
  source: { type: String, required: true },
  dataset: { type: String, enum: INSIGHT_SYNC_DATASETS, required: true },
  generation: { type: String, required: true },
  key: { type: String, required: true, maxlength: 600 },
  country: str,
  countryKey: { type: String, default: '' },
  city: str,
  cityKey: { type: String, default: '' },
  postcode: str,
  available: { type: Boolean, default: null },
  date: str,
  data: { type: M, required: true },
  sourceCapturedAt: date,
  snapshotDate: str,
  syncedAt: { type: Date, required: true },
  apiVersion: str,
}, { minimize: false });
recordSchema.plugin(tenantGuardPlugin);
recordSchema.index({ organizationId: 1, dataset: 1, generation: 1, key: 1 }, { unique: true });
recordSchema.index({ organizationId: 1, dataset: 1, generation: 1, countryKey: 1, cityKey: 1 });
recordSchema.index({ organizationId: 1, dataset: 1, date: -1 });
export const InsightRecordModel = model<InsightRecord>('InsightRecord', recordSchema);

export interface InsightSyncRun {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  trigger: InsightRunTrigger;
  status: InsightRunStatus;
  /** Set while queued or running: one such run per organization. */
  active: boolean | null;
  datasets: InsightSyncDataset[];
  results: Array<{ dataset: InsightSyncDataset; ok: boolean; records: number; message: string | null }>;
  progress: number;
  requestedBy: Types.ObjectId | null;
  attempts: number;
  dispatch: number;
  leaseUntil: Date | null;
  error: InsightError | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
const runSchema = createSchema<InsightSyncRun>({
  organizationId: org,
  trigger: { type: String, enum: INSIGHT_RUN_TRIGGERS, required: true },
  status: { type: String, enum: INSIGHT_RUN_STATUSES, default: 'QUEUED' },
  active: { type: Boolean, default: null },
  datasets: { type: [String], default: [] },
  results: { type: M, default: [] },
  progress: { type: Number, default: 0 },
  requestedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  attempts: { type: Number, default: 0 },
  dispatch: { type: Number, default: 0 },
  leaseUntil: date,
  error: { type: M, default: null },
  startedAt: date,
  finishedAt: date,
}, { minimize: false });
runSchema.plugin(tenantGuardPlugin);
runSchema.index({ organizationId: 1, active: 1 }, { unique: true, partialFilterExpression: { active: true } });
runSchema.index({ organizationId: 1, createdAt: -1 });
runSchema.index({ active: 1, updatedAt: 1 });
runSchema.index({ finishedAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });
export const InsightSyncRunModel = model<InsightSyncRun>('InsightSyncRun', runSchema);
