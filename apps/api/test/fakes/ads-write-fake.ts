import { json, type FakeFetch, type RecordedRequest } from './fake-fetch';

/**
 * Simulated Google Ads and Meta campaign-write backends (M7 tests). Holds the "live" campaign
 * state, applies mutations unless they are validate-only, and records every request.
 * Failure modes per provider:
 * - `reject`:  the real (non-validate) write returns HTTP 400 and changes nothing.
 * - `timeout`: the real write is applied but the response never arrives (network failure).
 * - `lost`:    the real write is NOT applied and the response never arrives.
 * - `rejectValidate`: the validate-only request returns HTTP 400.
 * - `tampered`: the write is not applied, someone else sets a third budget value, and no response arrives.
 */
export type WriteFailure = 'none' | 'reject' | 'timeout' | 'lost' | 'rejectValidate' | 'tampered';

export interface LiveCampaign {
  status: 'ENABLED' | 'PAUSED' | 'ACTIVE' | 'REMOVED';
  /** Google: micros string; Meta: minor units string. */
  budget: string | null;
  budgetId?: string;
  period?: 'DAILY' | 'CUSTOM_PERIOD';
  shared?: boolean;
}

export interface AdsWriteFake {
  google: Map<string, LiveCampaign>;
  meta: Map<string, LiveCampaign>;
  failure: { google: WriteFailure; meta: WriteFailure };
  writes: RecordedRequest[];
  validations: RecordedRequest[];
}

const resourceIsBudget = (op: { update: Record<string, string> }) => op.update.resourceName!.includes('/campaignBudgets/');
const networkError = () => Promise.reject(Object.assign(new Error('socket hang up'), { name: 'FetchError' }));

export function installAdsWriteFake(fake: FakeFetch): AdsWriteFake {
  const state: AdsWriteFake = { google: new Map(), meta: new Map(), failure: { google: 'none', meta: 'none' }, writes: [], validations: [] };

  // Google: live state query
  fake.on(
    (r) => r.url.hostname === 'googleads.googleapis.com' && r.url.pathname.endsWith('/googleAds:search') && (r.body ?? '').includes('FROM campaign WHERE campaign.id ='),
    (r) => {
      const id = /campaign\.id = (\d+)/.exec(JSON.parse(r.body!).query as string)![1]!;
      const c = state.google.get(id);
      if (!c) return json({ results: [] });
      return json({ results: [{ campaign: { status: c.status }, campaignBudget: c.budgetId ? { id: c.budgetId, amountMicros: c.budget, period: c.period ?? 'DAILY', explicitlyShared: Boolean(c.shared) } : undefined }] });
    },
  );
  // Google: mutations
  fake.on(
    (r) => r.url.hostname === 'googleads.googleapis.com' && /\/(campaigns|campaignBudgets):mutate$/.test(r.url.pathname),
    async (r) => {
      const body = JSON.parse(r.body!) as { validateOnly: boolean; operations: Array<{ update: Record<string, string>; updateMask: string }> };
      const op = body.operations[0]!;
      if (body.validateOnly) {
        state.validations.push(r);
        if (state.failure.google === 'rejectValidate') return json({ error: { code: 400, status: 'INVALID_ARGUMENT', details: [{ errors: [{ errorCode: { fieldError: 'INVALID_VALUE' }, message: 'Invalid value' }] }] } }, 400);
        return json({ results: [] });
      }
      state.writes.push(r);
      const apply = () => {
        const resource = op.update.resourceName!;
        if (resource.includes('/campaignBudgets/')) {
          const budgetId = resource.split('/').pop();
          for (const c of state.google.values()) if (c.budgetId === budgetId) c.budget = op.update.amountMicros!;
        } else {
          const c = state.google.get(resource.split('/').pop()!);
          if (c) c.status = op.update.status as LiveCampaign['status'];
        }
      };
      if (state.failure.google === 'reject') return json({ error: { code: 400, status: 'INVALID_ARGUMENT', details: [{ errors: [{ errorCode: { campaignBudgetError: 'INVALID_AMOUNT' }, message: 'Budget amount is invalid' }] }] } }, 400);
      if (state.failure.google === 'timeout') {
        apply();
        return networkError();
      }
      if (state.failure.google === 'lost') return networkError();
      if (state.failure.google === 'tampered') {
        for (const c of state.google.values()) if (c.budgetId && resourceIsBudget(op)) c.budget = '35000000';
        return networkError();
      }
      apply();
      return json({ results: [{ resourceName: op.update.resourceName }] }, 200, { 'request-id': 'google-req-123' });
    },
  );

  // Meta: live state
  fake.on(
    (r) => r.url.hostname === 'graph.facebook.com' && r.method === 'GET' && /^\/v[\d.]+\/\d+$/.test(r.url.pathname) && (r.url.searchParams.get('fields') ?? '').includes('daily_budget'),
    (r) => {
      const id = r.url.pathname.split('/').pop()!;
      const c = state.meta.get(id);
      if (!c) return json({ error: { message: 'Unsupported get request', code: 100 } }, 400);
      return json({ id, status: c.status, effective_status: c.status, ...(c.budget && { daily_budget: c.budget }) });
    },
  );
  // Meta: writes
  fake.on(
    (r) => r.url.hostname === 'graph.facebook.com' && r.method === 'POST' && /^\/v[\d.]+\/\d+$/.test(r.url.pathname),
    async (r) => {
      const id = r.url.pathname.split('/').pop()!;
      const params = new URLSearchParams(r.body ?? '');
      if (params.get('execution_options')?.includes('validate_only')) {
        state.validations.push(r);
        if (state.failure.meta === 'rejectValidate') return json({ error: { message: 'Invalid parameter', code: 100 } }, 400);
        return json({ success: true });
      }
      state.writes.push(r);
      const apply = () => {
        const c = state.meta.get(id)!;
        if (params.get('status')) c.status = params.get('status') as LiveCampaign['status'];
        if (params.get('daily_budget')) c.budget = params.get('daily_budget');
      };
      if (state.failure.meta === 'reject') return json({ error: { message: 'Invalid parameter', code: 100 } }, 400);
      if (state.failure.meta === 'timeout') {
        apply();
        return networkError();
      }
      if (state.failure.meta === 'lost') return networkError();
      apply();
      return json({ success: true });
    },
  );
  return state;
}
