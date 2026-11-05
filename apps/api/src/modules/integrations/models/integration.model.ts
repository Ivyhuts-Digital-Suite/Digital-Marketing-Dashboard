import { model, Schema, type Types } from 'mongoose';
import {
  INTEGRATION_PROVIDERS,
  INTEGRATION_STATUSES,
  LIVE_INTEGRATION_STATUSES,
  type IntegrationProvider,
  type IntegrationStatus,
} from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';
import { EMPTY_SYNC_STATE, syncStateSchema, type SyncError, type SyncState } from './sync-state.schema';

/**
 * One OAuth grant: an organization's connection to an advertising platform through one
 * provider user (a Google login or a Meta user). A connection exposes many ad accounts
 * (AdAccount). Tokens are NOT stored here — they live encrypted in IntegrationCredential.
 */
export interface Integration {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  provider: IntegrationProvider;
  status: IntegrationStatus;
  displayName: string;
  /** Provider user that authorized the connection (Google `sub`, Meta user ID). */
  externalAccountId: string | null;
  providerUser: { id: string; name: string | null; email: string | null } | null;
  /** Scopes/permissions actually granted (may differ from those requested). */
  scopes: string[];
  tokenExpiresAt: Date | null;
  connectedBy: Types.ObjectId | null;
  connectedAt: Date | null;
  lastReauthorizedAt: Date | null;
  /** Account discovery for this connection. */
  accountSync: SyncState;
  lastSyncedAt: Date | null;
  lastError: SyncError | null;
  /** Provider-specific, non-secret metadata (e.g. API version used at connection time). */
  metadata: Record<string, unknown>;
  disconnectedAt: Date | null;
  disconnectedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const integrationSchema = createSchema<Integration>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  provider: { type: String, enum: INTEGRATION_PROVIDERS, required: true },
  status: { type: String, enum: INTEGRATION_STATUSES, default: 'PENDING', required: true },
  displayName: { type: String, required: true, trim: true, maxlength: 200 },
  externalAccountId: { type: String, default: null, maxlength: 128 },
  providerUser: {
    type: new Schema({ id: String, name: String, email: String }, { _id: false }),
    default: null,
  },
  scopes: { type: [String], default: [] },
  tokenExpiresAt: { type: Date, default: null },
  connectedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  connectedAt: { type: Date, default: null },
  lastReauthorizedAt: { type: Date, default: null },
  accountSync: { type: syncStateSchema, default: () => ({ ...EMPTY_SYNC_STATE }) },
  lastSyncedAt: { type: Date, default: null },
  lastError: {
    type: new Schema(
      { code: String, message: { type: String, maxlength: 1000 }, occurredAt: Date, retryable: Boolean },
      { _id: false },
    ),
    default: null,
  },
  metadata: { type: Schema.Types.Mixed, default: {} },
  disconnectedAt: { type: Date, default: null },
  disconnectedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
});

integrationSchema.plugin(tenantGuardPlugin);
integrationSchema.index({ organizationId: 1, provider: 1, status: 1 });
integrationSchema.index({ status: 1, tokenExpiresAt: 1 });
// One live connection per provider user per organization; reconnecting re-authorizes it.
integrationSchema.index(
  { organizationId: 1, provider: 1, externalAccountId: 1 },
  {
    unique: true,
    name: 'unique_live_provider_user',
    partialFilterExpression: {
      externalAccountId: { $type: 'string' },
      status: { $in: [...LIVE_INTEGRATION_STATUSES] },
    },
  },
);

export const IntegrationModel = model<Integration>('Integration', integrationSchema);
