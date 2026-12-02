import { RECOMMENDATION_LIMITS } from '@mp/shared';
import type { SourceMarketDto } from '@mp/types';
import type { Logger } from '../../lib/logger';
import { countryCode } from '../objectives/targeting';
import { PublicIncomeModel, PublicStudentFlowModel, type PublicIncome, type PublicStudentFlow } from './models';
import { destinationFlows, incomesPerCapita, ORIGIN_MATCHING_VERSION, originIndicators, type OriginIndicator } from './public-data';

const FRESH_MS = RECOMMENDATION_LIMITS.refreshDays * 86_400_000;
const fresh = (d: Date | undefined | null) => Boolean(d) && Date.now() - new Date(d!).getTime() < FRESH_MS;

const NAMES: Record<string, string> = { HK: 'Hong Kong', MO: 'Macao', MM: 'Myanmar', PS: 'Palestine' };
const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
/** A short country name that the rest of the platform recognises as a country. */
const shortName = (short: string | undefined, fallback: string) => (short ? (NAMES[short] ?? regions.of(short) ?? fallback) : fallback);

export interface SourceMarkets {
  available: boolean;
  reason: string | null;
  destinationCode: string;
  studentYear: number | null;
  totalStudents: number;
  /** Every source country, largest first. */
  markets: SourceMarketDto[];
}

const none = (reason: string, destinationCode = ''): SourceMarkets => ({ available: false, reason, destinationCode, studentYear: null, totalStudents: 0, markets: [] });

/**
 * Ranks the countries a destination's students come from: among the largest senders, by national income per person.
 * Every other sender stays in the list so a person can choose it instead.
 */
export function rankMarkets(flow: Pick<PublicStudentFlow, 'destination' | 'year' | 'origins'>, income: PublicIncome['rows']): SourceMarkets {
  const byCode = new Map(income.map((r) => [r.code, r]));
  const markets: SourceMarketDto[] = flow.origins.filter((o) => o.code !== flow.destination).sort((a, b) => b.students - a.students).map((o, i) => {
    const w = byCode.get(o.code);
    return { country: shortName(w?.short, o.name), code: o.code, students: o.students, incomePerCapita: w?.value ?? null, incomeYear: w?.year ?? null, inTopSenders: i < RECOMMENDATION_LIMITS.topSenders, incomeRank: null, recommended: false };
  });
  markets.filter((m) => m.inTopSenders && m.incomePerCapita !== null).sort((a, b) => b.incomePerCapita! - a.incomePerCapita!).forEach((m, i) => {
    m.incomeRank = i + 1;
    m.recommended = i < RECOMMENDATION_LIMITS.recommended;
  });
  return { available: markets.length > 0, reason: markets.length ? null : 'UNESCO reports no students by country of origin for this destination.', destinationCode: flow.destination, studentYear: flow.year, totalStudents: markets.reduce((n, m) => n + m.students, 0), markets };
}

const inflight = new Map<string, Promise<unknown>>();
function once<T>(key: string, run: () => Promise<T>): Promise<T> {
  const running = inflight.get(key) as Promise<T> | undefined;
  if (running) return running;
  const p = run().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

let indicators: { at: number; value: OriginIndicator[] } | null = null;

/** Reads the cached public figures, asking the services again only when they are old and asking is allowed. */
export class SourceMarketService {
  constructor(private readonly fetchImpl: typeof fetch | null, private readonly logger?: Logger) {}

  private warn(e: unknown) {
    this.logger?.warn({ err: { message: (e as Error).message } }, 'Public market figures were not refreshed');
  }

  private async income(): Promise<PublicIncome['rows']> {
    const cached = await PublicIncomeModel.findOne({ key: 'gni' }).lean<PublicIncome>();
    if (fresh(cached?.fetchedAt) || !this.fetchImpl) return cached?.rows ?? [];
    return once('income', async () => {
      try {
        const rows = await incomesPerCapita(this.fetchImpl!);
        await PublicIncomeModel.updateOne({ key: 'gni' }, { $set: { rows, fetchedAt: new Date() } }, { upsert: true });
        return rows;
      } catch (e) {
        this.warn(e);
        return cached?.rows ?? [];
      }
    });
  }

  private async flow(destination: string): Promise<PublicStudentFlow | null> {
    const cached = await PublicStudentFlowModel.findOne({ destination }).lean<PublicStudentFlow>();
    // Figures matched the old way are incomplete: they are never used, only replaced.
    const current = cached?.matching === ORIGIN_MATCHING_VERSION ? cached : null;
    if (fresh(current?.fetchedAt) || !this.fetchImpl) return current;
    return once(`flow:${destination}`, async () => {
      try {
        if (!indicators || Date.now() - indicators.at > 86_400_000) indicators = { at: Date.now(), value: await originIndicators(this.fetchImpl!) };
        const data = await destinationFlows(this.fetchImpl!, destination, indicators.value);
        return await PublicStudentFlowModel.findOneAndUpdate({ destination }, { $set: { ...data, matching: ORIGIN_MATCHING_VERSION, fetchedAt: new Date() } }, { upsert: true, returnDocument: 'after' }).lean<PublicStudentFlow>();
      } catch (e) {
        this.warn(e);
        return current;
      }
    });
  }

  /** Where the students of a destination (by English country name) come from. */
  async markets(destination: string): Promise<SourceMarkets> {
    const short = countryCode(destination);
    if (!short) return none('This destination is not recognised as a country.');
    const income = await this.income();
    const code = income.find((r) => r.short === short)?.code;
    if (!code) return none('World Bank figures are not available right now.');
    const flow = await this.flow(code);
    if (!flow) return none('UNESCO student figures are not available for this destination right now.', code);
    return rankMarkets(flow, income);
  }

  /** Drops the in-memory indicator list (tests). */
  static reset() {
    indicators = null;
    inflight.clear();
  }
}
