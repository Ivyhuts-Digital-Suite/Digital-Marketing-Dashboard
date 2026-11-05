import { model, Schema, type Types } from 'mongoose';
import { INTEGRATION_PROVIDERS, type IntegrationProvider } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';
import type { EncryptedSecret } from '../../../lib/vault/token-vault';

/**
 * The token vault's storage: one document per Integration holding its OAuth tokens,
 * AES-256-GCM-encrypted and bound (via AAD) to the organization and integration.
 *
 * Kept in its own collection so credentials are never loaded with integration records,
 * cannot be populated or serialized by accident, and can later move to a separate store.
 * Only `IntegrationCredentialService` reads or writes this model.
 */
export interface IntegrationCredential {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  integrationId: Types.ObjectId;
  provider: IntegrationProvider;
  accessToken: EncryptedSecret;
  refreshToken: EncryptedSecret | null;
  accessTokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
  tokenType: string;
  scopes: string[];
  lastRefreshedAt: Date | null;
  reencryptedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const encryptedSecretSchema = new Schema<EncryptedSecret>(
  {
    v: { type: Number, required: true },
    kid: { type: String, required: true },
    iv: { type: String, required: true },
    tag: { type: String, required: true },
    ct: { type: String, required: true },
  },
  { _id: false },
);

const credentialSchema = createSchema<IntegrationCredential>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  integrationId: { type: Schema.Types.ObjectId, ref: 'Integration', required: true },
  provider: { type: String, enum: INTEGRATION_PROVIDERS, required: true },
  accessToken: { type: encryptedSecretSchema, required: true, select: false },
  refreshToken: { type: encryptedSecretSchema, default: null, select: false },
  accessTokenExpiresAt: { type: Date, default: null },
  refreshTokenExpiresAt: { type: Date, default: null },
  tokenType: { type: String, default: 'Bearer' },
  scopes: { type: [String], default: [] },
  lastRefreshedAt: { type: Date, default: null },
  reencryptedAt: { type: Date, default: null },
});

credentialSchema.plugin(tenantGuardPlugin);
credentialSchema.index({ organizationId: 1, integrationId: 1 }, { unique: true });
credentialSchema.index({ 'accessToken.kid': 1 });


export const IntegrationCredentialModel = model<IntegrationCredential>('IntegrationCredential', credentialSchema);
