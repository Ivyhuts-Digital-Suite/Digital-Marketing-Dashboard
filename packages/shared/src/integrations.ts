export const INTEGRATION_PROVIDERS = ['GOOGLE_ADS', 'META_ADS'] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

/** URL slug used in `/integrations/:provider/...` routes. */
export const PROVIDER_SLUGS = { GOOGLE_ADS: 'google', META_ADS: 'meta' } as const satisfies Record<IntegrationProvider, string>;
export type ProviderSlug = (typeof PROVIDER_SLUGS)[IntegrationProvider];

export function providerFromSlug(slug: string): IntegrationProvider | null {
  const match = Object.entries(PROVIDER_SLUGS).find(([, value]) => value === slug);
  return match ? (match[0] as IntegrationProvider) : null;
}

/**
 * Lifecycle of a stored connection (one OAuth grant):
 * PENDING (authorized, no accounts selected yet) → ACTIVE ⇄ ERROR
 * ACTIVE → REAUTH_REQUIRED (token revoked/expired; needs the user to reconnect)
 * any → DISCONNECTED (terminal; credentials destroyed, history kept)
 */
export const INTEGRATION_STATUSES = ['PENDING', 'ACTIVE', 'ERROR', 'REAUTH_REQUIRED', 'DISCONNECTED'] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

/** Live (non-terminal) statuses. */
export const LIVE_INTEGRATION_STATUSES: readonly IntegrationStatus[] = ['PENDING', 'ACTIVE', 'ERROR', 'REAUTH_REQUIRED'];

/**
 * Provider availability on this server:
 * - NOT_CONFIGURED: platform credentials (or the token-encryption key) are missing.
 * - AVAILABLE: organizations can connect accounts.
 */
export const PROVIDER_AVAILABILITY = ['NOT_CONFIGURED', 'AVAILABLE'] as const;
export type ProviderAvailability = (typeof PROVIDER_AVAILABILITY)[number];

export const SYNC_STATUSES = ['IDLE', 'QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'RATE_LIMITED'] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

/** Resources synchronized per selected ad account. */
export const SYNC_RESOURCES = {
  GOOGLE_ADS: ['campaigns'],
  META_ADS: ['campaigns', 'adSets', 'ads'],
} as const satisfies Record<IntegrationProvider, readonly string[]>;
export type SyncResource = 'accounts' | 'campaigns' | 'adSets' | 'ads';

/** What the UI shows for a connection; derived from status + sync state by the API. */
export const CONNECTION_STATES = [
  'AUTHORIZATION_PENDING',
  'CONNECTED',
  'SYNCHRONIZING',
  'SYNC_FAILED',
  'REAUTH_REQUIRED',
  'DISCONNECTED',
] as const;
export type ConnectionState = (typeof CONNECTION_STATES)[number];

/** Why a connection is not delivering current data, most serious first. */
export const CONNECTION_ISSUES = ['REAUTH_REQUIRED', 'PERMISSION', 'RATE_LIMITED', 'PROVIDER_UNAVAILABLE', 'SYNC_ERROR'] as const;
export type ConnectionIssue = (typeof CONNECTION_ISSUES)[number];

export const AD_ACCOUNT_STATUSES = ['ACTIVE', 'PAUSED', 'DISABLED', 'CLOSED', 'UNKNOWN'] as const;
export type AdAccountStatus = (typeof AD_ACCOUNT_STATUSES)[number];

/** Normalized status for campaigns, ad groups / ad sets and ads. Provider values are kept alongside. */
export const ENTITY_STATUSES = ['ACTIVE', 'PAUSED', 'REMOVED', 'ARCHIVED', 'UNKNOWN'] as const;
export type EntityStatus = (typeof ENTITY_STATUSES)[number];

export const INTEGRATION_PROVIDER_INFO: Record<
  IntegrationProvider,
  { name: string; description: string; channels: string[]; accountNoun: string }
> = {
  GOOGLE_ADS: {
    name: 'Google Ads',
    description: 'Search, Display, YouTube and Performance Max campaigns.',
    channels: ['Search', 'Display', 'YouTube', 'Performance Max'],
    accountNoun: 'customer account',
  },
  META_ADS: {
    name: 'Meta Ads',
    description: 'Facebook and Instagram advertising accounts.',
    channels: ['Facebook', 'Instagram'],
    accountNoun: 'ad account',
  },
};
