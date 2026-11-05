import { Schema } from 'mongoose';
import { SYNC_STATUSES, type SyncStatus } from '@mp/shared';

export type SyncTrigger = 'initial' | 'scheduled' | 'manual';

export interface SyncError {
  code: string;
  message: string;
  occurredAt: Date;
  retryable: boolean;
}

/**
 * Synchronization bookkeeping for one resource of one account (or for account discovery
 * of one integration). `lockedUntil`/`lockToken` form a lease so at most one worker syncs
 * a given resource at a time, even across processes and queues.
 */
export interface SyncState {
  status: SyncStatus;
  trigger: SyncTrigger | null;
  lastStartedAt: Date | null;
  lastCompletedAt: Date | null;
  lastSuccessfulAt: Date | null;
  /** Provider-specific incremental cursor (e.g. last change time). */
  cursor: string | null;
  itemsSynced: number | null;
  consecutiveFailures: number;
  lastError: SyncError | null;
  lockedUntil: Date | null;
  lockToken: string | null;
}

export const EMPTY_SYNC_STATE: SyncState = {
  status: 'IDLE',
  trigger: null,
  lastStartedAt: null,
  lastCompletedAt: null,
  lastSuccessfulAt: null,
  cursor: null,
  itemsSynced: null,
  consecutiveFailures: 0,
  lastError: null,
  lockedUntil: null,
  lockToken: null,
};

const syncErrorSchema = new Schema<SyncError>(
  {
    code: { type: String, required: true, maxlength: 64 },
    message: { type: String, required: true, maxlength: 1000 },
    occurredAt: { type: Date, required: true },
    retryable: { type: Boolean, default: false },
  },
  { _id: false },
);

export const syncStateSchema = new Schema<SyncState>(
  {
    status: { type: String, enum: SYNC_STATUSES, default: 'IDLE' },
    trigger: { type: String, enum: ['initial', 'scheduled', 'manual', null], default: null },
    lastStartedAt: { type: Date, default: null },
    lastCompletedAt: { type: Date, default: null },
    lastSuccessfulAt: { type: Date, default: null },
    cursor: { type: String, default: null, maxlength: 256 },
    itemsSynced: { type: Number, default: null },
    consecutiveFailures: { type: Number, default: 0 },
    lastError: { type: syncErrorSchema, default: null },
    lockedUntil: { type: Date, default: null },
    lockToken: { type: String, default: null },
  },
  { _id: false },
);
