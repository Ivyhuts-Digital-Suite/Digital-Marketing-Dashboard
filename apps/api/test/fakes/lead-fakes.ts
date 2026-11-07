import { type FakeFetch, json, type RecordedRequest } from './fake-fetch';

/**
 * Simulated provider lead endpoints, shaped like the documented APIs:
 * - Meta: Page token lookup, lead retrieval by leadgen ID, Page list, webhook subscription,
 *   lead forms and form leads (polling).
 * - Google Ads: GAQL search on `lead_form_submission_data`.
 * Fixtures only — passing tests here is not live provider verification.
 */
export interface MetaLeadsFakeState {
  pages: Array<{ id: string; name: string; tasks: string[] }>;
  pageTokens: Record<string, string>;
  leads: Record<string, Record<string, unknown>>;
  forms: Record<string, string[]>;
  /** When set, lead retrieval fails with this Graph error code (only for retrievalErrorLeadId when that is set). */
  retrievalErrorCode: number | null;
  retrievalErrorLeadId: string | null;
  subscribed: string[];
}

const graphPath = (request: RecordedRequest) => request.url.pathname.replace(/^\/v\d+\.\d+/, '');

export function installMetaLeadsFake(fake: FakeFetch, init: Partial<MetaLeadsFakeState> = {}): MetaLeadsFakeState {
  const state: MetaLeadsFakeState = {
    pages: [{ id: '5550001', name: 'Fixture Page', tasks: ['ADVERTISE', 'ANALYZE'] }],
    pageTokens: { '5550001': 'EAAG-page-token-secret' },
    leads: {},
    forms: { '5550001': ['7770001'] },
    retrievalErrorCode: null,
    retrievalErrorLeadId: null,
    subscribed: [],
    ...init,
  };
  const isGraph = (r: RecordedRequest) => r.url.hostname === 'graph.facebook.com';

  fake.on(
    (r) => isGraph(r) && r.method === 'GET' && graphPath(r) === '/me/accounts',
    () => json({ data: state.pages }),
  );
  fake.on(
    (r) => isGraph(r) && r.method === 'GET' && /^\/\d+$/.test(graphPath(r)) && r.url.searchParams.get('fields') === 'access_token',
    (r) => {
      const id = graphPath(r).slice(1);
      return state.pageTokens[id] ? json({ id, access_token: state.pageTokens[id] }) : json({ id });
    },
  );
  fake.on(
    (r) => isGraph(r) && r.method === 'GET' && /^\/\d+$/.test(graphPath(r)) && (r.url.searchParams.get('fields') ?? '').includes('field_data'),
    (r) => {
      if (state.retrievalErrorCode && (!state.retrievalErrorLeadId || state.retrievalErrorLeadId === graphPath(r).slice(1))) return json({ error: { message: 'Requires leads_retrieval permission', code: state.retrievalErrorCode, type: 'OAuthException' } }, 403);
      const lead = state.leads[graphPath(r).slice(1)];
      return lead ? json(lead) : json({ error: { message: 'Unsupported get request', code: 100 } }, 400);
    },
  );
  fake.on(
    (r) => isGraph(r) && r.method === 'POST' && /^\/\d+\/subscribed_apps$/.test(graphPath(r)),
    (r) => {
      state.subscribed.push(graphPath(r).split('/')[1]!);
      return json({ success: true });
    },
  );
  fake.on(
    (r) => isGraph(r) && r.method === 'GET' && /^\/\d+\/leadgen_forms$/.test(graphPath(r)),
    (r) => json({ data: (state.forms[graphPath(r).split('/')[1]!] ?? []).map((id) => ({ id, status: 'ACTIVE' })) }),
  );
  fake.on(
    (r) => isGraph(r) && r.method === 'GET' && /^\/\d+\/leads$/.test(graphPath(r)),
    (r) => {
      const formId = graphPath(r).split('/')[1]!;
      const filtering = JSON.parse(r.url.searchParams.get('filtering') ?? '[]') as Array<{ value: number }>;
      const since = filtering[0]?.value ?? 0;
      return json({ data: Object.values(state.leads).filter((l) => l.form_id === formId && Date.parse(String(l.created_time)) / 1000 > since) });
    },
  );
  return state;
}

export interface GoogleLeadsFakeState {
  submissions: Array<Record<string, unknown>>;
  queries: string[];
}

export function installGoogleLeadsFake(fake: FakeFetch, init: Partial<GoogleLeadsFakeState> = {}): GoogleLeadsFakeState {
  const state: GoogleLeadsFakeState = { submissions: [], queries: [], ...init };
  fake.on(
    (r) => r.url.hostname === 'googleads.googleapis.com' && r.url.pathname.endsWith('/googleAds:search') && (r.body ?? '').includes('lead_form_submission_data'),
    (r) => {
      const { query } = JSON.parse(r.body ?? '{}') as { query: string };
      state.queries.push(query);
      return json({ results: state.submissions.map((s) => ({ leadFormSubmissionData: s })) });
    },
  );
  return state;
}
