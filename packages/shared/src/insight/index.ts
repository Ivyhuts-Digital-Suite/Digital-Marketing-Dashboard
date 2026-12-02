/**
 * Ivyhuts Insight: the private, read-only API (v1) through which Pulse Grow copies business-level market data.
 * It describes listed accommodation inventory and typical intake months per country (without years, dates or
 * deadlines). It serves no student intake statistics, and nothing in it measures student demand.
 */

export const INSIGHT_BASE_PATH = '/api/integrations/pulse-grow';
export const INSIGHT_PROVIDER_LABEL = 'Ivyhuts Insight';
export const INSIGHT_SOURCE = 'ivyhuts-insight';

/** Datasets Pulse Grow copies, when the provider says it has them. */
export const INSIGHT_SYNC_DATASETS = ['overview', 'countries', 'inventory', 'market-insights', 'postcode-insights', 'sold-out-trend', 'intake-dates'] as const;
export type InsightSyncDataset = (typeof INSIGHT_SYNC_DATASETS)[number];
/** Datasets the provider currently does not supply. They are shown as unavailable and never filled in. */
export const INSIGHT_ABSENT_DATASETS = ['student-intakes'] as const;
export const INSIGHT_DATASETS = [...INSIGHT_SYNC_DATASETS, ...INSIGHT_ABSENT_DATASETS] as const;
export type InsightDataset = (typeof INSIGHT_DATASETS)[number];

export const isInsightSyncDataset = (v: string): v is InsightSyncDataset => (INSIGHT_SYNC_DATASETS as readonly string[]).includes(v);

export const INSIGHT_DATASET_LABELS: Record<InsightDataset, string> = {
  overview: 'Overview', countries: 'Countries', inventory: 'Inventory', 'market-insights': 'Market insights', 'postcode-insights': 'Postcode insights', 'sold-out-trend': 'Sold-out trend', 'intake-dates': 'Intake dates', 'student-intakes': 'Student intake statistics',
};
export const INSIGHT_DATASET_USES: Record<InsightDataset, string> = {
  overview: 'Headline inventory figures for strategy context.',
  countries: 'Which countries have listed accommodation, for geographic priorities.',
  inventory: 'Property listings, available and sold out, with asking prices.',
  'market-insights': 'City inventory, sold-out share and asking prices for opportunities, research and strategy.',
  'postcode-insights': 'Postcodes with the most sold-out listings, for local ideas.',
  'sold-out-trend': 'How listed inventory and its sold-out share changed day by day.',
  'intake-dates': 'Typical intake and application months per country, for timing recommendations.',
  'student-intakes': 'Ivyhuts Insight does not serve student intake statistics.',
};

export const INSIGHT_DATASET_STATUSES = ['AVAILABLE', 'QUEUED', 'SYNCING', 'SYNCED', 'FAILED', 'NOT_AVAILABLE'] as const;
export type InsightDatasetStatus = (typeof INSIGHT_DATASET_STATUSES)[number];
/** STALE is derived from the source capture time; it is never stored. */
export type InsightDatasetDisplayStatus = InsightDatasetStatus | 'STALE';
export const INSIGHT_DATASET_STATUS_LABELS: Record<InsightDatasetDisplayStatus, string> = {
  AVAILABLE: 'Available', QUEUED: 'Waiting to synchronize', SYNCING: 'Synchronizing', SYNCED: 'Synchronized', STALE: 'Stale', FAILED: 'Failed', NOT_AVAILABLE: 'Not available from provider',
};

export const INSIGHT_CONNECTION_STATUSES = ['NOT_TESTED', 'CONNECTED', 'AUTH_FAILED', 'DISABLED', 'PROVIDER_UNAVAILABLE', 'INVALID_RESPONSE', 'TIMEOUT', 'DISCOVERY_FAILED', 'RATE_LIMITED', 'NOT_CONFIGURED'] as const;
export type InsightConnectionStatus = (typeof INSIGHT_CONNECTION_STATUSES)[number];
export const INSIGHT_CONNECTION_LABELS: Record<InsightConnectionStatus, string> = {
  NOT_TESTED: 'Not tested', CONNECTED: 'Connected', AUTH_FAILED: 'Authentication failed', DISABLED: 'Integration disabled', PROVIDER_UNAVAILABLE: 'Provider unavailable', INVALID_RESPONSE: 'Invalid response', TIMEOUT: 'Timeout', DISCOVERY_FAILED: 'Dataset discovery failed', RATE_LIMITED: 'Rate limited', NOT_CONFIGURED: 'Not configured',
};

export const INSIGHT_RUN_STATUSES = ['QUEUED', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED'] as const;
export type InsightRunStatus = (typeof INSIGHT_RUN_STATUSES)[number];
export const INSIGHT_RUN_TRIGGERS = ['manual', 'scheduled'] as const;
export type InsightRunTrigger = (typeof INSIGHT_RUN_TRIGGERS)[number];

/** How often each dataset is copied, in minutes. This says nothing about how often the provider updates it. */
export const INSIGHT_DEFAULT_INTERVALS: Record<InsightSyncDataset, number> = {
  overview: 1440, countries: 1440, inventory: 30, 'market-insights': 1440, 'postcode-insights': 1440, 'sold-out-trend': 1440, 'intake-dates': 1440,
};
export const INSIGHT_INTERVAL_OPTIONS = [30, 60, 180, 360, 720, 1440, 10_080] as const;
export const intervalLabel = (minutes: number) => (minutes < 60 ? `Every ${minutes} minutes` : minutes === 60 ? 'Every hour' : minutes < 1440 ? `Every ${minutes / 60} hours` : minutes === 1440 ? 'Every 24 hours' : `Every ${minutes / 1440} days`);

export const INSIGHT_LIMITS = {
  /** The provider's largest page. */
  pageSize: 200,
  /** A bound on pages for one dataset. */
  maxPages: 1000,
  /** Countries whose own daily history is copied. */
  trendCountries: 40,
  /** The provider's default staleness threshold, used when it does not state one. */
  staleAfterHours: 26,
  recordsPage: 100,
} as const;

/** Stated wherever the data supports a claim. */
export const INSIGHT_CAVEAT = 'Counts and asking prices of listed accommodation. They are not student intake, demand or enrolment figures, and sold-out listings do not by themselves show demand.';
export const INSIGHT_PRICE_CAVEAT = 'The billing period of asking prices is not captured, and prices in different currencies are never added or compared.';

/** Where a fact came from. The capture time is when the source was recorded; the sync time is only when it was copied. */
export interface InsightProvenance {
  provider: typeof INSIGHT_PROVIDER_LABEL;
  dataset: InsightSyncDataset;
  sourceCapturedAt: string | null;
  snapshotDate: string | null;
  syncedAt: string;
  country: string | null;
  city: string | null;
  postcode: string | null;
  /** The record's identifier within the dataset. */
  recordKey: string;
  stale: boolean;
}

export const provenanceNote = (p: Pick<InsightProvenance, 'sourceCapturedAt' | 'stale'>) =>
  `${INSIGHT_PROVIDER_LABEL}, ${p.sourceCapturedAt ? `captured ${p.sourceCapturedAt.slice(0, 10)}` : 'capture date not stated'}${p.stale ? ' (stale)' : ''}`;

// ── Recommendations: intake timing, inventory and source markets ─────────────

/** The six objectives a recommendation can be turned into. */
export const RECOMMENDATION_OBJECTIVES = ['blogs', 'videos', 'ugc', 'linkedin', 'meta', 'google'] as const;
export type RecommendationObjective = (typeof RECOMMENDATION_OBJECTIVES)[number];
export const RECOMMENDATION_OBJECTIVE_INFO: Record<RecommendationObjective, { label: string; action: string; href: string }> = {
  blogs: { label: 'Blog', action: 'Write a blog', href: '/objectives/blogs/discover' },
  videos: { label: 'Remotion video', action: 'Make a video', href: '/objectives/remotion-videos/discover' },
  ugc: { label: 'UGC video', action: 'Plan a UGC video', href: '/objectives/ugc-videos/discover' },
  linkedin: { label: 'LinkedIn', action: 'Post on LinkedIn', href: '/objectives/linkedin-content/discover' },
  meta: { label: 'Meta campaign', action: 'Create a Meta campaign', href: '/objectives/meta-campaigns/discover' },
  google: { label: 'Google Ads', action: 'Create a Google Ads campaign', href: '/objectives/google-ads/discover' },
};

export const RECOMMENDATION_LIMITS = {
  /** Source countries are ranked by income among this many of the largest senders. */
  topSenders: 15,
  /** How many of them are recommended. */
  recommended: 2,
  /** An intake this many months away, or with applications open, counts as near. */
  nearMonths: 6,
  destinations: 8,
  /** How long public figures are reused before they are asked for again. */
  refreshDays: 30,
} as const;

/** The label of the evidence entry that names recommended source countries. */
export const SOURCE_MARKETS_LABEL = 'Student source markets';
export const FLOW_SOURCE = 'UNESCO Institute for Statistics, internationally mobile students';
export const INCOME_SOURCE = 'World Bank, GNI per capita (Atlas method, current US$)';
export const FLOW_CAVEAT = 'Student figures count enrolled international students in a past year; they do not predict next intake’s demand. Income per capita is a national average, not what a particular student or family earns.';
