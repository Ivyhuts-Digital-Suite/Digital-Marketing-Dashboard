import { z } from 'zod';
import { INSIGHT_LIMITS, type InsightSyncDataset } from '@mp/shared';
import type { SecretValue } from '../../lib/vault/secret';
import { insightTransport, TransportError, type InsightTransport } from './transport';

/**
 * Client of the Ivyhuts Insight Pulse Grow API, version 1 (GET only, `{ success, data, meta }`). Rows are
 * validated against the documented shapes; unknown fields are kept as received (the API's versioning rule), and
 * nothing is filled in that the provider did not send. `null` means unknown, never zero.
 */

export const INSIGHT_ERROR_CODES = ['AUTH', 'DISABLED', 'UNAVAILABLE', 'TIMEOUT', 'RATE_LIMITED', 'INVALID_RESPONSE', 'DATASET_NOT_AVAILABLE', 'TOO_LARGE', 'UNSAFE_ADDRESS', 'REJECTED'] as const;
export type InsightErrorCode = (typeof INSIGHT_ERROR_CODES)[number];

/** Fixed wording only: provider messages, addresses and credentials are never carried in an error. */
const MESSAGES: Record<InsightErrorCode, string> = {
  AUTH: 'Ivyhuts Insight rejected the API secret.',
  DISABLED: 'The integration is switched off on Ivyhuts Insight.',
  UNAVAILABLE: 'Ivyhuts Insight is unavailable.',
  TIMEOUT: 'Ivyhuts Insight did not answer in time.',
  RATE_LIMITED: 'Ivyhuts Insight is rate limiting requests.',
  INVALID_RESPONSE: 'Ivyhuts Insight returned a response that is not in the documented format.',
  DATASET_NOT_AVAILABLE: 'Ivyhuts Insight does not have this dataset.',
  TOO_LARGE: 'The response from Ivyhuts Insight was too large.',
  UNSAFE_ADDRESS: 'The configured address is not a public host, so no request was sent.',
  REJECTED: 'Ivyhuts Insight rejected the request.',
};
const TEMPORARY: ReadonlySet<InsightErrorCode> = new Set(['UNAVAILABLE', 'TIMEOUT', 'RATE_LIMITED']);

export class InsightApiError extends Error {
  readonly temporary: boolean;
  constructor(readonly code: InsightErrorCode, readonly retryAfterMs: number | null = null, detail?: string) {
    super(detail ? `${MESSAGES[code]} ${detail}` : MESSAGES[code]);
    this.name = 'InsightApiError';
    this.temporary = TEMPORARY.has(code);
  }
}

const text = z.string().max(600).nullable();
const num = z.number().nullable();
const location = { country: text.optional(), city: text.optional() };

export const ROW_SCHEMAS = {
  countries: z.looseObject({ country: z.string().min(1).max(200), shortCode: text.optional(), cityCount: num, totalInventory: num, availableInventory: num, soldOutInventory: num, soldOutShare: num, soldOutRank: num }),
  inventory: z.looseObject({ id: text, slug: text, name: text, ...location, postcode: text, available: z.boolean().nullable(), minPrice: num, currency: text }),
  'market-insights': z.looseObject({ ...location, totalInventory: num, availableInventory: num, soldOutInventory: num, soldOutRate: num, avgAskingPrice: num, minAskingPrice: num, maxAskingPrice: num, currency: text }),
  'postcode-insights': z.looseObject({ postcode: z.string().min(1).max(40), ...location, totalInventory: num, availableInventory: num, soldOutInventory: num, soldOutShare: num, soldOutRank: num }),
  'intake-dates': z.looseObject({
    country: z.string().min(1).max(200), shortCode: text.optional(), intakeName: z.string().min(1).max(200),
    startMonths: z.array(z.number().int().min(1).max(12)).max(12).nullable(), applicationMonths: z.array(z.number().int().min(1).max(12)).max(12).nullable(),
    intakeYear: num.optional(), startDate: text.optional(), applicationDeadline: text.optional(), status: z.string().max(40),
    note: z.string().max(2000).nullable().optional(), sources: z.array(z.looseObject({ title: text.optional(), url: text.optional(), year: num.optional() })).max(30).optional(), lastUpdatedAt: text.optional(),
  }),
  'sold-out-trend': z.looseObject({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), capturedAt: text, scope: z.enum(['site', 'country']), country: text, totalInventory: num, availableInventory: num, soldOutInventory: num, soldOutPercentage: num }),
} as const;

const overviewSchema = z.looseObject({
  countries: z.looseObject({ count: num }),
  cities: z.looseObject({ count: num }),
  inventory: z.looseObject({ totalInventory: num, availableInventory: num, soldOutInventory: num, soldOutPercentage: num }).nullable(),
  topCountriesBySoldOut: z.array(z.looseObject({ country: text })).max(50),
  topCitiesBySoldOut: z.array(z.looseObject({ country: text, city: text })).max(50),
});

const metaSchema = z.looseObject({
  source: z.string().max(80),
  apiVersion: z.string().max(20),
  dataset: z.string().max(60),
  generatedAt: z.string().max(40),
  lastUpdatedAt: z.string().max(40).nullable(),
  dataAvailable: z.boolean().optional(),
  snapshotDate: z.string().max(20).nullable().optional(),
  // The intake calendar has no update schedule, so its threshold and staleness are null.
  freshness: z.looseObject({ staleAfterHours: z.number().nullable().optional(), isStale: z.boolean().nullable().optional() }).optional(),
  total: z.number().int().min(0).optional(),
  page: z.number().int().optional(),
  limit: z.number().int().optional(),
  hasMore: z.boolean().optional(),
});
export type InsightMeta = z.infer<typeof metaSchema>;

const healthSchema = z.looseObject({
  status: z.enum(['ok', 'degraded']),
  integrationEnabled: z.boolean(),
  apiVersion: z.string().max(20),
  database: z.looseObject({ status: z.string().max(40) }),
  datasets: z.array(z.looseObject({ name: z.string().max(60), available: z.boolean() })).max(100),
});
const datasetsSchema = z.array(z.looseObject({ name: z.string().max(60), available: z.boolean(), description: text.optional(), paginated: z.boolean().optional(), updateFrequency: text.optional(), unavailableReason: text.optional() })).max(100);

export type Row = Record<string, unknown>;
export interface InsightPage {
  rows: Row[];
  meta: InsightMeta;
}

export interface InsightCredentials {
  baseUrl: string;
  secret: SecretValue;
}

export interface InsightClientOptions {
  transport: InsightTransport;
  timeoutMs?: number;
  /** Pause between requests, to stay within the provider's per-minute budget. */
  paceMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const MAX_BYTES = 1_200_000;

type Envelope = { success?: unknown; data?: unknown; meta?: unknown; error?: { code?: unknown } } | null;
function parseJson(text: string): Envelope {
  try {
    return JSON.parse(text) as Envelope;
  } catch {
    return null;
  }
}

export class InsightApiClient {
  private last = 0;
  constructor(private readonly credentials: InsightCredentials, private readonly options: InsightClientOptions) {}

  private async pace() {
    const wait = this.last + (this.options.paceMs ?? 0) - Date.now();
    if (wait > 0) await (this.options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(wait);
    this.last = Date.now();
  }

  private async get(path: string, query: Record<string, string> = {}): Promise<{ data: unknown; meta: InsightMeta }> {
    const url = new URL(`${this.credentials.baseUrl}/${path}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    // The request may only go below the configured base address.
    if (!url.href.startsWith(`${this.credentials.baseUrl}/`)) throw new InsightApiError('UNSAFE_ADDRESS');
    await this.pace();
    let res;
    try {
      res = await this.options.transport(url.href, { headers: { Accept: 'application/json', Authorization: `Bearer ${this.credentials.secret.reveal()}` }, timeoutMs: this.options.timeoutMs ?? 20_000, maxBytes: MAX_BYTES });
    } catch (e) {
      const kind = e instanceof TransportError ? e.kind : 'NETWORK';
      throw new InsightApiError(kind === 'TIMEOUT' ? 'TIMEOUT' : kind === 'TOO_LARGE' ? 'TOO_LARGE' : kind === 'UNSAFE' ? 'UNSAFE_ADDRESS' : 'UNAVAILABLE');
    }
    if (res.status >= 300 && res.status < 400) throw new InsightApiError('REJECTED', null, 'It answered with a redirect, which is never followed.');
    const body = parseJson(res.body);
    if (res.status === 200 && body?.success === true) {
      const meta = metaSchema.safeParse(body.meta);
      if (!meta.success) throw new InsightApiError('INVALID_RESPONSE');
      return { data: body.data, meta: meta.data };
    }
    const code = typeof body?.error?.code === 'string' ? body.error.code : '';
    if (code === 'DATASET_NOT_AVAILABLE') throw new InsightApiError('DATASET_NOT_AVAILABLE');
    if (code === 'INTEGRATION_DISABLED') throw new InsightApiError('DISABLED');
    if (code === 'RESPONSE_TOO_LARGE') throw new InsightApiError('TOO_LARGE');
    if (res.status === 401) throw new InsightApiError('AUTH');
    if (res.status === 429) {
      const seconds = Number(res.headers['retry-after']);
      throw new InsightApiError('RATE_LIMITED', Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 900) * 1000 : 60_000);
    }
    if (res.status === 504 || code === 'TIMEOUT') throw new InsightApiError('TIMEOUT');
    if (res.status >= 500) throw new InsightApiError('UNAVAILABLE');
    if (res.status === 200) throw new InsightApiError('INVALID_RESPONSE');
    throw new InsightApiError('REJECTED', null, `Status ${res.status}.`);
  }

  private parse<T>(schema: z.ZodType<T>, data: unknown): T {
    const r = schema.safeParse(data);
    if (!r.success) {
      const issue = r.error.issues[0];
      // The field path helps diagnosis; values are never included.
      throw new InsightApiError('INVALID_RESPONSE', null, issue ? `Unexpected field: ${issue.path.map(String).join('.').slice(0, 80)}.` : undefined);
    }
    return r.data;
  }

  async health() {
    return this.parse(healthSchema, (await this.get('health')).data);
  }

  async datasets() {
    return this.parse(datasetsSchema, (await this.get('datasets')).data);
  }

  async overview(): Promise<InsightPage> {
    const r = await this.get('overview');
    return { rows: [this.parse(overviewSchema, r.data) as Row], meta: r.meta };
  }

  async page(dataset: Exclude<InsightSyncDataset, 'overview'>, query: Record<string, string>): Promise<InsightPage> {
    const r = await this.get(dataset, query);
    const rows = this.parse(z.array(ROW_SCHEMAS[dataset]).max(INSIGHT_LIMITS.pageSize), r.data) as Row[];
    if (r.meta.hasMore === undefined) throw new InsightApiError('INVALID_RESPONSE', null, 'The pagination fields are missing.');
    return { rows, meta: r.meta };
  }

  /**
   * Every page of a dataset, handed over as it arrives. If a new snapshot arrives while paging, `restart` is called
   * and paging starts again from the first page; a page that is too large is asked for again in smaller pieces.
   * `proceed` sees the first page and can stop there.
   */
  async all(dataset: Exclude<InsightSyncDataset, 'overview'>, query: Record<string, string>, handlers: { proceed?: (first: InsightPage) => boolean | Promise<boolean>; onPage: (page: InsightPage, number: number) => Promise<void>; restart?: () => Promise<void> }): Promise<{ meta: InsightMeta; skipped: boolean }> {
    let limit: number = INSIGHT_LIMITS.pageSize;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      let version: string | null = null;
      let changed = false;
      try {
        for (let n = 1; n <= INSIGHT_LIMITS.maxPages; n += 1) {
          const page = await this.page(dataset, { ...query, page: String(n), limit: String(limit) });
          const seen = `${page.meta.snapshotDate ?? ''}|${page.meta.lastUpdatedAt ?? ''}`;
          if (version === null) {
            version = seen;
            if (handlers.proceed && !(await handlers.proceed(page))) return { meta: page.meta, skipped: true };
          } else if (version !== seen) {
            changed = true;
            break;
          }
          await handlers.onPage(page, n);
          if (!page.meta.hasMore) return { meta: page.meta, skipped: false };
        }
        if (!changed) throw new InsightApiError('TOO_LARGE', null, 'It has more pages than Pulse Grow will read.');
      } catch (e) {
        if (!(e instanceof InsightApiError) || e.code !== 'TOO_LARGE' || limit <= 25) throw e;
        limit = Math.floor(limit / 2);
      }
      await handlers.restart?.();
    }
    throw new InsightApiError('UNAVAILABLE', null, 'The data kept changing while it was being read.');
  }
}

export const defaultTransport = (production: boolean) => insightTransport(production);
