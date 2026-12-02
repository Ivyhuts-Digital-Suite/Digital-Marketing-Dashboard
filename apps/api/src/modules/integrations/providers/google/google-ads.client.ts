import type { SecretValue } from '../../../../lib/vault/secret';
import { providerFetch, ProviderError, readJson, retryAfterHeader, type FetchLike, type ProviderErrorKind } from '../provider-error';

export interface GoogleAdsClientConfig {
  apiVersion: string;
}

export interface SearchOptions {
  accessToken: SecretValue;
  /** Manager customer ID used to reach `customerId` (sent as `login-customer-id`). */
  loginCustomerId?: string | null;
}

interface GoogleAdsErrorBody {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: Array<{
      '@type'?: string;
      errors?: Array<{ errorCode?: Record<string, string>; message?: string }>;
      /** google.rpc.ErrorInfo, sent by Google's API front end (for example when the API is not enabled). */
      reason?: string;
      retryDelay?: string;
    }>;
  };
}

/** Max pages per query — a guard against a runaway pagination loop (10,000 rows per page). */
const MAX_PAGES = 500;

/** Error codes (values of `errorCode.*`) that mean the caller lacks access rather than a bug. */
const PERMISSION_CODES = new Set([
  'USER_PERMISSION_DENIED',
  'CUSTOMER_NOT_ENABLED',
  // The access level of the Google Cloud project that owns the OAuth client.
  'CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION',
  'CLOUD_PROJECT_NOT_UNDER_ORGANIZATION',
  'PROJECT_DISABLED',
  'SERVICE_DISABLED',
  'ACCESS_TOKEN_SCOPE_INSUFFICIENT',
  'AUTHORIZATION_ERROR',
  'SERVICE_ACCESS_DENIED',
  'METRIC_ACCESS_DENIED',
  'NOT_ADS_USER',
  'ACTION_NOT_PERMITTED',
  'CUSTOMER_NOT_FOUND',
  'MISSING_TOS',
  'TWO_STEP_VERIFICATION_NOT_ENROLLED',
]);
const AUTH_CODES = new Set(['OAUTH_TOKEN_EXPIRED', 'OAUTH_TOKEN_INVALID', 'OAUTH_TOKEN_REVOKED', 'OAUTH_TOKEN_DISABLED']);
const RATE_CODES = new Set(['RESOURCE_EXHAUSTED', 'RESOURCE_TEMPORARILY_EXHAUSTED']);

const UPGRADE = 'in Google Cloud Console → Google Ads API → Overview (console.cloud.google.com/google/ads-apis/overview)';
const FRIENDLY: Record<string, string> = {
  CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION: `Your Google Cloud project has Test access only, so it cannot read live accounts. Apply for Explorer, Basic or Standard access ${UPGRADE}.`,
  ACTION_NOT_PERMITTED: `Google does not permit this request. For a live account, check that the Cloud project of your OAuth client has more than Test access ${UPGRADE}.`,
  AUTHORIZATION_ERROR: `Google could not authorize this request. Check the Cloud project’s Google Ads API access level ${UPGRADE}; Google has also reported this error shortly after an upgrade.`,
  CLOUD_PROJECT_NOT_UNDER_ORGANIZATION: 'Google requires the Cloud project of your OAuth client to belong to an organization for this request.',
  PROJECT_DISABLED: 'The Google Cloud project of your OAuth client is disabled.',
  SERVICE_DISABLED: 'The Google Ads API is not enabled in the Google Cloud project of your OAuth client. Enable it under APIs & Services → Library, wait a few minutes, then retry.',
  ACCESS_TOKEN_SCOPE_INSUFFICIENT: 'Google Ads permission was not granted. Reconnect and approve every permission.',
  SERVICE_ACCESS_DENIED: `This Google Ads service is not available at your Cloud project’s access level. Apply for a higher level ${UPGRADE}.`,
  MISSING_TOS: `The Google Ads API terms have not been accepted for your Cloud project. Accept them ${UPGRADE}.`,
  NOT_ADS_USER: 'The Google account that authorized the connection has no Google Ads access.',
  USER_PERMISSION_DENIED: 'The authorized Google user cannot access this account (check manager-account access).',
  CUSTOMER_NOT_ENABLED: 'This Google Ads account is not enabled (cancelled, suspended or not yet set up).',
};

function parseDelay(value: string | undefined): number | null {
  const match = value ? /^(\d+(?:\.\d+)?)s$/.exec(value) : null;
  return match ? Math.round(Number(match[1]) * 1000) : null;
}

export function classifyGoogleAdsError(status: number, body: GoogleAdsErrorBody | null, retryAfter: number | null): ProviderError {
  const details = body?.error?.details ?? [];
  const failure = details.flatMap((d) => d.errors ?? [])[0];
  const providerCode = (failure?.errorCode ? Object.values(failure.errorCode)[0] : details.find((d) => d.reason)?.reason) ?? null;
  const delay = retryAfter ?? details.map((d) => parseDelay(d.retryDelay)).find((d) => d !== null) ?? null;

  let kind: ProviderErrorKind;
  if (status === 429 || (providerCode && RATE_CODES.has(providerCode))) kind = 'RATE_LIMIT';
  else if (providerCode && AUTH_CODES.has(providerCode)) kind = 'AUTH';
  else if (providerCode && PERMISSION_CODES.has(providerCode)) kind = 'PERMISSION';
  else if (status === 401) kind = 'AUTH';
  else if (status === 403) kind = 'PERMISSION';
  else if (status >= 500) kind = 'TRANSIENT';
  else kind = 'INVALID';

  return new ProviderError({
    provider: 'GOOGLE_ADS',
    kind,
    status,
    providerCode: providerCode ?? body?.error?.status ?? `http_${status}`,
    retryAfterMs: kind === 'RATE_LIMIT' ? (delay ?? 60_000) : null,
    message:
      (providerCode && FRIENDLY[providerCode]) ??
      `Google Ads API error: ${failure?.message ?? body?.error?.message ?? `HTTP ${status}`}`.slice(0, 500),
  });
}

/**
 * Minimal Google Ads API REST client (read-only). Uses GoogleAdsService.Search with
 * page-token pagination. Requests are authorized by the OAuth access token alone: Google assigns API access to the Cloud
 * project that owns the OAuth client (developer tokens were sunset on 9 September 2026). A request going through a manager
 * account also carries `login-customer-id`.
 */
export class GoogleAdsClient {
  constructor(
    private readonly config: GoogleAdsClientConfig,
    private readonly fetchImpl: FetchLike,
  ) {}

  private get baseUrl(): string {
    return `https://googleads.googleapis.com/${this.config.apiVersion}`;
  }

  private headers(options: SearchOptions): Record<string, string> {
    return {
      Authorization: `Bearer ${options.accessToken.reveal()}`,
      'Content-Type': 'application/json',
      ...(options.loginCustomerId && { 'login-customer-id': options.loginCustomerId }),
    };
  }

  private async request<T>(url: string, init: RequestInit): Promise<T> {
    const response = await providerFetch(this.fetchImpl, 'GOOGLE_ADS', url, init);
    const body = await readJson(response);
    if (!response.ok) throw classifyGoogleAdsError(response.status, body as GoogleAdsErrorBody, retryAfterHeader(response));
    return body as T;
  }

  /** Customer IDs the authorized user can access directly (without a login-customer-id). */
  async listAccessibleCustomers(accessToken: SecretValue): Promise<string[]> {
    const body = await this.request<{ resourceNames?: string[] }>(`${this.baseUrl}/customers:listAccessibleCustomers`, {
      method: 'GET',
      headers: this.headers({ accessToken }),
    });
    return (body.resourceNames ?? []).map((name) => name.replace(/^customers\//, ''));
  }

  /**
   * Mutates one resource type (M7 approved execution only). Google applies the operations of a
   * request atomically; with `validateOnly` the request is checked without changing anything.
   * Returns the request ID Google reports (for support and the execution record).
   */
  async mutate(
    customerId: string,
    resource: 'campaigns' | 'campaignBudgets',
    operations: Array<Record<string, unknown>>,
    options: SearchOptions & { validateOnly: boolean },
  ): Promise<{ requestId: string | null; resourceNames: string[] }> {
    const response = await providerFetch(this.fetchImpl, 'GOOGLE_ADS', `${this.baseUrl}/customers/${customerId}/${resource}:mutate`, {
      method: 'POST',
      headers: this.headers(options),
      body: JSON.stringify({ operations, validateOnly: options.validateOnly }),
    });
    const body = (await readJson(response)) as { results?: Array<{ resourceName?: string }> } | null;
    if (!response.ok) throw classifyGoogleAdsError(response.status, body as GoogleAdsErrorBody, retryAfterHeader(response));
    return { requestId: response.headers.get('request-id'), resourceNames: (body?.results ?? []).map((r) => r.resourceName ?? '').filter(Boolean) };
  }

  /** Runs a GAQL query and follows `nextPageToken` until every row is read. */
  async search<Row = Record<string, unknown>>(customerId: string, query: string, options: SearchOptions): Promise<Row[]> {
    const rows: Row[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const body = await this.request<{ results?: Row[]; nextPageToken?: string }>(
        `${this.baseUrl}/customers/${customerId}/googleAds:search`,
        {
          method: 'POST',
          headers: this.headers(options),
          body: JSON.stringify({ query, ...(pageToken && { pageToken }) }),
        },
      );
      rows.push(...(body.results ?? []));
      pageToken = body.nextPageToken || undefined;
      if (!pageToken) return rows;
    }
    throw new ProviderError({
      provider: 'GOOGLE_ADS',
      kind: 'INVALID',
      message: 'Google Ads pagination exceeded the safety limit',
      providerCode: 'pagination_limit',
    });
  }
}
