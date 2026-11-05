/** Reporting levels stored in the performance fact table. */
export const PERFORMANCE_LEVELS = ['ACCOUNT', 'CAMPAIGN', 'AD_GROUP', 'AD', 'KEYWORD', 'SEARCH_TERM'] as const;
export type PerformanceLevel = (typeof PERFORMANCE_LEVELS)[number];

/**
 * Breakdown dimensions. Rows without a breakdown hold the entity's totals; breakdown rows
 * split the same totals by one dimension and must never be added to the unbroken totals.
 */
export const BREAKDOWN_TYPES = [
  // Google Ads
  'device',
  'network',
  'country',
  // Meta Ads
  'age_gender',
  'meta_country',
  'region',
  'placement',
  'publisher_platform',
  'device_platform',
] as const;
export type BreakdownType = (typeof BREAKDOWN_TYPES)[number];

export const BREAKDOWNS_BY_PROVIDER = {
  GOOGLE_ADS: ['device', 'network', 'country'],
  META_ADS: ['age_gender', 'meta_country', 'region', 'placement', 'publisher_platform', 'device_platform'],
} as const satisfies Record<'GOOGLE_ADS' | 'META_ADS', readonly BreakdownType[]>;

export const BREAKDOWN_LABELS: Record<BreakdownType, string> = {
  device: 'Device',
  network: 'Network',
  country: 'Country',
  age_gender: 'Age & gender',
  meta_country: 'Country',
  region: 'Region',
  placement: 'Placement',
  publisher_platform: 'Platform (Facebook / Instagram / …)',
  device_platform: 'Device platform',
};
