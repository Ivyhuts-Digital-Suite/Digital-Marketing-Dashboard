import { ALL_LISTINGS, aboutLabel, runInLabel, type RunLocation, type TargetedPlace } from '@mp/shared';
import type { InsightLocationsDto } from '@mp/types';

/** The two locations of opportunity discovery, shared by every objective. */

const norm = (s: string) => s.trim().toLowerCase();

/** English country names (and common short forms) to ISO codes, from the runtime's own region data. */
const COUNTRY_CODES: ReadonlyMap<string, string> = (() => {
  const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const codes = new Map<string, string>();
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  for (const a of letters) {
    for (const b of letters) {
      const name = names.of(`${a}${b}`);
      if (name && !codes.has(norm(name))) codes.set(norm(name), `${a}${b}`);
    }
  }
  for (const [alias, code] of [['uk', 'GB'], ['great britain', 'GB'], ['england', 'GB'], ['usa', 'US'], ['us', 'US'], ['uae', 'AE']] as const) codes.set(alias, code);
  return codes;
})();

export const countryCode = (name: string) => COUNTRY_CODES.get(norm(name)) ?? null;

export interface AboutPlace {
  scope: 'country' | 'city' | 'university' | 'all';
  name: string;
  country: string | null;
  city: string | null;
  university: string | null;
}

const allPlace = (): AboutPlace => ({ scope: 'all', name: ALL_LISTINGS, country: null, city: null, university: null });

const unique = (values: string[]) => [...new Map(values.map((v) => [norm(v), v.trim()])).values()];

/**
 * Decides whether each named place is a country, a city or a university. The Ivyhuts location data decides when it knows
 * the name; otherwise a university is recognised by its name, a country by the region list, and anything else is a city.
 */
export function classifyAbout(names: string[], ivyhuts: InsightLocationsDto | null): AboutPlace[] {
  const places = unique(names).map((name): AboutPlace => {
    const key = norm(name);
    const same = (x: { name: string }) => norm(x.name) === key;
    const university = ivyhuts?.universities.find(same);
    if (university) return { scope: 'university', name, country: university.country, city: null, university: name };
    if (ivyhuts?.countries.some(same)) return { scope: 'country', name, country: name, city: null, university: null };
    const city = ivyhuts?.cities.find(same);
    if (city) return { scope: 'city', name, country: city.country || null, city: name, university: null };
    if (/universit|college|institute|school of/i.test(name)) return { scope: 'university', name, country: null, city: null, university: name };
    if (countryCode(name)) return { scope: 'country', name, country: name, city: null, university: null };
    return { scope: 'city', name, country: null, city: name, university: null };
  });
  // A single named country is the country of any city or university whose own country is unknown.
  const countries = places.filter((p) => p.scope === 'country');
  const single = countries.length === 1 ? countries[0]!.name : null;
  return places.map((p) => ({ ...p, country: p.country ?? single }));
}

/** Where the output runs: a country or a city. */
export const classifyRunIn = (names: string[], ivyhuts: InsightLocationsDto | null): RunLocation[] =>
  unique(names).map((value) => ({ type: countryCode(value) || ivyhuts?.countries.some((c) => norm(c.name) === norm(value)) ? 'COUNTRY' : 'CITY', value }));

export interface DiscoveryInput {
  runLocations: string[];
  aboutLocations: string[];
  intake?: string | null | undefined;
  context?: string | null | undefined;
}

/** The places the ideas are about, where they run, and the target as it is stored with each idea. */
export function resolveTarget<T extends DiscoveryInput>(input: T, ivyhuts: InsightLocationsDto | null) {
  const allListings = input.aboutLocations.length === 0;
  const places = allListings ? [allPlace()] : classifyAbout(input.aboutLocations, ivyhuts);
  const named = (scope: AboutPlace['scope']) => places.filter((p) => p.scope === scope).map((p) => p.name);
  const target = { ...input, countries: named('country'), cities: named('city'), universities: named('university'), intake: input.intake ?? null, context: input.context ?? null };
  return { allListings, places, runIn: classifyRunIn(input.runLocations, ivyhuts), target };
}

// ── Wording for ideas about all listings ─────────────────────────────────────

const DESTINATIONS = 'Ivyhuts destinations';

/** Whether a topic template fits this place. All listings take every template that is not only about one university. */
export const appliesTo = (scopes: readonly string[], place: AboutPlace) => (place.scope === 'all' ? scopes.some((s) => s !== 'university') : scopes.includes(place.scope));

/** The words that replace {place} in a title or hook. */
export const placeWords = (template: string, place: AboutPlace) => (place.scope !== 'all' || template.startsWith('{place}') ? place.name : DESTINATIONS);

/** A search phrase template. A phrase about all listings names no destination. */
export const phraseTemplate = (template: string, place: AboutPlace) => (place.scope === 'all' ? template.replace(/(?:\b(?:in|to|near) )?\{place\}/g, 'abroad') : template);

/** What the Ivyhuts location data says about the listings as a whole. A listing request covers only a few cities. */
export function listingsCoverage(ivyhuts: InsightLocationsDto | null) {
  if (!ivyhuts?.cities.length) return null;
  return {
    note: `No place was named, so this is about every listing. Ivyhuts location data covers ${ivyhuts.cities.length} cities in ${ivyhuts.countries.length} countries.`,
    metrics: [{ label: 'Cities covered', value: String(ivyhuts.cities.length) }, { label: 'Countries covered', value: String(ivyhuts.countries.length) }],
  };
}

export const ALL_LISTINGS_NO_INTAKE = 'Intake dates differ by country, so none is matched to an idea about all listings.';

// ── After an opportunity is chosen ───────────────────────────────────────────

/** The subject of research and search phrases. */
export const subjectWords = (o: TargetedPlace) => (o.allListings ? DESTINATIONS : (o.university ?? o.city ?? o.country ?? ''));

/** Where the audience is: the first place the output runs, or the subject for records made before the two were separate. */
export function audienceWhere(o: TargetedPlace): { country: string | undefined; city: string | undefined } {
  const run = o.runIn?.[0];
  if (!run) return { country: o.country ?? undefined, city: o.city ?? undefined };
  return run.type === 'COUNTRY' ? { country: run.value, city: undefined } : { country: undefined, city: run.value };
}

export const marketLabel = (o: TargetedPlace) => (o.runIn?.length ? `Runs in ${runInLabel(o)}; about ${aboutLabel(o)}` : aboutLabel(o));

/** Both locations, as facts for a prompt. */
export const targetFacts = (o: TargetedPlace) => ({ runsIn: runInLabel(o) || null, about: aboutLabel(o) || null });

export const TARGET_RULE = 'The opportunity names where the output runs ("runsIn": where its audience is) and what it is about ("about": the destination or listings). Keep the two apart. When "about" is "All Ivyhuts listings", cover Ivyhuts accommodation as a whole and do not make one destination the subject.';
