import { model, Schema, type Types } from 'mongoose';
import {
  AD_ACCOUNT_STATUSES,
  INTEGRATION_PROVIDERS,
  type AdAccountStatus,
  type IntegrationProvider,
  type SyncResource,
} from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';
import { syncStateSchema, type SyncError, type SyncState } from './sync-state.schema';

export interface PerformanceSyncState {
  status: 'IDLE' | 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'RATE_LIMITED';
  lastAttemptAt: Date | null;
  lastSuccessfulAt: Date | null;
  /** Earliest and latest day with complete data on record. */
  coveredFrom: string | null;
  coveredTo: string | null;
  backfillCompletedAt: Date | null;
  lastRunId: Types.ObjectId | null;
  recordsImported: number | null;
  lastError: SyncError | null;
  lockedUntil: Date | null;
  lockToken: string | null;
}

export const EMPTY_PERFORMANCE_SYNC: PerformanceSyncState = {
  status: 'IDLE',
  lastAttemptAt: null,
  lastSuccessfulAt: null,
  coveredFrom: null,
  coveredTo: null,
  backfillCompletedAt: null,
  lastRunId: null,
  recordsImported: null,
  lastError: null,
  lockedUntil: null,
  lockToken: null,
};

/**
 * An advertising account discovered through an Integration: a Google Ads customer
 * (including manager accounts, for the hierarchy) or a Meta ad account.
 *
 * Discovery records every accessible account; the organization then *selects* which
 * accounts to synchronize. Accounts that disappear upstream are archived, not deleted.
 */
export interface AdAccount {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  integrationId: Types.ObjectId;
  provider: IntegrationProvider;
  /** Google: customer ID without dashes. Meta: numeric ad account ID (without `act_`). */
  externalId: string;
  name: string;
  currency: string | null;
  timezone: string | null;
  status: AdAccountStatus;
  providerStatus: string | null;
  isManager: boolean;
  testAccount: boolean;
  parentExternalId: string | null;
  hierarchyPath: string[];
  /** Google: the customer ID to send as `login-customer-id` (accessible root of the path). */
  loginCustomerId: string | null;
  business: { id: string; name: string | null } | null;
  selected: boolean;
  selectedAt: Date | null;
  selectedBy: Types.ObjectId | null;
  selectable: boolean;
  unavailableReason: string | null;
  /** Per-resource sync state, keyed by SyncResource (campaigns, adSets, ads). Stored as a MongoDB map. */
  sync: Partial<Record<SyncResource, SyncState>>;
  lastSyncedAt: Date | null;
  /** Performance (metrics) synchronization state — see PerformanceSyncService. */
  performanceSync: PerformanceSyncState;
  lastDiscoveredAt: Date | null;
  metadata: Record<string, unknown>;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const adAccountSchema = createSchema<AdAccount>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  integrationId: { type: Schema.Types.ObjectId, ref: 'Integration', required: true },
  provider: { type: String, enum: INTEGRATION_PROVIDERS, required: true },
  externalId: { type: String, required: true, maxlength: 128 },
  name: { type: String, required: true, trim: true, maxlength: 300 },
  currency: { type: String, default: null, maxlength: 3 },
  timezone: { type: String, default: null },
  status: { type: String, enum: AD_ACCOUNT_STATUSES, default: 'UNKNOWN', required: true },
  providerStatus: { type: String, default: null },
  isManager: { type: Boolean, default: false },
  testAccount: { type: Boolean, default: false },
  parentExternalId: { type: String, default: null },
  hierarchyPath: { type: [String], default: [] },
  loginCustomerId: { type: String, default: null },
  business: { type: new Schema({ id: String, name: String }, { _id: false }), default: null },
  selected: { type: Boolean, default: false },
  selectedAt: { type: Date, default: null },
  selectedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  selectable: { type: Boolean, default: true },
  unavailableReason: { type: String, default: null, maxlength: 500 },
  sync: { type: Map, of: syncStateSchema, default: () => ({}) },
  lastSyncedAt: { type: Date, default: null },
  performanceSync: {
    type: new Schema<PerformanceSyncState>(
      {
        status: { type: String, default: 'IDLE' },
        lastAttemptAt: { type: Date, default: null },
        lastSuccessfulAt: { type: Date, default: null },
        coveredFrom: { type: String, default: null },
        coveredTo: { type: String, default: null },
        backfillCompletedAt: { type: Date, default: null },
        lastRunId: { type: Schema.Types.ObjectId, default: null },
        recordsImported: { type: Number, default: null },
        lastError: { type: Schema.Types.Mixed, default: null },
        lockedUntil: { type: Date, default: null },
        lockToken: { type: String, default: null },
      },
      { _id: false },
    ),
    default: () => ({ ...EMPTY_PERFORMANCE_SYNC }),
  },
  lastDiscoveredAt: { type: Date, default: null },
  metadata: { type: Schema.Types.Mixed, default: {} },
  archivedAt: { type: Date, default: null },
});

adAccountSchema.plugin(tenantGuardPlugin);
adAccountSchema.index({ organizationId: 1, provider: 1, externalId: 1 }, { unique: true });
adAccountSchema.index({ organizationId: 1, integrationId: 1, archivedAt: 1 });
adAccountSchema.index({ organizationId: 1, integrationId: 1, selected: 1 });
// Scheduler scan: selected accounts across tenants (system job).
adAccountSchema.index({ selected: 1, provider: 1, archivedAt: 1 });

export const AdAccountModel = model<AdAccount>('AdAccount', adAccountSchema);
