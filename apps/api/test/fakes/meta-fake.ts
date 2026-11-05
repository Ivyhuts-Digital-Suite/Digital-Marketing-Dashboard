import { type FakeFetch, json, type RecordedRequest } from './fake-fetch';

/**
 * A simulated Meta Graph API: OAuth exchange (short → long-lived), debug_token, /me,
 * ad accounts with cursor paging, and campaigns / ad sets / ads per ad account.
 */
export interface MetaFakeState {
  longLivedToken: string;
  grantedScopes: string[];
  tokenValid: boolean;
  campaigns: Array<Record<string, unknown>>;
  adSets: Array<Record<string, unknown>>;
  ads: Array<Record<string, unknown>>;
  pageSize: number;
  usageHeader: string | null;
}

export const META_USER_ID = 'meta-user-777';

export function installMetaFake(fake: FakeFetch, overrides: Partial<MetaFakeState> = {}): MetaFakeState {
  const state: MetaFakeState = {
    longLivedToken: 'EAAG-long-lived-secret',
    grantedScopes: ['ads_read', 'business_management', 'public_profile'],
    tokenValid: true,
    campaigns: [
      { id: '120001', name: 'Prospecting', objective: 'OUTCOME_SALES', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '5000', buying_type: 'AUCTION', created_time: '2026-01-02T10:00:00+0000', updated_time: '2026-10-01T10:00:00+0000' },
      { id: '120002', name: 'Retargeting', objective: 'OUTCOME_TRAFFIC', status: 'PAUSED', effective_status: 'PAUSED', lifetime_budget: '150000', budget_remaining: '42000', updated_time: '2026-10-02T10:00:00+0000' },
      { id: '120003', name: 'Old Promo', objective: 'OUTCOME_AWARENESS', status: 'ARCHIVED', effective_status: 'ARCHIVED', updated_time: '2026-03-02T10:00:00+0000' },
    ],
    adSets: [
      { id: '230001', name: 'US 25-44', campaign_id: '120001', status: 'ACTIVE', effective_status: 'ACTIVE', optimization_goal: 'OFFSITE_CONVERSIONS', billing_event: 'IMPRESSIONS', daily_budget: '2500' },
      { id: '230002', name: 'Lookalike', campaign_id: '120002', status: 'PAUSED', effective_status: 'CAMPAIGN_PAUSED' },
    ],
    ads: [
      { id: '340001', name: 'Carousel A', campaign_id: '120001', adset_id: '230001', status: 'ACTIVE', effective_status: 'ACTIVE', creative: { id: '990001' } },
      { id: '340002', name: 'Video B', campaign_id: '120001', adset_id: '230001', status: 'PAUSED', effective_status: 'PAUSED', creative: { id: '990002' } },
    ],
    pageSize: 100,
    usageHeader: null,
    ...overrides,
  };

  const graph = (path: string) => (r: RecordedRequest) => r.url.hostname === 'graph.facebook.com' && r.url.pathname.endsWith(path);
  const page = (r: RecordedRequest, items: Array<Record<string, unknown>>) => {
    const after = Number(r.url.searchParams.get('after') ?? '0');
    const limit = state.pageSize;
    const slice = items.slice(after, after + limit);
    const nextUrl = after + limit < items.length ? new URL(r.url.href) : null;
    nextUrl?.searchParams.set('after', String(after + limit));
    return json(
      { data: slice, paging: { cursors: { after: String(after + limit) }, ...(nextUrl && { next: nextUrl.toString() }) } },
      200,
      state.usageHeader ? { 'x-business-use-case-usage': state.usageHeader } : {},
    );
  };

  fake.on(graph('/oauth/access_token'), (r) => {
    if (r.url.searchParams.get('grant_type') === 'fb_exchange_token') {
      return json({ access_token: state.longLivedToken, token_type: 'bearer', expires_in: 5_184_000 });
    }
    if (r.url.searchParams.get('code') !== 'valid-meta-code') {
      return json({ error: { message: 'Invalid verification code format.', type: 'OAuthException', code: 100 } }, 400);
    }
    return json({ access_token: 'EAAG-short-lived', token_type: 'bearer', expires_in: 5400 });
  });
  fake.on(graph('/debug_token'), () =>
    json({
      data: {
        is_valid: state.tokenValid,
        user_id: META_USER_ID,
        scopes: state.grantedScopes,
        expires_at: Math.floor(Date.now() / 1000) + 5_184_000,
        data_access_expires_at: Math.floor(Date.now() / 1000) + 7_776_000,
      },
    }),
  );
  fake.on(graph('/me'), () => json({ id: META_USER_ID, name: 'Meta Marketer' }));
  fake.on((r) => graph('/me/permissions')(r) && r.method === 'DELETE', () => json({ success: true }));
  fake.on(graph('/me/adaccounts'), (r) =>
    page(r, [
      { id: 'act_100200300', account_id: '100200300', name: 'Brand US', currency: 'USD', timezone_name: 'America/Los_Angeles', account_status: 1, business: { id: 'biz-1', name: 'Acme Holdings' } },
      { id: 'act_100200301', account_id: '100200301', name: 'Brand JP', currency: 'JPY', timezone_name: 'Asia/Tokyo', account_status: 2 },
      { id: 'act_100200302', account_id: '100200302', name: 'Legacy', currency: 'USD', timezone_name: 'UTC', account_status: 101 },
    ]),
  );
  fake.on(graph('/campaigns'), (r) => page(r, filterUpdated(r, state.campaigns)));
  fake.on(graph('/adsets'), (r) => page(r, filterUpdated(r, state.adSets)));
  fake.on(graph('/ads'), (r) => page(r, filterUpdated(r, state.ads)));
  return state;
}

/** Applies the `updated_time GREATER_THAN` filter the provider sends on incremental runs. */
function filterUpdated(r: RecordedRequest, items: Array<Record<string, unknown>>) {
  const filtering = JSON.parse(r.url.searchParams.get('filtering') ?? '[]') as Array<{ field: string; value: unknown }>;
  const since = filtering.find((f) => f.field === 'updated_time')?.value as number | undefined;
  if (!since) return items;
  return items.filter((item) => typeof item.updated_time === 'string' && Date.parse(item.updated_time as string) / 1000 > since);
}

export function graphError(code: number, status = 400, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Response {
  return json({ error: { message: 'Graph error', type: 'OAuthException', code, ...extra } }, status, headers);
}
