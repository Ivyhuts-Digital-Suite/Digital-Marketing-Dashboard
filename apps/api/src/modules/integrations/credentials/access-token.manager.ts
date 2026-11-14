import type { Types } from 'mongoose';
import { AUDIT_ACTIONS } from '@mp/shared';
import type { AuditService } from '../../audit/audit.service';
import type { Logger } from '../../../lib/logger';
import type { TenantScope } from '../../../lib/mongoose/tenant-repository';
import type { SecretValue } from '../../../lib/vault/secret';
import { IntegrationModel, type Integration } from '../models/integration.model';
import { ProviderError } from '../providers/provider-error';
import type { ProviderRegistry } from '../providers/registry';
import type { IntegrationCredentialService } from './credential.service';

/** Refresh access tokens this long before they expire. */
const REFRESH_SKEW_MS = 5 * 60_000;

/**
 * Hands out valid access tokens for a tenant's integration, refreshing them when they are
 * about to expire. Concurrent requests for the same integration share one refresh. When
 * the provider rejects the grant, the integration is marked REAUTH_REQUIRED (and audited)
 * and the AUTH error propagates so callers stop retrying.
 */
export class AccessTokenManager {
  private readonly inFlight = new Map<string, Promise<SecretValue>>();

  constructor(
    private readonly credentials: IntegrationCredentialService,
    private readonly providers: ProviderRegistry,
    private readonly audit: AuditService,
    private readonly logger: Logger,
  ) {}

  async getAccessToken(
    scope: TenantScope,
    integration: Pick<Integration, '_id' | 'provider'>,
    options: { forceRefresh?: boolean } = {},
  ): Promise<SecretValue> {
    const tokens = await this.credentials.read(scope, integration._id);
    if (!tokens) {
      await this.markReauthRequired(scope, integration._id, 'no_credentials', 'Stored credentials are missing. Reconnect the account.');
      throw new ProviderError({ provider: integration.provider, kind: 'AUTH', providerCode: 'no_credentials', message: 'No stored credentials' });
    }
    const fresh = tokens.accessTokenExpiresAt === null || tokens.accessTokenExpiresAt.getTime() - Date.now() > REFRESH_SKEW_MS;
    if (fresh && !options.forceRefresh) return tokens.accessToken;

    const key = `${scope.organizationId}:${integration._id}`;
    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const refresh = (async () => {
      const provider = await this.providers.forOrg(integration.provider, scope.organizationId);
      if (!provider) throw new ProviderError({ provider: integration.provider, kind: 'PERMISSION', message: 'Provider is not configured on this server' });
      try {
        const refreshed = await provider.refreshAccessToken(tokens);
        if (refreshed.accessToken !== tokens.accessToken) {
          await this.credentials.updateAfterRefresh(scope, integration._id, refreshed);
          await IntegrationModel.updateOne(
            { _id: integration._id, organizationId: scope.organizationId },
            { $set: { tokenExpiresAt: refreshed.accessTokenExpiresAt } },
          );
        }
        return refreshed.accessToken;
      } catch (error) {
        if (error instanceof ProviderError && error.kind === 'AUTH') {
          await this.markReauthRequired(scope, integration._id, error.code, error.message);
        }
        throw error;
      }
    })().finally(() => this.inFlight.delete(key));

    this.inFlight.set(key, refresh);
    return refresh;
  }

  async markReauthRequired(scope: TenantScope, integrationId: Types.ObjectId, code: string, message: string): Promise<void> {
    const result = await IntegrationModel.updateOne(
      { _id: integrationId, organizationId: scope.organizationId, status: { $in: ['PENDING', 'ACTIVE', 'ERROR'] } },
      { $set: { status: 'REAUTH_REQUIRED', lastError: { code, message, occurredAt: new Date(), retryable: false } } },
    );
    if (result.modifiedCount > 0) {
      this.logger.warn({ integrationId: String(integrationId), code }, 'Integration requires re-authorization');
      await this.audit.record({
        action: AUDIT_ACTIONS.INTEGRATION_REAUTH_REQUIRED,
        actorType: 'system',
        organizationId: scope.organizationId,
        resourceType: 'Integration',
        resourceId: integrationId,
        metadata: { code },
      });
    }
  }
}
