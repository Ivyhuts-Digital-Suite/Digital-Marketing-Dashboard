import { createHash } from 'node:crypto';
import type { Request } from 'express';
import type { Types } from 'mongoose';
import {
  AUDIT_ACTIONS,
  DEFAULT_DRIVE_PREFERENCES,
  DRIVE_ERROR_MESSAGES,
  DRIVE_ROOT_FOLDER_NAME,
  GOOGLE_DRIVE_SCOPE,
  hasPermission,
  PERMISSIONS,
  resolvePermissions,
  type DriveErrorCode,
  type DrivePreferences,
} from '@mp/shared';
import type { ConnectStartDto, DriveConnectionDto, DriveFolderDto } from '@mp/types';
import type { DrivePreferencesInput, DriveRootInput, OAuthCallbackQuery } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { randomToken, safeEqual, sha256 } from '../../lib/crypto';
import { withTransaction } from '../../lib/database';
import { AppError, Errors } from '../../lib/errors';
import { clientIp } from '../../lib/http';
import type { AuthContext } from '../../middleware/authenticate';
import type { TenantContext } from '../../middleware/organization-context';
import { SessionModel } from '../auth/session.model';
import { IntegrationModel } from '../integrations/models/integration.model';
import { OAuthStateModel } from '../integrations/models/oauth-state.model';
import { GoogleOAuthClient } from '../integrations/providers/google/google-oauth.client';
import { ProviderError } from '../integrations/providers/provider-error';
import { OrganizationMemberModel } from '../members/member.model';
import { OrganizationModel } from '../organizations/organization.model';
import { UserModel } from '../users/user.model';
import { DriveError, type AssetDestination, type RemoteFile } from './destination';
import { GoogleDriveClient } from './google-drive.client';
import { DriveConnectionModel, DriveUploadModel, type DriveConnection } from './models';
import { safeName, shortHash } from './names';

type Org = Types.ObjectId;

const STATE_TTL_MS = 10 * 60_000;
/** Access tokens are renewed this long before they expire. */
const REFRESH_MARGIN_MS = 2 * 60_000;

export type DriveCallbackOutcome =
  | { ok: true; reauthorized: boolean }
  | { ok: false; reason: 'invalid_state' | 'browser_mismatch' | 'not_authorized' | 'access_denied' | 'missing_permissions' | 'exchange_failed' | 'provider_unavailable' };

/** Marks every folder this organization's connection creates, so organizations sharing a Google account never share folders. */
export const orgMark = (org: Org | string) => shortHash('pulse-grow-org', String(org));

/**
 * One organization's Google Drive connection: OAuth, tokens, destination folder and preferences. Authorization is
 * separate from Google Ads (its own OAuth client settings, consent, scope and tokens), and every lookup is by organization.
 */
export class DriveConnectionService {
  /** Called when uploads that were waiting for a destination can run. */
  onReady: ((org: Org) => Promise<void>) | null = null;

  constructor(private readonly ctx: AppContext) {}

  unavailableReason(): string | null {
    if (!this.ctx.config.googleDrive.configured) return 'Google Drive is not configured on this server (GOOGLE_DRIVE_ENABLED and its OAuth client).';
    if (!this.ctx.integrations.vault) return 'Credentials cannot be stored: TOKEN_ENCRYPTION_KEY is not configured.';
    return null;
  }

  private oauth(): GoogleOAuthClient {
    const reason = this.unavailableReason();
    const config = this.ctx.config.googleDrive;
    if (reason || !config.configured) throw Errors.serviceUnavailable(reason ?? 'Google Drive is not configured');
    return new GoogleOAuthClient(config, this.ctx.driveFetch);
  }

  find(org: Org): Promise<DriveConnection | null> {
    return DriveConnectionModel.findOne({ organizationId: org }).lean<DriveConnection>();
  }

  /** A connection that can be used right now. */
  async requireActive(org: Org): Promise<DriveConnection> {
    const c = await this.find(org);
    if (!c || c.status === 'DISCONNECTED') throw Errors.conflict('Google Drive is not connected.');
    if (c.status !== 'ACTIVE') throw Errors.conflict(DRIVE_ERROR_MESSAGES.AUTH);
    return c;
  }

  // ── OAuth ──────────────────────────────────────────────────────────────

  async start(req: Request, tenant: TenantContext, actor: AuthContext): Promise<ConnectStartDto & { bindingToken: string }> {
    const oauth = this.oauth();
    const state = randomToken(32);
    const bindingToken = randomToken(32);
    const verifier = randomToken(48);
    const expiresAt = new Date(Date.now() + STATE_TTL_MS);
    const record = new OAuthStateModel({ stateHash: sha256(state), bindingHash: sha256(bindingToken), provider: 'GOOGLE_DRIVE', organizationId: tenant.organizationId, userId: actor.userId, sessionId: actor.sessionId, integrationId: null, expiresAt });
    record.codeVerifier = this.ctx.integrations.vault!.encrypt(verifier, `mp-oauth:v1:${record._id}`);
    await record.save();
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.DRIVE_CONNECT_STARTED, resourceType: 'DriveConnection', resourceId: null, metadata: {} });
    return {
      authorizationUrl: oauth.buildAuthorizationUrl(state, createHash('sha256').update(verifier).digest('base64url'), { scopes: [GOOGLE_DRIVE_SCOPE], includeGrantedScopes: false }),
      expiresAt: expiresAt.toISOString(),
      bindingToken,
    };
  }

  /** Handles Google's redirect. Expected failures are returned, not thrown. */
  async complete(req: Request, query: OAuthCallbackQuery, bindingToken: string | undefined): Promise<DriveCallbackOutcome> {
    const fail = (reason: Extract<DriveCallbackOutcome, { ok: false }>['reason']): DriveCallbackOutcome => ({ ok: false, reason });
    if (!query.state) return fail('invalid_state');
    const state = await OAuthStateModel.findOneAndUpdate(
      { stateHash: sha256(query.state), provider: 'GOOGLE_DRIVE', consumedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { consumedAt: new Date() } },
      { returnDocument: 'after' },
    )
      .select('+codeVerifier')
      .lean();
    if (!state) return fail('invalid_state');
    if (!bindingToken || !safeEqual(sha256(bindingToken), state.bindingHash)) return fail('browser_mismatch');

    const org = state.organizationId;
    const auditBase = { organizationId: org, actorUserId: state.userId, ipAddress: clientIp(req), userAgent: req.get('user-agent') ?? null, requestId: String(req.id), resourceType: 'DriveConnection' as const };
    const refused = async (reason: Extract<DriveCallbackOutcome, { ok: false }>['reason']) => {
      await this.ctx.audit.record({ ...auditBase, action: AUDIT_ACTIONS.DRIVE_CONNECT_FAILED, metadata: { reason } });
      return fail(reason);
    };
    if (!(await this.stillAuthorized(state.userId, state.sessionId, org))) return refused('not_authorized');
    if (query.error || !query.code) return refused('access_denied');
    if (this.unavailableReason()) return fail('provider_unavailable');

    const oauth = this.oauth();
    let grant;
    let account;
    try {
      grant = await oauth.exchangeCode(query.code, this.ctx.integrations.vault!.decrypt(state.codeVerifier!, `mp-oauth:v1:${state._id}`));
      if (!grant.scopes.includes(GOOGLE_DRIVE_SCOPE) || !grant.refreshToken) {
        await oauth.revoke(grant.refreshToken ?? grant.accessToken).catch(() => undefined);
        return refused('missing_permissions');
      }
      const token = grant.accessToken.reveal();
      account = await new GoogleDriveClient(this.ctx.driveFetch, async () => token).account();
    } catch (error) {
      this.ctx.logger.warn({ err: error instanceof ProviderError ? { kind: error.kind, code: error.providerCode } : error instanceof DriveError ? { code: error.code } : { message: 'unexpected' } }, 'Google Drive authorization failed');
      return refused('exchange_failed');
    }

    const now = new Date();
    const previous = await this.find(org);
    const sameAccount = previous?.account.id === account.id;
    const saved = await withTransaction(async (session) => {
      const doc = await DriveConnectionModel.findOneAndUpdate(
        { organizationId: org },
        {
          $set: {
            status: 'ACTIVE', account, scopes: grant.scopes, connectedBy: state.userId, connectedAt: now, disconnectedAt: null, lastError: null,
            // A different Google account cannot see the old folder, and gets its own upload history.
            ...(!sameAccount && { rootFolder: null, lastUploadAt: null }),
          },
          $setOnInsert: { organizationId: org, preferences: { ...DEFAULT_DRIVE_PREFERENCES } },
        },
        { upsert: true, returnDocument: 'after', session },
      ).lean<DriveConnection>();
      await this.ctx.integrations.credentials.save(
        { organizationId: org },
        doc!._id,
        'GOOGLE_DRIVE',
        { accessToken: grant.accessToken, refreshToken: grant.refreshToken, accessTokenExpiresAt: grant.accessTokenExpiresAt, refreshTokenExpiresAt: grant.refreshTokenExpiresAt, scopes: grant.scopes },
        session,
      );
      return doc!;
    });
    if (previous && !sameAccount) {
      await DriveUploadModel.updateMany(
        { organizationId: org, accountId: { $ne: account.id }, status: { $in: ['PENDING', 'UPLOADING', 'FAILED', 'ACTION_REQUIRED'] } },
        { $set: { status: 'CANCELLED', error: { code: 'DISCONNECTED', at: now }, session: null } },
      );
    }
    await this.ctx.audit.record({ ...auditBase, resourceId: saved._id, action: AUDIT_ACTIONS.DRIVE_CONNECTED, metadata: { reauthorized: Boolean(previous), accountChanged: Boolean(previous && !sameAccount), scopes: grant.scopes } });
    await this.onReady?.(org);
    return { ok: true, reauthorized: Boolean(previous && sameAccount) };
  }

  redirectUrl(outcome: DriveCallbackOutcome): string {
    const url = new URL('/workspace/integrations/google-drive', this.ctx.config.web.url);
    if (outcome.ok) url.searchParams.set('connected', outcome.reauthorized ? 'reauthorized' : 'new');
    else url.searchParams.set('error', outcome.reason);
    return url.toString();
  }

  /** The initiating session must still be live and the person still allowed to manage integrations. */
  private async stillAuthorized(userId: Org, sessionId: Org, organizationId: Org): Promise<boolean> {
    const [session, user, organization, membership] = await Promise.all([
      SessionModel.findOne({ _id: sessionId, userId, revokedAt: null, expiresAt: { $gt: new Date() } }, { _id: 1 }).lean(),
      UserModel.findOne({ _id: userId, status: 'ACTIVE' }, { platformRole: 1 }).lean(),
      OrganizationModel.findOne({ _id: organizationId, status: 'ACTIVE' }, { _id: 1 }).lean(),
      OrganizationMemberModel.findOne({ organizationId, userId, status: 'ACTIVE' }, { role: 1 }).lean(),
    ]);
    if (!session || !user || !organization) return false;
    return hasPermission(resolvePermissions(membership?.role ?? null, user.platformRole), PERMISSIONS.INTEGRATIONS_MANAGE);
  }

  // ── Tokens ─────────────────────────────────────────────────────────────

  /** The destination for an organization's own connection. Tokens are read and refreshed only inside that organization. */
  destination(connection: DriveConnection): AssetDestination {
    return new GoogleDriveClient(this.ctx.driveFetch, (refresh) => this.accessToken(connection, refresh));
  }

  private async accessToken(connection: DriveConnection, force: boolean): Promise<string> {
    const scope = { organizationId: connection.organizationId };
    // Re-read: a disconnect between two requests of one upload must stop it.
    const live = await DriveConnectionModel.findOne({ _id: connection._id, organizationId: connection.organizationId }, { status: 1 }).lean();
    if (!live || live.status === 'DISCONNECTED') throw new DriveError('DISCONNECTED', 'Google Drive is disconnected');
    if (live.status !== 'ACTIVE') throw new DriveError('AUTH', 'Google Drive needs to be reconnected');
    const tokens = await this.ctx.integrations.credentials.read(scope, connection._id);
    if (!tokens) throw new DriveError('DISCONNECTED', 'No Google Drive credentials');
    const fresh = tokens.accessTokenExpiresAt && tokens.accessTokenExpiresAt.getTime() - Date.now() > REFRESH_MARGIN_MS;
    if (fresh && !force) return tokens.accessToken.reveal();
    if (!tokens.refreshToken) return this.requireReauthorization(connection);
    try {
      const next = await this.oauth().refresh(tokens.refreshToken);
      await this.ctx.integrations.credentials.updateAfterRefresh(scope, connection._id, next);
      return next.accessToken.reveal();
    } catch (error) {
      if (error instanceof ProviderError && error.kind === 'AUTH') return this.requireReauthorization(connection);
      if (error instanceof ProviderError && error.kind === 'TRANSIENT') throw new DriveError('TRANSIENT', 'Google could not renew the access token');
      if (error instanceof ProviderError) throw new DriveError('PERMISSION', 'Google rejected the Drive OAuth client. Check the server configuration.');
      throw error;
    }
  }

  async requireReauthorization(connection: DriveConnection): Promise<never> {
    await this.markReauthorization(connection);
    throw new DriveError('AUTH', 'Google Drive authorization has expired or was revoked');
  }

  async markReauthorization(connection: Pick<DriveConnection, '_id' | 'organizationId'>): Promise<void> {
    const r = await DriveConnectionModel.updateOne(
      { _id: connection._id, organizationId: connection.organizationId, status: 'ACTIVE' },
      { $set: { status: 'REAUTH_REQUIRED', lastError: { code: 'AUTH' satisfies DriveErrorCode, at: new Date() } } },
    );
    if (r.modifiedCount) await this.ctx.audit.record({ organizationId: connection.organizationId, actorUserId: null, actorType: 'system', action: AUDIT_ACTIONS.DRIVE_CONNECT_FAILED, resourceType: 'DriveConnection', resourceId: connection._id, metadata: { reason: 'reauthorization_required' } });
  }

  // ── Disconnect ─────────────────────────────────────────────────────────

  /**
   * Deletes the stored tokens and asks Google to revoke them. Revoking ends every grant of that Google account to the
   * OAuth client, so it is skipped when something else may depend on the same grant.
   */
  async disconnect(req: Request, tenant: TenantContext): Promise<{ revoked: boolean }> {
    const connection = await this.find(tenant.organizationId);
    if (!connection || connection.status === 'DISCONNECTED') throw Errors.conflict('Google Drive is not connected.');
    const scope = { organizationId: tenant.organizationId };
    let revoked = false;
    if (!this.unavailableReason() && !(await this.grantIsShared(connection))) {
      try {
        const tokens = await this.ctx.integrations.credentials.read(scope, connection._id);
        if (tokens) {
          await this.oauth().revoke(tokens.refreshToken ?? tokens.accessToken);
          revoked = true;
        }
      } catch (error) {
        this.ctx.logger.warn({ organizationId: String(tenant.organizationId), err: { message: error instanceof ProviderError ? error.kind : 'unexpected' } }, 'Google Drive token revocation failed');
      }
    }
    const now = new Date();
    await DriveConnectionModel.updateOne({ _id: connection._id, organizationId: tenant.organizationId }, { $set: { status: 'DISCONNECTED', disconnectedAt: now, lastError: null } });
    await this.ctx.integrations.credentials.destroy(scope, connection._id);
    await DriveUploadModel.updateMany(
      { organizationId: tenant.organizationId, status: { $in: ['PENDING', 'UPLOADING'] } },
      { $set: { status: 'CANCELLED', error: { code: 'DISCONNECTED', at: now }, session: null, leaseUntil: null } },
    );
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.DRIVE_DISCONNECT, resourceType: 'DriveConnection', resourceId: connection._id, metadata: { revoked } });
    return { revoked };
  }

  private async grantIsShared(connection: DriveConnection): Promise<boolean> {
    const otherDrive = await DriveConnectionModel.exists({ _id: { $ne: connection._id }, status: { $ne: 'DISCONNECTED' }, 'account.id': connection.account.id }).setOptions({ skipTenantGuard: true });
    if (otherDrive) return true;
    const drive = this.ctx.config.googleDrive;
    const ads = this.ctx.config.integrations.googleAds;
    if (!drive.configured || !ads.configured || ads.clientId !== drive.clientId) return false;
    // Drive and Google Ads accounts cannot be matched to each other, so any Ads connection on the same client counts.
    return Boolean(await IntegrationModel.exists({ provider: 'GOOGLE_ADS', status: { $ne: 'DISCONNECTED' } }).setOptions({ skipTenantGuard: true }));
  }

  // ── Destination folder and preferences ─────────────────────────────────

  private ownFolder(org: Org, f: RemoteFile) {
    return !f.properties.pgOrg || f.properties.pgOrg === orgMark(org);
  }

  /** Folders Drive lets this app see (with the drive.file permission: the ones it created or was given). */
  async folders(org: Org): Promise<DriveFolderDto[]> {
    const connection = await this.requireActive(org);
    return this.guard(connection, async (destination) => {
      const found = await destination.listFiles({ foldersOnly: true, limit: 100 });
      return found.filter((f) => this.ownFolder(org, f) && !f.properties.pgFolder && f.canAddChildren).map((f) => ({ id: f.id, name: f.name, openUrl: f.openUrl }));
    });
  }

  async setRoot(req: Request, tenant: TenantContext, input: DriveRootInput): Promise<void> {
    const org = tenant.organizationId;
    const connection = await this.requireActive(org);
    const root = await this.guard(connection, async (destination) => {
      if (input.action === 'select') {
        const folder = await destination.getFileMetadata(input.folderId);
        if (!folder || folder.trashed || !folder.isFolder || !this.ownFolder(org, folder)) throw Errors.badRequest('That folder is not available to Pulse Grow. Choose one from the list, or create a folder.');
        if (!folder.canAddChildren) throw Errors.badRequest('The connected account cannot add files to that folder.');
        return folder;
      }
      const name = safeName(input.name ?? DRIVE_ROOT_FOLDER_NAME, DRIVE_ROOT_FOLDER_NAME);
      const existing = (await destination.listFiles({ foldersOnly: true, property: ['pgRoot', orgMark(org)] })).find((f) => f.name === name && f.canAddChildren);
      return existing ?? destination.createFolder({ name, parentId: null, properties: { pgRoot: orgMark(org), pgOrg: orgMark(org) } });
    });
    await DriveConnectionModel.updateOne({ _id: connection._id, organizationId: org }, { $set: { rootFolder: { id: root.id, name: root.name }, lastError: null } });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.DRIVE_SETTINGS, resourceType: 'DriveConnection', resourceId: connection._id, metadata: { destination: input.action } });
    await this.onReady?.(org);
  }

  async setPreferences(req: Request, tenant: TenantContext, input: DrivePreferencesInput): Promise<void> {
    const connection = await this.find(tenant.organizationId);
    if (!connection || connection.status === 'DISCONNECTED') throw Errors.conflict('Connect Google Drive first.');
    const set = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined).map(([k, v]) => [`preferences.${k}`, v as DrivePreferences[keyof DrivePreferences]]));
    await DriveConnectionModel.updateOne({ _id: connection._id, organizationId: tenant.organizationId }, { $set: set });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.DRIVE_SETTINGS, resourceType: 'DriveConnection', resourceId: connection._id, metadata: { preferences: input } });
  }

  /** Runs a Drive request made by a person, turning destination failures into messages they can act on. */
  async guard<T>(connection: DriveConnection, run: (destination: AssetDestination) => Promise<T>): Promise<T> {
    try {
      return await run(this.destination(connection));
    } catch (error) {
      if (!(error instanceof DriveError)) throw error;
      if (error.code === 'AUTH') await this.markReauthorization(connection);
      throw new AppError(error.code === 'RATE_LIMIT' || error.code === 'TRANSIENT' ? 503 : 409, error.code === 'RATE_LIMIT' || error.code === 'TRANSIENT' ? 'SERVICE_UNAVAILABLE' : 'CONFLICT', DRIVE_ERROR_MESSAGES[error.code]);
    }
  }

  async dto(c: DriveConnection): Promise<DriveConnectionDto> {
    const who = await UserModel.findById(c.connectedBy, { name: 1 }).lean<{ name: string }>();
    return {
      status: c.status,
      account: { email: c.account.email, name: c.account.name },
      scopes: c.scopes,
      rootFolder: c.rootFolder ? { id: c.rootFolder.id, name: c.rootFolder.name, openUrl: this.destination(c).getOpenUrl(c.rootFolder.id, true) } : null,
      preferences: { ...DEFAULT_DRIVE_PREFERENCES, ...c.preferences },
      connectedAt: c.connectedAt.toISOString(),
      connectedBy: who?.name ?? null,
      lastUploadAt: c.lastUploadAt?.toISOString() ?? null,
      lastError: c.lastError ? { code: c.lastError.code, message: DRIVE_ERROR_MESSAGES[c.lastError.code], at: c.lastError.at.toISOString() } : null,
    };
  }
}
