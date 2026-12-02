/**
 * Meta campaign planning vocabulary and pure rules (Phase 8). Names follow Meta's Marketing API where one exists
 * (objectives, special ad categories, optimization goals, call-to-action types). Everything here describes a LOCAL DRAFT:
 * nothing creates, changes or launches anything in Meta. Policy rules encode Meta's published restrictions as this product
 * understands them; Meta changes them and where they apply, so the checks say so and a person confirms in Ads Manager.
 */

import { ALL_LISTINGS, aboutLabel, type RunLocation } from '../targeting';

export const META_AD_OBJECTIVES = { OUTCOME_AWARENESS: 'Awareness', OUTCOME_TRAFFIC: 'Traffic', OUTCOME_ENGAGEMENT: 'Engagement', OUTCOME_LEADS: 'Leads', OUTCOME_APP_PROMOTION: 'App promotion', OUTCOME_SALES: 'Sales' } as const;
export type MetaAdObjective = keyof typeof META_AD_OBJECTIVES;
export const META_BUYING_TYPES = { AUCTION: 'Auction', RESERVATION: 'Reservation' } as const;
export type MetaBuyingType = keyof typeof META_BUYING_TYPES;
export const META_SPECIAL_CATEGORIES = {
  UNDECLARED: 'Not decided yet', NONE: 'None', HOUSING: 'Housing', EMPLOYMENT: 'Employment', FINANCIAL_PRODUCTS_SERVICES: 'Financial products and services', ISSUES_ELECTIONS_POLITICS: 'Social issues, elections or politics',
} as const;
export type MetaSpecialCategory = keyof typeof META_SPECIAL_CATEGORIES;
/** Categories whose audience options Meta restricts. */
export const META_RESTRICTED_CATEGORIES: readonly MetaSpecialCategory[] = ['HOUSING', 'EMPLOYMENT', 'FINANCIAL_PRODUCTS_SERVICES'];
export const META_CONVERSION_LOCATIONS = { WEBSITE: 'Website', INSTANT_FORM: 'Instant form (lead form on Meta)', MESSAGING: 'Messaging apps', APP: 'App', ON_AD: 'On the ad (views and engagement)' } as const;
export type MetaConversionLocation = keyof typeof META_CONVERSION_LOCATIONS;
export const META_OPTIMIZATION_GOALS = {
  REACH: 'Reach', IMPRESSIONS: 'Impressions', THRUPLAY: 'Video views (ThruPlay)', LINK_CLICKS: 'Link clicks', LANDING_PAGE_VIEWS: 'Landing page views', POST_ENGAGEMENT: 'Post engagement', LEAD_GENERATION: 'Leads (instant form)', OFFSITE_CONVERSIONS: 'Website conversions', CONVERSATIONS: 'Conversations', APP_INSTALLS: 'App installs',
} as const;
export type MetaOptimizationGoal = keyof typeof META_OPTIMIZATION_GOALS;
/** Which optimization goals and conversion locations this planner offers for each objective. */
export const META_OBJECTIVE_RULES: Record<MetaAdObjective, { goals: MetaOptimizationGoal[]; locations: MetaConversionLocation[] }> = {
  OUTCOME_AWARENESS: { goals: ['REACH', 'IMPRESSIONS', 'THRUPLAY'], locations: ['ON_AD'] },
  OUTCOME_TRAFFIC: { goals: ['LINK_CLICKS', 'LANDING_PAGE_VIEWS', 'REACH', 'IMPRESSIONS'], locations: ['WEBSITE', 'APP', 'MESSAGING'] },
  OUTCOME_ENGAGEMENT: { goals: ['POST_ENGAGEMENT', 'THRUPLAY', 'CONVERSATIONS', 'LINK_CLICKS'], locations: ['ON_AD', 'MESSAGING', 'WEBSITE'] },
  OUTCOME_LEADS: { goals: ['LEAD_GENERATION', 'OFFSITE_CONVERSIONS', 'CONVERSATIONS', 'LANDING_PAGE_VIEWS'], locations: ['INSTANT_FORM', 'WEBSITE', 'MESSAGING'] },
  OUTCOME_APP_PROMOTION: { goals: ['APP_INSTALLS', 'LINK_CLICKS'], locations: ['APP'] },
  OUTCOME_SALES: { goals: ['OFFSITE_CONVERSIONS', 'LANDING_PAGE_VIEWS', 'LINK_CLICKS'], locations: ['WEBSITE', 'APP', 'MESSAGING'] },
};
export const META_PLACEMENTS = {
  ADVANTAGE_PLUS: 'Advantage+ placements (Meta chooses)', FACEBOOK_FEED: 'Facebook Feed', INSTAGRAM_FEED: 'Instagram Feed', FACEBOOK_STORIES: 'Facebook Stories', INSTAGRAM_STORIES: 'Instagram Stories', FACEBOOK_REELS: 'Facebook Reels', INSTAGRAM_REELS: 'Instagram Reels', MESSENGER_INBOX: 'Messenger inbox', AUDIENCE_NETWORK: 'Audience Network',
} as const;
export type MetaPlacement = keyof typeof META_PLACEMENTS;
export const META_CTAS = { LEARN_MORE: 'Learn more', SIGN_UP: 'Sign up', APPLY_NOW: 'Apply now', CONTACT_US: 'Contact us', GET_QUOTE: 'Get quote', BOOK_TRAVEL: 'Book now', SEND_MESSAGE: 'Send message', WATCH_MORE: 'Watch more', DOWNLOAD: 'Download', SHOP_NOW: 'Shop now', SUBSCRIBE: 'Subscribe' } as const;
export type MetaCta = keyof typeof META_CTAS;
/** Meta's recommended lengths; longer text is cut off in some placements, so these warn rather than block. */
export const META_TEXT_GUIDE = { primaryText: 125, headline: 40, description: 30 } as const;
export const META_CREATIVE_TYPES = { IMAGE: 'Single image', CAROUSEL: 'Carousel', VIDEO: 'Video', UGC_VIDEO: 'UGC-style video', REMOTION_VIDEO: 'Remotion video', EXISTING: 'Existing approved content' } as const;
export type MetaCreativeType = keyof typeof META_CREATIVE_TYPES;
export const META_ASSET_KINDS = ['NONE', 'CONTENT_ITEM', 'VIDEO_PROJECT'] as const;
export type MetaAssetKind = (typeof META_ASSET_KINDS)[number];
export const META_FUNNEL_STAGES = { AWARENESS: 'Awareness', CONSIDERATION: 'Consideration', CONVERSION: 'Conversion', RETENTION: 'Retention' } as const;
export type MetaFunnelStage = keyof typeof META_FUNNEL_STAGES;
export const META_CAMPAIGN_TYPES = { LEAD_GENERATION: 'Lead generation', WEBSITE_TRAFFIC: 'Website traffic', RETARGETING: 'Retargeting', AWARENESS: 'Awareness', VIDEO: 'Video views', ENGAGEMENT: 'Engagement' } as const;
export type MetaCampaignType = keyof typeof META_CAMPAIGN_TYPES;

export const META_LIMITS = {
  opportunitiesPerRun: 18, targetItems: 6, contextChars: 600, versionsKept: 10, adSets: 5, ads: 15, creatives: 12, allocations: 5, scenarios: 4, audiences: 5, locations: 20, listItems: 20, linkedCampaigns: 5, notes: 100,
  historyDays: 180, minHistoryDays: 7, minImpressions: 1000, minClicks: 50, minLeads: 20, maxDurationDays: 366,
} as const;

export const META_OPPORTUNITY_STATUSES = ['NEW', 'SAVED', 'DISMISSED'] as const;
export type MetaOpportunityStatus = (typeof META_OPPORTUNITY_STATUSES)[number];
export const META_STRATEGY_SECTIONS = ['businessGoal', 'offer', 'coreMessage', 'valueProposition', 'creativeAngle', 'cta', 'conversionAction', 'measurementApproach'] as const;
export type MetaStrategySection = (typeof META_STRATEGY_SECTIONS)[number];
export const META_STRATEGY_SECTION_LABELS: Record<MetaStrategySection, string> = { businessGoal: 'Business goal', offer: 'Offer', coreMessage: 'Core message', valueProposition: 'Value proposition', creativeAngle: 'Creative angle', cta: 'Call to action', conversionAction: 'Lead or conversion action', measurementApproach: 'Measurement approach' };

// ── Where the ads run, and what they are about ───────────────────────────────

/** Meta names for the two locations every objective uses (see ../targeting). */
export const META_ALL_LISTINGS = ALL_LISTINGS;
export type MetaRunLocation = RunLocation;
export const metaAboutLabel = aboutLabel;

// ── Opportunity templates ────────────────────────────────────────────────────

export type MetaThemeScope = 'country' | 'city' | 'university';
export interface MetaTheme {
  id: string;
  label: string;
  campaignType: MetaCampaignType;
  objective: MetaAdObjective;
  funnel: MetaFunnelStage;
  audience: string;
  segment: string;
  scopes: MetaThemeScope[];
  title: string;
  suggestion: string;
  intakeRelevant: boolean;
  housing: boolean;
  /** Needs data about people who already engaged (past campaigns or leads) to make sense. */
  needsHistory: boolean;
  match: string[];
}

/** Campaign templates. They are strategic suggestions; evidence is attached separately from real data. */
export const META_THEMES: MetaTheme[] = [
  { id: 'intake-leads', label: 'Enquiries before the intake', campaignType: 'LEAD_GENERATION', objective: 'OUTCOME_LEADS', funnel: 'CONVERSION', audience: 'People preparing to study in the destination', segment: 'Prospective students and their families', scopes: ['country', 'university', 'city'], title: '{place}: enquiries ahead of the {intake} intake', suggestion: 'Collect enquiries while students are still choosing accommodation.', intakeRelevant: true, housing: true, needsHistory: false, match: ['intake', 'book', 'accommodation'] },
  { id: 'listings-traffic', label: 'Traffic to listings', campaignType: 'WEBSITE_TRAFFIC', objective: 'OUTCOME_TRAFFIC', funnel: 'CONSIDERATION', audience: 'People looking for student accommodation in the place', segment: 'Students comparing options', scopes: ['city', 'university'], title: '{place}: send visitors to student accommodation listings', suggestion: 'Bring interested people to the listing pages and measure what they do there.', intakeRelevant: false, housing: true, needsHistory: false, match: ['listing', 'rooms', 'accommodation'] },
  { id: 'awareness', label: 'Brand awareness in a market', campaignType: 'AWARENESS', objective: 'OUTCOME_AWARENESS', funnel: 'AWARENESS', audience: 'People in the destination market', segment: 'Prospective students and families', scopes: ['country', 'city'], title: '{place}: introduce the brand to prospective students', suggestion: 'Introduce the brand before asking for anything.', intakeRelevant: false, housing: false, needsHistory: false, match: ['brand', 'awareness'] },
  { id: 'video-views', label: 'Video views from existing creative', campaignType: 'VIDEO', objective: 'OUTCOME_ENGAGEMENT', funnel: 'AWARENESS', audience: 'People in the destination market', segment: 'Prospective students', scopes: ['city', 'country', 'university'], title: '{place}: promote approved videos to build familiarity', suggestion: 'Use videos the team already approved to build familiarity, then retarget viewers.', intakeRelevant: false, housing: false, needsHistory: false, match: ['video', 'reel'] },
  { id: 'retargeting', label: 'Bring back interested people', campaignType: 'RETARGETING', objective: 'OUTCOME_LEADS', funnel: 'CONVERSION', audience: 'People who already visited, watched or enquired', segment: 'Warm audience', scopes: ['city', 'country', 'university'], title: '{place}: follow up with people who already showed interest', suggestion: 'Reconnect with people who engaged but did not enquire. Needs an audience source in the ad account.', intakeRelevant: false, housing: true, needsHistory: true, match: ['retargeting', 'remarketing'] },
  { id: 'arrival-support', label: 'Arrival and moving-in support', campaignType: 'ENGAGEMENT', objective: 'OUTCOME_ENGAGEMENT', funnel: 'CONSIDERATION', audience: 'Admitted students preparing to travel', segment: 'Admitted students', scopes: ['country', 'city', 'university'], title: '{place}: help admitted students prepare to arrive', suggestion: 'Offer useful arrival information around the intake.', intakeRelevant: true, housing: false, needsHistory: false, match: ['arrival', 'move'] },
];

// ── Plan shapes (stored per objective, shared by API and web) ────────────────

export interface MetaStrategy {
  campaignObjective: MetaAdObjective;
  businessGoal: string;
  market: string;
  audience: string;
  segment: string;
  funnelStage: MetaFunnelStage;
  campaignType: MetaCampaignType;
  offer: string;
  coreMessage: string;
  valueProposition: string;
  creativeAngle: string;
  cta: MetaCta;
  destinationUrl: string;
  conversionAction: string;
  measurementApproach: string;
  assumptions: string[];
  risks: string[];
  missingInformation: string[];
}

export type MetaLocationType = 'COUNTRY' | 'REGION' | 'CITY' | 'POSTAL_CODE';
export interface MetaAudienceRef {
  label: string;
  note: string;
  /** PROPOSED: only an idea here. MEMBER_CONFIRMED: a person says it exists in Ads Manager; this product has not verified it. */
  status: 'PROPOSED' | 'MEMBER_CONFIRMED';
}
export interface MetaAudience {
  key: string;
  name: string;
  funnelStage: MetaFunnelStage;
  locations: Array<{ type: MetaLocationType; value: string; radiusKm: number | null }>;
  ageMin: number;
  ageMax: number;
  gender: 'ALL' | 'MEN' | 'WOMEN';
  languages: string[];
  interests: string[];
  behaviors: string[];
  customAudiences: MetaAudienceRef[];
  lookalikes: Array<MetaAudienceRef & { sizePct: number }>;
  exclusions: string[];
  retargeting: string;
  overlapNotes: string;
}

export interface MetaScenario {
  name: string;
  budgetType: 'DAILY' | 'LIFETIME';
  amount: number;
  days: number;
}
export interface MetaBudget {
  currency: string;
  budgetType: 'DAILY' | 'LIFETIME';
  /** Major currency units (two decimals at most). */
  amount: number;
  level: 'CAMPAIGN' | 'AD_SET';
  startDate: string;
  endDate: string;
  allocations: Array<{ key: string; name: string; sharePct: number }>;
  scenarios: MetaScenario[];
  rationale: string;
  assumptions: string[];
  risks: string[];
  /** A person's own planning assumptions, used only when asked and always labelled. */
  assumedMetrics: { cpm: number | null; cpc: number | null; costPerLead: number | null };
}

export interface MetaCreative {
  key: string;
  name: string;
  type: MetaCreativeType;
  concept: string;
  hook: string;
  primaryText: string;
  headline: string;
  description: string;
  cta: MetaCta;
  destinationUrl: string;
  placements: MetaPlacement[];
  asset: { kind: MetaAssetKind; refId: string | null };
  notes: string;
}

export interface MetaConfiguration {
  campaign: { name: string; objective: MetaAdObjective; buyingType: MetaBuyingType; specialAdCategory: MetaSpecialCategory; categoryReason: string; notes: string };
  adSets: Array<{ key: string; name: string; audienceKey: string; placements: MetaPlacement[]; optimizationGoal: MetaOptimizationGoal; conversionLocation: MetaConversionLocation; budgetKey: string; startDate: string; endDate: string; destinationUrl: string }>;
  ads: Array<{ key: string; adSetKey: string; name: string; creativeKey: string; primaryText: string; headline: string; description: string; cta: MetaCta; destinationUrl: string; utm: { source: string; medium: string; campaign: string; content: string; term: string } }>;
}

// ── Recommendations ──────────────────────────────────────────────────────────

/** A proposal for one planning step. `value` is null when something must exist first; `needs` says what a person adds. */
export interface MetaRecommendation<T> {
  value: T | null;
  /** The recorded data and rules the proposal rests on. */
  basis: string[];
  needs: string[];
}
export interface MetaRecommendations {
  audiences: MetaRecommendation<MetaAudience[]>;
  budget: MetaRecommendation<MetaBudget>;
  creatives: MetaRecommendation<MetaCreative[]>;
  configuration: MetaRecommendation<MetaConfiguration>;
}

// ── Budget arithmetic (integer minor units, so totals never drift) ───────────

const DAY = 86_400_000;
export const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
/** Days from start to end, counting both. Null when either date is invalid or the end is before the start. */
export function durationDays(startDate: string, endDate: string): number | null {
  if (!isDay(startDate) || !isDay(endDate)) return null;
  const n = Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / DAY) + 1;
  return n >= 1 ? n : null;
}
export const toMinor = (amount: number) => Math.round(amount * 100);
export const fromMinor = (minor: number) => minor / 100;
export function totalPlannedMinor(b: Pick<MetaBudget, 'budgetType' | 'amount' | 'startDate' | 'endDate'>): number | null {
  if (b.budgetType === 'LIFETIME') return toMinor(b.amount);
  const days = durationDays(b.startDate, b.endDate);
  return days === null ? null : toMinor(b.amount) * days;
}
export const scenarioTotalMinor = (s: MetaScenario) => (s.budgetType === 'LIFETIME' ? toMinor(s.amount) : toMinor(s.amount) * Math.max(0, Math.round(s.days)));
/** Splits a total by share. Rounding remainders go to the first allocation, so the parts always add up to the whole. */
export function allocationsMinor(totalMinor: number, allocations: Array<{ key: string; name: string; sharePct: number }>) {
  const parts = allocations.map((a) => ({ ...a, amountMinor: Math.floor((totalMinor * a.sharePct) / 100) }));
  const shareSum = allocations.reduce((n, a) => n + a.sharePct, 0);
  if (parts.length && Math.abs(shareSum - 100) < 0.001) parts[0]!.amountMinor += totalMinor - parts.reduce((n, p) => n + p.amountMinor, 0);
  return parts;
}

export interface MetaCheck {
  id: string;
  area: 'STRATEGY' | 'AUDIENCE' | 'BUDGET' | 'CREATIVE' | 'CONFIGURATION' | 'TRACKING' | 'CLAIMS' | 'POLICY';
  label: string;
  ok: boolean;
  severity: 'BLOCKER' | 'WARNING';
  detail: string;
}
const check = (area: MetaCheck['area'], id: string, label: string, ok: boolean, severity: MetaCheck['severity'], detail: string): MetaCheck => ({ id, area, label, ok, severity, detail });

export function budgetChecks(b: MetaBudget | null, today: string): MetaCheck[] {
  if (!b) return [check('BUDGET', 'budget', 'A budget plan exists', false, 'BLOCKER', 'No budget has been planned.')];
  const out: MetaCheck[] = [];
  const days = durationDays(b.startDate, b.endDate);
  out.push(check('BUDGET', 'dates', 'The start and end dates are valid', days !== null && days <= META_LIMITS.maxDurationDays, 'BLOCKER', days === null ? 'Set a start date and an end date on or after it.' : days > META_LIMITS.maxDurationDays ? `The campaign is longer than ${META_LIMITS.maxDurationDays} days.` : `${days} day${days === 1 ? '' : 's'}.`));
  out.push(check('BUDGET', 'start-future', 'The campaign does not start in the past', !isDay(b.startDate) || b.startDate >= today, 'WARNING', isDay(b.startDate) && b.startDate < today ? `The start date ${b.startDate} has passed.` : 'The start date is today or later.'));
  const total = totalPlannedMinor(b);
  out.push(check('BUDGET', 'amount', 'The budget is above zero', b.amount > 0 && total !== null && total > 0, 'BLOCKER', total === null ? 'The total cannot be calculated yet.' : `Total planned spend ${fromMinor(total).toFixed(2)} ${b.currency}.`));
  const share = b.allocations.reduce((n, a) => n + a.sharePct, 0);
  out.push(check('BUDGET', 'allocation', 'Ad set allocations add up to 100%', b.allocations.length > 0 && Math.abs(share - 100) < 0.001, 'BLOCKER', b.allocations.length ? `Allocated ${Number(share.toFixed(2))}%.` : 'Add at least one ad set allocation.'));
  out.push(check('BUDGET', 'rationale', 'The budget has a written rationale', b.rationale.trim().length >= 10, 'BLOCKER', b.rationale.trim().length >= 10 ? 'A rationale is recorded.' : 'Say why this amount, so an approver can judge it.'));
  const parts = total ? allocationsMinor(total, b.allocations) : [];
  const empty = parts.filter((p) => p.amountMinor <= 0);
  out.push(check('BUDGET', 'allocation-nonzero', 'Every ad set receives money', empty.length === 0, 'BLOCKER', empty.length ? `No money for: ${empty.map((p) => p.name).join(', ')}.` : 'Every allocation is above zero.'));
  out.push(check('BUDGET', 'platform-minimum', "Meta's minimum budgets are confirmed", false, 'WARNING', 'Meta sets minimum budgets per currency, objective and billing; they are not checked here. Confirm them in Ads Manager.'));
  return out;
}

// ── Forecast ─────────────────────────────────────────────────────────────────

export interface MetaHistory {
  currency: string;
  days: number;
  spendMinor: number;
  impressions: number;
  clicks: number;
  leads: number;
  from: string;
  to: string;
}
export interface MetaForecastLine {
  metric: 'impressions' | 'clicks' | 'leads';
  label: string;
  available: boolean;
  value: number | null;
  rate: number | null;
  basis: string;
  source: 'ACCOUNT_HISTORY' | 'YOUR_ASSUMPTION' | 'UNAVAILABLE';
}

/**
 * A projection from the organization's own synchronized history, or from a person's stated assumption. Nothing is invented:
 * without enough history and without an assumption a line is unavailable and says why.
 */
export function forecast(totalMinor: number | null, currency: string, history: MetaHistory | null, assumed: MetaBudget['assumedMetrics']): MetaForecastLine[] {
  const line = (metric: MetaForecastLine['metric'], label: string, have: number, need: number, what: string, assumption: number | null, assumptionLabel: string, perThousand = false): MetaForecastLine => {
    if (totalMinor === null || totalMinor <= 0) return { metric, label, available: false, value: null, rate: null, basis: 'Set the budget and dates first.', source: 'UNAVAILABLE' };
    if (assumption !== null && assumption > 0) {
      const value = Math.floor((fromMinor(totalMinor) / assumption) * (perThousand ? 1000 : 1));
      return { metric, label, available: true, value, rate: assumption, basis: `From your assumption of ${assumptionLabel} ${assumption} ${currency}. This is not a measured figure.`, source: 'YOUR_ASSUMPTION' };
    }
    if (!history || history.currency !== currency) return { metric, label, available: false, value: null, rate: null, basis: history ? `Your synchronized history is in ${history.currency}, not ${currency}, so it cannot be used.` : 'There is no synchronized Meta performance for this organization.', source: 'UNAVAILABLE' };
    if (history.days < META_LIMITS.minHistoryDays || have < need || history.spendMinor <= 0) return { metric, label, available: false, value: null, rate: null, basis: `Not enough history for a reliable estimate: ${history.days} day(s) and ${have} ${what} (needs at least ${META_LIMITS.minHistoryDays} days and ${need}).`, source: 'UNAVAILABLE' };
    const cost = fromMinor(history.spendMinor) / have;
    const value = Math.floor((fromMinor(totalMinor) / fromMinor(history.spendMinor)) * have);
    return { metric, label, available: true, value, rate: perThousand ? cost * 1000 : cost, basis: `Projected from your own account history ${history.from} to ${history.to} (${have} ${what} over ${history.days} days). Past results do not guarantee future ones.`, source: 'ACCOUNT_HISTORY' };
  };
  return [
    line('impressions', 'Impressions', history?.impressions ?? 0, META_LIMITS.minImpressions, 'impressions', assumed.cpm, 'a cost per 1,000 impressions of', true),
    line('clicks', 'Clicks', history?.clicks ?? 0, META_LIMITS.minClicks, 'clicks', assumed.cpc, 'a cost per click of'),
    line('leads', 'Leads', history?.leads ?? 0, META_LIMITS.minLeads, 'leads', assumed.costPerLead, 'a cost per lead of'),
  ];
}

// ── Audience policy ──────────────────────────────────────────────────────────

/** Terms that describe sensitive personal characteristics, which advertising must not target or infer. */
export const SENSITIVE_TARGETING = /\b(race|racial|ethnic\w*|religio\w*|christian\w*|muslim\w*|hindu\w*|jewish|judaism|islam\w*|sikh\w*|buddhis\w*|caste|sexual orientation|gay|lesbian|bisexual|transgender|lgbt\w*|gender identity|disab\w*|health condition|illness|diagnos\w*|pregnan\w*|mental health|political (affiliation|party|view)\w*|trade union|criminal|immigration status|refugee\w*|asylum|low[- ]income|financial hardship|debt\w*|nationality of origin)\b/i;
export const META_MIN_RADIUS_KM_RESTRICTED = 25;

export function audienceChecks(audiences: MetaAudience[], category: MetaSpecialCategory | null): MetaCheck[] {
  if (!audiences.length) return [check('AUDIENCE', 'audiences', 'At least one audience is planned', false, 'BLOCKER', 'No audience has been planned.')];
  const out: MetaCheck[] = [];
  const restricted = category !== null && META_RESTRICTED_CATEGORIES.includes(category);
  for (const a of audiences) {
    const id = (x: string) => `${x}:${a.key}`;
    const named = (x: string) => `${a.name || a.key}: ${x}`;
    out.push(check('AUDIENCE', id('location'), named('a location is set'), a.locations.length > 0, 'BLOCKER', a.locations.length ? a.locations.map((l) => l.value).join(', ') : 'Choose where the ads should show.'));
    out.push(check('POLICY', id('age'), named('the age range is allowed'), a.ageMin >= 18 && a.ageMax >= a.ageMin && a.ageMax <= 65, 'BLOCKER', a.ageMin < 18 ? 'This planner does not target people under 18.' : a.ageMax < a.ageMin ? 'The maximum age is below the minimum.' : `Ages ${a.ageMin} to ${a.ageMax}${a.ageMax === 65 ? '+' : ''}.`));
    const sensitive = [...a.interests, ...a.behaviors, ...a.exclusions, a.name, a.retargeting, ...a.customAudiences.map((c) => c.label), ...a.lookalikes.map((c) => c.label)].filter((t) => SENSITIVE_TARGETING.test(t));
    out.push(check('POLICY', id('sensitive'), named('no sensitive personal characteristics'), sensitive.length === 0, 'BLOCKER', sensitive.length ? `Remove targeting that refers to sensitive characteristics: ${[...new Set(sensitive)].slice(0, 3).join('; ')}.` : 'No targeting refers to a sensitive characteristic.'));
    if (restricted) {
      const reasons: string[] = [];
      if (a.ageMin !== 18 || a.ageMax !== 65) reasons.push('age must stay 18 to 65+');
      if (a.gender !== 'ALL') reasons.push('gender cannot be targeted');
      if (a.locations.some((l) => l.type === 'POSTAL_CODE')) reasons.push('postal codes cannot be targeted');
      if (a.locations.some((l) => l.type === 'CITY' && (l.radiusKm ?? 0) < META_MIN_RADIUS_KM_RESTRICTED)) reasons.push(`a city needs a radius of at least ${META_MIN_RADIUS_KM_RESTRICTED} km`);
      if (a.lookalikes.length) reasons.push('lookalike audiences are not available');
      if (a.exclusions.length) reasons.push('detailed targeting exclusions are not available');
      out.push(check('POLICY', id('category'), named(`meets the ${META_SPECIAL_CATEGORIES[category!].toLowerCase()} category restrictions`), reasons.length === 0, 'BLOCKER', reasons.length ? `Special ad category: ${reasons.join('; ')}. Verify the current rules for your countries in Ads Manager.` : 'Within the restrictions this planner knows. Verify the current rules in Ads Manager.'));
    }
    const refs = [...a.customAudiences, ...a.lookalikes];
    if (refs.length) out.push(check('AUDIENCE', id('refs'), named('referenced audiences are confirmed in Ads Manager'), refs.every((r) => r.status === 'MEMBER_CONFIRMED'), 'WARNING', refs.every((r) => r.status === 'MEMBER_CONFIRMED') ? 'A member says they exist. This product has not verified them.' : `Proposed only, not verified to exist: ${refs.filter((r) => r.status === 'PROPOSED').map((r) => r.label).join(', ')}.`));
  }
  return out;
}

// ── Campaign configuration ───────────────────────────────────────────────────

export function isHttpsUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && Boolean(u.hostname) && u.hostname.includes('.') && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** The destination with tracking parameters, as it would be pasted into Ads Manager. */
export function trackedUrl(destination: string, utm: MetaConfiguration['ads'][number]['utm']): string {
  if (!isHttpsUrl(destination)) return destination;
  const u = new URL(destination);
  for (const [k, v] of Object.entries(utm)) if (v.trim()) u.searchParams.set(`utm_${k}`, v.trim());
  return u.toString();
}

export interface CreativeReadiness {
  key: string;
  ready: boolean;
  reason: string;
}

export interface MetaPlanForChecks {
  strategy: MetaStrategy | null;
  audiences: MetaAudience[];
  budget: MetaBudget | null;
  creatives: MetaCreative[];
  configuration: MetaConfiguration | null;
}

/**
 * Every check the campaign review and approval use. `readiness` comes from the server, which verifies that each creative's
 * asset exists and is approved; `bannedPhrases` from the brand settings; `evidenceText` is the research the claims may rest on.
 */
export function campaignChecks(plan: MetaPlanForChecks, options: { today: string; readiness: CreativeReadiness[]; bannedPhrases: string[]; evidenceText: string }): MetaCheck[] {
  const { strategy: s, configuration: c, budget } = plan;
  const out: MetaCheck[] = [];
  out.push(check('STRATEGY', 'strategy', 'A campaign strategy exists', Boolean(s), 'BLOCKER', s ? 'The strategy is written.' : 'Write or generate the strategy.'));
  if (s) {
    out.push(check('STRATEGY', 'destination', 'The strategy names a destination', Boolean(s.destinationUrl.trim()), 'WARNING', s.destinationUrl || 'No destination is set in the strategy.'));
    if (s.missingInformation.length) out.push(check('STRATEGY', 'missing', 'No open information gaps', false, 'WARNING', s.missingInformation.slice(0, 3).join(' ')));
  }
  out.push(...audienceChecks(plan.audiences, c?.campaign.specialAdCategory ?? null));
  out.push(...budgetChecks(budget, options.today));
  out.push(check('CREATIVE', 'creatives', 'At least one creative is planned', plan.creatives.length > 0, 'BLOCKER', plan.creatives.length ? `${plan.creatives.length} planned.` : 'Plan a creative.'));
  out.push(check('CONFIGURATION', 'configuration', 'A campaign configuration exists', Boolean(c && c.adSets.length && c.ads.length), 'BLOCKER', c ? `${c.adSets.length} ad set(s), ${c.ads.length} ad(s).` : 'Build the campaign.'));
  if (c) {
    const rules = META_OBJECTIVE_RULES[c.campaign.objective];
    out.push(check('CONFIGURATION', 'name', 'The campaign has a name', c.campaign.name.trim().length > 0, 'BLOCKER', c.campaign.name || 'Name the campaign.'));
    if (s) out.push(check('STRATEGY', 'objective-match', 'The campaign objective matches the strategy', c.campaign.objective === s.campaignObjective, 'BLOCKER', c.campaign.objective === s.campaignObjective ? META_AD_OBJECTIVES[c.campaign.objective] : `Strategy says ${META_AD_OBJECTIVES[s.campaignObjective]}, the campaign says ${META_AD_OBJECTIVES[c.campaign.objective]}.`));
    const cat = c.campaign.specialAdCategory;
    out.push(check('POLICY', 'category-declared', 'The special ad category is decided', cat !== 'UNDECLARED', 'BLOCKER', cat === 'UNDECLARED' ? 'Choose the special ad category. Student accommodation advertising is normally housing advertising.' : META_SPECIAL_CATEGORIES[cat]));
    if (cat === 'NONE') out.push(check('POLICY', 'category-none', 'Choosing no category is explained', c.campaign.categoryReason.trim().length >= 20, 'BLOCKER', c.campaign.categoryReason.trim().length >= 20 ? c.campaign.categoryReason : 'Explain why this is not housing advertising (at least 20 characters). Meta can reject or restrict wrongly declared ads.'));
    for (const a of c.adSets) {
      const id = (x: string) => `${x}:${a.key}`;
      const named = (x: string) => `Ad set ${a.name || a.key}: ${x}`;
      out.push(check('CONFIGURATION', id('audience'), named('uses a planned audience'), plan.audiences.some((x) => x.key === a.audienceKey), 'BLOCKER', plan.audiences.find((x) => x.key === a.audienceKey)?.name ?? 'Choose an audience from the audience plan.'));
      out.push(check('CONFIGURATION', id('budget'), named('has a budget allocation'), Boolean(budget?.allocations.some((x) => x.key === a.budgetKey)), 'BLOCKER', budget?.allocations.find((x) => x.key === a.budgetKey)?.name ?? 'Choose an allocation from the budget plan.'));
      out.push(check('CONFIGURATION', id('goal'), named('the optimization goal fits the objective'), rules.goals.includes(a.optimizationGoal), 'BLOCKER', rules.goals.includes(a.optimizationGoal) ? META_OPTIMIZATION_GOALS[a.optimizationGoal] : `${META_OPTIMIZATION_GOALS[a.optimizationGoal]} is not offered for ${META_AD_OBJECTIVES[c.campaign.objective]}.`));
      out.push(check('CONFIGURATION', id('location'), named('the conversion location fits the objective'), rules.locations.includes(a.conversionLocation), 'BLOCKER', rules.locations.includes(a.conversionLocation) ? META_CONVERSION_LOCATIONS[a.conversionLocation] : `${META_CONVERSION_LOCATIONS[a.conversionLocation]} is not offered for ${META_AD_OBJECTIVES[c.campaign.objective]}.`));
      out.push(check('CONFIGURATION', id('placements'), named('has placements'), a.placements.length > 0, 'BLOCKER', a.placements.map((p) => META_PLACEMENTS[p]).join(', ') || 'Choose placements.'));
      const inRange = budget ? a.startDate >= budget.startDate && a.endDate <= budget.endDate && durationDays(a.startDate, a.endDate) !== null : false;
      out.push(check('CONFIGURATION', id('schedule'), named('runs within the budget dates'), inRange, 'BLOCKER', inRange ? `${a.startDate} to ${a.endDate}.` : 'The schedule must be inside the budget start and end dates.'));
      if (a.conversionLocation === 'WEBSITE') out.push(check('CONFIGURATION', id('destination'), named('has a secure website destination'), isHttpsUrl(a.destinationUrl), 'BLOCKER', a.destinationUrl || 'Add the https:// address.'));
      out.push(check('CONFIGURATION', id('ads'), named('has at least one ad'), c.ads.some((x) => x.adSetKey === a.key), 'BLOCKER', c.ads.some((x) => x.adSetKey === a.key) ? 'Ads attached.' : 'Add an ad to this ad set.'));
    }
    const unusedAlloc = budget?.allocations.filter((x) => !c.adSets.some((a) => a.budgetKey === x.key)) ?? [];
    if (budget) out.push(check('BUDGET', 'allocations-used', 'Every budget allocation is used by an ad set', unusedAlloc.length === 0, 'BLOCKER', unusedAlloc.length ? `No ad set uses: ${unusedAlloc.map((x) => x.name).join(', ')}.` : 'All allocations are used.'));
    for (const ad of c.ads) {
      const id = (x: string) => `${x}:${ad.key}`;
      const named = (x: string) => `Ad ${ad.name || ad.key}: ${x}`;
      const creative = plan.creatives.find((x) => x.key === ad.creativeKey);
      const ready = options.readiness.find((r) => r.key === ad.creativeKey);
      out.push(check('CONFIGURATION', id('adset'), named('belongs to an ad set'), c.adSets.some((a) => a.key === ad.adSetKey), 'BLOCKER', c.adSets.find((a) => a.key === ad.adSetKey)?.name ?? 'Choose an ad set.'));
      out.push(check('CREATIVE', id('creative'), named('its creative asset is ready'), Boolean(creative && ready?.ready), 'BLOCKER', !creative ? 'Choose a planned creative.' : (ready?.reason ?? 'The asset has not been checked.')));
      out.push(check('CONFIGURATION', id('copy'), named('has primary text and a headline'), Boolean(ad.primaryText.trim() && ad.headline.trim()), 'BLOCKER', ad.primaryText.trim() && ad.headline.trim() ? 'Copy is written.' : 'Write the primary text and the headline.'));
      out.push(check('CONFIGURATION', id('url'), named('the destination is a secure web address'), isHttpsUrl(ad.destinationUrl), 'BLOCKER', ad.destinationUrl || 'Add the https:// address.'));
      out.push(check('TRACKING', id('utm'), named('tracking parameters are set'), Boolean(ad.utm.source.trim() && ad.utm.medium.trim() && ad.utm.campaign.trim()), 'BLOCKER', ad.utm.source && ad.utm.medium && ad.utm.campaign ? `utm_source=${ad.utm.source}, utm_medium=${ad.utm.medium}, utm_campaign=${ad.utm.campaign}.` : 'Set utm source, medium and campaign.'));
      const long = [ad.primaryText.length > META_TEXT_GUIDE.primaryText && 'primary text', ad.headline.length > META_TEXT_GUIDE.headline && 'headline', ad.description.length > META_TEXT_GUIDE.description && 'description'].filter(Boolean);
      out.push(check('CONFIGURATION', id('length'), named('text fits Meta’s recommended lengths'), long.length === 0, 'WARNING', long.length ? `May be cut off: ${long.join(', ')}.` : 'Within the recommended lengths.'));
    }
  }
  // Claims and brand rules across everything a viewer would read.
  const copy = [...plan.creatives.flatMap((x) => [x.hook, x.primaryText, x.headline, x.description]), ...(c?.ads.flatMap((a) => [a.primaryText, a.headline, a.description]) ?? [])].join('\n');
  const banned = options.bannedPhrases.filter((b) => b && copy.toLowerCase().includes(b.toLowerCase()));
  out.push(check('CLAIMS', 'banned', 'No phrases the brand avoids', banned.length === 0, 'BLOCKER', banned.length ? `Ad copy contains: ${banned.slice(0, 5).join(', ')}.` : 'None of the organization’s banned phrases appear.'));
  const guarantee = copy.match(/\b(guaranteed?|100%|risk[- ]free|best (price|rate)s? (ever|guaranteed))\b/gi);
  out.push(check('CLAIMS', 'guarantee', 'No guarantees or absolute claims', !guarantee, 'BLOCKER', guarantee ? `Remove claims that cannot be substantiated: ${[...new Set(guarantee)].slice(0, 4).join(', ')}.` : 'No guarantee wording found.'));
  const personal = copy.match(/\b(are you|do you have|you are|your)\b[^.!?\n]{0,40}\b(disab\w*|religio\w*|muslim|christian|hindu|jewish|gay|lesbian|debt|diagnos\w*|pregnan\w*)\b/gi);
  out.push(check('POLICY', 'personal-attributes', 'Copy does not assert personal attributes about the reader', !personal, 'BLOCKER', personal ? 'Ads must not assert or imply personal characteristics of the reader.' : 'No personal attributes are asserted.'));
  const figures = (t: string) => new Set((t.match(/\d[\d.,]*\s?%?/g) ?? []).map((n) => n.replace(/[^\d.]/g, '').replace(/[.,]$/, '')).filter((n) => n.length >= 2));
  const known = figures(options.evidenceText);
  const novel = [...figures(copy)].filter((n) => !known.has(n));
  out.push(check('CLAIMS', 'figures', 'Figures in ad copy are supported by the research', novel.length === 0, 'WARNING', novel.length ? `Not found in the research or strategy: ${novel.slice(0, 6).join(', ')}.` : 'Every figure appears in the research or strategy.'));
  return out;
}

export const summarizeChecks = (checks: Array<Pick<MetaCheck, 'ok' | 'severity'>>) => ({ blockers: checks.filter((c) => !c.ok && c.severity === 'BLOCKER').length, warnings: checks.filter((c) => !c.ok && c.severity === 'WARNING').length });

/** What a person confirms when recording launch preparation. Each is done outside this product, so only a person can say it. */
export const META_LAUNCH_CONFIRMATIONS = [
  { id: 'manual-creation', label: 'I understand the campaign must be created manually in Meta Ads Manager; nothing is sent from here.' },
  { id: 'category-verified', label: 'I will set the special ad category in Ads Manager and have checked the current targeting rules.' },
  { id: 'tracking-tested', label: 'The destination pages open and the tracking parameters were tested.' },
  { id: 'budget-matches', label: 'The budget and schedule entered in Ads Manager must match the approved budget.' },
] as const;
export type MetaLaunchConfirmation = (typeof META_LAUNCH_CONFIRMATIONS)[number]['id'];

// ── Created in the advertising platform ──────────────────────────────────────

/** A person's statement that they created the campaign in the platform. Nothing here verifies or creates it. */
export interface CampaignCreatedMark {
  at: string;
  byName: string | null;
  /** The name it carries in the platform; synchronized campaigns with this name are measured. */
  campaignName: string;
}
/** Campaign names are the same when only letter case and spacing differ. */
export const sameCampaignName = (a: string, b: string) => {
  const tidy = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  return tidy(a) !== '' && tidy(a) === tidy(b);
};
