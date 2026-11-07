import type { SecretValue } from '../../../../lib/vault/secret';
import { providerFetch, ProviderError, readJson, retryAfterHeader, type FetchLike, type ProviderErrorKind } from '../provider-error';

export interface GoogleAdsClientConfig {
  developerToken: string;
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
  'DEVELOPER_TOKEN_NOT_APPROVED',
  'DEVELOPER_TOKEN_PROHIBITED',
  'DEVELOPER_TOKEN_NOT_ON_ALLOWLIST',
  'NOT_ADS_USER',
  'ACTION_NOT_PERMITTED',
  'CUSTOMER_NOT_FOUND',
  'MISSING_TOS',
  'TWO_STEP_VERIFICATION_NOT_ENROLLED',
  'ORGANIZATION_NOT_ASSOCIATED_WITH_DEVELOPER_TOKEN',
]);
const AUTH_CODES = new Set(['OAUTH_TOKEN_EXPIRED', 'OAUTH_TOKEN_INVALID', 'OAUTH_TOKEN_REVOKED', 'OAUTH_TOKEN_DISABLED']);
const RATE_CODES = new Set(['RESOURCE_EXHAUSTED', 'RESOURCE_TEMPORARILY_EXHAUSTED']);

const FRIENDLY: Record<string, string> = {
  DEVELOPER_TOKEN_NOT_APPROVED:
    'The Google Ads developer token is not approved for production use; it can only access test accounts.',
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
  const providerCode = failure?.errorCode ? Object.values(failure.errorCode)[0] ?? null : null;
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
 * page-token pagination; every request carries the developer token and, when going
 * through a manager account, the `login-customer-id` header.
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
      'developer-token': this.config.developerToken,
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
