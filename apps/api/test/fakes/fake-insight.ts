import { randomBytes } from 'node:crypto';
import { json, type FakeFetch, type RecordedRequest } from './fake-fetch';

/**
 * SYNTHETIC stand-in for the Ivyhuts Insight Pulse Grow API v1, following its documented envelope, authentication,
 * pagination, filters and error codes. All figures are invented. This is not live provider verification.
 */
export const INSIGHT_ORIGIN = 'https://insight.example.test';
export const INSIGHT_BASE = `${INSIGHT_ORIGIN}/api/integrations/pulse-grow`;

/** One capture time for the whole run, so an unchanged snapshot stays unchanged. */
const CAPTURED = new Date(Date.now() - 3 * 3_600_000).toISOString();

export class FakeInsight {
  secret = randomBytes(32).toString('hex');
  enabled = true;
  snapshotDate = '2026-11-30';
  capturedAt = CAPTURED;
  inventorySize = 450;
  datasetsDown = false;
  /** Called before a data request is answered; return a Response to replace the answer. */
  intercept: ((dataset: string, request: RecordedRequest) => Response | undefined | Promise<Response | undefined>) | null = null;
  trendDays = ['2026-11-28', '2026-11-29', '2026-11-30'];
  unavailable = new Set<string>(['student-intakes']);

  reset() {
    this.enabled = true;
    this.datasetsDown = false;
    this.intercept = null;
    this.snapshotDate = '2026-11-30';
    this.capturedAt = CAPTURED;
    this.inventorySize = 450;
    this.trendDays = ['2026-11-28', '2026-11-29', '2026-11-30'];
    this.unavailable = new Set(['student-intakes']);
  }

  countries() {
    return [
      { country: 'United Kingdom', shortCode: 'UK', cityCount: 2, totalInventory: 400, availableInventory: 150, soldOutInventory: 250, soldOutShare: 0.9, soldOutRank: 1 },
      { country: 'Canada', shortCode: null, cityCount: 1, totalInventory: 50, availableInventory: 40, soldOutInventory: 10, soldOutShare: 0.1, soldOutRank: 2 },
    ];
  }

  markets() {
    return [
      { country: 'United Kingdom', city: 'London', totalInventory: 300, availableInventory: 90, soldOutInventory: 210, soldOutRate: 0.7, avgAskingPrice: 250, minAskingPrice: 150, maxAskingPrice: 400, currency: '£' },
      { country: 'United Kingdom', city: 'Leeds', totalInventory: 100, availableInventory: 60, soldOutInventory: 40, soldOutRate: 0.4, avgAskingPrice: 140, minAskingPrice: 100, maxAskingPrice: 200, currency: '£' },
      { country: 'Canada', city: 'Toronto', totalInventory: 50, availableInventory: 40, soldOutInventory: 10, soldOutRate: 0.2, avgAskingPrice: null, minAskingPrice: null, maxAskingPrice: null, currency: null },
    ];
  }

  postcodes() {
    return [{ postcode: 'N1', country: 'United Kingdom', city: 'London', totalInventory: 40, availableInventory: 10, soldOutInventory: 30, soldOutShare: 0.2, soldOutRank: 1 }];
  }

  intakes() {
    const row = (country: string, shortCode: string | null, intakeName: string, startMonths: number[], applicationMonths: number[]) => ({ country, shortCode, intakeName, startMonths, applicationMonths, intakeYear: null, startDate: null, applicationDeadline: null, status: 'placeholder', note: 'Typical windows. SYNTHETIC.', sources: [{ title: 'Synthetic source', url: 'https://example.test/intakes', year: 2025 }], lastUpdatedAt: '2026-11-21' });
    return [row('Canada', null, 'Fall (main)', [9], [10, 11, 12, 1, 2, 3]), row('United Kingdom', 'UK', 'January', [1, 2], [8, 9, 10, 11]), row('United Kingdom', 'UK', 'September (main)', [9], [11, 12, 1])];
  }

  inventory() {
    return Array.from({ length: this.inventorySize }, (_, i) => ({ id: String(i + 1), slug: `sample-${i + 1}`, name: `Secret Residence Name ${i + 1}`, country: 'United Kingdom', city: i % 3 === 0 ? 'Leeds' : 'London', postcode: i % 5 === 0 ? 'N1' : null, available: i % 2 === 0, minPrice: i % 7 === 0 ? null : 100 + (i % 50), currency: '£' }));
  }

  private trend(country: string | null) {
    return this.trendDays.map((date, i) => ({ date, capturedAt: `${date}T02:30:00.000Z`, scope: country ? 'country' : 'site', country, totalInventory: 450, availableInventory: 200 - i, soldOutInventory: 250 + i, soldOutPercentage: 55 + i }));
  }

  private meta(dataset: string, extra: Record<string, unknown> = {}) {
    const age = (Date.now() - Date.parse(this.capturedAt)) / 3_600_000;
    return { source: 'ivyhuts-insight', apiVersion: '1.0', dataset, generatedAt: new Date().toISOString(), lastUpdatedAt: this.capturedAt, dataAvailable: true, snapshotDate: this.snapshotDate, freshness: { expectedUpdateIntervalHours: 24, staleAfterHours: 26, isStale: age > 26 }, ...extra };
  }

  private error(status: number, code: string, headers: Record<string, string> = {}) {
    return json({ success: false, error: { code, message: 'Synthetic provider message that must not be shown.' } }, status, headers);
  }

  async answer(request: RecordedRequest): Promise<Response> {
    const dataset = request.url.pathname.split('/').pop()!;
    if (!this.enabled) return this.error(503, 'INTEGRATION_DISABLED');
    if (request.method !== 'GET') return this.error(405, 'METHOD_NOT_ALLOWED');
    if (request.headers.get('authorization') !== `Bearer ${this.secret}`) return this.error(401, 'UNAUTHORIZED');
    const replaced = await this.intercept?.(dataset, request);
    if (replaced) return replaced;
    const q = request.url.searchParams;
    const ok = (data: unknown, extra?: Record<string, unknown>) => json({ success: true, data, meta: this.meta(dataset, extra) });
    const names = ['overview', 'countries', 'inventory', 'market-insights', 'postcode-insights', 'sold-out-trend', 'intake-dates', 'student-intakes'];
    if (dataset === 'health') return json({ success: true, data: { status: 'ok', integrationEnabled: true, apiVersion: '1.0', database: { status: 'connected' }, datasets: names.map((name) => ({ name, available: !this.unavailable.has(name) })) }, meta: { source: 'ivyhuts-insight', apiVersion: '1.0', dataset, generatedAt: new Date().toISOString(), lastUpdatedAt: null } });
    if (dataset === 'datasets') {
      if (this.datasetsDown) return this.error(500, 'INTERNAL_ERROR');
      return json({ success: true, data: names.map((name) => ({ name, available: !this.unavailable.has(name), endpoint: null, method: 'GET', description: name, paginated: name !== 'overview', filters: [], sortFields: [], updateFrequency: 'daily', unavailableReason: this.unavailable.has(name) ? 'Ivyhuts Insight stores no intake data.' : null })), meta: { source: 'ivyhuts-insight', apiVersion: '1.0', dataset, generatedAt: new Date().toISOString(), lastUpdatedAt: null } });
    }
    if (this.unavailable.has(dataset)) return this.error(404, 'DATASET_NOT_AVAILABLE');
    if (dataset === 'overview') return ok({ countries: { count: 2 }, cities: { count: 3 }, intakes: { available: false, count: null, reason: 'None.' }, studentIntake: { available: false, overview: null, reason: 'None.' }, inventory: { totalInventory: 450, availableInventory: 200, soldOutInventory: 250, soldOutPercentage: 55.6 }, topCountriesBySoldOut: [{ country: 'United Kingdom', soldOutInventory: 250, totalInventory: 400 }], topCitiesBySoldOut: [{ country: 'United Kingdom', city: 'London', soldOutInventory: 210, totalInventory: 300 }] });
    let rows: Array<Record<string, unknown>> | null = null;
    if (dataset === 'intake-dates') {
      const all = this.intakes();
      const p = Number(q.get('page') ?? 1);
      const l = Number(q.get('limit') ?? 50);
      return json({ success: true, data: all.slice((p - 1) * l, p * l), meta: { source: 'ivyhuts-insight', apiVersion: '1.0', dataset, generatedAt: new Date().toISOString(), lastUpdatedAt: '2026-11-21', dataAvailable: true, placeholder: true, freshness: { expectedUpdateIntervalHours: null, staleAfterHours: null, isStale: null }, total: all.length, page: p, limit: l, hasMore: p * l < all.length } });
    }
    if (dataset === 'countries') rows = this.countries();
    if (dataset === 'market-insights') rows = this.markets();
    if (dataset === 'postcode-insights') rows = this.postcodes();
    if (dataset === 'inventory') rows = this.inventory();
    if (dataset === 'sold-out-trend') rows = this.trend(q.get('country')).filter((r) => !q.get('from') || r.date >= q.get('from')!);
    if (!rows) return this.error(404, 'NOT_FOUND');
    const page = Number(q.get('page') ?? 1);
    const limit = Number(q.get('limit') ?? 50);
    return ok(rows.slice((page - 1) * limit, page * limit), { total: rows.length, page, limit, hasMore: page * limit < rows.length });
  }

  register(fake: FakeFetch) {
    fake.on((r) => r.url.origin === INSIGHT_ORIGIN, (r) => this.answer(r));
    return this;
  }
}
