import type { AdAccountStatus, EntityStatus, IntegrationProvider, SyncResource } from '@mp/shared';
import type { SecretValue } from '../../../lib/vault/secret';
import type { TokenSet } from '../credentials/credential.service';
import type { AdAccount } from '../models/ad-account.model';
import type { Budget } from '../models/ad-entities.model';
import type { PerformanceReporter } from '../../performance/reporting/types';
import type { CampaignWriter } from './campaign-writer';

/**
 * The contract every advertising provider implements. The OAuth flow, account selection,
 * credential handling and the sync engine are provider-agnostic and talk only to this
 * interface, so adding a provider (TikTok, LinkedIn, Microsoft Ads…) means implementing it.
 *
 * Reads are unrestricted; writes (M7) exist only on `writer` and are called exclusively by the
 * approved-execution service. Campaign, ad set and ad creation are not supported.
 */
export interface AdvertisingProvider {
  readonly id: IntegrationProvider;
  /** Scopes that must be granted for the connection to be usable. */
  readonly requiredScopes: readonly string[];
  readonly usesPkce: boolean;
  /** Resources synced per selected account, in dependency order. */
  readonly resources: readonly Exclude<SyncResource, 'accounts'>[];

  buildAuthorizationUrl(input: { state: string; codeChallenge: string | null }): string;
  completeAuthorization(input: { code: string; codeVerifier: string | null }): Promise<AuthorizationResult>;
  /** Returns a fresh access token, or throws ProviderError(kind AUTH) when re-authorization is required. */
  refreshAccessToken(tokens: TokenSet): Promise<RefreshedToken>;
  revoke(tokens: TokenSet): Promise<void>;
  discoverAccounts(accessToken: SecretValue): Promise<DiscoveredAccount[]>;
  syncResource(resource: Exclude<SyncResource, 'accounts'>, context: SyncContext): Promise<ResourceSyncResult>;
  /** Performance (metrics) reporting for selected accounts. */
  readonly reporter: PerformanceReporter;
  /** Approved campaign changes (pause/resume, daily budget). Absent: no write support. */
  readonly writer?: CampaignWriter;
}

export interface AuthorizationResult {
  tokens: TokenSet;
  identity: { id: string; name: string | null; email: string | null };
}

export interface RefreshedToken {
  accessToken: SecretValue;
  accessTokenExpiresAt: Date | null;
  refreshToken?: SecretValue | null;
}

export interface DiscoveredAccount {
  /** The business could not be read with the granted permissions: keep what is stored. */
  businessUnknown?: boolean;
  externalId: string;
  name: string;
  currency: string | null;
  timezone: string | null;
  status: AdAccountStatus;
  providerStatus: string | null;
  isManager: boolean;
  testAccount: boolean;
  parentExternalId: string | null;
  hierarchyPath: string[];
  loginCustomerId: string | null;
  business: { id: string; name: string | null } | null;
  selectable: boolean;
  unavailableReason: string | null;
  metadata: Record<string, unknown>;
}

export interface SyncContext {
  account: AdAccount;
  /** Returns a valid access token, refreshing it if needed (or always, with `forceRefresh`). */
  accessToken: (options?: { forceRefresh?: boolean }) => Promise<SecretValue>;
  /** Incremental cursor from the previous successful run (provider-defined). */
  cursor: string | null;
  lastSuccessfulAt: Date | null;
  now: Date;
}

interface NormalizedBase {
  externalId: string;
  name: string;
  status: EntityStatus;
  providerStatus: string | null;
  effectiveStatus: string | null;
  providerCreatedAt: Date | null;
  providerUpdatedAt: Date | null;
  providerData: Record<string, unknown>;
}

export interface NormalizedCampaign extends NormalizedBase {
  objective: string | null;
  channelType: string | null;
  channelSubType: string | null;
  buyingType: string | null;
  biddingStrategy: string | null;
  budget: Budget | null;
  startTime: Date | null;
  endTime: Date | null;
}

export interface NormalizedAdGroup extends NormalizedBase {
  kind: 'AD_GROUP' | 'AD_SET';
  campaignExternalId: string;
  type: string | null;
  optimizationGoal: string | null;
  billingEvent: string | null;
  biddingStrategy: string | null;
  budget: Budget | null;
  startTime: Date | null;
  endTime: Date | null;
}

export interface NormalizedAd extends NormalizedBase {
  campaignExternalId: string | null;
  adGroupExternalId: string;
  creativeId: string | null;
}

/**
 * `full`: the upserts are the complete current set — anything else stored for the
 * account is marked REMOVED. `incremental`: only the listed changes apply.
 */
export interface EntityChanges<T> {
  mode: 'full' | 'incremental';
  upserts: T[];
  removedExternalIds: string[];
}

export interface ResourceSyncResult {
  campaigns?: EntityChanges<NormalizedCampaign>;
  adGroups?: EntityChanges<NormalizedAdGroup>;
  ads?: EntityChanges<NormalizedAd>;
  /** Cursor to store for the next incremental run. */
  nextCursor: string | null;
  /** True when the provider reported no changes and nothing was downloaded. */
  unchanged?: boolean;
}

/** Number of minor units in a currency (USD 2, JPY 0, KWD 3). */
export function currencyExponent(currency: string | null): number {
  if (!currency) return 2;
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** Converts an amount in minor units (Meta's budget format, e.g. "1500" cents) to micros. */
export function minorUnitsToMicros(value: string | number | null | undefined, currency: string | null): number | null {
  if (value === null || value === undefined || value === '') return null;
  const minor = Number(value);
  if (!Number.isFinite(minor)) return null;
  return Math.round(minor * 10 ** (6 - currencyExponent(currency)));
}

export function parseDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
