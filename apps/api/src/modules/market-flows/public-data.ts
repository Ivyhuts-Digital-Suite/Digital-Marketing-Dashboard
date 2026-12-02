import { z } from 'zod';

/**
 * Two free public services, at fixed addresses. Only country codes are ever sent to them: nothing about the
 * organization, its users or its data.
 */
export const UIS_BASE = 'https://api.uis.unesco.org/api/public';
export const WORLD_BANK_URL = 'https://api.worldbank.org/v2/country/all/indicator/NY.GNP.PCAP.CD?format=json&mrnev=1&per_page=400';

export class PublicDataError extends Error {
  constructor(readonly service: 'UNESCO' | 'World Bank') {
    super(`${service} could not be read.`);
    this.name = 'PublicDataError';
  }
}

const MAX_BYTES = 8_000_000;

async function getJson(fetchImpl: typeof fetch, service: PublicDataError['service'], url: string): Promise<unknown> {
  try {
    const res = await fetchImpl(url, { headers: { Accept: 'application/json', 'User-Agent': 'pulse-grow' }, signal: AbortSignal.timeout(30_000), redirect: 'error' });
    if (!res.ok) throw new PublicDataError(service);
    const body = await res.text();
    if (body.length > MAX_BYTES) throw new PublicDataError(service);
    return JSON.parse(body) as unknown;
  } catch (e) {
    throw e instanceof PublicDataError ? e : new PublicDataError(service);
  }
}

const parse = <T>(service: PublicDataError['service'], schema: z.ZodType<T>, value: unknown): T => {
  const r = schema.safeParse(value);
  if (!r.success) throw new PublicDataError(service);
  return r.data;
};

const list = <T extends z.ZodType>(item: T) => z.union([z.array(item), z.object({ records: z.array(item) }).transform((v) => v.records)]);
const definitions = list(z.object({ indicatorCode: z.union([z.string(), z.number()]).transform(String), name: z.string() }));
const geoUnits = list(z.object({ id: z.string(), name: z.string() }));

const fold = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/^the /, '').replace(/[’']/g, "'").trim();

/** Countries UNESCO names differently in its indicator titles than in its own country list (checked against the live lists). */
const ORIGIN_ALIASES: Record<string, string> = {
  'united states': 'USA', 'united kingdom': 'GBR', netherlands: 'NLD', turkey: 'TUR', 'cape verde': 'CPV', nauru: 'NRU',
  'plurinational state of bolivia': 'BOL', 'bolivarian republic of venezuela': 'VEN', 'islamic republic of iran': 'IRN', 'federated states of micronesia': 'FSM',
  'hong kong, special administrative region of china': 'HKG', 'macao, special administrative region of china': 'MAC',
};
/** Changes when the matching changes, so figures matched the old way are asked for again. */
export const ORIGIN_MATCHING_VERSION = 2;

export interface OriginIndicator {
  indicator: string;
  code: string;
  name: string;
}

/** The indicators that count a destination's students from one named country each, matched to that country's code. */
export async function originIndicators(fetchImpl: typeof fetch): Promise<OriginIndicator[]> {
  const [defs, units] = await Promise.all([
    getJson(fetchImpl, 'UNESCO', `${UIS_BASE}/definitions/indicators?disaggregations=false`).then((v) => parse('UNESCO', definitions, v)),
    getJson(fetchImpl, 'UNESCO', `${UIS_BASE}/definitions/geounits`).then((v) => parse('UNESCO', geoUnits, v)),
  ]);
  const byName = new Map(units.map((u) => [fold(u.name), u]));
  const byCode = new Map(units.map((u) => [u.id, u]));
  const out: OriginIndicator[] = [];
  for (const d of defs) {
    const m = /^Inbound internationally mobile students from [^:]+: Students from (.+), both sexes \(number\)$/.exec(d.name);
    if (!m) continue;
    const name = fold(m[1]!);
    const alias = ORIGIN_ALIASES[name];
    const unit = byName.get(name) ?? (alias ? byCode.get(alias) : undefined);
    if (unit) out.push({ indicator: d.indicatorCode, code: unit.id, name: unit.name });
  }
  if (!out.length) throw new PublicDataError('UNESCO');
  return out;
}

const dataSchema = z.object({ records: z.array(z.object({ indicatorId: z.union([z.string(), z.number()]).transform(String), geoUnit: z.string(), year: z.number(), value: z.number().nullable() })) });

/** Students in one destination by country of origin, for the newest year that is reasonably complete. */
export async function destinationFlows(fetchImpl: typeof fetch, destination: string, origins: OriginIndicator[], now = new Date()) {
  const query = [...origins.map((o) => `indicator=${encodeURIComponent(o.indicator)}`), `geoUnit=${encodeURIComponent(destination)}`, `start=${now.getFullYear() - 8}`].join('&');
  const { records } = parse('UNESCO', dataSchema, await getJson(fetchImpl, 'UNESCO', `${UIS_BASE}/data/indicators?${query}`));
  const byId = new Map(origins.map((o) => [o.indicator, o]));
  const usable = records.filter((r) => r.geoUnit === destination && r.value !== null && r.value > 0 && byId.has(r.indicatorId));
  const perYear = new Map<number, number>();
  for (const r of usable) perYear.set(r.year, (perYear.get(r.year) ?? 0) + 1);
  const most = Math.max(0, ...perYear.values());
  const year = [...perYear].filter(([, n]) => n >= most / 2).map(([y]) => y).sort((a, b) => b - a)[0] ?? null;
  return {
    year,
    origins: usable.filter((r) => r.year === year).map((r) => ({ code: byId.get(r.indicatorId)!.code, name: byId.get(r.indicatorId)!.name, students: Math.round(r.value!) })).sort((a, b) => b.students - a.students),
  };
}

const worldBank = z.tuple([z.unknown(), z.array(z.object({ country: z.object({ id: z.string(), value: z.string() }), countryiso3code: z.string(), date: z.string(), value: z.number().nullable() }))]);

/** The newest national income per person of every country. */
export async function incomesPerCapita(fetchImpl: typeof fetch) {
  const [, rows] = parse('World Bank', worldBank, await getJson(fetchImpl, 'World Bank', WORLD_BANK_URL));
  return rows.filter((r) => r.value !== null && r.countryiso3code.length === 3).map((r) => ({ code: r.countryiso3code, short: r.country.id, name: r.country.value, value: r.value!, year: Number(r.date) }));
}
