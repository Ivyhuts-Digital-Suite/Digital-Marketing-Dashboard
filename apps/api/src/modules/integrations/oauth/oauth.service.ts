import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { type Types } from 'mongoose';
import {
  AUDIT_ACTIONS,
  INTEGRATION_PROVIDER_INFO,
  PERMISSIONS,
  PROVIDER_SLUGS,
  hasPermission,
  resolvePermissions,
  type IntegrationProvider,
} from '@mp/shared';
import type { ConnectStartDto } from '@mp/types';
import type { OAuthCallbackQuery } from '@mp/validators';
import type { AppContext } from '../../../app-context';
import { randomToken, safeEqual, sha256 } from '../../../lib/crypto';
import { withTransaction } from '../../../lib/database';
import { Errors } from '../../../lib/errors';
import { clientIp } from '../../../lib/http';
import type { AuthContext } from '../../../middleware/authenticate';
import type { TenantContext } from '../../../middleware/organization-context';
import { SessionModel } from '../../auth/session.model';
import { OrganizationMemberModel } from '../../members/member.model';
import { OrganizationModel } from '../../organizations/organization.model';
import { UserModel } from '../../users/user.model';
import { AdAccountModel } from '../models/ad-account.model';
import { IntegrationModel } from '../models/integration.model';
import { OAuthStateModel } from '../models/oauth-state.model';
import { ProviderError } from '../providers/provider-error';
import { persistDiscoveredAccounts } from '../sync/account-discovery';

/** Time a user has to complete the provider consent screen. */
const STATE_TTL_MS = 10 * 60_000;

export type CallbackOutcome =
  | { ok: true; provider: IntegrationProvider; integrationId: string; reauthorized: boolean; discoveryFailed: boolean }
  | { ok: false; provider: IntegrationProvider; reason: CallbackFailure };

export type CallbackFailure =
  | 'invalid_state'
  | 'browser_mismatch'
  | 'not_authorized'
  | 'access_denied'
  | 'missing_permissions'
  | 'exchange_failed'
  | 'provider_unavailable';

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomToken(48);
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/**
 * OAuth 2.0 authorization-code flow for advertising providers.
 *
 * Security properties:
 * - `state` is 256 bits of randomness; only its SHA-256 is stored, it is single-use and
 *   expires after 10 minutes.
 * - CSRF / login-CSRF: the state is bound to the initiating browser through an HttpOnly
 *   binding cookie, so a callback URL replayed in another browser is rejected.
 * - The organization, user and session come from the server-side state record, never from
 *   callback parameters. At callback time the session must still be live and the user
 *   must still hold `integrations:manage` in that organization.
 * - PKCE (S256) for Google; the code verifier is stored encrypted.
 * - Provider error text is never reflected to the browser; redirects go only to WEB_URL.
 */
export class OAuthService {
  constructor(private readonly ctx: AppContext) {}

  async start(
    req: Request,
    tenant: TenantContext,
    actor: AuthContext,
    providerId: IntegrationProvider,
    reauthorizeIntegrationId?: string,
  ): Promise<ConnectStartDto & { bindingToken: string }> {
    const provider = await this.ctx.integrations.providers.forOrg(providerId, tenant.organizationId);
    if (!provider) {
      throw Errors.serviceUnavailable((await this.ctx.integrations.providers.unavailableReasonFor(providerId, tenant.organizationId)) ?? 'Provider unavailable');
    }

    let integrationId: Types.ObjectId | null = null;
    if (reauthorizeIntegrationId) {
      const existing = await IntegrationModel.findOne({
        _id: reauthorizeIntegrationId,
        organizationId: tenant.organizationId,
        provider: providerId,
        status: { $ne: 'DISCONNECTED' },
      }).lean();
      if (!existing) throw Errors.notFound('Integration');
      integrationId = existing._id;
    }

    const state = randomToken(32);
    const bindingToken = randomToken(32);
    const pkce = provider.usesPkce ? pkcePair() : null;
    const expiresAt = new Date(Date.now() + STATE_TTL_MS);
    const record = new OAuthStateModel({
      stateHash: sha256(state),
      bindingHash: sha256(bindingToken),
      provider: providerId,
      organizationId: tenant.organizationId,
      userId: actor.userId,
      sessionId: actor.sessionId,
      integrationId,
      expiresAt,
    });
    if (pkce) record.codeVerifier = this.ctx.integrations.vault!.encrypt(pkce.verifier, `mp-oauth:v1:${record._id}`);
    await record.save();

    await this.ctx.audit.recordFromRequest(req, {
      action: AUDIT_ACTIONS.INTEGRATION_CONNECT_STARTED,
      resourceType: 'Integration',
      resourceId: integrationId,
      metadata: { provider: providerId, reauthorize: Boolean(integrationId) },
    });

    return {
      authorizationUrl: provider.buildAuthorizationUrl({ state, codeChallenge: pkce?.challenge ?? null }),
      expiresAt: expiresAt.toISOString(),
      bindingToken,
    };
  }

  /** Handles the provider redirect. Never throws for expected failures — returns an outcome to redirect with. */
  async complete(
    req: Request,
    providerId: IntegrationProvider,
    query: OAuthCallbackQuery,
    bindingToken: string | undefined,
  ): Promise<CallbackOutcome> {
    const fail = (reason: CallbackFailure): CallbackOutcome => ({ ok: false, provider: providerId, reason });
    if (!query.state) return fail('invalid_state');

    // Consume the state atomically: it can be used exactly once, even under concurrent replays.
    const state = await OAuthStateModel.findOneAndUpdate(
      { stateHash: sha256(query.state), provider: providerId, consumedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { consumedAt: new Date() } },
      { returnDocument: 'after' },
    )
      .select('+codeVerifier')
      .lean();
    if (!state) return fail('invalid_state');
    if (!bindingToken || !safeEqual(sha256(bindingToken), state.bindingHash)) return fail('browser_mismatch');

    const scope = { organizationId: state.organizationId };
    const auditBase = {
      organizationId: state.organizationId,
      actorUserId: state.userId,
      ipAddress: clientIp(req),
      userAgent: req.get('user-agent') ?? null,
      requestId: String(req.id),
      resourceType: 'Integration' as const,
    };

    if (!(await this.stillAuthorized(state.userId, state.sessionId, state.organizationId))) {
      await this.ctx.audit.record({ ...auditBase, action: AUDIT_ACTIONS.INTEGRATION_CONNECT_FAILED, metadata: { provider: providerId, reason: 'not_authorized' } });
      return fail('not_authorized');
    }

    if (query.error || !query.code) {
      await this.ctx.audit.record({
        ...auditBase,
        action: AUDIT_ACTIONS.INTEGRATION_CONNECT_FAILED,
        metadata: { provider: providerId, reason: 'access_denied', providerError: query.error ?? 'missing_code' },
      });
      return fail('access_denied');
    }

    const provider = await this.ctx.integrations.providers.forOrg(providerId, state.organizationId);
    if (!provider) return fail('provider_unavailable');

    let result;
    try {
      const verifier = state.codeVerifier
        ? this.ctx.integrations.vault!.decrypt(state.codeVerifier, `mp-oauth:v1:${state._id}`)
        : null;
      result = await provider.completeAuthorization({ code: query.code, codeVerifier: verifier });
    } catch (error) {
      this.ctx.logger.warn(
        { provider: providerId, err: error instanceof ProviderError ? { kind: error.kind, code: error.providerCode } : { message: 'unexpected' } },
        'OAuth code exchange failed',
      );
      await this.ctx.audit.record({ ...auditBase, action: AUDIT_ACTIONS.INTEGRATION_CONNECT_FAILED, metadata: { provider: providerId, reason: 'exchange_failed' } });
      return fail('exchange_failed');
    }

    const missing = provider.requiredScopes.filter((scopeName) => !result.tokens.scopes.includes(scopeName));
    if (missing.length > 0) {
      await provider.revoke(result.tokens).catch(() => undefined);
      await this.ctx.audit.record({ ...auditBase, action: AUDIT_ACTIONS.INTEGRATION_CONNECT_FAILED, metadata: { provider: providerId, reason: 'missing_permissions', missing } });
      return fail('missing_permissions');
    }

    // Create or re-authorize the connection and store the encrypted tokens atomically.
    const now = new Date();
    const { integration, reauthorized } = await withTransaction(async (session) => {
      const existing = await IntegrationModel.findOne({
        organizationId: state.organizationId,
        provider: providerId,
        status: { $ne: 'DISCONNECTED' },
        ...(state.integrationId ? { _id: state.integrationId } : { externalAccountId: result.identity.id }),
      }).session(session);

      const displayName = `${INTEGRATION_PROVIDER_INFO[providerId].name} · ${result.identity.email ?? result.identity.name ?? result.identity.id}`;
      const fields = {
        displayName,
        externalAccountId: result.identity.id,
        providerUser: result.identity,
        scopes: result.tokens.scopes,
        tokenExpiresAt: result.tokens.accessTokenExpiresAt,
        lastError: null,
        metadata: { apiVersion: this.apiVersion(providerId) },
      };

      let doc;
      if (existing) {
        const hasSelection = await this.hasSelectedAccounts(state.organizationId, existing._id);
        existing.set({ ...fields, status: hasSelection ? 'ACTIVE' : 'PENDING', lastReauthorizedAt: now });
        doc = await existing.save({ session });
      } else {
        [doc] = await IntegrationModel.create(
          [{ ...fields, organizationId: state.organizationId, provider: providerId, status: 'PENDING', connectedBy: state.userId, connectedAt: now }],
          { session },
        );
      }
      await this.ctx.integrations.credentials.save(scope, doc!._id, providerId, result.tokens, session);
      return { integration: doc!, reauthorized: Boolean(existing) };
    });

    // Discover accounts right away so the selection screen has data; failures are recorded
    // on the connection and can be retried from the UI (or by the scheduler).
    let discoveryFailed = false;
    try {
      const accounts = await provider.discoverAccounts(result.tokens.accessToken);
      const outcome = await persistDiscoveredAccounts(scope, integration, accounts, now);
      await IntegrationModel.updateOne(
        { _id: integration._id, organizationId: state.organizationId },
        { $set: { 'accountSync.status': 'SUCCEEDED', 'accountSync.lastSuccessfulAt': now, 'accountSync.lastCompletedAt': now, 'accountSync.itemsSynced': outcome.discovered, 'accountSync.lastError': null, 'accountSync.trigger': 'initial' } },
      );
    } catch (error) {
      discoveryFailed = true;
      const err = error instanceof ProviderError ? error : null;
      await IntegrationModel.updateOne(
        { _id: integration._id, organizationId: state.organizationId },
        {
          $set: {
            'accountSync.status': 'FAILED',
            'accountSync.lastCompletedAt': now,
            'accountSync.trigger': 'initial',
            'accountSync.lastError': {
              code: err?.code ?? 'INTERNAL',
              message: err?.message ?? 'Account discovery failed',
              occurredAt: now,
              retryable: err?.retryable ?? true,
            },
          },
        },
      );
      if (!err) this.ctx.logger.error({ err: error }, 'Account discovery failed after OAuth');
    }

    await this.ctx.audit.record({
      ...auditBase,
      action: AUDIT_ACTIONS.INTEGRATION_CONNECTED,
      resourceId: integration._id,
      metadata: { provider: providerId, reauthorized, scopes: result.tokens.scopes, discoveryFailed },
    });
    return { ok: true, provider: providerId, integrationId: String(integration._id), reauthorized, discoveryFailed };
  }

  /** Where the browser lands after the callback. Always WEB_URL — never a caller-supplied URL. */
  redirectUrl(outcome: CallbackOutcome): string {
    const url = new URL(`/workspace/integrations/${PROVIDER_SLUGS[outcome.provider]}`, this.ctx.config.web.url);
    if (outcome.ok) {
      url.searchParams.set('connected', outcome.reauthorized ? 'reauthorized' : 'new');
      url.searchParams.set('integration', outcome.integrationId);
      if (outcome.discoveryFailed) url.searchParams.set('discovery', 'failed');
    } else {
      url.searchParams.set('error', outcome.reason);
    }
    return url.toString();
  }

  private apiVersion(provider: IntegrationProvider): string {
    return provider === 'GOOGLE_ADS'
      ? this.ctx.config.integrations.googleAds.apiVersion
      : this.ctx.config.integrations.meta.graphApiVersion;
  }

  private async hasSelectedAccounts(organizationId: Types.ObjectId, integrationId: Types.ObjectId): Promise<boolean> {
    return Boolean(await AdAccountModel.exists({ organizationId, integrationId, selected: true, archivedAt: null }));
  }

  /** The initiating session must still be live and the user must still be allowed to manage integrations. */
  private async stillAuthorized(userId: Types.ObjectId, sessionId: Types.ObjectId, organizationId: Types.ObjectId): Promise<boolean> {
    const [session, user, organization, membership] = await Promise.all([
      SessionModel.findOne({ _id: sessionId, userId, revokedAt: null, expiresAt: { $gt: new Date() } }, { _id: 1 }).lean(),
      UserModel.findOne({ _id: userId, status: 'ACTIVE' }, { platformRole: 1 }).lean(),
      OrganizationModel.findOne({ _id: organizationId, status: 'ACTIVE' }, { _id: 1 }).lean(),
      OrganizationMemberModel.findOne({ organizationId, userId, status: 'ACTIVE' }, { role: 1 }).lean(),
    ]);
    if (!session || !user || !organization) return false;
    const permissions = resolvePermissions(membership?.role ?? null, user.platformRole);
    return hasPermission(permissions, PERMISSIONS.INTEGRATIONS_MANAGE);
  }
}
