import type { IntegrationProvider } from '../integrations';

/**
 * Metric definition registry: the single source of truth for every metric the platform
 * stores or calculates — its formula, unit, which providers supply it, the provider field it
 * comes from, and whether a higher value is good. The API exposes it at
 * GET /analytics/metric-definitions and the UI uses it for labels, tooltips and colouring.
 */
export type MetricUnit = 'currency' | 'count' | 'percent' | 'ratio' | 'decimal';
export type MetricPolarity = 'higher_is_better' | 'lower_is_better' | 'neutral';

export interface MetricDefinition {
  key: MetricKey;
  label: string;
  description: string;
  unit: MetricUnit;
  /** `base`: stored per day. `derived`: calculated from aggregated base metrics. */
  kind: 'base' | 'derived';
  formula?: string;
  providers: readonly IntegrationProvider[];
  /** Provider field(s) the base metric is read from. */
  sources?: Partial<Record<IntegrationProvider, string>>;
  polarity: MetricPolarity;
  /** Whether summing daily values gives a correct total for a longer period. */
  additive: boolean;
  notes?: string;
}

const BOTH = ['GOOGLE_ADS', 'META_ADS'] as const;

export const METRIC_DEFINITIONS = {
  spend: {
    key: 'spend', label: 'Spend', unit: 'currency', kind: 'base', providers: BOTH, polarity: 'neutral', additive: true,
    description: 'Amount spent, in the ad account currency. Stored as integer micros.',
    sources: { GOOGLE_ADS: 'metrics.cost_micros', META_ADS: 'spend (major units → micros)' },
    notes: 'Never summed across currencies. More spend is neither good nor bad by itself.',
  },
  impressions: {
    key: 'impressions', label: 'Impressions', unit: 'count', kind: 'base', providers: BOTH, polarity: 'higher_is_better', additive: true,
    description: 'Times ads were shown.', sources: { GOOGLE_ADS: 'metrics.impressions', META_ADS: 'impressions' },
  },
  reach: {
    key: 'reach', label: 'Reach', unit: 'count', kind: 'base', providers: ['META_ADS'], polarity: 'higher_is_better', additive: false,
    description: 'Unique people who saw ads (Meta only; Google Ads reports no comparable reach).',
    sources: { META_ADS: 'reach' },
    notes: 'Reach is de-duplicated per day. For multi-day ranges the platform shows the sum of daily reach, which counts a person once per day they were reached — an upper bound, not unique reach.',
  },
  frequency: {
    key: 'frequency', label: 'Frequency', unit: 'decimal', kind: 'derived', providers: ['META_ADS'], polarity: 'neutral', additive: false,
    description: 'Average impressions per person reached.', formula: 'impressions (Meta) / reach (sum of daily reach)',
    notes: 'For multi-day ranges this is an average daily frequency.',
  },
  clicks: {
    key: 'clicks', label: 'Clicks (all)', unit: 'count', kind: 'base', providers: BOTH, polarity: 'higher_is_better', additive: true,
    description: 'All clicks. Meta "clicks" include likes, comments, profile and expand clicks; Google clicks are ad clicks.',
    sources: { GOOGLE_ADS: 'metrics.clicks', META_ADS: 'clicks' },
  },
  linkClicks: {
    key: 'linkClicks', label: 'Link clicks', unit: 'count', kind: 'base', providers: ['META_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'Clicks on links that lead to destinations (Meta). Distinct from all clicks.', sources: { META_ADS: 'inline_link_clicks' },
  },
  interactions: {
    key: 'interactions', label: 'Interactions', unit: 'count', kind: 'base', providers: ['GOOGLE_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'Main user actions for the ad format (clicks, video views, calls…).', sources: { GOOGLE_ADS: 'metrics.interactions' },
  },
  ctr: {
    key: 'ctr', label: 'CTR', unit: 'percent', kind: 'derived', providers: BOTH, polarity: 'higher_is_better', additive: false,
    description: 'Click-through rate.', formula: 'clicks / impressions × 100',
  },
  linkCtr: {
    key: 'linkCtr', label: 'Link CTR', unit: 'percent', kind: 'derived', providers: ['META_ADS'], polarity: 'higher_is_better', additive: false,
    description: 'Link click-through rate (Meta).', formula: 'link clicks / impressions × 100',
  },
  interactionRate: {
    key: 'interactionRate', label: 'Interaction rate', unit: 'percent', kind: 'derived', providers: ['GOOGLE_ADS'], polarity: 'higher_is_better', additive: false,
    description: 'Interactions per impression (Google).', formula: 'interactions / impressions × 100',
  },
  cpc: {
    key: 'cpc', label: 'Avg. CPC', unit: 'currency', kind: 'derived', providers: BOTH, polarity: 'lower_is_better', additive: false,
    description: 'Average cost per click (all clicks).', formula: 'spend / clicks',
  },
  cpm: {
    key: 'cpm', label: 'Avg. CPM', unit: 'currency', kind: 'derived', providers: BOTH, polarity: 'lower_is_better', additive: false,
    description: 'Cost per thousand impressions.', formula: 'spend / impressions × 1000',
  },
  conversions: {
    key: 'conversions', label: 'Conversions', unit: 'decimal', kind: 'base', providers: BOTH, polarity: 'higher_is_better', additive: true,
    description: 'Conversions as defined per platform: Google "conversions" (primary conversion actions); Meta the sum of the organization’s configured conversion events.',
    sources: { GOOGLE_ADS: 'metrics.conversions', META_ADS: 'actions (configured conversion events)' },
    notes: 'Google may report fractional conversions under data-driven attribution.',
  },
  allConversions: {
    key: 'allConversions', label: 'All conversions', unit: 'decimal', kind: 'base', providers: ['GOOGLE_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'All conversion actions including secondary ones (Google).', sources: { GOOGLE_ADS: 'metrics.all_conversions' },
  },
  viewThroughConversions: {
    key: 'viewThroughConversions', label: 'View-through conversions', unit: 'count', kind: 'base', providers: ['GOOGLE_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'Conversions after an impression without a click (Google).', sources: { GOOGLE_ADS: 'metrics.view_through_conversions' },
  },
  conversionValue: {
    key: 'conversionValue', label: 'Conversion value', unit: 'currency', kind: 'base', providers: BOTH, polarity: 'higher_is_better', additive: true,
    description: 'Value attributed to conversions, in account currency (micros).',
    sources: { GOOGLE_ADS: 'metrics.conversions_value', META_ADS: 'action_values (configured value events)' },
  },
  conversionRate: {
    key: 'conversionRate', label: 'Conversion rate', unit: 'percent', kind: 'derived', providers: BOTH, polarity: 'higher_is_better', additive: false,
    description: 'Conversions per click.', formula: 'conversions / clicks × 100',
  },
  costPerConversion: {
    key: 'costPerConversion', label: 'Cost / conversion (CPA)', unit: 'currency', kind: 'derived', providers: BOTH, polarity: 'lower_is_better', additive: false,
    description: 'Cost per acquisition.', formula: 'spend / conversions',
  },
  leads: {
    key: 'leads', label: 'Leads', unit: 'decimal', kind: 'base', providers: BOTH, polarity: 'higher_is_better', additive: true,
    description: 'Conversions explicitly classified as leads: Google conversion actions in lead categories; Meta the configured lead events. Never inferred from other conversions.',
    sources: { GOOGLE_ADS: 'metrics.conversions by segments.conversion_action_category', META_ADS: 'actions (configured lead events)' },
  },
  cpl: {
    key: 'cpl', label: 'Cost / lead (CPL)', unit: 'currency', kind: 'derived', providers: BOTH, polarity: 'lower_is_better', additive: false,
    description: 'Cost per lead. Only defined where leads are tracked.', formula: 'spend / leads',
  },
  roas: {
    key: 'roas', label: 'ROAS', unit: 'ratio', kind: 'derived', providers: BOTH, polarity: 'higher_is_better', additive: false,
    description: 'Return on ad spend. Only shown when conversion value is reported.', formula: 'conversion value / spend',
  },
  purchases: {
    key: 'purchases', label: 'Purchases', unit: 'count', kind: 'base', providers: ['META_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'Purchase events (Meta, de-duplicated across pixel/omni action types).', sources: { META_ADS: 'actions: omni_purchase | purchase | offsite_conversion.fb_pixel_purchase' },
  },
  landingPageViews: {
    key: 'landingPageViews', label: 'Landing page views', unit: 'count', kind: 'base', providers: ['META_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'Loads of the destination page after a link click (Meta).', sources: { META_ADS: 'actions: landing_page_view' },
  },
  outboundClicks: {
    key: 'outboundClicks', label: 'Outbound clicks', unit: 'count', kind: 'base', providers: ['META_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'Clicks that take people off Meta technologies (Meta).', sources: { META_ADS: 'outbound_clicks' },
  },
  postEngagement: {
    key: 'postEngagement', label: 'Post engagement', unit: 'count', kind: 'base', providers: ['META_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'Reactions, comments, shares, saves, link and media clicks on the ad (Meta).', sources: { META_ADS: 'actions: post_engagement' },
  },
  videoViews: {
    key: 'videoViews', label: 'Video views (3s)', unit: 'count', kind: 'base', providers: ['META_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'Video plays of at least 3 seconds (Meta).', sources: { META_ADS: 'actions: video_view' },
  },
  thruPlays: {
    key: 'thruPlays', label: 'ThruPlays', unit: 'count', kind: 'base', providers: ['META_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'Videos played to completion or for at least 15 seconds (Meta).', sources: { META_ADS: 'video_thruplay_watched_actions' },
  },
  videoP25: {
    key: 'videoP25', label: 'Video 25% watched', unit: 'count', kind: 'base', providers: ['META_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'Plays reaching 25% of the video (Meta).', sources: { META_ADS: 'video_p25_watched_actions' },
  },
  videoP50: {
    key: 'videoP50', label: 'Video 50% watched', unit: 'count', kind: 'base', providers: ['META_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'Plays reaching 50% of the video (Meta).', sources: { META_ADS: 'video_p50_watched_actions' },
  },
  videoP75: {
    key: 'videoP75', label: 'Video 75% watched', unit: 'count', kind: 'base', providers: ['META_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'Plays reaching 75% of the video (Meta).', sources: { META_ADS: 'video_p75_watched_actions' },
  },
  videoP100: {
    key: 'videoP100', label: 'Video completed', unit: 'count', kind: 'base', providers: ['META_ADS'], polarity: 'higher_is_better', additive: true,
    description: 'Plays reaching 100% of the video (Meta).', sources: { META_ADS: 'video_p100_watched_actions' },
  },
  searchImpressionShare: {
    key: 'searchImpressionShare', label: 'Search impression share', unit: 'percent', kind: 'base', providers: ['GOOGLE_ADS'], polarity: 'higher_is_better', additive: false,
    description: 'Impressions received / impressions eligible on the Search Network (Google; Search & Shopping only).',
    sources: { GOOGLE_ADS: 'metrics.search_impression_share' },
    notes: 'Aggregated across days/campaigns weighted by estimated eligible impressions (impressions / share). Google reports values below 10% as 9.99%.',
  },
  searchBudgetLostImpressionShare: {
    key: 'searchBudgetLostImpressionShare', label: 'Search lost IS (budget)', unit: 'percent', kind: 'base', providers: ['GOOGLE_ADS'], polarity: 'lower_is_better', additive: false,
    description: 'Share of eligible Search impressions lost to insufficient budget (Google).', sources: { GOOGLE_ADS: 'metrics.search_budget_lost_impression_share' },
  },
  searchRankLostImpressionShare: {
    key: 'searchRankLostImpressionShare', label: 'Search lost IS (rank)', unit: 'percent', kind: 'base', providers: ['GOOGLE_ADS'], polarity: 'lower_is_better', additive: false,
    description: 'Share of eligible Search impressions lost to Ad Rank (Google).', sources: { GOOGLE_ADS: 'metrics.search_rank_lost_impression_share' },
  },
} as const satisfies Record<string, Omit<MetricDefinition, 'key'> & { key: string }>;

export type MetricKey = keyof typeof METRIC_DEFINITIONS;

export const METRIC_KEYS = Object.keys(METRIC_DEFINITIONS) as MetricKey[];

export function metricDefinition(key: MetricKey): MetricDefinition {
  return METRIC_DEFINITIONS[key] as MetricDefinition;
}
