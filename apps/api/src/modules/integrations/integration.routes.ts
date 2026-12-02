import { Router, type Request, type Response } from 'express';
import { API_PREFIX, PERMISSIONS, PROVIDER_SLUGS, type IntegrationProvider } from '@mp/shared';
import {
  integrationIdParamSchema,
  listProviderAccountsQuerySchema,
  oauthCallbackQuerySchema,
  requestSyncSchema,
  selectAccountsSchema,
} from '@mp/validators';
import { z } from 'zod';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { requirePermission } from '../../middleware/require-permission';
import { IntegrationService } from './integration.service';
import { OAuthService } from './oauth/oauth.service';

const connectBodySchema = z.object({ integrationId: z.string().regex(/^[a-f\d]{24}$/i).optional() }).strict();

const BINDING_COOKIE_TTL_MS = 10 * 60_000;

/**
 * Where a provider sends the browser back, relative to this router: the default `/<slug>/callback`, and also the path of the
 * configured redirect URI when it is another `/integrations/<name>/callback` (for example `google-ads`). The browser-binding
 * cookie is scoped to the configured one, because that is the URL the provider will call.
 */
function callbackRoute(slug: string, redirectUri: string) {
  const standard = `/${slug}/callback`;
  let configured = standard;
  try {
    const found = new RegExp(`^${API_PREFIX}/integrations(/[a-z0-9-]{1,40}/callback)$`).exec(new URL(redirectUri).pathname)?.[1];
    // Another provider's callback is never taken over.
    const taken = Object.values(PROVIDER_SLUGS).some((other) => other !== slug && found === `/${other}/callback`);
    if (found && !taken) configured = found;
  } catch {
    // An unreadable address keeps the default.
  }
  return { paths: [...new Set([standard, configured])], cookie: { name: `mp_oauth_${slug}`, path: `${API_PREFIX}/integrations${configured}` } };
}

/**
 * Mounted at /integrations WITHOUT global auth: the OAuth callbacks are unauthenticated
 * provider redirects. Every other route applies `authenticate` + `requireOrganization`
 * + a permission check explicitly.
 */
export function createIntegrationRouter(ctx: AppContext): Router {
  const router = Router();
  const integrations = new IntegrationService(ctx);
  const oauth = new OAuthService(ctx);
  const tenant = [authenticate(ctx), requireOrganization(ctx)];
  const canRead = requirePermission(PERMISSIONS.INTEGRATIONS_READ);
  const canManage = requirePermission(PERMISSIONS.INTEGRATIONS_MANAGE);

  for (const [provider, slug] of Object.entries(PROVIDER_SLUGS) as Array<[IntegrationProvider, string]>) {
    const { paths, cookie } = callbackRoute(slug, ctx.config.integrations.redirectUris[provider === 'GOOGLE_ADS' ? 'google' : 'meta']);

    /** Starts authorization. Returns the consent URL and sets the browser-binding cookie. */
    router.post(`/${slug}/connect`, ...tenant, canManage, async (req, res) => {
      const { integrationId } = input.body(req, connectBodySchema);
      const result = await oauth.start(req, requireTenant(req), requireAuth(req), provider, integrationId);
      res.cookie(cookie.name, result.bindingToken, {
        httpOnly: true,
        secure: ctx.config.auth.secureCookies,
        // Lax: the cookie must accompany the provider's top-level redirect back to us.
        sameSite: 'lax',
        path: cookie.path,
        maxAge: BINDING_COOKIE_TTL_MS,
        ...(ctx.config.auth.cookieDomain && { domain: ctx.config.auth.cookieDomain }),
      });
      sendSuccess(res, { authorizationUrl: result.authorizationUrl, expiresAt: result.expiresAt });
    });

    /** Provider redirect target. Always answers with a redirect to the web app. */
    router.get(paths, async (req: Request, res: Response) => {
      const parsed = oauthCallbackQuerySchema.safeParse(req.query);
      const bindingToken = typeof req.cookies?.[cookie.name] === 'string' ? (req.cookies[cookie.name] as string) : undefined;
      res.clearCookie(cookie.name, { path: cookie.path, httpOnly: true, secure: ctx.config.auth.secureCookies, sameSite: 'lax' });

      const outcome = parsed.success
        ? await oauth.complete(req, provider, parsed.data, bindingToken)
        : ({ ok: false, provider, reason: 'invalid_state' } as const);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.redirect(303, oauth.redirectUrl(outcome));
    });

    router.get(`/${slug}/accounts`, ...tenant, canRead, async (req, res) => {
      const { integrationId } = input.query(req, listProviderAccountsQuerySchema);
      sendSuccess(res, { accounts: await integrations.listAccounts(requireTenant(req), provider, integrationId) });
    });

    router.post(`/${slug}/accounts/select`, ...tenant, canManage, async (req, res) => {
      const body = input.body(req, selectAccountsSchema);
      sendSuccess(res, await integrations.selectAccounts(req, requireTenant(req), requireAuth(req), provider, body));
    });

    router.post(`/${slug}/sync`, ...tenant, canManage, async (req, res) => {
      const body = input.body(req, requestSyncSchema);
      sendSuccess(res, await integrations.requestSync(req, requireTenant(req), provider, body), { status: 202 });
    });
  }

  router.get(['/', '/status'], ...tenant, canRead, async (req, res) => {
    sendSuccess(res, { providers: await integrations.catalog(requireTenant(req)) });
  });

  router.get('/sync-jobs/failed', ...tenant, canRead, async (req, res) => {
    sendSuccess(res, { jobs: await integrations.failedJobs(requireTenant(req)) });
  });

  router.get('/:integrationId', ...tenant, canRead, async (req, res) => {
    const { integrationId } = input.params(req, integrationIdParamSchema);
    sendSuccess(res, { integration: await integrations.get(requireTenant(req), integrationId) });
  });

  router.get('/:integrationId/ad-accounts', ...tenant, canRead, async (req, res) => {
    const { integrationId } = input.params(req, integrationIdParamSchema);
    sendSuccess(res, { adAccounts: await integrations.listAdAccounts(requireTenant(req), integrationId) });
  });

  const disconnect = async (req: Request, res: Response) => {
    const { integrationId } = input.params(req, integrationIdParamSchema);
    const integration = await integrations.disconnect(req, requireTenant(req), requireAuth(req), integrationId);
    sendSuccess(res, { integration });
  };
  router.post('/:integrationId/disconnect', ...tenant, canManage, disconnect);
  router.delete('/:integrationId', ...tenant, canManage, disconnect);

  return router;
}
