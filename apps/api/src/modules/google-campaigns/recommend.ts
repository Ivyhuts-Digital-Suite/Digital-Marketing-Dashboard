import type { Types } from 'mongoose';
import {
  adTextLength,
  GOOGLE_LIMITS,
  intentThemeKeywords,
  keywordProblem,
  negativeConflicts,
  normalizeKeyword,
  type GoogleAd,
  type GoogleAudience,
  type GoogleBudget,
  type GoogleConfiguration,
  type GoogleGrouping,
  type GoogleHistory,
  type GoogleKeyword,
  type GoogleLandingPage,
  type GoogleRecommendations,
  type MetaRecommendation,
} from '@mp/shared';
import { countryCode } from '../objectives/targeting';
import { clip, money, nothing, plus, sentences, slug } from '../meta-campaigns/recommend';
import { googleHistory, pastTerms, type PastTerm } from './data';
import type { GoogleCampaignPlan } from './models';
import { runInLabel, type TargetedPlace } from '@mp/shared';
import { SOURCE_MARKETS_LABEL } from '@mp/shared';

const DURATION_DAYS = 14;
const LEAD_TIME_DAYS = 3;
const MAX_KEYWORDS = 30;
/** Searches that rarely come from someone looking for a room. Offered as proposals; a person decides. */
const COMMON_NEGATIVES = ['job', 'jobs', 'vacancy', 'salary', 'internship', 'free'];

export interface GoogleRecommendInput {
  org: Types.ObjectId;
  today: string;
  title: string;
  opportunity: Record<string, unknown> | null;
  plan: GoogleCampaignPlan | null;
  accountCurrency: string | null;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const placeOf = (o: Record<string, unknown> | null) => ({ city: text(o?.city) || null, university: text(o?.university) || null, country: text(o?.country) || null, allListings: o?.allListings === true });
/** Where the ads run. Records made before the two locations were separate only name what the ads are about. */
const runPlaces = (o: Record<string, unknown> | null) => runInLabel((o ?? {}) as TargetedPlace) || placeName(o);
const placeName = (o: Record<string, unknown> | null) => {
  const p = placeOf(o);
  return p.university ?? p.city ?? p.country ?? '';
};
const titleCase = (s: string) => s.replace(/(^|\s)(\p{L})/gu, (_m, a: string, b: string) => `${a}${b.toUpperCase()}`);
/** What the data says about where students of the destination come from, if the opportunity recorded it. */
const sourceBasis = (o: Record<string, unknown> | null) => ((o?.evidence ?? []) as Array<{ label?: string; note?: string }>).filter((e) => e.label === SOURCE_MARKETS_LABEL && e.note).map((e) => e.note!);
const https = (u: string) => /^https:\/\/[^\s/@]+\.[^\s@]+/i.test(u);

function keywordRecommendation(i: GoogleRecommendInput, past: PastTerm[]): MetaRecommendation<GoogleKeyword[]> {
  if (!i.opportunity) return nothing('Select an opportunity first.');
  const s = i.plan?.strategy?.value;
  const url = s?.landingPageUrl ?? '';
  const out: GoogleKeyword[] = [];
  const seen = new Set<string>();
  const add = (k: Pick<GoogleKeyword, 'text' | 'intent' | 'funnel' | 'matchType' | 'topic' | 'source' | 'evidence'>) => {
    const key = normalizeKeyword(k.text);
    if (out.length >= MAX_KEYWORDS || seen.has(key) || keywordProblem(key)) return;
    seen.add(key);
    out.push({ ...k, text: key, id: `kw-${out.length + 1}`, market: s?.market.slice(0, 120) ?? '', language: '', destinationUrl: url, notes: '' });
  };
  // What already converted or drew clicks in this account comes first.
  const proven = past.filter((t) => t.clicks > 0).sort((a, b) => b.conversions - a.conversions || b.clicks - a.clicks).slice(0, 12);
  for (const t of proven) add({ text: t.text, intent: 'TRANSACTIONAL', funnel: 'CONVERSION', matchType: t.conversions > 0 ? 'EXACT' : 'PHRASE', topic: 'Past performers', source: 'ACCOUNT_HISTORY', evidence: `${t.clicks} clicks, ${Math.floor(t.conversions)} conversions, ${t.from} to ${t.to}` });
  const fromHistory = out.length;
  for (const k of intentThemeKeywords(placeOf(i.opportunity))) add({ ...k, source: 'INTENT_THEME', evidence: '' });
  for (const theme of s?.keywordThemes ?? []) add({ text: theme, intent: s!.searchIntent, funnel: s!.funnelStage, matchType: 'PHRASE', topic: 'Strategy themes', source: 'MANUAL', evidence: 'A keyword theme of the strategy' });
  if (!out.length) return nothing('The opportunity names no place and there is no strategy theme to start from.');
  return {
    value: out,
    basis: [
      fromHistory ? `${fromHistory} keywords or search terms that drew clicks in your own account come first.` : 'No past Google Ads keywords are on record.',
      'The rest are search-intent templates for the place, plus the strategy’s keyword themes. None carries search volume or cost data.',
      'Phrase match is proposed, exact only for terms that already converted.',
    ],
    needs: url ? [] : ['Add the landing page address to the strategy.'],
  };
}

function groupingRecommendation(i: GoogleRecommendInput): MetaRecommendation<GoogleGrouping> {
  const keywords = i.plan?.keywords?.value ?? [];
  if (!keywords.length) return nothing('Save the keywords first; they are grouped from them.');
  const buckets = new Map<string, GoogleKeyword[]>();
  for (const k of keywords) buckets.set(k.topic || k.intent, [...(buckets.get(k.topic || k.intent) ?? []), k]);
  const groups = [...buckets].slice(0, GOOGLE_LIMITS.adGroups).map(([topic, list], n) => ({
    key: `g-${n + 1}`, name: clip(titleCase(topic.toLowerCase()), 120), theme: clip(topic, 160), intent: list[0]!.intent, funnel: list[0]!.funnel, geo: runPlaces(i.opportunity).slice(0, 120), keywordIds: list.map((k) => k.id),
  }));
  const proposed = COMMON_NEGATIVES.map((t, n) => ({ id: `neg-${n + 1}`, text: t, matchType: 'PHRASE' as const, level: 'CAMPAIGN' as const, groupKey: '', reason: 'Usually not someone looking for a room.', source: 'MANUAL' as const }));
  const blocking = new Set(negativeConflicts(keywords, { groups, negatives: proposed }).map((c) => c.negativeId));
  return {
    value: { groups, negatives: proposed.filter((x) => !blocking.has(x.id)) },
    basis: ['One ad group per keyword topic, so one ad can answer all its searches.', 'The negative keywords are common ones for housing searches that block none of your keywords. Remove any that do not suit you.'],
    needs: [],
  };
}

function audienceRecommendation(i: GoogleRecommendInput): MetaRecommendation<GoogleAudience> {
  if (!i.opportunity) return nothing('Select an opportunity first.');
  const s = i.plan?.strategy?.value;
  const named = (s?.geographicTarget || runPlaces(i.opportunity)).split(/[,;]/).map((x) => x.trim()).filter(Boolean).slice(0, 10);
  return {
    value: {
      locations: named.map((value) => ({ type: countryCode(value) ? ('COUNTRY' as const) : ('CITY' as const), value: value.slice(0, 160), radiusKm: null, excluded: false, status: 'PROPOSED' as const })),
      presence: 'PRESENCE_OR_INTEREST', languages: ['English'], segments: [], excludedAgeRanges: [], excludedGenders: [], funnelStage: s?.funnelStage ?? 'CONVERSION', retargeting: '', notes: '',
    },
    basis: [
      s?.geographicTarget ? 'Locations come from the strategy’s geographic target.' : 'Locations are where the opportunity says the ads will run.',
      ...sourceBasis(i.opportunity),
      'People in or interested in a place are included, because students often search before they move there.',
      'English, because the ads are written in English.',
      'No age or gender exclusions or audience segments: housing advertising restricts them in some countries.',
    ],
    needs: named.length ? ['Check these are the places your searchers are in, which may differ from where the rooms are.'] : ['Add the locations to target.'],
  };
}

function budgetRecommendation(i: GoogleRecommendInput, h: GoogleHistory | null): MetaRecommendation<GoogleBudget> {
  const groups = i.plan?.grouping?.value.groups ?? [];
  const currency = h?.currency ?? i.accountCurrency ?? 'EUR';
  const startDate = plus(i.today, LEAD_TIME_DAYS);
  const endDate = plus(startDate, DURATION_DAYS - 1);
  const split = (groups.length ? groups : [{ key: 'all', name: 'Whole campaign' }]).slice(0, GOOGLE_LIMITS.allocations);
  const share = Math.floor(10_000 / split.length) / 100;
  const allocations = split.map((g, n) => ({ key: g.key, name: g.name, sharePct: n === 0 ? Math.round((100 - share * (split.length - 1)) * 100) / 100 : share }));
  const enough = h !== null && h.days >= GOOGLE_LIMITS.minHistoryDays && h.spendMinor > 0;
  const basis: string[] = [];
  const needs: string[] = [];
  const assumptions: string[] = [];
  const risks = ['Costs for these keywords and places are not known before launch.'];
  let amount = 0;
  let rationale = '';
  if (enough) {
    const average = h.spendMinor / 100 / h.days;
    const step = average < 100 ? 5 : average < 1000 ? 10 : 50;
    amount = Math.ceil(average / step) * step;
    basis.push(`Your Google Ads campaigns, ${h.from} to ${h.to}: ${money(h.spendMinor / 100, currency)} over ${h.days} days, an average of ${money(average, currency)} a day.`);
    if (h.leads >= GOOGLE_LIMITS.minConversions) basis.push(`Past cost per conversion: ${money(h.spendMinor / 100 / h.leads, currency)} (${h.leads} conversions).`);
    basis.push('The recommendation is your past daily average, rounded up. Google may spend up to twice it on one day.');
    rationale = `${money(amount, currency)} a day, in line with our own Google Ads average of ${money(average, currency)} a day from ${h.from} to ${h.to}.`;
    assumptions.push(`Future costs resemble those of ${h.from} to ${h.to}, which were not specific to these keywords.`);
    if (h.days < 30) risks.push(`The history is short: only ${h.days} days.`);
    if (h.to < plus(i.today, -60)) risks.push(`The newest results are from ${h.to}; costs may have changed since.`);
  } else {
    needs.push(h ? `Enter the amount: ${h.days} day(s) of Google Ads results are on record, and at least ${GOOGLE_LIMITS.minHistoryDays} are needed to recommend one.` : 'Enter the amount: no Google Ads spend is on record, so none can be recommended honestly.');
  }
  basis.push(`${DURATION_DAYS} days starting ${startDate} leaves time for review and approval.`);
  const scenarios = amount ? [{ name: 'Lower', budgetType: 'DAILY' as const, amount: Math.round(amount * 0.7), days: DURATION_DAYS }, { name: 'Higher', budgetType: 'DAILY' as const, amount: Math.round(amount * 1.5), days: DURATION_DAYS }] : [];
  return { value: { currency, budgetType: 'DAILY', amount, startDate, endDate, allocations, scenarios, rationale: rationale.slice(0, 1000), assumptions, risks, assumedMetrics: { cpc: null, ctrPct: null, conversionRatePct: null } }, basis, needs };
}

function landingRecommendation(i: GoogleRecommendInput): MetaRecommendation<GoogleLandingPage[]> {
  const s = i.plan?.strategy?.value;
  if (!s) return nothing('Save the search strategy first; the landing page plan is written from it.');
  if (!https(s.landingPageUrl)) return nothing('Add the landing page address (https) to the strategy. It is never guessed.');
  const place = placeName(i.opportunity);
  const page: GoogleLandingPage = {
    key: 'p-1', url: s.landingPageUrl, title: clip(place ? `Student accommodation in ${place}` : 'Landing page', 200), objective: clip(s.campaignGoal || s.businessObjective, 400), conversionAction: clip(s.conversionAction, 300), cta: s.goal === 'LEADS' ? 'Send an enquiry' : s.goal === 'SALES' ? 'Book now' : 'See the rooms',
    audienceAlignment: clip(s.audience, 500), intentAlignment: clip(`Answers ${s.searchIntent.toLowerCase()} searches${place ? ` about ${place}` : ''}.`, 500), relevance: clip(s.valueProposition || s.coreMessage, 500),
    requirements: [place ? `The main heading names ${place}.` : 'The main heading matches the search.', 'The enquiry or booking action is visible without scrolling.', 'The page states what the ads promise.', 'It loads and reads well on a phone.'], mobile: [], content: [],
  };
  return { value: [page], basis: ['The address, goal, conversion action, audience and value come from your strategy.', 'The requirements are what the page should do; check them on the page.'], needs: ['Tick the mobile checklist yourself after checking the page on a phone, then use “Check this page”.'] };
}

function adRecommendation(i: GoogleRecommendInput): MetaRecommendation<GoogleAd[]> {
  const s = i.plan?.strategy?.value;
  const groups = i.plan?.grouping?.value.groups ?? [];
  if (!s || !groups.length) return nothing('Save the strategy and the ad groups first; one ad is written for each group.');
  const keywords = i.plan?.keywords?.value ?? [];
  const url = i.plan?.landing?.value[0]?.url ?? s.landingPageUrl;
  const place = titleCase(placeName(i.opportunity));
  // Only whole texts that fit are used; nothing is cut in the middle.
  const fits = (list: string[], limit: number, max: number) => [...new Map(list.map((t) => t.trim().replace(/\s+/g, ' ')).filter((t) => t && adTextLength(t) <= limit).map((t) => [t.toLowerCase(), t])).values()].slice(0, max).map((t) => ({ text: t, pin: null }));
  const ads = groups.slice(0, GOOGLE_LIMITS.ads).map((g, n): GoogleAd => {
    const words = g.keywordIds.map((id) => keywords.find((k) => k.id === id)?.text ?? '').map(titleCase);
    const headlines = fits([...words.slice(0, 4), place && `Student Rooms in ${place}`, place && `Student Housing ${place}`, s.primaryService, s.offer.replace(/[.!]+$/, ''), 'Student Accommodation', 'Compare Student Housing', 'Find Your Room Early', 'Send an Enquiry Online'], GOOGLE_LIMITS.headlineChars, 10);
    const firstSentences = (v: string) => sentences([v], GOOGLE_LIMITS.descriptionChars);
    const descriptions = fits([firstSentences(s.valueProposition), firstSentences(s.coreMessage), place && `Browse student accommodation in ${place} and send an enquiry online.`, 'Compare rooms, check the details and send your enquiry online.'], GOOGLE_LIMITS.descriptionChars, GOOGLE_LIMITS.descriptionsMax);
    const path = slug(place).slice(0, GOOGLE_LIMITS.pathChars).replace(/-+$/, '');
    return { key: `ad-${n + 1}`, groupKey: g.key, name: clip(`${g.name} ad`, 120), headlines, descriptions, finalUrl: url, path1: 'students', path2: place ? path : '', claimsEvidence: '' };
  });
  return {
    value: ads,
    basis: ['One responsive search ad per ad group, with the group’s keywords as headlines.', 'Other texts come from your strategy and plain housing phrases that make no price, availability or guarantee claim.', 'Only whole texts within Google’s character limits are included.'],
    needs: https(url) ? [] : ['Add the final URL (https) for each ad.'],
  };
}

function configurationRecommendation(i: GoogleRecommendInput, h: GoogleHistory | null): MetaRecommendation<GoogleConfiguration> {
  const p = i.plan;
  const s = p?.strategy?.value;
  const groups = p?.grouping?.value.groups ?? [];
  const b = p?.budget?.value;
  const missing = [!s && 'strategy', !groups.length && 'ad groups', !b && 'budget', !p?.landing?.value.length && 'landing pages'].filter(Boolean);
  if (!s || !b || missing.length) return nothing(`Save the ${missing.join(', ')} first; the campaign is built from them.`);
  const conversions = (h?.leads ?? 0) >= GOOGLE_LIMITS.minConversions;
  const name = clip(i.title, 128);
  return {
    value: {
      campaign: { name, type: 'SEARCH', goal: s.goal, networks: { searchPartners: false, display: false }, bidding: { strategy: conversions ? 'MAXIMIZE_CONVERSIONS' : 'MAXIMIZE_CLICKS', targetCpa: null, targetRoasPct: null, maxCpc: null }, restrictedCategory: 'HOUSING', categoryReason: '', schedule: { startDate: b.startDate, endDate: b.endDate, notes: '' }, conversion: { action: s.conversionAction, tracking: 'NOT_SET' }, tracking: { source: 'google', medium: 'cpc', campaign: slug(name), content: '', term: '' }, notes: '' },
      adGroups: groups.map((g) => ({ groupKey: g.key, maxCpc: null, biddingNote: '', audienceNote: '', landingKey: p!.landing!.value.find((x) => x.url === p!.ads?.value.find((a) => a.groupKey === g.key)?.finalUrl)?.key ?? p!.landing!.value[0]!.key })),
    },
    basis: [
      'Goal, dates, conversion action, ad groups and landing pages come from the earlier saved steps.',
      conversions ? `Bidding: maximize conversions, because ${h!.leads} conversions are on record.` : 'Bidding: maximize clicks, because too few conversions are on record for conversion bidding.',
      'Search network only, so results are not mixed with partners or display. Restricted category: housing.',
    ],
    needs: ['Set up conversion tracking in Google Ads, then record that it works here.'],
  };
}

/**
 * A prepared proposal for each planning step, from the opportunity, the saved earlier steps and the recorded Google Ads
 * results. Nothing is saved, no AI is called, and a figure the data cannot support is left for a person to enter.
 */
export async function recommendGooglePlan(i: GoogleRecommendInput): Promise<GoogleRecommendations> {
  const [histories, terms, searches] = await Promise.all([googleHistory(i.org, i.today), pastTerms(i.org, 'KEYWORD', i.today), pastTerms(i.org, 'SEARCH_TERM', i.today)]);
  const h = [...histories].sort((a, b) => b.spendMinor - a.spendMinor)[0] ?? null;
  return {
    keywords: keywordRecommendation(i, [...terms, ...searches]),
    grouping: groupingRecommendation(i),
    audience: audienceRecommendation(i),
    budget: budgetRecommendation(i, h),
    landing: landingRecommendation(i),
    ads: adRecommendation(i),
    configuration: configurationRecommendation(i, h),
  };
}
