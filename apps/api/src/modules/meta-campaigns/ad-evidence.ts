import type { Types } from 'mongoose';
import type { MetaRunLocation } from '@mp/shared';
import { CompetitorAdModel, type Competitor, type CompetitorAd } from '../intelligence/models';
import { cleanExcerpt } from '../research/providers';
import { countryCode } from '../objectives/targeting';
import type { MetaEvidence } from './models';

type Ad = Pick<CompetitorAd, 'competitorId' | 'titles' | 'bodies' | 'descriptions' | 'captions' | 'platforms' | 'isActive' | 'libraryUrl'>;
export interface AdLibrary {
  competitors: Competitor[];
  ads: Ad[];
}

const MAX_ADS = 1000;
const SAMPLES = 2;

/** The stored Meta Ad Library ads of confirmed competitors, most recently seen first. Nothing is fetched from Meta here. */
export async function loadAdLibrary(org: Types.ObjectId, competitors: Competitor[]): Promise<AdLibrary> {
  const ads = competitors.length
    ? await CompetitorAdModel.find({ organizationId: org, competitorId: { $in: competitors.map((c) => c._id) } }, { competitorId: 1, titles: 1, bodies: 1, descriptions: 1, captions: 1, platforms: 1, isActive: 1, libraryUrl: 1 }).sort({ lastSeenAt: -1 }).limit(MAX_ADS).lean<Ad[]>()
    : [];
  return { competitors, ads };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const textOf = (a: Ad) => [...a.titles, ...a.bodies, ...a.descriptions, ...(a.captions ?? [])].join(' \n ');
const sample = (a: Ad) => cleanExcerpt(a.titles[0] || a.bodies[0] || '', 90).text.trim();

/**
 * What the collected ads show about one place (`null`: all listings, so every ad is relevant). Counts, examples and a link
 * are recorded public data. The library never shows spend or results, and the country an individual ad reached is not stored.
 */
export function adLibraryEvidence(library: AdLibrary, place: string | null, runIn: MetaRunLocation[]): { evidence: MetaEvidence | null; score: number; missing: string[] } {
  const { competitors, ads } = library;
  if (!ads.length) {
    const noPage = competitors.filter((c) => !c.adLibraryPageIds?.length).map((c) => c.name);
    const next = !competitors.length ? '' : noPage.length ? ` Add the Facebook page id of ${noPage.slice(0, 5).join(', ')} in Competitor Intelligence (Edit, then Find page), then collect ads.` : ' Collect ads for them in Competitor Intelligence.';
    return { evidence: null, score: 0, missing: [`No Meta Ad Library ads have been collected for tracked competitors.${next}`] };
  }
  const mention = place ? new RegExp(`(^|[^\\p{L}\\p{N}])${escape(place)}($|[^\\p{L}\\p{N}])`, 'iu') : null;
  const matched = mention ? ads.filter((a) => mention.test(textOf(a))) : [];
  const shown = matched.length ? matched : ads;
  const nameOf = (id: Types.ObjectId) => competitors.find((c) => String(c._id) === String(id))?.name ?? 'Competitor';
  const perCompetitor = new Map<string, number>();
  for (const a of shown) perCompetitor.set(nameOf(a.competitorId), (perCompetitor.get(nameOf(a.competitorId)) ?? 0) + 1);
  const names = [...perCompetitor].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, n]) => `${name} (${n})`).join(', ');
  const examples = [...new Set(shown.map(sample).filter(Boolean))].slice(0, SAMPLES);
  const platforms = [...new Set(shown.flatMap((a) => a.platforms.map((p) => p.toLowerCase())))].slice(0, 5);

  // The countries each competitor's collection searched. None listed means every country.
  const withAds = competitors.filter((c) => ads.some((a) => String(a.competitorId) === String(c._id)));
  const everywhere = withAds.some((c) => !c.adCountries?.length);
  const searched = [...new Set(withAds.flatMap((c) => (c.adCountries ?? []).map((x) => x.toUpperCase())))];
  const missing: string[] = [];
  const uncovered = everywhere
    ? []
    : runIn.filter((r) => {
        const code = r.type === 'COUNTRY' ? countryCode(r.value) : null;
        return code !== null && !searched.includes(code);
      }).map((r) => r.value);
  if (uncovered.length) missing.push(`Competitor ads were not collected for ${uncovered.join(', ')}, where the ads will run.`);
  if (mention && !matched.length) missing.push(`No collected competitor ad mentions ${place}.`);

  const subject = !place ? `${ads.length} collected ads` : matched.length ? `${matched.length} of ${ads.length} collected ads mention ${place}` : `${ads.length} collected ads, none mentioning ${place}`;
  const note = [
    `${subject} (${shown.filter((a) => a.isActive === true).length} active): ${names}.`,
    platforms.length ? `Platforms: ${platforms.join(', ')}.` : '',
    examples.length ? `Examples: ${examples.map((e) => `“${e}”`).join('; ')}.` : '',
    `Collection countries: ${everywhere ? 'all' : searched.join(', ')}. Meta returns commercial ads mainly for the EU and UK. The library does not show spend or results.`,
  ].filter(Boolean).join(' ');
  return { evidence: { label: 'Meta Ad Library', kind: 'AD_LIBRARY', note, refModel: 'Competitor', refId: String(shown[0]!.competitorId), url: shown[0]!.libraryUrl }, score: matched.length ? 2 : 1, missing };
}
