import type { Types } from 'mongoose';
import { FLOW_SOURCE, INCOME_SOURCE, INSIGHT_PROVIDER_LABEL, provenanceNote, RECOMMENDATION_LIMITS, SOURCE_MARKETS_LABEL, type InsightProvenance } from '@mp/shared';
import type { AboutPlace } from '../objectives/targeting';
import { SourceMarketService } from '../market-flows/flows.service';
import { countryId, InsightQueryService } from './query.service';

/**
 * Insight figures as evidence for opportunity discovery, in every objective. Only aggregates are used (never a
 * single property), each with where and when it was captured and whether it was stale at the time.
 */

export interface InsightOpportunityEvidence {
  label: string;
  kind: 'IVYHUTS';
  note: string;
  refModel: string | null;
  refId: string | null;
  url: string | null;
  provenance: InsightProvenance[];
}

export const INSIGHT_NOT_DEMAND = 'Listed inventory and asking prices, not student demand or intake.';

/** Loaded once per discovery run. Null when the integration is off or nothing has been synchronized. Public figures come from the cache only. */
export async function loadInsightMarket(org: Types.ObjectId) {
  const market = await new InsightQueryService().market(org);
  if (!market) return null;
  const flows = new SourceMarketService(null);
  const countries = [...new Set(market.intakeRecords().map((r) => r.country).filter((c): c is string => Boolean(c)))];
  const found = await Promise.all(countries.map(async (c) => [countryId(c), await flows.markets(c)] as const));
  return Object.assign(market, { sources: new Map(found.filter(([, m]) => m.available)) });
}
export type LoadedInsightMarket = NonNullable<Awaited<ReturnType<typeof loadInsightMarket>>>;

/** The recommended source countries of a destination, as evidence. */
function sourceEvidence(market: LoadedInsightMarket, place: AboutPlace): InsightOpportunityEvidence | null {
  const found = place.country ? market.sources.get(countryId(place.country)) : undefined;
  const top = found?.markets.filter((m) => m.recommended).sort((a, b) => a.incomeRank! - b.incomeRank!) ?? [];
  if (!found || !top.length) return null;
  return {
    label: SOURCE_MARKETS_LABEL, kind: 'IVYHUTS', refModel: 'PublicStudentFlow', refId: found.destinationCode, url: 'https://databrowser.uis.unesco.org/', provenance: [],
    note: `Recommended source countries for ${place.country}: ${top.map((m) => `${m.country} (${m.students.toLocaleString('en')} students there in ${found.studentYear}; income per person US$${Math.round(m.incomePerCapita!).toLocaleString('en')})`).join(', ')}. Chosen by income among the ${RECOMMENDATION_LIMITS.topSenders} largest senders. Sources: ${FLOW_SOURCE}; ${INCOME_SOURCE}.`,
  };
}

export function insightEvidence(market: LoadedInsightMarket | null, place: AboutPlace) {
  if (!market) return null;
  const facts = market.forPlace({ scope: place.scope, country: place.country, city: place.city ?? (place.scope === 'city' ? place.name : null) }).slice(0, 3);
  const sources = sourceEvidence(market, place);
  if (!facts.length) return { evidence: null, sources, stale: false, metrics: [], missing: [`${INSIGHT_PROVIDER_LABEL} has no figures for ${place.name}.`] };
  const stale = facts.some((f) => f.provenance.stale);
  const evidence: InsightOpportunityEvidence = {
    label: INSIGHT_PROVIDER_LABEL, kind: 'IVYHUTS', refModel: 'InsightRecord', refId: facts[0]!.provenance.recordKey.slice(0, 200), url: null,
    note: `${facts.map((f) => f.text).join(' ')} Source: ${provenanceNote(facts[0]!.provenance)}. ${INSIGHT_NOT_DEMAND}`,
    provenance: facts.map((f) => f.provenance),
  };
  return {
    evidence, sources, stale,
    metrics: facts.filter((f) => f.metric).map((f) => ({ label: `${f.metric!.label} (${provenanceNote(f.provenance)})`, value: f.metric!.unit && f.metric!.unit !== 'items' ? `${f.metric!.unit}${f.metric!.value}` : String(f.metric!.value) })),
    missing: stale ? [`The ${INSIGHT_PROVIDER_LABEL} figures for ${place.name} are stale.`] : [],
  };
}
