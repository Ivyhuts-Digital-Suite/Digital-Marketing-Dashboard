import { type FakeFetch, form, json, type RecordedRequest } from './fake-fetch';

/**
 * A simulated Google OAuth + Google Ads API backend.
 *
 * Accounts: manager 1111111111 → client 3333333333 (enabled) and sub-manager 4444444444 →
 * client 5555555555. 2222222222 is directly accessible. Campaign data is configurable.
 */
export interface GoogleFakeState {
  /** Access token the token endpoint hands out next. */
  nextAccessToken: string;
  refreshToken: string;
  grantedScope: string;
  refreshFails: boolean;
  campaigns: Record<string, Array<Record<string, unknown>>>;
  adGroups: Record<string, Array<Record<string, unknown>>>;
  changes: Record<string, Array<Record<string, unknown>>>;
  /** Split campaign results into pages of this size (exercises nextPageToken). */
  pageSize: number;
}

export const GOOGLE_SUB = 'google-user-123';

function idToken(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'RS256' })}.${encode(claims)}.signature`;
}

const customers: Record<string, Record<string, unknown>> = {
  '1111111111': { id: '1111111111', descriptiveName: 'Agency MCC', currencyCode: 'USD', timeZone: 'America/New_York', manager: true, testAccount: false, status: 'ENABLED' },
  '2222222222': { id: '2222222222', descriptiveName: 'Direct Store', currencyCode: 'EUR', timeZone: 'Europe/Berlin', manager: false, testAccount: false, status: 'ENABLED' },
};
const clientsOf: Record<string, Array<Record<string, unknown>>> = {
  '1111111111': [
    { id: '3333333333', descriptiveName: 'Client Shoes', currencyCode: 'USD', timeZone: 'America/New_York', manager: false, status: 'ENABLED', level: '1' },
    { id: '4444444444', descriptiveName: 'Regional MCC', currencyCode: 'USD', timeZone: 'America/Chicago', manager: true, status: 'ENABLED', level: '1' },
  ],
  '4444444444': [
    { id: '5555555555', descriptiveName: 'Client Hats', currencyCode: 'USD', timeZone: 'America/Chicago', manager: false, status: 'ENABLED', level: '1' },
    { id: '6666666666', descriptiveName: 'Closed Client', currencyCode: 'USD', timeZone: 'America/Chicago', manager: false, status: 'CANCELED', level: '1' },
  ],
};

export function defaultCampaigns(): Array<Record<string, unknown>> {
  return [
    {
      campaign: { id: '901', name: 'Brand Search', status: 'ENABLED', advertisingChannelType: 'SEARCH', biddingStrategyType: 'TARGET_CPA', servingStatus: 'SERVING' },
      campaignBudget: { id: '71', amountMicros: '25000000', deliveryMethod: 'STANDARD', period: 'DAILY', explicitlyShared: false },
    },
    {
      campaign: { id: '902', name: 'PMax Spring', status: 'PAUSED', advertisingChannelType: 'PERFORMANCE_MAX' },
      campaignBudget: { id: '72', totalAmountMicros: '900000000', period: 'CUSTOM_PERIOD', explicitlyShared: true },
    },
  ];
}

export function installGoogleFake(fake: FakeFetch, overrides: Partial<GoogleFakeState> = {}): GoogleFakeState {
  const state: GoogleFakeState = {
    nextAccessToken: 'ya29.google-access-1',
    refreshToken: '1//google-refresh-secret',
    grantedScope: 'https://www.googleapis.com/auth/adwords openid https://www.googleapis.com/auth/userinfo.email',
    refreshFails: false,
    campaigns: { '3333333333': defaultCampaigns() },
    adGroups: {
      '3333333333': [
        { adGroup: { id: '5001', name: 'Exact match', status: 'ENABLED', type: 'SEARCH_STANDARD' }, campaign: { id: '901' } },
        { adGroup: { id: '5002', name: 'Broad', status: 'PAUSED', type: 'SEARCH_STANDARD' }, campaign: { id: '901' } },
      ],
    },
    changes: {},
    pageSize: 10_000,
    ...overrides,
  };

  fake.on(
    (r) => r.url.href === 'https://oauth2.googleapis.com/token',
    (r) => {
      const params = form(r);
      if (params.get('grant_type') === 'authorization_code') {
        if (params.get('code') !== 'valid-google-code' || !params.get('code_verifier')) return json({ error: 'invalid_grant' }, 400);
        return json({
          access_token: state.nextAccessToken,
          expires_in: 3599,
          refresh_token: state.refreshToken,
          scope: state.grantedScope,
          token_type: 'Bearer',
          id_token: idToken({ sub: GOOGLE_SUB, email: 'ads.owner@example.test', name: 'Ads Owner' }),
        });
      }
      if (params.get('grant_type') === 'refresh_token') {
        if (state.refreshFails || params.get('refresh_token') !== state.refreshToken) {
          return json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400);
        }
        return json({ access_token: state.nextAccessToken, expires_in: 3599, token_type: 'Bearer' });
      }
      return json({ error: 'unsupported_grant_type' }, 400);
    },
  );
  fake.on((r) => r.url.href.startsWith('https://oauth2.googleapis.com/revoke'), () => new Response('', { status: 200 }));

  fake.on(
    (r) => r.url.pathname.endsWith('/customers:listAccessibleCustomers'),
    () => json({ resourceNames: ['customers/1111111111', 'customers/2222222222'] }),
  );

  fake.on(
    (r) => r.method === 'POST' && r.url.pathname.endsWith('/googleAds:search'),
    (r: RecordedRequest) => {
      const customerId = /customers\/(\d+)\//.exec(r.url.pathname)?.[1] ?? '';
      const { query, pageToken } = JSON.parse(r.body ?? '{}') as { query: string; pageToken?: string };
      const from = /FROM\s+(\w+)/i.exec(query)?.[1];
      let rows: Array<Record<string, unknown>> = [];
      if (from === 'customer') rows = customers[customerId] ? [{ customer: customers[customerId] }] : [];
      else if (from === 'customer_client') rows = (clientsOf[customerId] ?? []).map((c) => ({ customerClient: c }));
      else if (from === 'campaign') {
        rows = state.campaigns[customerId] ?? [];
        const ids = /campaign\.id IN \(([^)]*)\)/.exec(query)?.[1];
        if (ids) rows = rows.filter((row) => ids.split(',').includes(String((row.campaign as { id: string }).id)));
      } else if (from === 'ad_group') {
        rows = state.adGroups[customerId] ?? [];
        const ids = /ad_group\.id IN \(([^)]*)\)/.exec(query)?.[1];
        if (ids) rows = rows.filter((row) => ids.split(',').includes(String((row.adGroup as { id: string }).id)));
      } else if (from === 'change_status') rows = state.changes[customerId] ?? [];

      const offset = pageToken ? Number(pageToken) : 0;
      const page = rows.slice(offset, offset + state.pageSize);
      const next = offset + state.pageSize < rows.length ? String(offset + state.pageSize) : undefined;
      return json({ results: page, ...(next && { nextPageToken: next }) });
    },
  );

  return state;
}

export function googleAdsError(status: number, errorCode: Record<string, string>, extra: Record<string, unknown> = {}): Response {
  return json(
    {
      error: {
        code: status,
        message: 'Request failed',
        status: status === 429 ? 'RESOURCE_EXHAUSTED' : 'PERMISSION_DENIED',
        details: [
          { '@type': 'type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure', errors: [{ errorCode, message: 'detail' }], ...extra },
        ],
      },
    },
    status,
  );
}
