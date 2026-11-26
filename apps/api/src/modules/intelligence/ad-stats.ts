import type { AdStatsDto } from '@mp/types';
import type { CompetitorAd } from './models';

type StatAd = Pick<CompetitorAd, 'platforms' | 'format' | 'languages' | 'captions' | 'titles' | 'isActive' | 'startedAt'>;

const top = (m: Map<string, number>, n = 8) =>
  [...m.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([key, count]) => ({ key, count }));
const bump = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1);

/** Looks like a bare domain ("example.com"); Meta usually shows the destination domain as the link caption. */
export const captionDomain = (c: string): string | null => {
  const v = c.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0] ?? '';
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v) ? v : null;
};

/** Deterministic statistics over stored ads. No AI, no estimation: counts of what was observed. */
export function computeAdStats(ads: StatAd[]): AdStatsDto {
  const platform = new Map<string, number>();
  const format = new Map<string, number>();
  const language = new Map<string, number>();
  const domains = new Map<string, number>();
  const headlines = new Map<string, number>();
  const months = new Map<string, number>();
  let active = 0;
  let inactive = 0;
  let unknown = 0;
  let oldest: Date | null = null;
  let newest: Date | null = null;
  for (const a of ads) {
    if (a.isActive === true) active += 1;
    else if (a.isActive === false) inactive += 1;
    else unknown += 1;
    for (const p of a.platforms) bump(platform, p);
    bump(format, a.format);
    for (const l of a.languages) bump(language, l);
    for (const d of new Set(a.captions.map(captionDomain).filter((x): x is string => Boolean(x)))) bump(domains, d);
    const h = a.titles[0]?.trim();
    if (h) bump(headlines, h);
    if (a.startedAt) {
      bump(months, a.startedAt.toISOString().slice(0, 7));
      if (!oldest || a.startedAt < oldest) oldest = a.startedAt;
      if (!newest || a.startedAt > newest) newest = a.startedAt;
    }
  }
  return {
    total: ads.length,
    active,
    inactive,
    unknownStatus: unknown,
    byPlatform: top(platform),
    byFormat: top(format),
    byLanguage: top(language),
    captionDomains: top(domains),
    repeatedHeadlines: top(new Map([...headlines].filter(([, n]) => n > 1))),
    byMonth: [...months.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-18).map(([month, started]) => ({ month, started })),
    oldestStart: oldest ? (oldest as Date).toISOString() : null,
    newestStart: newest ? (newest as Date).toISOString() : null,
  };
}
