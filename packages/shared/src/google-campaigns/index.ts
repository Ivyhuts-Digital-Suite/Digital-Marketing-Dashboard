import { allocationsMinor, durationDays, fromMinor, isDay, isHttpsUrl, SENSITIVE_TARGETING, totalPlannedMinor, type MetaCheck, type MetaRecommendation, type MetaHistory } from '../meta-campaigns';

/**
 * Google Ads / SEM planning vocabulary and rules (Phase 9). Everything here describes a LOCAL DRAFT. Platform limits are
 * the published Google Ads limits as this product understands them (see docs/GOOGLE_ADS_OBJECTIVE.md); they are not read
 * from an ad account. No search volume, cost, competition or trend data exists in this product.
 */

export const GOOGLE_GOALS = { LEADS: 'Leads', WEBSITE_TRAFFIC: 'Website traffic', SALES: 'Sales or bookings', AWARENESS: 'Brand awareness' } as const;
export type GoogleGoal = keyof typeof GOOGLE_GOALS;
/** Only Search campaigns are planned here. */
export const GOOGLE_CAMPAIGN_TYPES = { SEARCH: 'Search' } as const;
export const GOOGLE_INTENTS = { INFORMATIONAL: 'Informational', NAVIGATIONAL: 'Navigational (brand)', COMMERCIAL: 'Commercial (comparing)', TRANSACTIONAL: 'Transactional (ready to act)' } as const;
export type GoogleIntent = keyof typeof GOOGLE_INTENTS;
export const GOOGLE_FUNNEL_STAGES = { AWARENESS: 'Awareness', CONSIDERATION: 'Consideration', CONVERSION: 'Conversion', RETENTION: 'Retention' } as const;
export type GoogleFunnel = keyof typeof GOOGLE_FUNNEL_STAGES;
export const GOOGLE_MATCH_TYPES = { BROAD: 'Broad match', PHRASE: 'Phrase match', EXACT: 'Exact match' } as const;
export type GoogleMatchType = keyof typeof GOOGLE_MATCH_TYPES;
export const GOOGLE_KEYWORD_SOURCES = {
  MANUAL: 'Entered by hand', AI: 'AI suggestion', LANDING_PAGE: 'AI, from a checked landing page', COMPETITOR: 'AI, from competitor website scans', INTENT_THEME: 'Search-intent template', IMPORT: 'Imported file', ACCOUNT_HISTORY: 'From your account history',
} as const;
export type GoogleKeywordSource = keyof typeof GOOGLE_KEYWORD_SOURCES;
export const GOOGLE_NEGATIVE_LEVELS = { CAMPAIGN: 'Campaign', AD_GROUP: 'Ad group' } as const;
export type GoogleNegativeLevel = keyof typeof GOOGLE_NEGATIVE_LEVELS;
export const GOOGLE_BIDDING = {
  MAXIMIZE_CLICKS: 'Maximize clicks', MAXIMIZE_CONVERSIONS: 'Maximize conversions', MAXIMIZE_CONVERSION_VALUE: 'Maximize conversion value', MANUAL_CPC: 'Manual CPC', TARGET_IMPRESSION_SHARE: 'Target impression share',
} as const;
export type GoogleBidding = keyof typeof GOOGLE_BIDDING;
export const GOOGLE_LOCATION_TYPES = { COUNTRY: 'Country', REGION: 'Region or state', CITY: 'City', POSTAL_CODE: 'Postcode', RADIUS: 'Radius around a place' } as const;
export type GoogleLocationType = keyof typeof GOOGLE_LOCATION_TYPES;
export const GOOGLE_PRESENCE = { PRESENCE: 'People in or regularly in the locations', PRESENCE_OR_INTEREST: 'People in, or showing interest in, the locations' } as const;
export type GooglePresence = keyof typeof GOOGLE_PRESENCE;
export const GOOGLE_AUDIENCE_KINDS = { REMARKETING: 'Your data (remarketing list)', CUSTOM: 'Custom segment', IN_MARKET: 'In-market segment', AFFINITY: 'Affinity segment', CUSTOMER_MATCH: 'Customer Match list' } as const;
export type GoogleAudienceKind = keyof typeof GOOGLE_AUDIENCE_KINDS;
export const GOOGLE_AUDIENCE_MODES = { OBSERVATION: 'Observation (report only)', TARGETING: 'Targeting (restrict reach)' } as const;
export type GoogleAudienceMode = keyof typeof GOOGLE_AUDIENCE_MODES;
export const GOOGLE_AGE_RANGES = ['18-24', '25-34', '35-44', '45-54', '55-64', '65+', 'UNKNOWN'] as const;
export const GOOGLE_GENDERS = ['FEMALE', 'MALE', 'UNKNOWN'] as const;
export const GOOGLE_RESTRICTED_CATEGORIES = { UNDECLARED: 'Not decided yet', NONE: 'None', HOUSING: 'Housing', EMPLOYMENT: 'Employment', CONSUMER_FINANCE: 'Consumer finance' } as const;
export type GoogleRestrictedCategory = keyof typeof GOOGLE_RESTRICTED_CATEGORIES;
export const GOOGLE_CONVERSION_TRACKING = { NOT_SET: 'Not set up', PLANNED: 'Planned', MEMBER_CONFIRMED: 'A member says it works in Google Ads' } as const;
export type GoogleConversionTracking = keyof typeof GOOGLE_CONVERSION_TRACKING;
export const GOOGLE_MOBILE_CHECKS = { readable: 'Text is readable without zooming', tapTargets: 'Buttons and links are easy to tap', form: 'The form is short and works on a phone', noOverlay: 'Nothing covers the content on load', cta: 'The call to action is visible without scrolling' } as const;
export type GoogleMobileCheck = keyof typeof GOOGLE_MOBILE_CHECKS;

export const GOOGLE_LIMITS = {
  // Responsive search ads and keywords: published platform limits.
  headlinesMin: 3, headlinesMax: 15, headlineChars: 30, descriptionsMin: 2, descriptionsMax: 4, descriptionChars: 90, pathChars: 15, keywordChars: 80, keywordWords: 10,
  /** Google bills at most 30.4 times the average daily budget in a month, and up to twice it on one day. */
  monthlyBudgetDays: 30.4, dailyOverdelivery: 2,
  // This product's own bounds.
  opportunitiesPerRun: 18, targetItems: 6, contextChars: 600, versionsKept: 10, keywords: 300, negatives: 300, adGroups: 20, ads: 40, adsPerGroup: 3, locations: 40, languages: 10, audiences: 15, landingPages: 20, allocations: 20, scenarios: 4, proposals: 30, proposalItems: 60, linkedCampaigns: 5, notes: 100, importRows: 500, importBytes: 200_000,
  historyDays: 180, minHistoryDays: 7, minImpressions: 1000, minClicks: 50, minConversions: 15, maxDurationDays: 366,
} as const;

export const GOOGLE_STRATEGY_SECTIONS = ['campaignGoal', 'businessObjective', 'offer', 'valueProposition', 'coreMessage', 'keywordThemes', 'brandStrategy', 'competitorConsiderations', 'conversionAction'] as const;
export type GoogleStrategySection = (typeof GOOGLE_STRATEGY_SECTIONS)[number];
export const GOOGLE_STRATEGY_SECTION_LABELS: Record<GoogleStrategySection, string> = { campaignGoal: 'Campaign goal', businessObjective: 'Business objective', offer: 'Offer', valueProposition: 'Value proposition', coreMessage: 'Core message', keywordThemes: 'Keyword themes', brandStrategy: 'Brand strategy', competitorConsiderations: 'Competitor considerations', conversionAction: 'Conversion action' };
export const GOOGLE_PROPOSAL_KINDS = ['keywords', 'negatives', 'ad'] as const;
export type GoogleProposalKind = (typeof GOOGLE_PROPOSAL_KINDS)[number];
/** Where keyword ideas are drawn from. Templates are deterministic; the rest use AI. */
export const GOOGLE_IDEA_SOURCES = { CONTEXT: 'Strategy and research', LANDING_PAGE: 'Checked landing pages', COMPETITOR: 'Competitor website scans', INTENT_THEME: 'Search-intent templates (no AI)' } as const;
export type GoogleIdeaSource = keyof typeof GOOGLE_IDEA_SOURCES;
export const GOOGLE_OPPORTUNITY_STATUSES = ['NEW', 'SAVED', 'DISMISSED'] as const;
export type GoogleOpportunityStatus = (typeof GOOGLE_OPPORTUNITY_STATUSES)[number];

export interface GoogleTheme {
  id: string;
  label: string;
  goal: GoogleGoal;
  intent: GoogleIntent;
  funnel: GoogleFunnel;
  audience: string;
  segment: string;
  scopes: Array<'country' | 'city' | 'university'>;
  title: string;
  suggestion: string;
  intakeRelevant: boolean;
  housing: boolean;
  needsHistory: boolean;
  match: string[];
}
export const GOOGLE_THEMES: GoogleTheme[] = [
  { id: 'accommodation', label: 'Student accommodation searches', goal: 'LEADS', intent: 'TRANSACTIONAL', funnel: 'CONVERSION', audience: 'People searching for student accommodation in the place', segment: 'Students ready to book', scopes: ['city', 'university', 'country'], title: '{place}: capture student accommodation searches', suggestion: 'Answer people who are already looking for a room.', intakeRelevant: false, housing: true, needsHistory: false, match: ['accommodation', 'housing', 'room'] },
  { id: 'intake', label: 'Intake-timed housing searches', goal: 'LEADS', intent: 'COMMERCIAL', funnel: 'CONSIDERATION', audience: 'Students planning for the coming intake', segment: 'Admitted students', scopes: ['city', 'university', 'country'], title: '{place}: housing searches ahead of the {intake} intake', suggestion: 'Be present when students compare options before the intake.', intakeRelevant: true, housing: true, needsHistory: false, match: ['intake', 'semester', 'arrival'] },
  { id: 'university', label: 'Housing near a university', goal: 'LEADS', intent: 'TRANSACTIONAL', funnel: 'CONVERSION', audience: 'Students searching near the university', segment: 'Students of the university', scopes: ['university'], title: '{place}: rooms near campus', suggestion: 'Match university-name searches to nearby listings.', intakeRelevant: true, housing: true, needsHistory: false, match: ['university', 'campus', 'near'] },
  { id: 'research', label: 'Early research searches', goal: 'WEBSITE_TRAFFIC', intent: 'INFORMATIONAL', funnel: 'AWARENESS', audience: 'People researching life and costs in the place', segment: 'Prospective students', scopes: ['city', 'country'], title: '{place}: guide people researching student living', suggestion: 'Send research searches to useful guides, not a booking form.', intakeRelevant: false, housing: false, needsHistory: false, match: ['guide', 'cost', 'living'] },
  { id: 'brand', label: 'Brand searches', goal: 'LEADS', intent: 'NAVIGATIONAL', funnel: 'CONVERSION', audience: 'People searching for the brand', segment: 'People who already know the brand', scopes: ['city', 'country'], title: '{place}: protect searches for your brand', suggestion: 'Show your own page to people who search your name.', intakeRelevant: false, housing: false, needsHistory: false, match: ['brand'] },
  { id: 'competitor', label: 'Comparison searches', goal: 'LEADS', intent: 'COMMERCIAL', funnel: 'CONSIDERATION', audience: 'People comparing accommodation providers', segment: 'Students comparing options', scopes: ['city', 'country'], title: '{place}: reach people comparing providers', suggestion: 'Target comparison searches with honest differences. Bidding on competitor names needs care and a policy check.', intakeRelevant: false, housing: true, needsHistory: false, match: ['compare', 'alternative', 'best'] },
  { id: 'returning', label: 'Returning visitors', goal: 'LEADS', intent: 'TRANSACTIONAL', funnel: 'RETENTION', audience: 'People who visited before and search again', segment: 'Previous visitors and enquirers', scopes: ['city', 'country'], title: '{place}: reach returning visitors when they search again', suggestion: 'Adjust for people who already visited. Needs a verified audience list in the ad account.', intakeRelevant: false, housing: true, needsHistory: true, match: ['return', 'visitor'] },
];

// ── Plan types ───────────────────────────────────────────────────────────────

export interface GoogleStrategy {
  campaignGoal: string;
  goal: GoogleGoal;
  businessObjective: string;
  market: string;
  audience: string;
  geographicTarget: string;
  searchIntent: GoogleIntent;
  funnelStage: GoogleFunnel;
  primaryService: string;
  offer: string;
  valueProposition: string;
  coreMessage: string;
  landingPageUrl: string;
  conversionAction: string;
  keywordThemes: string[];
  brandStrategy: string;
  competitorConsiderations: string;
  assumptions: string[];
  risks: string[];
  missingInformation: string[];
}

export interface GoogleKeyword {
  id: string;
  text: string;
  intent: GoogleIntent;
  topic: string;
  funnel: GoogleFunnel;
  market: string;
  language: string;
  matchType: GoogleMatchType;
  destinationUrl: string;
  notes: string;
  evidence: string;
  source: GoogleKeywordSource;
}

export interface GoogleAdGroupPlan {
  key: string;
  name: string;
  theme: string;
  intent: GoogleIntent;
  funnel: GoogleFunnel;
  geo: string;
  keywordIds: string[];
}
export interface GoogleNegative {
  id: string;
  text: string;
  matchType: GoogleMatchType;
  level: GoogleNegativeLevel;
  /** The ad group, for ad-group level negatives. */
  groupKey: string;
  reason: string;
  source: 'MANUAL' | 'AI';
}
export interface GoogleGrouping {
  groups: GoogleAdGroupPlan[];
  negatives: GoogleNegative[];
}

export interface GoogleAudience {
  locations: Array<{ type: GoogleLocationType; value: string; radiusKm: number | null; excluded: boolean; status: 'PROPOSED' | 'MEMBER_CONFIRMED' }>;
  presence: GooglePresence;
  languages: string[];
  segments: Array<{ label: string; kind: GoogleAudienceKind; mode: GoogleAudienceMode; excluded: boolean; status: 'PROPOSED' | 'MEMBER_CONFIRMED'; note: string }>;
  excludedAgeRanges: string[];
  excludedGenders: string[];
  funnelStage: GoogleFunnel;
  retargeting: string;
  notes: string;
}

export interface GoogleScenario {
  name: string;
  budgetType: 'DAILY' | 'LIFETIME';
  amount: number;
  days: number;
}
/** LIFETIME is Google's "campaign total budget". Allocations are a planning split by ad group; Google sets budget per campaign. */
export interface GoogleBudget {
  currency: string;
  budgetType: 'DAILY' | 'LIFETIME';
  amount: number;
  startDate: string;
  endDate: string;
  allocations: Array<{ key: string; name: string; sharePct: number }>;
  scenarios: GoogleScenario[];
  rationale: string;
  assumptions: string[];
  risks: string[];
  assumedMetrics: { cpc: number | null; ctrPct: number | null; conversionRatePct: number | null };
}

export interface GoogleLandingPage {
  key: string;
  url: string;
  title: string;
  objective: string;
  conversionAction: string;
  cta: string;
  audienceAlignment: string;
  intentAlignment: string;
  relevance: string;
  requirements: string[];
  /** What a member checked on a phone themselves. */
  mobile: GoogleMobileCheck[];
  content: Array<{ kind: 'CONTENT_ITEM' | 'VIDEO_PROJECT'; refId: string }>;
}
/** What the server saw when it actually requested a page. Written only by the server. */
export interface GooglePageCheck {
  url: string;
  checkedAt: string;
  ok: boolean;
  error: string | null;
  status: number | null;
  finalUrl: string | null;
  https: boolean;
  title: string | null;
  metaDescription: string | null;
  headings: string[];
  hasViewport: boolean;
  hasForm: boolean;
  noindex: boolean;
  wordCount: number;
  bytes: number;
  /** One server-side request time. Not a page speed score. */
  responseMs: number | null;
  excerpt: string;
}

export interface GoogleAdAsset {
  text: string;
  /** A pinned position (1-based), or none. */
  pin: number | null;
}
export interface GoogleAd {
  key: string;
  groupKey: string;
  name: string;
  headlines: GoogleAdAsset[];
  descriptions: GoogleAdAsset[];
  finalUrl: string;
  path1: string;
  path2: string;
  claimsEvidence: string;
}

export interface GoogleConfiguration {
  campaign: {
    name: string;
    type: 'SEARCH';
    goal: GoogleGoal;
    networks: { searchPartners: boolean; display: boolean };
    bidding: { strategy: GoogleBidding; targetCpa: number | null; targetRoasPct: number | null; maxCpc: number | null };
    restrictedCategory: GoogleRestrictedCategory;
    categoryReason: string;
    schedule: { startDate: string; endDate: string; notes: string };
    conversion: { action: string; tracking: GoogleConversionTracking };
    tracking: { source: string; medium: string; campaign: string; content: string; term: string };
    notes: string;
  };
  adGroups: Array<{ groupKey: string; maxCpc: number | null; biddingNote: string; audienceNote: string; landingKey: string }>;
}

export interface GooglePlanForChecks {
  strategy: GoogleStrategy | null;
  keywords: GoogleKeyword[];
  grouping: GoogleGrouping | null;
  audience: GoogleAudience | null;
  budget: GoogleBudget | null;
  landing: GoogleLandingPage[];
  ads: GoogleAd[];
  configuration: GoogleConfiguration | null;
}

// ── Text rules ───────────────────────────────────────────────────────────────

/** Google counts double-width characters (Chinese, Japanese, Korean and full-width forms) as two. */
export function adTextLength(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    n += (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x20000 && c <= 0x3fffd) ? 2 : 1;
  }
  return n;
}

const KEYWORD_FORBIDDEN = /[@%^!(){};~`<>?\\|=,"[\]]|\p{Extended_Pictographic}/u;
/** Why a keyword cannot be entered in Google Ads, or null. Asterisks are allowed only in negatives. */
export function keywordProblem(text: string, negative = false): string | null {
  const t = text.trim();
  if (!t) return 'The keyword is empty.';
  if (t.length > GOOGLE_LIMITS.keywordChars) return `Longer than ${GOOGLE_LIMITS.keywordChars} characters.`;
  if (t.split(/\s+/).length > GOOGLE_LIMITS.keywordWords) return `More than ${GOOGLE_LIMITS.keywordWords} words.`;
  if (KEYWORD_FORBIDDEN.test(t)) return 'Contains a symbol or emoji Google does not accept. Choose the match type instead of typing quotes or brackets.';
  if (!negative && t.includes('*')) return 'An asterisk is only allowed in a negative keyword.';
  return null;
}
export const normalizeKeyword = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
/** The keyword as Google Ads Editor and the interface write it. */
export const formatKeyword = (text: string, matchType: GoogleMatchType) => (matchType === 'EXACT' ? `[${text}]` : matchType === 'PHRASE' ? `"${text}"` : text);

export interface KeywordConflict {
  negativeId: string;
  negative: string;
  keywordId: string;
  keyword: string;
  groupKey: string;
}
/**
 * Negatives that would obviously stop a planned keyword's own search from showing: negative exact equals it, negative
 * phrase appears in it in order, negative broad has all its words in it. Negatives do not match close variants.
 */
export function negativeConflicts(keywords: Array<Pick<GoogleKeyword, 'id' | 'text'>>, grouping: GoogleGrouping | null): KeywordConflict[] {
  if (!grouping) return [];
  const out: KeywordConflict[] = [];
  const words = (s: string) => normalizeKeyword(s).split(' ');
  for (const g of grouping.groups) {
    for (const id of g.keywordIds) {
      const k = keywords.find((x) => x.id === id);
      if (!k) continue;
      const kw = words(k.text);
      for (const n of grouping.negatives) {
        if (n.level === 'AD_GROUP' && n.groupKey !== g.key) continue;
        const nw = words(n.text);
        const hit = n.matchType === 'EXACT' ? kw.join(' ') === nw.join(' ') : n.matchType === 'PHRASE' ? ` ${kw.join(' ')} `.includes(` ${nw.join(' ')} `) : nw.every((w) => kw.includes(w));
        if (hit) out.push({ negativeId: n.id, negative: formatKeyword(n.text, n.matchType), keywordId: k.id, keyword: k.text, groupKey: g.key });
      }
    }
  }
  return out;
}

/** Deterministic keyword ideas from search-intent templates. They carry no volume, cost or competition figure. */
export function intentThemeKeywords(place: { city: string | null; university: string | null; country: string | null; allListings?: boolean | undefined }): Array<{ text: string; intent: GoogleIntent; funnel: GoogleFunnel; matchType: GoogleMatchType; topic: string }> {
  // Ideas about all listings name no destination.
  const names = place.allListings ? ['abroad'] : [place.university, place.city, place.city ? null : place.country].filter((x): x is string => Boolean(x));
  const templates: Array<[string, GoogleIntent, GoogleFunnel, GoogleMatchType, string]> = [
    ['student accommodation {p}', 'TRANSACTIONAL', 'CONVERSION', 'PHRASE', 'Accommodation'],
    ['student housing {p}', 'TRANSACTIONAL', 'CONVERSION', 'PHRASE', 'Accommodation'],
    ['student rooms near {p}', 'TRANSACTIONAL', 'CONVERSION', 'PHRASE', 'Rooms'],
    ['best student accommodation {p}', 'COMMERCIAL', 'CONSIDERATION', 'PHRASE', 'Comparison'],
    ['student accommodation cost {p}', 'INFORMATIONAL', 'AWARENESS', 'PHRASE', 'Costs'],
    ['where to live as a student in {p}', 'INFORMATIONAL', 'AWARENESS', 'PHRASE', 'Guides'],
  ];
  const phrase = (t: string, p: string) => (place.allListings ? t.replace(/(?:\b(?:in|near) )?\{p\}/, p) : t.replace('{p}', p));
  return names.flatMap((p) => templates.map(([t, intent, funnel, matchType, topic]) => ({ text: normalizeKeyword(phrase(t, p)), intent, funnel, matchType, topic }))).filter((k) => !keywordProblem(k.text));
}

/** A small CSV reader (quoted fields, doubled quotes, CRLF). Values are text only; nothing is evaluated. */
export function parseCsv(input: string, maxRows: number): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const text = input.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length && rows.length <= maxRows; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',' || ch === '\t' || ch === ';') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows.slice(0, maxRows + 1);
}

// ── Forecast ─────────────────────────────────────────────────────────────────

export interface GoogleForecastLine {
  metric: 'clicks' | 'impressions' | 'conversions';
  label: string;
  available: boolean;
  value: number | null;
  basis: string;
  source: 'ACCOUNT_HISTORY' | 'YOUR_ASSUMPTION' | 'UNAVAILABLE';
}
/** `leads` of the shared history shape holds conversions for Google. */
export type GoogleHistory = MetaHistory;

/**
 * Clicks, impressions and conversions from a person's stated assumption, or a straight-line projection of the
 * organization's own synchronized Google Ads history. Otherwise a line says it cannot be calculated, and why.
 */
export function googleForecast(totalMinor: number | null, currency: string, history: GoogleHistory | null, a: GoogleBudget['assumedMetrics']): GoogleForecastLine[] {
  const out: GoogleForecastLine[] = [];
  const unavailable = (metric: GoogleForecastLine['metric'], label: string, basis: string): GoogleForecastLine => ({ metric, label, available: false, value: null, basis, source: 'UNAVAILABLE' });
  const noBudget = totalMinor === null || totalMinor <= 0;
  const fromHistory = (metric: GoogleForecastLine['metric'], label: string, have: number, need: number, what: string): GoogleForecastLine => {
    if (!history || history.currency !== currency) return unavailable(metric, label, history ? `Cannot be calculated: your synchronized history is in ${history.currency}, not ${currency}.` : 'Cannot be calculated: there is no synchronized Google Ads performance and no assumption.');
    if (history.days < GOOGLE_LIMITS.minHistoryDays || have < need || history.spendMinor <= 0) return unavailable(metric, label, `Cannot be calculated: ${history.days} day(s) and ${have} ${what} of history (needs at least ${GOOGLE_LIMITS.minHistoryDays} days and ${need}).`);
    return { metric, label, available: true, value: Math.floor((totalMinor! / history.spendMinor) * have), basis: `Projected from your account history ${history.from} to ${history.to} (${have} ${what} over ${history.days} days, all campaigns). Not specific to these keywords; past results do not guarantee future ones.`, source: 'ACCOUNT_HISTORY' };
  };
  if (noBudget) return (['clicks', 'impressions', 'conversions'] as const).map((m) => unavailable(m, m[0]!.toUpperCase() + m.slice(1), 'Set the budget and dates first.'));
  const assumedClicks = a.cpc && a.cpc > 0 ? Math.floor(fromMinor(totalMinor!) / a.cpc) : null;
  const clicks: GoogleForecastLine = assumedClicks !== null
    ? { metric: 'clicks', label: 'Clicks', available: true, value: assumedClicks, basis: `From your assumption of a cost per click of ${a.cpc} ${currency}. This is not a measured figure.`, source: 'YOUR_ASSUMPTION' }
    : fromHistory('clicks', 'Clicks', history?.clicks ?? 0, GOOGLE_LIMITS.minClicks, 'clicks');
  out.push(clicks);
  out.push(assumedClicks !== null && a.ctrPct && a.ctrPct > 0
    ? { metric: 'impressions', label: 'Impressions', available: true, value: Math.floor(assumedClicks / (a.ctrPct / 100)), basis: `From your assumed cost per click and click-through rate of ${a.ctrPct}%. Not measured.`, source: 'YOUR_ASSUMPTION' }
    : assumedClicks !== null ? unavailable('impressions', 'Impressions', 'Cannot be calculated: add an assumed click-through rate to go with your assumed cost per click.') : fromHistory('impressions', 'Impressions', history?.impressions ?? 0, GOOGLE_LIMITS.minImpressions, 'impressions'));
  out.push(a.conversionRatePct && a.conversionRatePct > 0 && clicks.available
    ? { metric: 'conversions', label: 'Conversions', available: true, value: Math.floor(clicks.value! * (a.conversionRatePct / 100)), basis: `From your assumed conversion rate of ${a.conversionRatePct}% applied to ${clicks.source === 'YOUR_ASSUMPTION' ? 'your assumed' : 'history-projected'} clicks. Not measured.`, source: 'YOUR_ASSUMPTION' }
    : assumedClicks !== null ? unavailable('conversions', 'Conversions', 'Cannot be calculated: add an assumed conversion rate.') : fromHistory('conversions', 'Conversions', history?.leads ?? 0, GOOGLE_LIMITS.minConversions, 'conversions'));
  return out;
}

// ── Recommendations ──────────────────────────────────────────────────────────

export interface GoogleRecommendations {
  keywords: MetaRecommendation<GoogleKeyword[]>;
  grouping: MetaRecommendation<GoogleGrouping>;
  audience: MetaRecommendation<GoogleAudience>;
  budget: MetaRecommendation<GoogleBudget>;
  landing: MetaRecommendation<GoogleLandingPage[]>;
  ads: MetaRecommendation<GoogleAd[]>;
  configuration: MetaRecommendation<GoogleConfiguration>;
}

// ── Checks ───────────────────────────────────────────────────────────────────

export type GoogleCheckArea = 'STRATEGY' | 'KEYWORDS' | 'GROUPING' | 'AUDIENCE' | 'BUDGET' | 'LANDING' | 'ADS' | 'CONFIGURATION' | 'TRACKING' | 'CLAIMS' | 'POLICY';
export type GoogleCheck = Omit<MetaCheck, 'area'> & { area: GoogleCheckArea };
const check = (area: GoogleCheckArea, id: string, label: string, ok: boolean, severity: GoogleCheck['severity'], detail: string): GoogleCheck => ({ id, area, label, ok, severity, detail });
const list = (items: string[], n = 4) => `${items.slice(0, n).join(', ')}${items.length > n ? ` and ${items.length - n} more` : ''}`;
const US_CA = /^(united states( of america)?|usa?|u\.s\.a?\.?|canada)$/i;

export function googleBudgetChecks(b: GoogleBudget | null, today: string): GoogleCheck[] {
  if (!b) return [check('BUDGET', 'budget', 'A budget plan exists', false, 'BLOCKER', 'No budget has been planned.')];
  const out: GoogleCheck[] = [];
  const days = durationDays(b.startDate, b.endDate);
  out.push(check('BUDGET', 'dates', 'The start and end dates are valid', days !== null && days <= GOOGLE_LIMITS.maxDurationDays, 'BLOCKER', days === null ? 'Set a start date and an end date on or after it.' : days > GOOGLE_LIMITS.maxDurationDays ? `Longer than ${GOOGLE_LIMITS.maxDurationDays} days.` : `${days} day${days === 1 ? '' : 's'}.`));
  out.push(check('BUDGET', 'start-future', 'The campaign does not start in the past', !isDay(b.startDate) || b.startDate >= today, 'WARNING', isDay(b.startDate) && b.startDate < today ? `The start date ${b.startDate} has passed.` : 'The start date is today or later.'));
  const total = totalPlannedMinor(b);
  out.push(check('BUDGET', 'amount', 'The budget is above zero', b.amount > 0 && total !== null && total > 0, 'BLOCKER', total === null ? 'The total cannot be calculated yet.' : `Total planned spend ${fromMinor(total).toFixed(2)} ${b.currency}.`));
  const share = b.allocations.reduce((n, a) => n + a.sharePct, 0);
  out.push(check('BUDGET', 'allocation', 'The planned split adds up to 100%', b.allocations.length > 0 && Math.abs(share - 100) < 0.001, 'BLOCKER', b.allocations.length ? `Allocated ${Number(share.toFixed(2))}%.` : 'Add at least one allocation.'));
  const parts = total ? allocationsMinor(total, b.allocations) : [];
  out.push(check('BUDGET', 'allocation-nonzero', 'Every allocation receives money', parts.every((p) => p.amountMinor > 0), 'BLOCKER', parts.some((p) => p.amountMinor <= 0) ? `No money for: ${list(parts.filter((p) => p.amountMinor <= 0).map((p) => p.name))}.` : 'Every allocation is above zero.'));
  out.push(check('BUDGET', 'rationale', 'The budget has a written rationale', b.rationale.trim().length >= 10, 'BLOCKER', b.rationale.trim().length >= 10 ? 'A rationale is recorded.' : 'Say why this amount, so an approver can judge it.'));
  if (b.budgetType === 'DAILY') out.push(check('BUDGET', 'overdelivery', 'Daily spending can exceed the average daily budget', false, 'WARNING', `Google may spend up to ${GOOGLE_LIMITS.dailyOverdelivery} times the daily budget on one day, and up to ${(b.amount * GOOGLE_LIMITS.monthlyBudgetDays).toFixed(2)} ${b.currency} in a month (${GOOGLE_LIMITS.monthlyBudgetDays} × the daily budget).`));
  else out.push(check('BUDGET', 'total-budget', 'Campaign total budgets are confirmed in Google Ads', false, 'WARNING', 'A campaign total budget must be chosen when the campaign is created and may not be available for every account. Confirm it in Google Ads.'));
  return out;
}

export function googleAudienceChecks(a: GoogleAudience | null, category: GoogleRestrictedCategory | null): GoogleCheck[] {
  if (!a) return [check('AUDIENCE', 'audience', 'Geographic and audience planning exists', false, 'BLOCKER', 'Nothing has been planned.')];
  const out: GoogleCheck[] = [];
  const included = a.locations.filter((l) => !l.excluded);
  out.push(check('AUDIENCE', 'locations', 'At least one location is targeted', included.length > 0, 'BLOCKER', included.length ? list(included.map((l) => l.value)) : 'Add a country, region, city or radius.'));
  out.push(check('AUDIENCE', 'languages', 'At least one language is chosen', a.languages.length > 0, 'BLOCKER', a.languages.join(', ') || 'Add a language.'));
  const radius = included.filter((l) => l.type === 'RADIUS' && !l.radiusKm);
  if (radius.length) out.push(check('AUDIENCE', 'radius', 'Every radius target has a distance', false, 'BLOCKER', `No distance for: ${list(radius.map((l) => l.value))}.`));
  const sensitive = [...a.segments.flatMap((s) => [s.label, s.note]), a.retargeting].filter((t) => SENSITIVE_TARGETING.test(t));
  out.push(check('POLICY', 'sensitive', 'No sensitive personal characteristics', sensitive.length === 0, 'BLOCKER', sensitive.length ? `Remove targeting that refers to sensitive characteristics: ${list([...new Set(sensitive)], 3)}.` : 'No audience refers to a sensitive characteristic.'));
  const restricted = category === 'HOUSING' || category === 'EMPLOYMENT' || category === 'CONSUMER_FINANCE';
  if (restricted) {
    const northAmerica = a.locations.filter((l) => !l.excluded && (US_CA.test(l.value.trim()) || /,\s*(usa?|united states|canada)$/i.test(l.value.trim())));
    const reasons = [a.excludedAgeRanges.length > 0 && 'age exclusions', a.excludedGenders.length > 0 && 'gender exclusions', a.locations.some((l) => l.type === 'POSTAL_CODE') && 'postcode targeting'].filter((x): x is string => Boolean(x));
    out.push(check('POLICY', 'category', `Meets the ${GOOGLE_RESTRICTED_CATEGORIES[category].toLowerCase()} restrictions`, !(northAmerica.length && reasons.length), 'BLOCKER', northAmerica.length && reasons.length ? `In the United States and Canada this category cannot use ${reasons.join(', ')}.` : northAmerica.length ? 'No restricted demographic or postcode targeting is used.' : 'The known restriction applies to the United States and Canada. Locations are recognised by name only: check the current policy for your countries.'));
    if (reasons.length && !northAmerica.length) out.push(check('POLICY', 'category-demographics', 'Demographic or postcode restrictions were checked for these countries', false, 'WARNING', `This plan uses ${reasons.join(', ')}. Confirm it is allowed where the ads will show.`));
  }
  const refs = a.segments;
  if (refs.length) out.push(check('AUDIENCE', 'segments', 'Referenced audiences are confirmed in Google Ads', refs.every((r) => r.status === 'MEMBER_CONFIRMED'), 'WARNING', refs.every((r) => r.status === 'MEMBER_CONFIRMED') ? 'A member says they exist. This product has not verified them.' : `Proposed only, not verified to exist: ${list(refs.filter((r) => r.status === 'PROPOSED').map((r) => r.label))}.`));
  return out;
}

/**
 * Every check the campaign review and approval use. `pageChecks` are the server's own observations; `bannedPhrases` come
 * from the brand settings; `evidenceText` is the research that figures in ads may rest on; `assetProblems` are linked
 * content that is missing or unapproved.
 */
export function googleChecks(plan: GooglePlanForChecks, options: { today: string; pageChecks: GooglePageCheck[]; bannedPhrases: string[]; evidenceText: string; assetProblems: string[] }): GoogleCheck[] {
  const { strategy: s, keywords, grouping: g, configuration: c, budget, landing, ads } = plan;
  const out: GoogleCheck[] = [];
  out.push(check('STRATEGY', 'strategy', 'A search strategy exists', Boolean(s), 'BLOCKER', s ? 'The strategy is written.' : 'Write or generate the strategy.'));
  if (s) {
    out.push(check('STRATEGY', 'conversion', 'The strategy names a conversion action', Boolean(s.conversionAction.trim()), 'BLOCKER', s.conversionAction || 'Say what counts as a conversion.'));
    if (s.missingInformation.length) out.push(check('STRATEGY', 'missing', 'No open information gaps', false, 'WARNING', s.missingInformation.slice(0, 3).join(' ')));
  }

  out.push(check('KEYWORDS', 'keywords', 'Keywords are planned', keywords.length > 0, 'BLOCKER', keywords.length ? `${keywords.length} keyword(s).` : 'Add keywords.'));
  const invalid = keywords.filter((k) => keywordProblem(k.text));
  if (keywords.length) out.push(check('KEYWORDS', 'keyword-format', 'Every keyword can be entered in Google Ads', invalid.length === 0, 'BLOCKER', invalid.length ? invalid.slice(0, 3).map((k) => `“${k.text}”: ${keywordProblem(k.text)}`).join(' ') : 'Length, word and symbol limits are met.'));
  const seen = new Set<string>();
  const duplicates = keywords.filter((k) => { const key = `${normalizeKeyword(k.text)}|${k.matchType}`; const dup = seen.has(key); seen.add(key); return dup; });
  if (duplicates.length) out.push(check('KEYWORDS', 'duplicates', 'No duplicate keywords', false, 'WARNING', list(duplicates.map((k) => k.text))));

  const groups = g?.groups ?? [];
  out.push(check('GROUPING', 'groups', 'Ad groups are planned', groups.length > 0, 'BLOCKER', groups.length ? `${groups.length} ad group(s).` : 'Group the keywords.'));
  const emptyGroups = groups.filter((x) => !x.keywordIds.some((id) => keywords.some((k) => k.id === id)));
  if (groups.length) out.push(check('GROUPING', 'empty-groups', 'Every ad group has keywords', emptyGroups.length === 0, 'BLOCKER', emptyGroups.length ? `No keywords in: ${list(emptyGroups.map((x) => x.name))}.` : 'Every ad group has keywords.'));
  const grouped = groups.flatMap((x) => x.keywordIds);
  const loose = keywords.filter((k) => !grouped.includes(k.id));
  if (keywords.length) out.push(check('GROUPING', 'ungrouped', 'Every keyword belongs to an ad group', loose.length === 0, 'WARNING', loose.length ? `Not in a group, so not part of the campaign: ${list(loose.map((k) => k.text))}.` : 'All keywords are grouped.'));
  const conflicts = negativeConflicts(keywords, g);
  out.push(check('GROUPING', 'conflicts', 'No negative keyword blocks a planned keyword', conflicts.length === 0, 'BLOCKER', conflicts.length ? conflicts.slice(0, 3).map((x) => `${x.negative} blocks “${x.keyword}”.`).join(' ') : 'No obvious conflict. Close variants are not checked.'));
  out.push(check('GROUPING', 'negatives', 'Negative keywords were considered', (g?.negatives.length ?? 0) > 0, 'WARNING', g?.negatives.length ? `${g.negatives.length} proposed negative(s).` : 'No negative keyword is planned.'));

  out.push(...googleAudienceChecks(plan.audience, c?.campaign.restrictedCategory ?? null));
  out.push(...googleBudgetChecks(budget, options.today));

  const assumed = budget ? [budget.assumedMetrics.cpc ? `cost per click ${budget.assumedMetrics.cpc} ${budget.currency}` : '', budget.assumedMetrics.ctrPct ? `click-through rate ${budget.assumedMetrics.ctrPct}%` : '', budget.assumedMetrics.conversionRatePct ? `conversion rate ${budget.assumedMetrics.conversionRatePct}%` : ''].filter(Boolean) : [];
  if (budget) out.push(check('BUDGET', 'forecast-assumptions', 'The forecast uses no unmeasured assumptions', assumed.length === 0, 'WARNING', assumed.length ? `Forecast figures rest on your assumptions (${assumed.join(', ')}). They are not measured.` : 'Any forecast shown comes from synchronized history, or none is shown.'));

  out.push(check('LANDING', 'pages', 'Landing pages are planned', landing.length > 0, 'BLOCKER', landing.length ? `${landing.length} page(s).` : 'Plan at least one landing page.'));
  for (const p of landing) {
    const id = (x: string) => `${x}:${p.key}`;
    const named = (x: string) => `${p.title || p.url}: ${x}`;
    out.push(check('LANDING', id('url'), named('is a secure web address'), isHttpsUrl(p.url), 'BLOCKER', p.url));
    const seenPage = options.pageChecks.find((x) => x.url === p.url);
    out.push(check('LANDING', id('checked'), named('was checked and answered'), Boolean(seenPage?.ok), seenPage && !seenPage.ok ? 'BLOCKER' : 'WARNING', !seenPage ? 'Not checked. Nothing is known about this page.' : seenPage.ok ? `Answered ${seenPage.status} on ${seenPage.checkedAt.slice(0, 10)}.` : (seenPage.error ?? `Answered ${seenPage.status}.`)));
    if (seenPage?.ok) out.push(check('LANDING', id('observations'), named('has a title, a heading and a mobile viewport'), Boolean(seenPage.title && seenPage.headings.length && seenPage.hasViewport && !seenPage.noindex), 'WARNING', [!seenPage.title && 'no title', !seenPage.headings.length && 'no main heading seen', !seenPage.hasViewport && 'no mobile viewport tag', seenPage.noindex && 'asks search engines not to index it'].filter(Boolean).join(', ') || 'Seen in the page source.'));
    out.push(check('LANDING', id('conversion'), named('has a conversion action and a call to action'), Boolean(p.conversionAction.trim() && p.cta.trim()), 'BLOCKER', p.conversionAction && p.cta ? `${p.conversionAction}; ${p.cta}.` : 'Say what the visitor should do.'));
  }
  if (options.assetProblems.length) out.push(check('LANDING', 'assets', 'Linked content is approved', false, 'WARNING', options.assetProblems.slice(0, 3).join(' ')));

  out.push(check('ADS', 'ads', 'Ads are written', ads.length > 0, 'BLOCKER', ads.length ? `${ads.length} ad(s).` : 'Write at least one responsive search ad.'));
  for (const ad of ads) {
    const id = (x: string) => `${x}:${ad.key}`;
    const named = (x: string) => `“${ad.name || ad.key}” ${x}`;
    const heads = ad.headlines.filter((h) => h.text.trim());
    const descs = ad.descriptions.filter((h) => h.text.trim());
    out.push(check('ADS', id('group'), named('belongs to an ad group'), groups.some((x) => x.key === ad.groupKey), 'BLOCKER', groups.find((x) => x.key === ad.groupKey)?.name ?? 'Choose an ad group.'));
    out.push(check('ADS', id('headlines'), named(`has ${GOOGLE_LIMITS.headlinesMin} to ${GOOGLE_LIMITS.headlinesMax} headlines`), heads.length >= GOOGLE_LIMITS.headlinesMin && heads.length <= GOOGLE_LIMITS.headlinesMax, 'BLOCKER', `${heads.length} written.`));
    out.push(check('ADS', id('descriptions'), named(`has ${GOOGLE_LIMITS.descriptionsMin} to ${GOOGLE_LIMITS.descriptionsMax} descriptions`), descs.length >= GOOGLE_LIMITS.descriptionsMin && descs.length <= GOOGLE_LIMITS.descriptionsMax, 'BLOCKER', `${descs.length} written.`));
    const long = [...heads.filter((h) => adTextLength(h.text) > GOOGLE_LIMITS.headlineChars), ...descs.filter((h) => adTextLength(h.text) > GOOGLE_LIMITS.descriptionChars)].map((x) => x.text).concat([ad.path1, ad.path2].filter((p) => adTextLength(p) > GOOGLE_LIMITS.pathChars));
    out.push(check('ADS', id('length'), named('every text fits its character limit'), long.length === 0, 'BLOCKER', long.length ? `Too long: ${list(long.map((t) => `“${t}”`), 3)}.` : 'Within the limits.'));
    const dup = [heads, descs].flatMap((set) => set.map((x) => x.text.trim().toLowerCase()).filter((t, i, all) => all.indexOf(t) !== i));
    out.push(check('ADS', id('unique'), named('headlines and descriptions are unique'), dup.length === 0, 'BLOCKER', dup.length ? `Repeated: ${list([...new Set(dup)], 3)}.` : 'No repeats.'));
    const badPin = [...ad.headlines.filter((h) => h.pin !== null && (h.pin < 1 || h.pin > 3)), ...ad.descriptions.filter((h) => h.pin !== null && (h.pin < 1 || h.pin > 2))];
    if (badPin.length) out.push(check('ADS', id('pins'), named('pinned positions exist'), false, 'BLOCKER', 'Headlines can be pinned to positions 1 to 3, descriptions to 1 or 2.'));
    if (ad.path2.trim() && !ad.path1.trim()) out.push(check('ADS', id('paths'), named('display paths are in order'), false, 'BLOCKER', 'The second path needs a first path.'));
    if (/\s/.test(ad.path1) || /\s/.test(ad.path2)) out.push(check('ADS', id('path-spaces'), named('display paths have no spaces'), false, 'BLOCKER', 'Use hyphens in paths.'));
    out.push(check('ADS', id('url'), named('the final URL is a secure web address'), isHttpsUrl(ad.finalUrl), 'BLOCKER', ad.finalUrl || 'Add the https:// address.'));
    if (isHttpsUrl(ad.finalUrl) && landing.length) out.push(check('LANDING', id('planned'), named('lands on a planned page'), landing.some((p) => p.url === ad.finalUrl), 'WARNING', landing.some((p) => p.url === ad.finalUrl) ? ad.finalUrl : 'The final URL is not in the landing page plan.'));
    const group = groups.find((x) => x.key === ad.groupKey);
    const terms = new Set((group?.keywordIds ?? []).flatMap((k) => normalizeKeyword(keywords.find((x) => x.id === k)?.text ?? '').split(' ')).filter((w) => w.length > 3));
    if (terms.size && heads.length) out.push(check('ADS', id('relevance'), named('a headline uses the ad group’s words'), heads.some((h) => normalizeKeyword(h.text).split(' ').some((w) => terms.has(w))), 'WARNING', heads.some((h) => normalizeKeyword(h.text).split(' ').some((w) => terms.has(w))) ? 'At least one headline shares a keyword word.' : 'No headline shares a word with the keywords. This is a simple word check, not Google’s ad strength.'));
  }
  const withoutAd = groups.filter((x) => !ads.some((a) => a.groupKey === x.key));
  if (groups.length) out.push(check('ADS', 'group-ads', 'Every ad group has an ad', withoutAd.length === 0, 'BLOCKER', withoutAd.length ? `No ad in: ${list(withoutAd.map((x) => x.name))}.` : 'Every ad group has an ad.'));
  const crowded = groups.filter((x) => ads.filter((a) => a.groupKey === x.key).length > GOOGLE_LIMITS.adsPerGroup);
  if (crowded.length) out.push(check('ADS', 'group-ad-limit', `At most ${GOOGLE_LIMITS.adsPerGroup} responsive search ads per ad group`, false, 'BLOCKER', list(crowded.map((x) => x.name))));

  out.push(check('CONFIGURATION', 'configuration', 'A campaign draft exists', Boolean(c), 'BLOCKER', c ? `${c.adGroups.length} ad group setting(s).` : 'Build the campaign.'));
  if (c) {
    const camp = c.campaign;
    out.push(check('CONFIGURATION', 'name', 'The campaign has a name', camp.name.trim().length > 0, 'BLOCKER', camp.name || 'Name the campaign.'));
    if (s) out.push(check('STRATEGY', 'goal-match', 'The campaign goal matches the strategy', camp.goal === s.goal, 'BLOCKER', camp.goal === s.goal ? GOOGLE_GOALS[camp.goal] : `Strategy says ${GOOGLE_GOALS[s.goal]}, the campaign says ${GOOGLE_GOALS[camp.goal]}.`));
    out.push(check('POLICY', 'category-declared', 'The restricted category question is answered', camp.restrictedCategory !== 'UNDECLARED', 'BLOCKER', camp.restrictedCategory === 'UNDECLARED' ? 'Say whether this is housing, employment or consumer finance advertising. Student accommodation is normally housing.' : GOOGLE_RESTRICTED_CATEGORIES[camp.restrictedCategory]));
    if (camp.restrictedCategory === 'NONE') out.push(check('POLICY', 'category-none', 'Choosing no category is explained', camp.categoryReason.trim().length >= 20, 'BLOCKER', camp.categoryReason.trim().length >= 20 ? camp.categoryReason : 'Explain why this is not housing advertising (at least 20 characters).'));
    const needsConversions = camp.bidding.strategy === 'MAXIMIZE_CONVERSIONS' || camp.bidding.strategy === 'MAXIMIZE_CONVERSION_VALUE';
    out.push(check('TRACKING', 'conversion-action', 'A conversion action is named', camp.conversion.action.trim().length > 0, 'BLOCKER', camp.conversion.action || 'Name the conversion action.'));
    out.push(check('TRACKING', 'conversion-tracking', 'Conversion tracking is ready for the bidding strategy', camp.conversion.tracking === 'MEMBER_CONFIRMED', needsConversions && camp.conversion.tracking === 'NOT_SET' ? 'BLOCKER' : 'WARNING', camp.conversion.tracking === 'MEMBER_CONFIRMED' ? 'A member says it works. Not verified here.' : needsConversions ? `${GOOGLE_BIDDING[camp.bidding.strategy]} needs working conversion tracking.` : 'Conversion tracking is not confirmed.'));
    if (camp.bidding.strategy === 'MANUAL_CPC') out.push(check('CONFIGURATION', 'max-cpc', 'Manual bidding has a maximum cost per click', Boolean(camp.bidding.maxCpc) || (c.adGroups.length > 0 && c.adGroups.every((x) => x.maxCpc)), 'BLOCKER', 'Set a maximum CPC for the campaign or every ad group.'));
    if (camp.bidding.targetRoasPct && camp.bidding.strategy !== 'MAXIMIZE_CONVERSION_VALUE') out.push(check('CONFIGURATION', 'target-roas', 'The target fits the bidding strategy', false, 'BLOCKER', 'A target ROAS belongs to Maximize conversion value.'));
    if (camp.bidding.targetCpa && camp.bidding.strategy !== 'MAXIMIZE_CONVERSIONS') out.push(check('CONFIGURATION', 'target-cpa', 'The target fits the bidding strategy', false, 'BLOCKER', 'A target CPA belongs to Maximize conversions.'));
    if (camp.networks.display) out.push(check('CONFIGURATION', 'display', 'Search and display traffic are kept apart', false, 'WARNING', 'Including the Display Network mixes very different traffic into a search campaign.'));
    const inRange = budget ? camp.schedule.startDate === budget.startDate && camp.schedule.endDate === budget.endDate : false;
    out.push(check('CONFIGURATION', 'schedule', 'The schedule matches the budget dates', inRange, 'BLOCKER', inRange ? `${camp.schedule.startDate} to ${camp.schedule.endDate}.` : 'The campaign dates must equal the budget dates.'));
    const unset = groups.filter((x) => !c.adGroups.some((y) => y.groupKey === x.key && landing.some((p) => p.key === y.landingKey)));
    out.push(check('CONFIGURATION', 'group-settings', 'Every ad group has a landing page', groups.length > 0 && unset.length === 0, 'BLOCKER', unset.length ? `Choose a landing page for: ${list(unset.map((x) => x.name))}.` : 'Every ad group has one.'));
    out.push(check('TRACKING', 'utm', 'Tracking parameters are set', Boolean(camp.tracking.source.trim() && camp.tracking.medium.trim() && camp.tracking.campaign.trim()), 'BLOCKER', camp.tracking.source && camp.tracking.medium && camp.tracking.campaign ? `utm_source=${camp.tracking.source}, utm_medium=${camp.tracking.medium}, utm_campaign=${camp.tracking.campaign}.` : 'Set utm source, medium and campaign.'));
  }

  const copy = ads.flatMap((a) => [...a.headlines.map((h) => h.text), ...a.descriptions.map((h) => h.text), a.path1, a.path2]).join('\n');
  const banned = options.bannedPhrases.filter((b) => b && copy.toLowerCase().includes(b.toLowerCase()));
  out.push(check('CLAIMS', 'banned', 'No phrases the brand avoids', banned.length === 0, 'BLOCKER', banned.length ? `Ad text contains: ${list(banned, 5)}.` : 'None of the organization’s banned phrases appear.'));
  const guarantee = copy.match(/\b(guaranteed?|100%|risk[- ]free|#\s?1|number one)\b/gi);
  out.push(check('CLAIMS', 'guarantee', 'No guarantees or unprovable superlatives', !guarantee, 'BLOCKER', guarantee ? `Remove claims that cannot be substantiated: ${list([...new Set(guarantee)])}.` : 'No guarantee wording found.'));
  out.push(check('POLICY', 'punctuation', 'Headlines avoid exclamation marks and shouting', !ads.some((a) => a.headlines.some((h) => h.text.includes('!') || /\b[A-Z]{6,}\b/.test(h.text))), 'WARNING', ads.some((a) => a.headlines.some((h) => h.text.includes('!') || /\b[A-Z]{6,}\b/.test(h.text))) ? 'Google’s editorial rules commonly disapprove exclamation marks in headlines and words in capitals.' : 'None found.'));
  const figures = (t: string) => new Set((t.match(/\d[\d.,]*\s?%?/g) ?? []).map((n) => n.replace(/[^\d.]/g, '').replace(/[.,]$/, '')).filter((n) => n.length >= 2));
  const known = figures(options.evidenceText);
  const novel = [...figures(copy)].filter((n) => !known.has(n));
  out.push(check('CLAIMS', 'figures', 'Figures in ads are supported by the research', novel.length === 0, 'WARNING', novel.length ? `Not found in the research or strategy: ${list(novel, 6)}.` : 'Every figure appears in the research or strategy.'));
  return out;
}

export const GOOGLE_LAUNCH_CONFIRMATIONS = [
  { id: 'manual-creation', label: 'I understand the campaign must be created manually in Google Ads; nothing is sent from here.' },
  { id: 'policy-verified', label: 'I checked the restricted-category answer and current Google Ads policies for the targeted countries.' },
  { id: 'tracking-tested', label: 'The landing pages open, and conversion tracking and tracking parameters were tested.' },
  { id: 'budget-matches', label: 'The budget, bidding and schedule entered in Google Ads must match the approved versions.' },
] as const;
