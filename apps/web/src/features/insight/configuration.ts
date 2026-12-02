import { RECOMMENDATION_OBJECTIVE_INFO, type RecommendationObjective } from '@mp/shared';
import type { MarketRecommendationDto } from '@mp/types';

/** A recommendation as the two-location discovery form: where to run, what it is about, the intake and why. */
export interface RecommendedConfiguration {
  runLocations: string;
  aboutLocations: string;
  intake: string;
  context: string;
}

export function configurationFor(r: Pick<MarketRecommendationDto, 'destination' | 'cities' | 'intake' | 'markets'>, countries: string[]): RecommendedConfiguration {
  const intake = r.intake.name.replace(/\s*\((main|limited)\)/i, '').trim();
  return {
    runLocations: countries.join(', '),
    // The destination, and its city with the most available listings.
    aboutLocations: [r.destination, r.cities[0]?.city].filter(Boolean).join(', '),
    intake: intake.slice(0, 60),
    context: `Recommended for the ${intake} intake in ${r.destination} (typical window${r.intake.status === 'placeholder' ? ', unverified' : ''}). Source countries chosen from UNESCO student figures${r.markets.studentYear ? ` (${r.markets.studentYear})` : ''} and World Bank income per person.`.slice(0, 600),
  };
}

export const discoveryHref = (objective: RecommendationObjective, c: RecommendedConfiguration) =>
  `${RECOMMENDATION_OBJECTIVE_INFO[objective].href}?${new URLSearchParams({ run: c.runLocations, about: c.aboutLocations, intake: c.intake, context: c.context }).toString()}`;

/** The configuration carried in a discovery page's address, if any. */
export function configurationFromQuery(search: string): Partial<RecommendedConfiguration> | null {
  const q = new URLSearchParams(search);
  const run = q.get('run');
  if (!run) return null;
  return { runLocations: run.slice(0, 400), aboutLocations: (q.get('about') ?? '').slice(0, 400), intake: (q.get('intake') ?? '').slice(0, 60), context: (q.get('context') ?? '').slice(0, 600) };
}
