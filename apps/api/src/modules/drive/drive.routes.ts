import { Router, type Request, type Response } from 'express';
import { API_PREFIX, PERMISSIONS } from '@mp/shared';
import { driveDeleteFileSchema, drivePreferencesSchema, driveRootSchema, driveSyncSchema, driveUploadListSchema, objectIdSchema, oauthCallbackQuerySchema } from '@mp/validators';
import { z } from 'zod';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { requirePermission } from '../../middleware/require-permission';
import { ContentStudioService } from '../content-studio/content.service';
import { ObjectiveService } from '../objectives/objective.service';
import { VideoService } from '../video/video.service';
import { DriveConnectionService } from './connection.service';
import { DriveUploadService } from './upload.service';

const idParam = z.object({ id: objectIdSchema }).strict();
const BINDING_COOKIE = 'mp_oauth_google_drive';
/** The other address the callback may be configured under, matching the advertising connections. */
const ALIAS = '/integrations/google-drive/callback';

/** Where Google is told to send the browser: the alias when the redirect URI names it, otherwise `/drive/callback`. */
function callbackPath(ctx: AppContext) {
  const drive = ctx.config.googleDrive;
  try {
    return drive.configured && new URL(drive.redirectUri).pathname === `${API_PREFIX}${ALIAS}` ? ALIAS : '/drive/callback';
  } catch {
    return '/drive/callback';
  }
}

export function createDriveServices(ctx: AppContext) {
  const connections = new DriveConnectionService(ctx);
  const uploads = new DriveUploadService(ctx, connections);
  connections.onReady = (org) => uploads.resume(org);
  return { connections, uploads };
}

let current: DriveUploadService | null = null;
let following = false;
/**
 * Hears that something was approved, to copy its finished files to Drive afterwards. These listeners only start
 * background planning: they cannot approve, refuse or fail anything. Registered once per process.
 */
function followApprovals(uploads: DriveUploadService) {
  current = uploads;
  if (following) return;
  following = true;
  // Registered after the objective modules' own listeners, so the artifact already carries the decision.
  ObjectiveService.reviewListeners.push(async (e) => {
    if (e.outcome === 'approved') current?.trigger(e.actor.tenant.organizationId, { objectiveId: e.objectiveId });
  });
  ContentStudioService.statusListeners.push(async (actor, item) => {
    if (item.status === 'APPROVED' && !item.objectiveLink) current?.trigger(actor.tenant.organizationId, { contentId: String(item._id) });
  });
  VideoService.statusListeners.push(async (actor, project) => {
    if (project.status === 'APPROVED' && !project.objectiveLink) current?.trigger(actor.tenant.organizationId, { videoProjectId: String(project._id) });
  });
}

/** Resolves when background planning started by approvals has finished (used by tests and shutdown). */
export const driveIdle = async () => current?.idle();

/**
 * /api/v1/drive: Google Drive file storage. Mounted WITHOUT global auth because Google's OAuth redirect is
 * unauthenticated; every other route applies authentication, organization and an integrations permission.
 * Nothing here approves, publishes or spends.
 */
export function createDriveModule(ctx: AppContext) {
  const { connections, uploads } = createDriveServices(ctx);
  followApprovals(uploads);
  const router = Router();
  const tenant = [authenticate(ctx), requireOrganization(ctx)];
  const read = [...tenant, requirePermission(PERMISSIONS.INTEGRATIONS_READ)];
  const manage = [...tenant, requirePermission(PERMISSIONS.INTEGRATIONS_MANAGE)];
  const cookie = { httpOnly: true, secure: ctx.config.auth.secureCookies, sameSite: 'lax' as const, path: `${API_PREFIX}${callbackPath(ctx)}`, ...(ctx.config.auth.cookieDomain && { domain: ctx.config.auth.cookieDomain }) };

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const status = async (req: Request) => {
    const t = requireTenant(req);
    const connection = await connections.find(t.organizationId);
    const reason = connections.unavailableReason();
    return {
      available: !reason,
      unavailableReason: reason,
      backgroundUploadsAvailable: Boolean(ctx.queues),
      connection: connection && connection.status !== 'DISCONNECTED' ? await connections.dto(connection) : null,
      counts: await uploads.counts(t),
    };
  };

  router.get('/status', ...read, async (req, res) => sendSuccess(res, await status(req)));

  router.post('/connect', ...manage, async (req, res) => {
    const { bindingToken, ...result } = await connections.start(req, requireTenant(req), requireAuth(req));
    res.cookie(BINDING_COOKIE, bindingToken, { ...cookie, maxAge: 10 * 60_000 });
    sendSuccess(res, result);
  });

  /** Google's redirect target. Always answers with a redirect to the web app. */
  const callback = async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const parsed = oauthCallbackQuerySchema.safeParse(req.query);
    const bindingToken = typeof req.cookies?.[BINDING_COOKIE] === 'string' ? (req.cookies[BINDING_COOKIE] as string) : undefined;
    res.clearCookie(BINDING_COOKIE, cookie);
    const outcome = parsed.success ? await connections.complete(req, parsed.data, bindingToken) : ({ ok: false, reason: 'invalid_state' } as const);
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.redirect(303, connections.redirectUrl(outcome));
  };
  router.get('/callback', callback);

  router.delete('/connection', ...manage, async (req, res) => {
    const result = await connections.disconnect(req, requireTenant(req));
    sendSuccess(res, { ...result, status: await status(req) });
  });

  router.get('/folders', ...manage, async (req, res) => sendSuccess(res, { folders: await connections.folders(requireTenant(req).organizationId) }));

  router.put('/root', ...manage, async (req, res) => {
    await connections.setRoot(req, requireTenant(req), input.body(req, driveRootSchema));
    sendSuccess(res, await status(req));
  });

  router.put('/preferences', ...manage, async (req, res) => {
    await connections.setPreferences(req, requireTenant(req), input.body(req, drivePreferencesSchema));
    sendSuccess(res, await status(req));
  });

  router.get('/uploads', ...read, async (req, res) => {
    const result = await uploads.list(requireTenant(req), input.query(req, driveUploadListSchema));
    sendSuccess(res, { items: result.items }, { meta: result.meta });
  });

  router.post('/uploads/:id/retry', ...manage, async (req, res) => {
    const { id } = input.params(req, idParam);
    sendSuccess(res, { upload: await uploads.retry(req, requireTenant(req), requireAuth(req).userId, id) }, { status: 202 });
  });

  router.post('/uploads/:id/cancel', ...manage, async (req, res) => {
    const { id } = input.params(req, idParam);
    sendSuccess(res, { upload: await uploads.cancel(req, requireTenant(req), id) });
  });

  router.post('/uploads/:id/check', ...manage, async (req, res) => {
    const { id } = input.params(req, idParam);
    sendSuccess(res, { upload: await uploads.check(requireTenant(req), id) });
  });

  /** Moves the Drive copy to the Drive trash. Needs an explicit confirmation. */
  router.delete('/uploads/:id/file', ...manage, async (req, res) => {
    const { id } = input.params(req, idParam);
    input.body(req, driveDeleteFileSchema);
    sendSuccess(res, { upload: await uploads.deleteFile(req, requireTenant(req), id) });
  });

  router.post('/sync', ...manage, async (req, res) => {
    const body = input.body(req, driveSyncSchema);
    sendSuccess(res, await uploads.sync(req, requireTenant(req), requireAuth(req).userId, body), { status: 202 });
  });

  /** The callback outside this router, when the configured redirect URI is there. */
  const alias = callbackPath(ctx) === ALIAS ? { path: ALIAS, handler: callback } : null;

  return { router, alias, connections, uploads };
}
