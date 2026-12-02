import { createHmac } from 'node:crypto';
import { SecretValue } from '../../../../lib/vault/secret';
import { providerFetch, ProviderError, readJson, type FetchLike, type ProviderErrorKind } from '../provider-error';

export interface MetaClientConfig {
  appId: string;
  appSecret: string;
  redirectUri: string;
  graphApiVersion: string;
  /** Additional OAuth scopes (Lead Ads permissions when META_LEAD_ADS_ENABLED=true). */
  extraScopes?: readonly string[];
}

/** Read-only scopes. Both require Meta App Review (Advanced Access) for users outside the app's roles. */
export const META_SCOPES = ['ads_read', 'business_management'] as const;
export const META_REQUIRED_SCOPES = ['ads_read'] as const;

interface GraphErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    is_transient?: boolean;
    error_user_msg?: string;
  };
}

export interface GraphPage<T> {
  data?: T[];
  paging?: { cursors?: { before?: string; after?: string }; next?: string };
}

/** Graph error codes documented as rate limiting (app, user, page, ad account, BUC). */
const RATE_LIMIT_CODES = new Set([4, 17, 32, 341, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008, 80009, 80014]);
/** Above this utilisation (%) we back off before Meta starts throttling. */
const USAGE_BACKOFF_THRESHOLD = 90;
const MAX_PAGES = 1_000;

interface UsageEntry {
  call_count?: number;
  total_cputime?: number;
  total_time?: number;
  estimated_time_to_regain_access?: number;
  acc_id_util_pct?: number;
  reset_time_duration?: number;
}

/**
 * Reads Meta's usage headers (X-Business-Use-Case-Usage, X-Ad-Account-Usage, X-App-Usage)
 * and returns how long to wait before the next call, if any.
 */
export function usageBackoffMs(headers: Headers): number | null {
  const entries: UsageEntry[] = [];
  for (const name of ['x-business-use-case-usage', 'x-ad-account-usage', 'x-app-usage']) {
    const raw = headers.get(name);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object') {
        // BUC usage is { "<business-id>": [entries] }; the others are a single entry.
        const values = Object.values(parsed as Record<string, unknown>);
        if (values.some(Array.isArray)) entries.push(...(values.flat() as UsageEntry[]));
        else entries.push(parsed as UsageEntry);
      }
    } catch {
      // Ignore malformed usage headers.
    }
  }

  let waitMs = 0;
  for (const entry of entries) {
    const regainMinutes = entry.estimated_time_to_regain_access ?? 0;
    if (regainMinutes > 0) waitMs = Math.max(waitMs, regainMinutes * 60_000);
    const peak = Math.max(entry.call_count ?? 0, entry.total_cputime ?? 0, entry.total_time ?? 0, entry.acc_id_util_pct ?? 0);
    if (peak >= USAGE_BACKOFF_THRESHOLD) waitMs = Math.max(waitMs, (entry.reset_time_duration ?? 300) * 1000);
  }
  return waitMs > 0 ? waitMs : null;
}

export function classifyGraphError(status: number, body: GraphErrorBody | null, headers: Headers): ProviderError {
  const error = body?.error ?? {};
  const code = error.code ?? 0;
  let kind: ProviderErrorKind;
  if (RATE_LIMIT_CODES.has(code) || status === 429) kind = 'RATE_LIMIT';
  else if (code === 190 || code === 102 || (error.type === 'OAuthException' && status === 401)) kind = 'AUTH';
  else if (code === 10 || (code >= 200 && code < 300) || code === 3) kind = 'PERMISSION';
  else if (error.is_transient || code === 1 || code === 2 || status >= 500) kind = 'TRANSIENT';
  else kind = 'INVALID';

  return new ProviderError({
    provider: 'META_ADS',
    kind,
    status,
    providerCode: code ? `${code}${error.error_subcode ? `.${error.error_subcode}` : ''}` : `http_${status}`,
    retryAfterMs: kind === 'RATE_LIMIT' ? (usageBackoffMs(headers) ?? 5 * 60_000) : null,
    message:
      kind === 'AUTH'
        ? 'Meta authorization has expired or was revoked. Reconnect the account.'
        : kind === 'PERMISSION'
          ? `Meta denied access: ${error.message ?? 'missing permission'}`.slice(0, 500)
          : `Meta API error: ${error.message ?? `HTTP ${status}`}`.slice(0, 500),
  });
}

/**
 * Minimal Graph API client. The access token travels in the Authorization header (never in
 * URLs that might be logged) and every call carries `appsecret_proof`, so a leaked token
 * alone cannot be used against the API by anyone without the app secret.
 */
export class MetaGraphClient {
  constructor(
    private readonly config: MetaClientConfig,
    private readonly fetchImpl: FetchLike,
  ) {}

  get graphUrl(): string {
    return `https://graph.facebook.com/${this.config.graphApiVersion}`;
  }

  buildAuthorizationUrl(state: string): string {
    const url = new URL(`https://www.facebook.com/${this.config.graphApiVersion}/dialog/oauth`);
    url.search = new URLSearchParams({
      client_id: this.config.appId,
      redirect_uri: this.config.redirectUri,
      state,
      response_type: 'code',
      scope: [...META_SCOPES, ...(this.config.extraScopes ?? [])].join(','),
      auth_type: 'rerequest',
    }).toString();
    return url.toString();
  }

  appSecretProof(accessToken: SecretValue): string {
    return createHmac('sha256', this.config.appSecret).update(accessToken.reveal()).digest('hex');
  }

  private async send<T>(url: string, init: RequestInit): Promise<{ body: T; headers: Headers }> {
    // Pagination follows addresses the provider returns: the token is only ever sent back to the Graph API itself.
    if (new URL(url).origin !== 'https://graph.facebook.com') throw new ProviderError({ provider: 'META_ADS', kind: 'INVALID', providerCode: 'unexpected_host', message: 'Meta returned an unexpected address' });
    const response = await providerFetch(this.fetchImpl, 'META_ADS', url, init);
    const body = await readJson(response);
    if (!response.ok || (body as GraphErrorBody | null)?.error) {
      throw classifyGraphError(response.status, body as GraphErrorBody, response.headers);
    }
    return { body: body as T, headers: response.headers };
  }

  /** OAuth endpoints authenticate with the app secret, not a user token. */
  private oauthGet<T>(path: string, params: Record<string, string>): Promise<{ body: T; headers: Headers }> {
    const url = new URL(`${this.graphUrl}${path}`);
    url.search = new URLSearchParams(params).toString();
    return this.send<T>(url.toString(), { method: 'GET', headers: { Accept: 'application/json' } });
  }

  async exchangeCode(code: string): Promise<{ accessToken: SecretValue; expiresIn: number | null }> {
    const { body } = await this.oauthGet<{ access_token: string; expires_in?: number }>('/oauth/access_token', {
      client_id: this.config.appId,
      client_secret: this.config.appSecret,
      redirect_uri: this.config.redirectUri,
      code,
    });
    return { accessToken: new SecretValue(body.access_token), expiresIn: body.expires_in ?? null };
  }

  /** Exchanges a short-lived user token for a long-lived one (~60 days). */
  async exchangeForLongLived(token: SecretValue): Promise<{ accessToken: SecretValue; expiresIn: number | null }> {
    const { body } = await this.oauthGet<{ access_token: string; expires_in?: number }>('/oauth/access_token', {
      grant_type: 'fb_exchange_token',
      client_id: this.config.appId,
      client_secret: this.config.appSecret,
      fb_exchange_token: token.reveal(),
    });
    return { accessToken: new SecretValue(body.access_token), expiresIn: body.expires_in ?? null };
  }

  /** Token introspection with the app access token: validity, expiry, granted scopes. */
  async debugToken(token: SecretValue): Promise<{
    isValid: boolean;
    userId: string | null;
    scopes: string[];
    expiresAt: Date | null;
    dataAccessExpiresAt: Date | null;
  }> {
    const { body } = await this.oauthGet<{
      data?: { is_valid?: boolean; user_id?: string; scopes?: string[]; expires_at?: number; data_access_expires_at?: number };
    }>('/debug_token', { input_token: token.reveal(), access_token: `${this.config.appId}|${this.config.appSecret}` });
    const data = body.data ?? {};
    const toDate = (seconds: number | undefined) => (seconds ? new Date(seconds * 1000) : null);
    return {
      isValid: Boolean(data.is_valid),
      userId: data.user_id ?? null,
      scopes: data.scopes ?? [],
      // expires_at = 0 means "never expires" (e.g. system user tokens).
      expiresAt: toDate(data.expires_at),
      dataAccessExpiresAt: toDate(data.data_access_expires_at),
    };
  }

  async get<T>(path: string, accessToken: SecretValue, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(path.startsWith('https://') ? path : `${this.graphUrl}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    url.searchParams.set('appsecret_proof', this.appSecretProof(accessToken));
    url.searchParams.delete('access_token');
    return (await this.send<T>(url.toString(), { method: 'GET', headers: { Authorization: `Bearer ${accessToken.reveal()}` } })).body;
  }

  /** Form-encoded POST (e.g. Page webhook subscription). The token stays in the header. */
  async post<T>(path: string, accessToken: SecretValue, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${this.graphUrl}${path}`);
    url.searchParams.set('appsecret_proof', this.appSecretProof(accessToken));
    return (
      await this.send<T>(url.toString(), {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken.reveal()}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params).toString(),
      })
    ).body;
  }

  /**
   * Follows cursor pagination (`paging.next`) until exhausted. `onPage` sees each page's
   * response headers so callers can respect usage-based backoff between pages.
   */
  async paginate<T>(
    path: string,
    accessToken: SecretValue,
    params: Record<string, string>,
    options: { sleep?: (ms: number) => Promise<void>; maxInlineWaitMs?: number } = {},
  ): Promise<T[]> {
    const items: T[] = [];
    let url: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const target: URL = new URL(url ?? `${this.graphUrl}${path}`);
      if (!url) for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
      target.searchParams.set('appsecret_proof', this.appSecretProof(accessToken));
      target.searchParams.delete('access_token');

      const { body, headers }: { body: GraphPage<T>; headers: Headers } = await this.send<GraphPage<T>>(target.toString(), {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken.reveal()}` },
      });
      items.push(...(body.data ?? []));
      url = body.paging?.next ?? null;
      if (!url) return items;

      // Approaching a limit: pause briefly, or hand the job back to the queue if the wait is long.
      const backoff = usageBackoffMs(headers);
      if (backoff) {
        if (backoff > (options.maxInlineWaitMs ?? 10_000)) {
          throw new ProviderError({
            provider: 'META_ADS',
            kind: 'RATE_LIMIT',
            providerCode: 'usage_threshold',
            retryAfterMs: backoff,
            message: 'Meta API usage is near its limit; synchronization will resume automatically.',
          });
        }
        await (options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(backoff);
      }
    }
    throw new ProviderError({ provider: 'META_ADS', kind: 'INVALID', providerCode: 'pagination_limit', message: 'Meta pagination exceeded the safety limit' });
  }

  /** Revokes every permission the user granted the app (logs the app out of the account). */
  async revokePermissions(accessToken: SecretValue): Promise<void> {
    const url = new URL(`${this.graphUrl}/me/permissions`);
    url.searchParams.set('appsecret_proof', this.appSecretProof(accessToken));
    try {
      await this.send(url.toString(), { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken.reveal()}` } });
    } catch (error) {
      // An already-invalid token means access is already gone.
      if (!(error instanceof ProviderError && error.kind === 'AUTH')) throw error;
    }
  }
}
