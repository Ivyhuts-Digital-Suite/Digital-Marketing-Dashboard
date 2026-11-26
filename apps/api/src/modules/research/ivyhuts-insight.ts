import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { z } from 'zod';
import type { InsightInventoryDto, InsightLocationsDto, InsightResidenceDto, InsightStatusDto } from '@mp/types';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { assertPublicHttpUrl } from '../settings/url-safety';

/**
 * Read-only access to the Ivyhuts website's own data (countries, cities, universities and housing
 * listings). The website remains the owner of that data: nothing is stored here, responses are only
 * cached briefly in memory, and the address comes from the organization's Integrations settings
 * (service `ivyhutsInsight`). It uses the website's public GET endpoints:
 *   /api/search-data       { ok, data: { countries, cities, universities, updatedAt, source } }
 *   /api/country-listings  ?cities=A,B  { ok, status, residences: [...] }
 * The website's market-insight crawl endpoint (sold-out counts and price statistics) is not part of
 * the public surface and is deliberately not used.
 */

const MAX_BYTES = 3_000_000;
const TTL_MS = 5 * 60_000;
const MAX_CITIES = 10;

const str = z.string().nullish().transform((v) => (v ? v : null));
const num = z.number().nullish().transform((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null));

const locationsSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    countries: z.array(z.object({ name: z.string(), cityCount: z.number().nullish(), aliases: z.array(z.string()).nullish() })).default([]),
    cities: z.array(z.object({ name: z.string(), country: z.string().nullish() })).default([]),
    universities: z.array(z.object({ name: z.string(), city: str, country: str, curated: z.boolean().nullish() })).default([]),
    updatedAt: z.number().nullish(),
    source: z.string().nullish(),
  }),
});

const residenceSchema = z.object({
  propertyId: z.union([z.string(), z.number()]).transform(String),
  propertyName: z.string(),
  slug: str,
  city: z.string(),
  country: str,
  price: z.object({ amount: num, currency: str }).nullish(),
  priceDuration: str,
  priceWeekly: num,
  rating: num,
  roomType: str,
  distanceToCentreKm: num,
  nearbyUniversities: z.array(z.string()).nullish(),
  amenities: z.array(z.string()).nullish(),
  billsIncluded: z.boolean().nullish(),
  offerText: str,
  available: z.boolean().nullish(),
});
const listingsSchema = z.object({ ok: z.literal(true), status: z.string().nullish(), residences: z.array(z.unknown()).default([]) });

interface Cached<T> {
  at: number;
  org: string;
  value: T;
}

const keyFor = (org: Types.ObjectId | string, url: string) => createHash('sha256').update(`${String(org)}|${url}`).digest('hex');
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export class IvyhutsInsightClient {
  private readonly cache = new Map<string, Cached<unknown>>();
  constructor(private readonly ctx: AppContext) {}

  /** Forgets this organization's cached responses, so the next call reads the website again. Every research run and refresh does this first. */
  invalidate(org: Types.ObjectId | string): void {
    for (const [k, v] of this.cache) if (v.org === String(org)) this.cache.delete(k);
  }

  /** The organization's configured website address, or null. */
  async baseUrl(org: Types.ObjectId | string): Promise<string | null> {
    const cfg = await this.ctx.services.usable(org, 'ivyhutsInsight');
    const url = cfg?.values.baseUrl;
    return url ? url.replace(/\/+$/, '') : null;
  }

  private async fetchJson(org: Types.ObjectId | string, baseUrl: string, path: string, query: Record<string, string> = {}): Promise<unknown> {
    const url = new URL(path, `${baseUrl}/`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const key = keyFor(org, url.toString());
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
    await assertPublicHttpUrl(baseUrl, this.ctx.config.isProduction);
    const res = await this.ctx.services.fetchImpl(url.toString(), { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15_000), redirect: 'error' }).catch(() => null);
    if (!res) throw new AppError(502, 'SERVICE_UNAVAILABLE', 'The Ivyhuts website could not be reached.');
    if (!res.ok) throw new AppError(502, 'SERVICE_UNAVAILABLE', `The Ivyhuts website answered with status ${res.status}.`);
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new AppError(502, 'SERVICE_UNAVAILABLE', 'The Ivyhuts response was too large to use.');
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new AppError(502, 'SERVICE_UNAVAILABLE', 'The Ivyhuts website did not return JSON.');
    }
    if (this.cache.size > 200) this.cache.clear();
    this.cache.set(key, { at: Date.now(), org: String(org), value });
    return value;
  }

  async status(org: Types.ObjectId | string, probe = false): Promise<InsightStatusDto> {
    const base = await this.baseUrl(org);
    if (!base) return { configured: false, reachable: null, reason: 'The Ivyhuts website address is not set. Add it under Integrations.', baseHost: null, datasetSource: null, datasetUpdatedAt: null };
    const baseHost = new URL(base).host;
    if (!probe) return { configured: true, reachable: null, reason: null, baseHost, datasetSource: null, datasetUpdatedAt: null };
    try {
      const l = await this.locations(org);
      return { configured: true, reachable: true, reason: null, baseHost, datasetSource: l.datasetSource, datasetUpdatedAt: l.datasetUpdatedAt };
    } catch (e) {
      return { configured: true, reachable: false, reason: e instanceof Error ? e.message : 'Unreachable', baseHost, datasetSource: null, datasetUpdatedAt: null };
    }
  }

  async locations(org: Types.ObjectId | string, filter: { country?: string | undefined; q?: string | undefined } = {}): Promise<InsightLocationsDto> {
    const base = await this.baseUrl(org);
    if (!base) throw Errors.conflict('Ivyhuts Insight data is not connected. Add the website address under Integrations.');
    const raw = await this.fetchJson(org, base, '/api/search-data');
    const parsed = locationsSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'SERVICE_UNAVAILABLE', 'The Ivyhuts location data is not in the expected format.');
    const d = parsed.data.data;
    const country = filter.country?.trim();
    const aliasesOf = (name: string) => d.countries.find((c) => sameName(c.name, name))?.aliases ?? [];
    const countryMatches = (value: string | null | undefined) => !country || (value ? [value, ...aliasesOf(value)].some((v) => sameName(v, country)) || sameName(value, country) : false);
    const q = filter.q?.trim().toLowerCase();
    const textMatches = (n: string) => !q || n.toLowerCase().includes(q);
    return {
      countries: d.countries.filter((c) => (!country || sameName(c.name, country) || (c.aliases ?? []).some((a) => sameName(a, country))) && textMatches(c.name)).map((c) => ({ name: c.name, cityCount: c.cityCount ?? 0 })),
      cities: d.cities.filter((c) => countryMatches(c.country ?? null) && textMatches(c.name)).map((c) => ({ name: c.name, country: c.country ?? '' })),
      universities: d.universities.filter((u) => countryMatches(u.country) && textMatches(u.name)).map((u) => ({ name: u.name, city: u.city, country: u.country, curated: Boolean(u.curated) })),
      datasetSource: d.source ?? null,
      datasetUpdatedAt: d.updatedAt ? new Date(d.updatedAt).toISOString() : null,
    };
  }

  private toResidence(raw: unknown): InsightResidenceDto | null {
    const r = residenceSchema.safeParse(raw);
    if (!r.success) return null;
    const x = r.data;
    const amount = x.price?.amount ?? null;
    return {
      id: x.propertyId, name: x.propertyName, slug: x.slug && /^[a-z0-9-]+$/i.test(x.slug) ? x.slug : null, city: x.city, country: x.country,
      price: amount !== null && amount > 0 ? { amount, currency: x.price?.currency ?? null, period: x.priceDuration } : null,
      priceWeekly: x.priceWeekly !== null && x.priceWeekly > 0 ? x.priceWeekly : null,
      rating: x.rating, roomType: x.roomType, distanceToCentreKm: x.distanceToCentreKm,
      nearbyUniversities: x.nearbyUniversities ?? [], amenities: x.amenities ?? [], billsIncluded: Boolean(x.billsIncluded), offerText: x.offerText, available: x.available !== false,
    };
  }

  /** Listings for one city, or for a country's known cities (at most ten, alphabetically). */
  async inventory(org: Types.ObjectId | string, scope: { country?: string | undefined; city?: string | undefined }): Promise<InsightInventoryDto> {
    const base = await this.baseUrl(org);
    if (!base) throw Errors.conflict('Ivyhuts Insight data is not connected. Add the website address under Integrations.');
    let cities: string[];
    if (scope.city) cities = [scope.city.trim()];
    else {
      const l = await this.locations(org, { country: scope.country });
      cities = [...new Set(l.cities.map((c) => c.name))].sort().slice(0, MAX_CITIES);
      if (!cities.length) return { scope: { country: scope.country ?? null, cities: [] }, residences: [], summary: this.summarize([]), upstreamStatus: null, fetchedAt: new Date().toISOString() };
    }
    const raw = await this.fetchJson(org, base, '/api/country-listings', { cities: cities.join(',') });
    const parsed = listingsSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'SERVICE_UNAVAILABLE', 'The Ivyhuts listing data is not in the expected format.');
    const residences = parsed.data.residences.map((r) => this.toResidence(r)).filter((r): r is InsightResidenceDto => r !== null).slice(0, 2000);
    return { scope: { country: scope.country ?? null, cities }, residences, summary: this.summarize(residences), upstreamStatus: parsed.data.status ?? null, fetchedAt: new Date().toISOString() };
  }

  /** Counts and ranges computed from the listings as reported. Prices stay per currency and are never converted. */
  summarize(residences: InsightResidenceDto[]): InsightInventoryDto['summary'] {
    const byCurrency = new Map<string, number[]>();
    const amenities = new Map<string, number>();
    const unis = new Map<string, number>();
    const cityCounts = new Map<string, number>();
    for (const r of residences) {
      if (r.priceWeekly !== null && r.price?.currency) byCurrency.set(r.price.currency, [...(byCurrency.get(r.price.currency) ?? []), r.priceWeekly]);
      for (const a of new Set(r.amenities.map((x) => x.trim()).filter(Boolean))) amenities.set(a, (amenities.get(a) ?? 0) + 1);
      for (const u of new Set(r.nearbyUniversities)) unis.set(u, (unis.get(u) ?? 0) + 1);
      cityCounts.set(r.city, (cityCounts.get(r.city) ?? 0) + 1);
    }
    const top = (m: Map<string, number>, n: number) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n);
    return {
      count: residences.length,
      available: residences.filter((r) => r.available).length,
      billsIncluded: residences.filter((r) => r.billsIncluded).length,
      withOffers: residences.filter((r) => r.offerText).length,
      priceWeekly: [...byCurrency].map(([currency, v]) => ({ currency, min: Math.min(...v), median: median(v), max: Math.max(...v), samples: v.length })).sort((a, b) => b.samples - a.samples),
      topAmenities: top(amenities, 10).map(([name, count]) => ({ name, count })),
      universities: top(unis, 10).map(([name, count]) => ({ name, count })),
      byCity: top(cityCounts, 12).map(([city, count]) => ({ city, count })),
    };
  }
}
