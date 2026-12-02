import type { Types } from 'mongoose';
import { INSIGHT_CAVEAT, INSIGHT_PRICE_CAVEAT, INSIGHT_PROVIDER_LABEL, provenanceNote, type InsightProvenance, type InsightSyncDataset } from '@mp/shared';
import type { InsightCityMarketDto, InsightMarketDto, InsightRecordDto, InsightRecordsDto } from '@mp/types';
import type { InsightRecordsQuery } from '@mp/validators';
import { Errors } from '../../lib/errors';
import { countryCode } from '../objectives/targeting';
import { isStale } from './connection.service';
import { InsightConnectionModel, InsightDatasetStateModel, InsightRecordModel, type InsightConnection, type InsightDatasetState, type InsightRecord } from './models';

/**
 * Reading the copied Insight data. Everything is filtered to what is asked about, comes with where and when it was
 * captured, and is described as what it is: listed inventory and asking prices. Nothing is read when the
 * integration is switched off, and a dataset that was never copied is simply absent.
 */

const norm = (s: string) => s.trim().toLowerCase();
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exact = (s: string) => ({ $regex: `^${escape(s)}$`, $options: 'i' });

/** One country under one name, however it was written ("UK", "United Kingdom"). */
export const countryId = (name: string | null | undefined) => (name ? (countryCode(name) ?? norm(name)) : '');

export interface InsightScope {
  scope: 'country' | 'city' | 'university' | 'all';
  country: string | null;
  city: string | null;
}

export interface InsightFact {
  text: string;
  provenance: InsightProvenance;
  metric?: { label: string; value: number; unit: string | null };
}

type Stored = Pick<InsightRecord, 'dataset' | 'key' | 'country' | 'city' | 'postcode' | 'data' | 'sourceCapturedAt' | 'syncedAt' | 'snapshotDate' | 'date'> & { _id?: Types.ObjectId };

export class InsightMarket {
  constructor(
    private readonly states: Map<InsightSyncDataset, InsightDatasetState>,
    private readonly countries: Stored[],
    private readonly cities: Stored[],
    private readonly postcodes: Stored[],
    private readonly trend: Stored[],
    private readonly overview: Stored | null,
    private readonly intakes: Stored[] = [],
  ) {}

  intakeRecords() {
    return this.intakes;
  }

  countryInventory(name: string) {
    const r = this.countries.find((x) => countryId(x.country) === countryId(name));
    if (!r) return null;
    const p = this.provenance(r);
    return { total: num(r.data.totalInventory), available: num(r.data.availableInventory), capturedAt: p.sourceCapturedAt, stale: p.stale };
  }

  /** A destination's cities with the most available listings. */
  topCities(country: string, max: number) {
    return this.cities.filter((r) => r.city && countryId(r.country) === countryId(country) && (num(r.data.availableInventory) ?? 0) > 0)
      .sort((a, b) => num(b.data.availableInventory)! - num(a.data.availableInventory)!).slice(0, max).map((r) => ({ city: r.city!, available: num(r.data.availableInventory) }));
  }

  provenance(r: Stored): InsightProvenance {
    const state = this.states.get(r.dataset);
    // Daily history is stale by the dataset's capture, not by the age of an old day.
    const stale = state ? isStale(state) === true : true;
    return {
      provider: INSIGHT_PROVIDER_LABEL, dataset: r.dataset, sourceCapturedAt: r.sourceCapturedAt ? new Date(r.sourceCapturedAt).toISOString() : null, snapshotDate: r.snapshotDate,
      syncedAt: new Date(r.dataset === 'sold-out-trend' ? r.syncedAt : (state?.syncedAt ?? r.syncedAt)).toISOString(), country: r.country, city: r.city, postcode: r.postcode, recordKey: r.key, stale,
    };
  }

  freshness(): InsightMarketDto['freshness'] {
    return [...this.states.values()].filter((s) => s.syncedAt).map((s) => ({ dataset: s.dataset as InsightSyncDataset, sourceCapturedAt: s.sourceCapturedAt ? new Date(s.sourceCapturedAt).toISOString() : null, syncedAt: new Date(s.syncedAt!).toISOString(), stale: isStale(s) === true }));
  }

  private cityRows(scope: InsightScope) {
    return this.cities.filter((r) => (!scope.country || countryId(r.country) === countryId(scope.country)) && (!scope.city || norm(r.city ?? '') === norm(scope.city)) && r.city);
  }

  private cityDto(r: Stored): InsightCityMarketDto {
    const d = r.data;
    return { country: r.country, city: r.city, totalInventory: num(d.totalInventory), availableInventory: num(d.availableInventory), soldOutInventory: num(d.soldOutInventory), soldOutRate: num(d.soldOutRate), avgAskingPrice: num(d.avgAskingPrice), minAskingPrice: num(d.minAskingPrice), maxAskingPrice: num(d.maxAskingPrice), currency: str(d.currency) };
  }

  private counts(total: number | null, available: number | null, soldOut: number | null) {
    return [total !== null ? `${total} listed items` : null, available !== null ? `${available} available` : null, soldOut !== null ? `${soldOut} sold out` : null].filter(Boolean).join(', ');
  }

  private cityFacts(r: Stored): InsightFact[] {
    const c = this.cityDto(r);
    const where = [r.city, r.country].filter(Boolean).join(', ');
    const provenance = this.provenance(r);
    const out: InsightFact[] = [];
    const counts = this.counts(c.totalInventory, c.availableInventory, c.soldOutInventory);
    if (counts) out.push({ text: `${where}: ${counts}${c.soldOutRate !== null ? ` (${Math.round(c.soldOutRate * 100)}% of listed items sold out)` : ''}.`, provenance, ...(c.totalInventory !== null && { metric: { label: `Listed items in ${r.city}`, value: c.totalInventory, unit: 'items' } }) });
    if (c.avgAskingPrice !== null && c.currency) out.push({ text: `${where}: asking prices average ${c.currency}${Math.round(c.avgAskingPrice)}${c.minAskingPrice !== null && c.maxAskingPrice !== null ? `, from ${c.currency}${Math.round(c.minAskingPrice)} to ${c.currency}${Math.round(c.maxAskingPrice)}` : ''} (billing period not captured).`, provenance, metric: { label: `Average asking price in ${r.city}`, value: Math.round(c.avgAskingPrice), unit: c.currency } });
    return out;
  }

  private trendFact(country: string | null): InsightFact | null {
    const key = country ? countryId(country) : '';
    const days = this.trend.filter((r) => (country ? countryId(r.country) === key : r.country === null) && num(r.data.soldOutPercentage) !== null);
    if (days.length < 2) return null;
    const first = days[0]!;
    const last = days.at(-1)!;
    return { text: `Share of listed items sold out ${country ? `in ${last.country}` : 'across all listings'}: ${num(first.data.soldOutPercentage)}% on ${first.date}, ${num(last.data.soldOutPercentage)}% on ${last.date}.`, provenance: this.provenance(last) };
  }

  /** The facts that bear on one place, or on all listings. Empty when nothing copied covers it. */
  forPlace(scope: InsightScope): InsightFact[] {
    const out: InsightFact[] = [];
    if (scope.scope === 'all') {
      const totals = this.overview?.data.inventory as Record<string, unknown> | null | undefined;
      if (this.overview && totals) {
        const counts = this.counts(num(totals.totalInventory), num(totals.availableInventory), num(totals.soldOutInventory));
        if (counts) out.push({ text: `All Ivyhuts listings: ${counts}.`, provenance: this.provenance(this.overview) });
      }
      const top = [...this.cities].filter((r) => r.city && num(r.data.availableInventory) !== null).sort((a, b) => num(b.data.availableInventory)! - num(a.data.availableInventory)!).slice(0, 3);
      for (const r of top) out.push(...this.cityFacts(r).slice(0, 1));
      const t = this.trendFact(null);
      if (t) out.push(t);
      return out;
    }
    if (scope.city) {
      const rows = this.cityRows(scope);
      for (const r of rows.slice(0, 3)) out.push(...this.cityFacts(r));
      for (const p of this.postcodes.filter((r) => norm(r.city ?? '') === norm(scope.city!) && num(r.data.soldOutInventory) !== null).sort((a, b) => num(b.data.soldOutInventory)! - num(a.data.soldOutInventory)!).slice(0, 2)) {
        out.push({ text: `Postcode ${p.postcode} (${p.city}): ${num(p.data.soldOutInventory)} of ${num(p.data.totalInventory) ?? 'an unknown number of'} listed items sold out.`, provenance: this.provenance(p) });
      }
      const t = this.trendFact(scope.country ?? rows[0]?.country ?? null);
      if (t && out.length) out.push(t);
      return out;
    }
    if (!scope.country) return out;
    const country = this.countries.find((r) => countryId(r.country) === countryId(scope.country));
    if (country) {
      const d = country.data;
      const counts = this.counts(num(d.totalInventory), num(d.availableInventory), num(d.soldOutInventory));
      if (counts) out.push({ text: `${country.country}: ${counts}${num(d.cityCount) !== null ? `, across ${num(d.cityCount)} cities` : ''}.`, provenance: this.provenance(country), ...(num(d.totalInventory) !== null && { metric: { label: `Listed items in ${country.country}`, value: num(d.totalInventory)!, unit: 'items' } }) });
    }
    for (const r of this.cityRows(scope).sort((a, b) => (num(b.data.soldOutInventory) ?? -1) - (num(a.data.soldOutInventory) ?? -1)).slice(0, 3)) out.push(...this.cityFacts(r));
    const t = this.trendFact(scope.country);
    if (t) out.push(t);
    return out;
  }

  /** Countries and cities of the copied data that a text names. */
  mentioned(text: string, max = 4): InsightScope[] {
    const found: InsightScope[] = [];
    const names = (v: string) => new RegExp(`(^|[^\\p{L}])${escape(v)}($|[^\\p{L}])`, 'iu').test(text);
    for (const r of this.cities) if (found.length < max && r.city && r.city.length > 2 && names(r.city) && !found.some((f) => f.city === r.city)) found.push({ scope: 'city', city: r.city, country: r.country });
    for (const r of this.countries) {
      const short = str(r.data.shortCode);
      if (found.length < max && r.country && (names(r.country) || (short && short.length > 1 && new RegExp(`\\b${escape(short)}\\b`).test(text)))) found.push({ scope: 'country', country: r.country, city: null });
    }
    return found;
  }

  dto(filter: { country?: string | undefined; city?: string | undefined }): InsightMarketDto {
    const inScope = (r: Stored) => (!filter.country || countryId(r.country) === countryId(filter.country)) && (!filter.city || norm(r.city ?? '') === norm(filter.city));
    const cities = this.cities.filter((r) => r.city && inScope(r)).sort((a, b) => (num(b.data.availableInventory) ?? -1) - (num(a.data.availableInventory) ?? -1));
    const countries = this.countries.filter((r) => !filter.country || countryId(r.country) === countryId(filter.country)).sort((a, b) => (num(b.data.availableInventory) ?? -1) - (num(a.data.availableInventory) ?? -1));
    const postcodes = this.postcodes.filter(inScope).sort((a, b) => (num(b.data.soldOutInventory) ?? -1) - (num(a.data.soldOutInventory) ?? -1)).slice(0, 8);
    const trendKey = filter.country ? countryId(filter.country) : '';
    const trend = this.trend.filter((r) => (filter.country ? countryId(r.country) === trendKey : r.country === null)).slice(-30);

    const opportunities: InsightMarketDto['opportunities'] = [];
    const add = (r: Stored, title: string, observed: string, suggestion: string) => opportunities.push({ title, observed, suggestion, country: r.country, city: r.city, provenance: this.provenance(r) });
    for (const r of cities.filter((x) => (num(x.data.availableInventory) ?? 0) > 0).slice(0, 3)) add(r, `Supply to promote in ${r.city}`, `${num(r.data.availableInventory)} listed items are available.`, 'Consider content or campaigns that bring students to these listings. Check availability again before advertising.');
    for (const r of cities.filter((x) => (num(x.data.soldOutRate) ?? 0) >= 0.6 && (num(x.data.totalInventory) ?? 0) >= 10).sort((a, b) => num(b.data.soldOutRate)! - num(a.data.soldOutRate)!).slice(0, 2)) add(r, `Early-booking angle in ${r.city}`, `${Math.round(num(r.data.soldOutRate)! * 100)}% of listed items are sold out.`, 'Consider content about booking early. Do not promise availability, and do not read this as proof of demand.');
    const main = cities.map((r) => str(r.data.currency)).filter(Boolean).sort((a, b) => cities.filter((r) => r.data.currency === b).length - cities.filter((r) => r.data.currency === a).length)[0];
    const cheapest = cities.filter((r) => r.data.currency === main && num(r.data.avgAskingPrice) !== null && (num(r.data.availableInventory) ?? 0) > 0).sort((a, b) => num(a.data.avgAskingPrice)! - num(b.data.avgAskingPrice)!)[0];
    if (cheapest && cities.filter((r) => r.data.currency === main).length > 1) add(cheapest, `Price-led positioning for ${cheapest.city}`, `Average asking price ${main}${Math.round(num(cheapest.data.avgAskingPrice)!)}, the lowest among cities priced in ${main} (billing period not captured).`, 'Consider budget-focused messaging, after confirming current prices and their billing period.');
    const postcode = postcodes[0];
    if (postcode && (num(postcode.data.soldOutInventory) ?? 0) > 0) add(postcode, `Local content around ${postcode.postcode}`, `${num(postcode.data.soldOutInventory)} listed items in this postcode are sold out.`, 'Consider a neighbourhood guide for this area.');

    const totals = this.overview?.data.inventory as Record<string, unknown> | null | undefined;
    return {
      connected: true, reason: null, freshness: this.freshness(),
      totals: totals && !filter.country && !filter.city ? { totalInventory: num(totals.totalInventory), availableInventory: num(totals.availableInventory), soldOutInventory: num(totals.soldOutInventory), soldOutPercentage: num(totals.soldOutPercentage) } : null,
      countries: countries.filter((r) => r.country).slice(0, 10).map((r) => ({ country: r.country!, totalInventory: num(r.data.totalInventory), availableInventory: num(r.data.availableInventory), soldOutInventory: num(r.data.soldOutInventory), cityCount: num(r.data.cityCount) })),
      cities: cities.slice(0, 10).map((r) => this.cityDto(r)),
      postcodes: postcodes.map((r) => ({ postcode: r.postcode!, country: r.country, city: r.city, totalInventory: num(r.data.totalInventory), soldOutInventory: num(r.data.soldOutInventory) })),
      trend: trend.map((r) => ({ date: r.date!, soldOutPercentage: num(r.data.soldOutPercentage), availableInventory: num(r.data.availableInventory), totalInventory: num(r.data.totalInventory) })),
      opportunities,
      caveats: [INSIGHT_CAVEAT, INSIGHT_PRICE_CAVEAT, 'Intake dates are typical months only. Ivyhuts Insight serves no student intake statistics.'],
    };
  }
}

export class InsightQueryService {
  /** Why the data cannot be used, or null when it can. */
  async unavailableReason(org: Types.ObjectId): Promise<string | null> {
    const c = await InsightConnectionModel.findOne({ organizationId: org }, { enabled: 1 }).lean<InsightConnection>();
    if (!c?.enabled) return 'The Ivyhuts Insight integration is not enabled. Set it up under Integrations.';
    const copied = await InsightDatasetStateModel.exists({ organizationId: org, syncedAt: { $ne: null }, status: { $ne: 'NOT_AVAILABLE' } });
    return copied ? null : 'No Ivyhuts Insight data has been synchronized yet.';
  }

  private async states(org: Types.ObjectId) {
    const rows = await InsightDatasetStateModel.find({ organizationId: org, syncedAt: { $ne: null }, generation: { $ne: null }, status: { $ne: 'NOT_AVAILABLE' } }).lean<InsightDatasetState[]>();
    return new Map(rows.map((s) => [s.dataset as InsightSyncDataset, s]));
  }

  /** The aggregate datasets (never individual properties), or null when the data cannot be used. */
  async market(org: Types.ObjectId): Promise<InsightMarket | null> {
    if (await this.unavailableReason(org)) return null;
    const states = await this.states(org);
    const read = async (dataset: InsightSyncDataset, limit: number) => {
      const s = states.get(dataset);
      return s ? InsightRecordModel.find({ organizationId: org, dataset, generation: s.generation }).limit(limit).lean<Stored[]>() : [];
    };
    const since = new Date(Date.now() - 45 * 86_400_000).toISOString().slice(0, 10);
    const [countries, cities, postcodes, overview, intakes, trend] = await Promise.all([
      read('countries', 500), read('market-insights', 5000), read('postcode-insights', 500), read('overview', 1), read('intake-dates', 1000),
      states.has('sold-out-trend') ? InsightRecordModel.find({ organizationId: org, dataset: 'sold-out-trend', date: { $gte: since } }).sort({ date: 1 }).limit(4000).lean<Stored[]>() : Promise.resolve([] as Stored[]),
    ]);
    return new InsightMarket(states, countries, cities, postcodes, trend, overview[0] ?? null, intakes);
  }

  async marketDto(org: Types.ObjectId, filter: { country?: string | undefined; city?: string | undefined }): Promise<InsightMarketDto> {
    const market = await this.market(org);
    if (!market) return { connected: false, reason: await this.unavailableReason(org), freshness: [], totals: null, countries: [], cities: [], postcodes: [], trend: [], opportunities: [], caveats: [INSIGHT_CAVEAT] };
    return market.dto(filter);
  }

  async records(org: Types.ObjectId, dataset: InsightSyncDataset, q: InsightRecordsQuery): Promise<InsightRecordsDto> {
    const state = (await this.states(org)).get(dataset);
    if (!state) throw Errors.notFound('Synchronized dataset');
    const filter = {
      organizationId: org, dataset, generation: state.generation!,
      ...(q.country && { country: exact(q.country) }), ...(q.city && { city: exact(q.city) }), ...(q.postcode && { postcode: exact(q.postcode) }),
      ...(q.available && { available: q.available === 'true' }),
    };
    const sort: Record<string, 1 | -1> = dataset === 'sold-out-trend' ? { date: -1, countryKey: 1 } : { countryKey: 1, cityKey: 1, key: 1 };
    const [rows, total] = await Promise.all([InsightRecordModel.find(filter).sort(sort).skip((q.page - 1) * q.limit).limit(q.limit).lean<Stored[]>(), InsightRecordModel.countDocuments(filter)]);
    const market = new InsightMarket(new Map([[dataset, state]]), [], [], [], [], null);
    return { dataset, items: rows.map((r): InsightRecordDto => ({ key: r.key, country: r.country, city: r.city, postcode: r.postcode, data: r.data, provenance: market.provenance(r) })), total, page: q.page, limit: q.limit };
  }

  /** What one dataset holds, without listing it. */
  async summary(org: Types.ObjectId, dataset: InsightSyncDataset) {
    const state = (await this.states(org)).get(dataset);
    if (!state) throw Errors.notFound('Synchronized dataset');
    const match = { organizationId: org, dataset, generation: state.generation! };
    const [countries, dates, sample] = await Promise.all([
      InsightRecordModel.aggregate<{ _id: string | null; records: number }>([{ $match: match }, { $group: { _id: '$country', records: { $sum: 1 } } }, { $sort: { records: -1 } }, { $limit: 25 }]),
      InsightRecordModel.aggregate<{ _id: null; first: string | null; last: string | null }>([{ $match: match }, { $group: { _id: null, first: { $min: '$date' }, last: { $max: '$date' } } }]),
      InsightRecordModel.findOne(match, { data: 1 }).lean<{ data: Record<string, unknown> }>(),
    ]);
    return {
      dataset, records: state.recordCount, sourceCapturedAt: state.sourceCapturedAt?.toISOString() ?? null, syncedAt: state.syncedAt?.toISOString() ?? null, snapshotDate: state.snapshotDate, stale: isStale(state),
      completeness: state.completeness, note: state.note, countries: countries.map((c) => ({ country: c._id, records: c.records })), firstDate: dates[0]?.first ?? null, lastDate: dates[0]?.last ?? null,
      fields: Object.keys(sample?.data ?? {}),
    };
  }
}

/** A fact as one line with its source, for evidence lists. */
export const factNote = (f: InsightFact) => `${f.text} Source: ${provenanceNote(f.provenance)}.`;
