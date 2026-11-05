import { model, Schema, type Types } from 'mongoose';
import { INTEGRATION_PROVIDERS, type IntegrationProvider } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import type { EncryptedSecret } from '../../../lib/vault/token-vault';

/**
 * Server-side record of an in-flight OAuth authorization.
 *
 * The callback is an unauthenticated top-level redirect from the provider, so everything
 * it acts on comes from this record — created while the user was authenticated and
 * authorized — never from callback parameters. The record is:
 * - looked up by the SHA-256 of the opaque `state` (the raw value is never stored),
 * - bound to the initiating browser via `bindingHash` (hash of an HttpOnly cookie),
 * - single-use (`consumedAt`) and short-lived (TTL on `expiresAt`).
 */
export interface OAuthState {
  _id: Types.ObjectId;
  stateHash: string;
  bindingHash: string;
  provider: IntegrationProvider;
  organizationId: Types.ObjectId;
  userId: Types.ObjectId;
  sessionId: Types.ObjectId;
  /** Set when re-authorizing an existing connection. */
  integrationId: Types.ObjectId | null;
  /** PKCE verifier, encrypted with the token vault. */
  codeVerifier: EncryptedSecret | null;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const oauthStateSchema = createSchema<OAuthState>({
  stateHash: { type: String, required: true },
  bindingHash: { type: String, required: true },
  provider: { type: String, enum: INTEGRATION_PROVIDERS, required: true },
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  sessionId: { type: Schema.Types.ObjectId, ref: 'Session', required: true },
  integrationId: { type: Schema.Types.ObjectId, ref: 'Integration', default: null },
  codeVerifier: { type: Schema.Types.Mixed, default: null, select: false },
  expiresAt: { type: Date, required: true },
  consumedAt: { type: Date, default: null },
});

oauthStateSchema.index({ stateHash: 1 }, { unique: true });
oauthStateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OAuthStateModel = model<OAuthState>('OAuthState', oauthStateSchema);
