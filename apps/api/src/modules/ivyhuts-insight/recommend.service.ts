import type { Types } from 'mongoose';
import { FLOW_CAVEAT, FLOW_SOURCE, INCOME_SOURCE, INSIGHT_CAVEAT, RECOMMENDATION_LIMITS, type RecommendationObjective } from '@mp/shared';
import type { MarketRecommendationDto, MarketIntakeDto, MarketReportDto, MarketRecommendationsDto } from '@mp/types';
import { Errors } from '../../lib/errors';
import type { SourceMarketService, SourceMarkets } from '../market-flows/flows.service';
import { countryId, InsightQueryService, type InsightMarket } from './query.service';

/**
 * Recommendations from data: destinations whose intake is near and that have listed accommodation, with the source
 * countries to reach there. Deterministic; nothing is created, scheduled or spent by recommending.
 */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Months until the next time `month` comes round; the current month counts as a year away (its intake has begun). */
const monthsUntil = (month: number, now: number) => ((month - now + 12) % 12) || 12;

export function intakeTiming(row: Record<string, unknown>, today: Date): MarketIntakeDto | null {
  const months = (v: unknown) => (Array.isArray(v) ? v.filter((m): m is number => Number.isInteger(m) && m >= 1 && m <= 12) : []);
  const startMonths = months(row.startMonths);
  if (!startMonths.length) return null;
  const now = today.getUTCMonth() + 1;
  const applicationMonths = months(row.applicationMonths);
  return {
    name: String(row.intakeName ?? ''), startMonths, applicationMonths, monthsToStart: Math.min(...startMonths.map((m) => monthsUntil(m, now))), applicationsOpen: applicationMonths.includes(now),
    status: String(row.status ?? 'placeholder'), note: typeof row.note === 'string' ? row.note : null, lastUpdatedAt: typeof row.lastUpdatedAt === 'string' ? row.lastUpdatedAt : null,
  };
}

const isNear = (i: MarketIntakeDto) => i.applicationsOpen || i.monthsToStart <= RECOMMENDATION_LIMITS.nearMonths;
/** The intake to act on: one that starts soon, then one that can be applied for now, then the soonest. */
const startsSoon = (i: MarketIntakeDto) => i.monthsToStart <= RECOMMENDATION_LIMITS.nearMonths;
const urgency = (a: MarketIntakeDto, b: MarketIntakeDto) => Number(startsSoon(b)) - Number(startsSoon(a)) || (startsSoon(a) ? a.monthsToStart - b.monthsToStart : Number(b.applicationsOpen) - Number(a.applicationsOpen) || a.monthsToStart - b.monthsToStart);
export const intakeLabel = (name: string) => name.replace(/\s*\((main|limited)\)/i, '').trim();

function topics(destination: string, city: string | null, intake: string, sources: string[]): Record<RecommendationObjective, string> {
  const where = city ?? destination;
  const from = sources.length ? sources.join(' and ') : 'abroad';
  return {
    blogs: `How to find student accommodation in ${where} before the ${intake} intake`,
    videos: `Moving to ${where} for the ${intake} intake: what to sort first`,
    ugc: `A student’s room search in ${where} before the ${intake} intake`,
    linkedin: `${where}: what families in ${from} should know before the ${intake} intake`,
    meta: `${where} rooms for the ${intake} intake, shown to people in ${from}`,
    google: `${where} student accommodation searches ahead of the ${intake} intake, from ${from}`,
  };
}

const startText = (i: MarketIntakeDto) => `${i.startMonths.map((m) => MONTHS[m - 1]).join(' or ')} (in about ${i.monthsToStart} month${i.monthsToStart === 1 ? '' : 's'})`;

export class RecommendationService {
  private readonly query = new InsightQueryService();
  constructor(private readonly flows: SourceMarketService) {}

  private destinations(market: InsightMarket, today: Date) {
    const grouped = new Map<string, { name: string; intakes: MarketIntakeDto[] }>();
    for (const r of market.intakeRecords()) {
      const timing = intakeTiming(r.data, today);
      if (!timing || !r.country) continue;
      const g = grouped.get(countryId(r.country)) ?? { name: r.country, intakes: [] };
      g.intakes.push(timing);
      grouped.set(countryId(r.country), g);
    }
    return [...grouped.values()].map((g) => ({ ...g, intakes: g.intakes.sort(urgency), inventory: market.countryInventory(g.name), cities: market.topCities(g.name, 3) }));
  }

  async list(org: Types.ObjectId, today = new Date()): Promise<MarketRecommendationsDto> {
    const base = { asOf: today.toISOString(), caveats: [FLOW_CAVEAT, INSIGHT_CAVEAT] };
    const market = await this.query.market(org);
    if (!market) return { ...base, connected: false, reason: await this.query.unavailableReason(org), items: [] };
    if (!market.intakeRecords().length) return { ...base, connected: true, reason: 'No intake dates have been synchronized from Ivyhuts Insight yet. Synchronize the “Intake dates” dataset.', items: [] };
    // Only destinations where there is something to offer.
    const ranked = this.destinations(market, today)
      .filter((d) => (d.inventory?.available ?? 0) > 0)
      .sort((a, b) => Number(isNear(b.intakes[0]!)) - Number(isNear(a.intakes[0]!)) || urgency(a.intakes[0]!, b.intakes[0]!) || b.inventory!.available! - a.inventory!.available!)
      .slice(0, RECOMMENDATION_LIMITS.destinations);
    if (!ranked.length) return { ...base, connected: true, reason: 'No destination with intake dates currently has available listings.', items: [] };

    const items = await Promise.all(ranked.map(async (d): Promise<MarketRecommendationDto> => {
      const intake = d.intakes[0]!;
      const markets = await this.flows.markets(d.name);
      const recommended = markets.markets.filter((m) => m.recommended).sort((a, b) => a.incomeRank! - b.incomeRank!);
      const city = d.cities[0]?.city ?? null;
      const inventory = d.inventory!;
      const reasons = [
        `${intake.name} intake in ${d.name} starts in ${startText(intake)}${intake.applicationsOpen ? '; applications are typically open now' : ''}${intake.status === 'placeholder' ? ' (unverified typical window)' : ''}.`,
        `${inventory.available} listed items are available in ${d.name}${city ? `, most in ${d.cities.map((c) => c.city).join(', ')}` : ''}${inventory.stale ? ' (stale figures)' : ''}.`,
        ...recommended.map((m) => `${m.country}: ${m.students.toLocaleString('en')} students in ${d.name} (${markets.studentYear}); income per person US$${Math.round(m.incomePerCapita!).toLocaleString('en')} (${m.incomeYear}), number ${m.incomeRank} by income among the ${RECOMMENDATION_LIMITS.topSenders} largest senders.`),
      ];
      return {
        destination: d.name, destinationCode: markets.destinationCode, near: isNear(intake), intake, inventory, cities: d.cities,
        markets: { available: markets.available, reason: markets.reason, studentYear: markets.studentYear, recommended },
        reasons, topics: topics(d.name, city, intakeLabel(intake.name), recommended.map((m) => m.country)),
      };
    }));
    return { ...base, connected: true, reason: null, items };
  }

  /** Everything behind one destination's recommendation, with every source country to choose from. */
  async report(org: Types.ObjectId, destination: string, today = new Date()): Promise<MarketReportDto> {
    const market = await this.query.market(org);
    const d = market && this.destinations(market, today).find((x) => countryId(x.name) === countryId(destination));
    if (!market || !d) throw Errors.notFound('Destination with intake dates');
    const m: SourceMarkets = await this.flows.markets(d.name);
    return {
      destination: d.name, destinationCode: m.destinationCode, intakes: d.intakes, cities: market.topCities(d.name, 8), studentYear: m.studentYear, totalStudents: m.totalStudents, markets: m.markets, reason: m.reason,
      sources: [
        { title: FLOW_SOURCE, url: 'https://databrowser.uis.unesco.org/' },
        { title: INCOME_SOURCE, url: 'https://data.worldbank.org/indicator/NY.GNP.PCAP.CD' },
      ],
      caveats: [FLOW_CAVEAT, INSIGHT_CAVEAT],
    };
  }
}
