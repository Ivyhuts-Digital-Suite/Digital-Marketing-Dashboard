import type { ClientSession, Types } from 'mongoose';
import type { IntegrationProvider } from '@mp/shared';
import { Errors } from '../../../lib/errors';
import type { TenantScope } from '../../../lib/mongoose/tenant-repository';
import { SecretValue } from '../../../lib/vault/secret';
import { credentialAad, type EncryptedSecret, type TokenVault } from '../../../lib/vault/token-vault';
import { IntegrationCredentialModel } from '../models/integration-credential.model';

export interface TokenSet {
  accessToken: SecretValue;
  refreshToken: SecretValue | null;
  accessTokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
  scopes: string[];
  tokenType?: string;
}

/**
 * The token vault service: the only code that reads or writes OAuth tokens.
 *
 * - Tokens are encrypted with AES-256-GCM before persistence, with AAD binding each
 *   ciphertext to (organizationId, integrationId, field).
 * - Every operation requires a tenant scope; lookups are by (organizationId, integrationId),
 *   so a job or request for one organization cannot read another's credentials — and even
 *   a ciphertext copied across tenants would fail authentication.
 * - Decrypted tokens are returned as SecretValue, which redacts itself everywhere except
 *   an explicit `reveal()`.
 */
export class IntegrationCredentialService {
  constructor(private readonly vault: TokenVault | null) {}

  private requireVault(): TokenVault {
    if (!this.vault) {
      throw Errors.serviceUnavailable('Integration credentials cannot be stored: TOKEN_ENCRYPTION_KEY is not configured');
    }
    return this.vault;
  }

  private encrypt(scope: TenantScope, integrationId: Types.ObjectId, field: string, value: SecretValue): EncryptedSecret {
    return this.requireVault().encrypt(value.reveal(), credentialAad(String(scope.organizationId), String(integrationId), field));
  }

  private decrypt(scope: TenantScope, integrationId: Types.ObjectId, field: string, secret: EncryptedSecret): SecretValue {
    return new SecretValue(
      this.requireVault().decrypt(secret, credentialAad(String(scope.organizationId), String(integrationId), field)),
    );
  }

  /** Stores (or replaces) the token set for an integration. */
  async save(
    scope: TenantScope,
    integrationId: Types.ObjectId,
    provider: IntegrationProvider,
    tokens: TokenSet,
    session?: ClientSession,
  ): Promise<void> {
    await IntegrationCredentialModel.updateOne(
      { organizationId: scope.organizationId, integrationId },
      {
        $set: {
          provider,
          accessToken: this.encrypt(scope, integrationId, 'accessToken', tokens.accessToken),
          refreshToken: tokens.refreshToken ? this.encrypt(scope, integrationId, 'refreshToken', tokens.refreshToken) : null,
          accessTokenExpiresAt: tokens.accessTokenExpiresAt,
          refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
          scopes: tokens.scopes,
          tokenType: tokens.tokenType ?? 'Bearer',
          lastRefreshedAt: new Date(),
        },
      },
      { upsert: true, ...(session && { session }) },
    );
  }

  async read(scope: TenantScope, integrationId: Types.ObjectId): Promise<TokenSet | null> {
    const doc = await IntegrationCredentialModel.findOne({ organizationId: scope.organizationId, integrationId })
      .select('+accessToken +refreshToken')
      .lean();
    if (!doc) return null;
    return {
      accessToken: this.decrypt(scope, integrationId, 'accessToken', doc.accessToken),
      refreshToken: doc.refreshToken ? this.decrypt(scope, integrationId, 'refreshToken', doc.refreshToken) : null,
      accessTokenExpiresAt: doc.accessTokenExpiresAt,
      refreshTokenExpiresAt: doc.refreshTokenExpiresAt,
      scopes: doc.scopes,
      tokenType: doc.tokenType,
    };
  }

  /** Replaces the access token after a refresh; keeps the refresh token unless a new one is issued. */
  async updateAfterRefresh(
    scope: TenantScope,
    integrationId: Types.ObjectId,
    update: { accessToken: SecretValue; accessTokenExpiresAt: Date | null; refreshToken?: SecretValue | null },
  ): Promise<void> {
    const set: Record<string, unknown> = {
      accessToken: this.encrypt(scope, integrationId, 'accessToken', update.accessToken),
      accessTokenExpiresAt: update.accessTokenExpiresAt,
      lastRefreshedAt: new Date(),
    };
    if (update.refreshToken) set.refreshToken = this.encrypt(scope, integrationId, 'refreshToken', update.refreshToken);
    const result = await IntegrationCredentialModel.updateOne(
      { organizationId: scope.organizationId, integrationId },
      { $set: set },
    );
    if (result.matchedCount === 0) throw Errors.notFound('Integration credentials');
  }

  /**
   * Deletes the credentials. The ciphertext is overwritten before deletion so the live
   * document never holds usable material afterwards; backups age out with retention and
   * remain encrypted under keys that can be rotated away.
   */
  async destroy(scope: TenantScope, integrationId: Types.ObjectId, session?: ClientSession): Promise<void> {
    const filter = { organizationId: scope.organizationId, integrationId };
    const tombstone: EncryptedSecret = { v: 1, kid: 'destroyed', iv: '', tag: '', ct: '' };
    await IntegrationCredentialModel.updateOne(filter, { $set: { accessToken: tombstone, refreshToken: null } }, { ...(session && { session }) });
    await IntegrationCredentialModel.deleteOne(filter, { ...(session && { session }) });
  }

  /**
   * Re-encrypts every credential not encrypted with the current key (after adding a new
   * TOKEN_ENCRYPTION_KEY and moving the old one to TOKEN_ENCRYPTION_PREVIOUS_KEYS).
   * A system-level operation across tenants; each record is still decrypted with its own AAD.
   */
  async reencryptAll(): Promise<{ scanned: number; reencrypted: number; failed: number }> {
    const vault = this.requireVault();
    let scanned = 0;
    let reencrypted = 0;
    let failed = 0;
    const cursor = IntegrationCredentialModel.find({ 'accessToken.kid': { $ne: vault.currentKeyId } })
      .setOptions({ skipTenantGuard: true })
      .select('+accessToken +refreshToken')
      .lean()
      .cursor();
    for await (const doc of cursor) {
      scanned += 1;
      const scope = { organizationId: doc.organizationId };
      let access: SecretValue;
      let refresh: SecretValue | null;
      try {
        access = this.decrypt(scope, doc.integrationId, 'accessToken', doc.accessToken);
        refresh = doc.refreshToken ? this.decrypt(scope, doc.integrationId, 'refreshToken', doc.refreshToken) : null;
      } catch {
        // Undecryptable (missing key or tampered): leave it for investigation, rotate the rest.
        failed += 1;
        continue;
      }
      await IntegrationCredentialModel.updateOne(
        { _id: doc._id, organizationId: doc.organizationId },
        {
          $set: {
            accessToken: this.encrypt(scope, doc.integrationId, 'accessToken', access),
            refreshToken: refresh ? this.encrypt(scope, doc.integrationId, 'refreshToken', refresh) : null,
            reencryptedAt: new Date(),
          },
        },
      );
      reencrypted += 1;
    }
    return { scanned, reencrypted, failed };
  }
}
