import type { Types } from 'mongoose';
import {
  metaAboutLabel,
  META_LIMITS,
  META_OBJECTIVE_RULES,
  META_PLACEMENTS,
  type MetaAudience,
  type MetaBudget,
  type MetaConfiguration,
  type MetaCreative,
  type MetaOptimizationGoal,
  type MetaRecommendation,
  type MetaRecommendations,
  type MetaRunLocation,
} from '@mp/shared';
import { AdGroupModel, CampaignModel, type AdGroup, type Campaign } from '../integrations/models/ad-entities.model';
import { PerformanceMetricModel } from '../performance/models/performance-metric.model';
import { availableAssets } from './data';
import type { MetaCampaignPlan } from './models';
import { SOURCE_MARKETS_LABEL } from '@mp/shared';

const DAY = 86_400_000;
const DURATION_DAYS = 14;
const LEAD_TIME_DAYS = 3;
/** Meta's guidance for an ad set to leave the learning phase: about this many results in a week. */
const LEARNING_RESULTS_PER_WEEK = 50;
const MIN_BREAKDOWN_LEADS = 5;

export const plus = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const money = (n: number, currency: string) => `${currency} ${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
/** Cuts at a word, never in the middle of one. */
export const clip = (s: string, max: number) => {
  const t = s.trim().replace(/\s+/g, ' ');
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  return cut.slice(0, cut.lastIndexOf(' ') > max / 2 ? cut.lastIndexOf(' ') : max).replace(/[\s,;:–-]+$/, '');
};
/** As many whole sentences as fit. */
export const sentences = (parts: string[], max: number) => {
  const all = parts.map((p) => p.trim()).filter(Boolean).map((p) => (/[.!?]$/.test(p) ? p : `${p}.`));
  let out = '';
  for (const s of all) {
    if (`${out} ${s}`.trim().length > max) break;
    out = `${out} ${s}`.trim();
  }
  return out || clip(all[0] ?? '', max);
};
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'meta-campaign';
export const nothing = <T>(...needs: string[]): MetaRecommendation<T> => ({ value: null, basis: [], needs });

interface History {
  currency: string;
  days: number;
  spend: number;
  clicks: number;
  leads: number;
  from: string;
  to: string;
  /** Whether only campaigns with the planned objective were counted. */
  sameObjective: boolean;
}

/** Recorded campaign results of the last months in the currency with the most spend, preferring the planned objective. */
async function history(org: Types.ObjectId, today: string, objective: string | null): Promise<History | null> {
  const from = plus(today, -META_LIMITS.historyDays);
  const match = { organizationId: org, provider: 'META_ADS' as const, level: 'CAMPAIGN' as const, breakdownType: null, date: { $gte: from, $lte: today } };
  // Result rows are matched to campaigns by Meta's id: the internal link is not always filled in.
  const totals = async (campaigns: string[] | null) => {
    const rows = await PerformanceMetricModel.aggregate<{ _id: string; days: string[]; spend: number; clicks: number; leads: number | null; from: string; to: string }>([
      { $match: { ...match, ...(campaigns && { campaignExternalId: { $in: campaigns } }) } },
      { $group: { _id: '$currency', days: { $addToSet: { $cond: [{ $gt: ['$metrics.spendMicros', 0] }, '$date', '$$REMOVE'] } }, spend: { $sum: '$metrics.spendMicros' }, clicks: { $sum: '$metrics.clicks' }, leads: { $sum: '$metrics.leads' }, from: { $min: '$date' }, to: { $max: '$date' } } },
      { $sort: { spend: -1 } },
    ]);
    const r = rows[0];
    return r && r.spend > 0 ? { currency: r._id, days: r.days.length, spend: r.spend / 1_000_000, clicks: r.clicks, leads: r.leads ?? 0, from: r.from, to: r.to } : null;
  };
  if (objective) {
    const ids = (await CampaignModel.find({ organizationId: org, provider: 'META_ADS', objective }, { externalId: 1 }).limit(500).lean<Array<Pick<Campaign, 'externalId'>>>()).map((c) => c.externalId);
    const same = ids.length ? await totals(ids) : null;
    if (same && same.days >= META_LIMITS.minHistoryDays) return { ...same, sameObjective: true };
  }
  const all = await totals(null);
  return all ? { ...all, sameObjective: false } : null;
}

/** The segments of one breakdown with the lowest recorded cost per lead. */
async function cheapest(org: Types.ObjectId, today: string, breakdownType: 'age_gender' | 'placement' | 'region', currency: string) {
  const rows = await PerformanceMetricModel.aggregate<{ _id: string; spend: number; leads: number }>([
    { $match: { organizationId: org, provider: 'META_ADS', level: 'CAMPAIGN', breakdownType, currency, date: { $gte: plus(today, -META_LIMITS.historyDays), $lte: today } } },
    { $group: { _id: '$breakdownValue', spend: { $sum: '$metrics.spendMicros' }, leads: { $sum: '$metrics.leads' } } },
    { $match: { leads: { $gte: MIN_BREAKDOWN_LEADS } } },
  ]);
  return rows
    // "instagram|instagram_reels" reads as "instagram reels".
    .map((r) => ({ name: r._id.split('|').filter((p, n, all) => !all[n + 1]?.startsWith(p)).join(' ').replace(/_/g, ' '), cost: r.spend / 1_000_000 / r.leads, leads: r.leads }))
    .sort((a, b) => a.cost - b.cost)
    .slice(0, 3)
    .map((r) => `${r.name} (${money(r.cost, currency)} per lead, ${r.leads} leads)`)
    .join('; ');
}

export interface RecommendInput {
  org: Types.ObjectId;
  today: string;
  title: string;
  opportunity: Record<string, unknown> | null;
  plan: MetaCampaignPlan | null;
  accountCurrency: string | null;
  canReadContent: boolean;
}

function audienceRecommendation(i: RecommendInput, insights: { age: string; region: string }): MetaRecommendation<MetaAudience[]> {
  if (!i.opportunity) return nothing('Select an opportunity first.');
  const runIn = (i.opportunity.runIn ?? []) as MetaRunLocation[];
  const strategy = i.plan?.strategy?.value;
  const segment = strategy?.segment || String(i.opportunity.segment ?? '') || 'Students';
  const audience: MetaAudience = {
    key: 'aud-1', name: clip(`${segment}${runIn.length ? ` in ${runIn.map((r) => r.value).join(', ')}` : ''}`, 120),
    funnelStage: strategy?.funnelStage ?? (i.opportunity.funnel as MetaAudience['funnelStage']) ?? 'CONSIDERATION',
    locations: runIn.map((r) => ({ type: r.type, value: r.value, radiusKm: r.type === 'CITY' ? 30 : null })),
    ageMin: 18, ageMax: 65, gender: 'ALL', languages: [], interests: [], behaviors: [], customAudiences: [], lookalikes: [], exclusions: [], retargeting: '', overlapNotes: '',
  };
  const basis = [
    runIn.length ? `Locations are where you chose to run the ads: ${runIn.map((r) => r.value).join(', ')}.` : '',
    // What the data says about where students of the destination come from, if the opportunity recorded it.
    ...((i.opportunity.evidence ?? []) as Array<{ label?: string; note?: string }>).filter((e) => e.label === SOURCE_MARKETS_LABEL && e.note).map((e) => e.note!),
    'Student accommodation is normally housing advertising, so ages stay 18 to 65+, all genders, with no lookalikes or exclusions.',
    'Targeting is left broad: nothing on record shows that a particular interest performs better.',
    insights.age ? `For information (not targetable under housing rules), your cheapest past age groups: ${insights.age}.` : '',
    insights.region ? `Your past leads cost least in: ${insights.region}.` : '',
  ].filter(Boolean);
  return { value: [audience], basis, needs: runIn.length ? [] : ['This opportunity has no location for the ads to run in. Add one, or choose a newly generated opportunity.'] };
}

function budgetRecommendation(i: RecommendInput, h: History | null, placement: string): MetaRecommendation<MetaBudget> {
  const audiences = i.plan?.audiences?.value ?? [];
  const currency = h?.currency ?? i.accountCurrency ?? 'EUR';
  const startDate = plus(i.today, LEAD_TIME_DAYS);
  const endDate = plus(startDate, DURATION_DAYS - 1);
  const names = audiences.length ? audiences.map((a) => a.name) : ['Main ad set'];
  const share = Math.floor(10_000 / names.length) / 100;
  const allocations = names.map((name, n) => ({ key: `a-${n + 1}`, name, sharePct: n === 0 ? Math.round((100 - share * (names.length - 1)) * 100) / 100 : share }));

  const enough = h !== null && h.days >= META_LIMITS.minHistoryDays;
  let amount = 0;
  const basis: string[] = [];
  const needs: string[] = [];
  const assumptions: string[] = [];
  const risks = ['Costs in this market and for this audience are not known before launch.'];
  let rationale = '';
  if (enough) {
    const average = h.spend / h.days;
    const objective = i.plan?.strategy?.value.campaignObjective;
    const result = objective === 'OUTCOME_LEADS' && h.leads >= META_LIMITS.minLeads ? { name: 'lead', count: h.leads } : objective === 'OUTCOME_TRAFFIC' && h.clicks >= META_LIMITS.minClicks ? { name: 'click', count: h.clicks } : null;
    const cost = result ? h.spend / result.count : null;
    const learning = cost === null ? null : (cost * LEARNING_RESULTS_PER_WEEK) / 7;
    // Never below the level already proven, and never more than half again above it in one step.
    const raw = learning === null ? average : Math.min(Math.max(learning, average), average * 1.5);
    const step = raw < 100 ? 5 : raw < 1000 ? 10 : 50;
    amount = Math.ceil(raw / step) * step;
    const source = `${h.sameObjective ? 'Your campaigns with the same objective' : 'All your Meta campaigns'}, ${h.from} to ${h.to}`;
    basis.push(`${source}: ${money(h.spend, currency)} spent over ${h.days} days with spend, an average of ${money(average, currency)} a day.`);
    if (cost !== null && learning !== null) {
      basis.push(`Past cost per ${result!.name}: ${money(cost, currency)} (${result!.count} ${result!.name}s).`);
      basis.push(`Leaving Meta’s learning phase takes about ${LEARNING_RESULTS_PER_WEEK} results a week, which at that cost is ${money(learning, currency)} a day.`);
      if (learning > average * 1.5) risks.push(`This is below the ${money(Math.ceil(learning), currency)} a day suggested for the learning phase; raising it more than half above past spend is not recommended in one step.`);
      basis.push('The recommendation is that learning-phase level, kept no lower than your past daily average and no more than half above it, then rounded up.');
      if (names.length > 1)risks.push('Splitting the budget across ad sets makes each leave the learning phase more slowly.');
      basis.push(`At the past cost, the recommended amount equals about ${Math.floor((amount * 7) / cost)} ${result!.name}s a week. This is arithmetic, not a promise.`);
    }
    rationale = `${money(amount, currency)} a day, from our own Meta results (${h.from} to ${h.to}): average ${money(average, currency)} a day${cost === null ? '' : ` at ${money(cost, currency)} per ${result!.name}`}.`;
    assumptions.push(`Future costs resemble those of ${h.from} to ${h.to}, which were not specific to this market or audience.`);
    if (h.days < 30) risks.push(`The history is short: only ${h.days} days had spend.`);
    if (h.to < plus(i.today, -60)) risks.push(`The newest results are from ${h.to}; prices may have changed since.`);
  } else {
    needs.push(h ? `Enter the amount: only ${h.days} day(s) of Meta spend are on record, and at least ${META_LIMITS.minHistoryDays} are needed to recommend one.` : 'Enter the amount: no Meta spend is on record, so none can be recommended honestly.');
  }
  if (placement) basis.push(`Your cheapest past placements: ${placement}. Advantage+ placements let Meta favour them.`);
  basis.push(`${DURATION_DAYS} days starting ${startDate} leaves time for review and approval, and for results to settle.`);
  if (!audiences.length) needs.push('Save the audience plan first so the budget can be split across it.');

  const scenarios = amount ? [{ name: 'Lower', budgetType: 'DAILY' as const, amount: Math.round(amount * 0.7), days: DURATION_DAYS }, { name: 'Higher', budgetType: 'DAILY' as const, amount: Math.round(amount * 1.5), days: DURATION_DAYS }] : [];
  return { value: { currency, budgetType: 'DAILY', amount, level: 'AD_SET', startDate, endDate, allocations, scenarios, rationale: rationale.slice(0, 1000), assumptions, risks, assumedMetrics: { cpm: null, cpc: null, costPerLead: null } }, basis, needs };
}

async function creativeRecommendation(i: RecommendInput): Promise<MetaRecommendation<MetaCreative[]>> {
  const s = i.plan?.strategy?.value;
  if (!s) return nothing('Save the campaign strategy first; the ad copy is written from it.');
  const assets = i.canReadContent ? await availableAssets(i.org) : { videos: [], content: [] };
  const usable = [
    ...assets.videos.map((v) => ({ type: v.kind === 'UGC' ? ('UGC_VIDEO' as const) : ('REMOTION_VIDEO' as const), asset: { kind: 'VIDEO_PROJECT' as const, refId: v.id }, title: v.title })),
    ...assets.content.filter((c) => c.images > 0).map((c) => ({ type: c.images > 1 ? ('CAROUSEL' as const) : ('IMAGE' as const), asset: { kind: 'CONTENT_ITEM' as const, refId: c.id }, title: c.title })),
  ].slice(0, 2);
  const about = i.opportunity ? metaAboutLabel(i.opportunity as Parameters<typeof metaAboutLabel>[0]) : '';
  // Copy is cut only between sentences: a first sentence over the recommended length is kept whole and flagged by the checks.
  const first = sentences([s.coreMessage], 2000);
  const short = sentences([s.coreMessage, s.valueProposition], 125);
  const headline = [s.offer.replace(/[.!]+$/, ''), about && !i.opportunity?.allListings ? `Student housing in ${about}` : ''].find((t) => t && t.length <= 40) ?? 'Find student accommodation';
  const copy = {
    concept: clip(s.creativeAngle, 600),
    hook: clip(s.coreMessage, 300),
    primaryText: short.startsWith(first) ? short : first,
    headline,
    description: '',
    cta: s.cta,
    destinationUrl: s.destinationUrl,
  };
  const value: MetaCreative[] = (usable.length ? usable : [{ type: 'IMAGE' as const, asset: { kind: 'NONE' as const, refId: null }, title: '' }]).map((u, n) => ({
    key: `c-${n + 1}`, name: clip(u.title || 'Main creative', 120), type: u.type, ...copy, placements: ['ADVANTAGE_PLUS'], asset: u.asset, notes: '',
  }));
  return {
    value,
    basis: ['The copy comes from your saved strategy (core message, value proposition, offer, creative angle and call to action).', usable.length ? 'Approved assets from your studios are already linked. Check each matches the campaign.' : 'Text is kept to whole sentences; shorten it if the checks say it may be cut off.'],
    needs: [
      ...(usable.length ? [] : ['No approved image or video exists yet. Create one in Content Studio or a video objective, approve it, then link it here.']),
      ...(s.destinationUrl ? [] : ['Add the page the ad should open (https). It is never guessed.']),
    ],
  };
}

async function configurationRecommendation(i: RecommendInput): Promise<MetaRecommendation<MetaConfiguration>> {
  const s = i.plan?.strategy?.value;
  const audiences = i.plan?.audiences?.value ?? [];
  const budget = i.plan?.budget?.value;
  const creatives = i.plan?.creatives?.value ?? [];
  const missing = [!s && 'strategy', !audiences.length && 'audience plan', !budget && 'budget', !creatives.length && 'creative plan'].filter(Boolean);
  if (missing.length || !s || !budget) return nothing(`Save the ${missing.join(', ')} first; the campaign is built from them.`);
  const objective = s.campaignObjective;
  const rules = META_OBJECTIVE_RULES[objective];
  const past = (await CampaignModel.find({ organizationId: i.org, provider: 'META_ADS', objective }, { externalId: 1 }).limit(500).lean<Array<Pick<Campaign, 'externalId'>>>()).map((c) => c.externalId);
  const sets = past.length ? await AdGroupModel.find({ organizationId: i.org, campaignExternalId: { $in: past } }, { optimizationGoal: 1 }).limit(500).lean<Array<Pick<AdGroup, 'optimizationGoal'>>>() : [];
  const counts = new Map<MetaOptimizationGoal, number>();
  for (const x of sets) if (rules.goals.includes(x.optimizationGoal as MetaOptimizationGoal)) counts.set(x.optimizationGoal as MetaOptimizationGoal, (counts.get(x.optimizationGoal as MetaOptimizationGoal) ?? 0) + 1);
  const used = [...counts].sort((a, b) => b[1] - a[1])[0];
  const goal = used?.[0] ?? rules.goals[0]!;
  const preferred = goal === 'OFFSITE_CONVERSIONS' || goal === 'LANDING_PAGE_VIEWS' ? 'WEBSITE' : goal === 'LEAD_GENERATION' ? 'INSTANT_FORM' : rules.locations[0]!;
  const location = rules.locations.includes(preferred) ? preferred : rules.locations[0]!;
  const name = clip(i.title, 160);
  const adSets = audiences.slice(0, META_LIMITS.adSets).map((a, n) => ({
    key: `s-${n + 1}`, name: clip(a.name, 160), audienceKey: a.key, placements: ['ADVANTAGE_PLUS' as const], optimizationGoal: goal, conversionLocation: location,
    budgetKey: (budget.allocations[n] ?? budget.allocations[0])?.key ?? '', startDate: budget.startDate, endDate: budget.endDate, destinationUrl: s.destinationUrl || creatives[0]!.destinationUrl,
  }));
  const ads = adSets.flatMap((set) => creatives.map((c) => ({ set, c }))).slice(0, META_LIMITS.ads).map(({ set, c }, n) => ({
    key: `ad-${n + 1}`, adSetKey: set.key, name: clip(c.name, 160), creativeKey: c.key, primaryText: c.primaryText, headline: c.headline, description: c.description, cta: c.cta,
    destinationUrl: c.destinationUrl || s.destinationUrl, utm: { source: 'meta', medium: 'paid_social', campaign: slug(name), content: slug(c.name), term: '' },
  }));
  const configuration: MetaConfiguration = { campaign: { name, objective, buyingType: 'AUCTION', specialAdCategory: 'HOUSING', categoryReason: '', notes: '' }, adSets, ads };
  return {
    value: configuration,
    basis: [
      'The objective, audiences, budget split, dates and ad copy come from the earlier saved steps.',
      used ? `Optimization goal: used by ${used[1]} of your past ad sets with this objective.` : 'Optimization goal: the usual choice for this objective; no past ad set uses one.',
      'Special ad category: housing, as student accommodation normally is.',
      `Placements: ${META_PLACEMENTS.ADVANTAGE_PLUS}.`,
    ],
    needs: ads.some((a) => !a.destinationUrl) ? ['Add the page each ad should open (https).'] : [],
  };
}

/**
 * A prepared proposal for each planning step, calculated from the opportunity, the saved earlier steps and the recorded
 * Meta results. Nothing is saved, no AI is called, and a figure the data cannot support is left for a person to enter.
 */
export async function recommendPlan(i: RecommendInput): Promise<MetaRecommendations> {
  const h = await history(i.org, i.today, i.plan?.strategy?.value.campaignObjective ?? (i.opportunity?.objective as string | undefined) ?? null);
  const [age, region, placement] = h ? await Promise.all([cheapest(i.org, i.today, 'age_gender', h.currency), cheapest(i.org, i.today, 'region', h.currency), cheapest(i.org, i.today, 'placement', h.currency)]) : ['', '', ''];
  const [creatives, configuration] = await Promise.all([creativeRecommendation(i), configurationRecommendation(i)]);
  return { audiences: audienceRecommendation(i, { age, region }), budget: budgetRecommendation(i, h, placement), creatives, configuration };
}
