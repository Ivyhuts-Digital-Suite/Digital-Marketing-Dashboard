import type { IntegrationProvider } from '@mp/shared';
import type { ServerConfig } from '../../../config';
import { GoogleAdsProvider } from './google/google-ads.provider';
import { MetaAdsProvider } from './meta/meta.provider';
import { META_LEAD_SCOPES } from '../../leads/sources/meta-lead-ads';
import type { FetchLike } from './provider-error';
import type { AdvertisingProvider } from './types';
import { META_MANAGEMENT_SCOPE } from './campaign-writer';

export interface ProviderRegistry {
  get(provider: IntegrationProvider): AdvertisingProvider | null;
  /** Human-readable reason a provider cannot be used, or null when it is available. */
  unavailableReason(provider: IntegrationProvider): string | null;
}

/**
 * Builds the providers this server can offer. A provider is available only when its
 * platform credentials are complete AND the token vault key is configured, because
 * connecting would otherwise require storing tokens unencrypted.
 */
export function createProviderRegistry(config: ServerConfig, fetchImpl: FetchLike = fetch): ProviderRegistry {
  const providers = new Map<IntegrationProvider, AdvertisingProvider>();
  const reasons = new Map<IntegrationProvider, string>();
  const vaultReady = Boolean(config.tokenVault);

  const google = config.integrations.googleAds;
  if (!google.configured) {
    reasons.set('GOOGLE_ADS', 'Google Ads API credentials are not configured on this server.');
  } else if (!vaultReady) {
    reasons.set('GOOGLE_ADS', 'TOKEN_ENCRYPTION_KEY is not configured on this server.');
  } else {
    providers.set('GOOGLE_ADS', new GoogleAdsProvider(google, fetchImpl));
  }

  const meta = config.integrations.meta;
  if (!meta.configured) {
    reasons.set('META_ADS', 'Meta app credentials are not configured on this server.');
  } else if (!vaultReady) {
    reasons.set('META_ADS', 'TOKEN_ENCRYPTION_KEY is not configured on this server.');
  } else {
    const extraScopes = [...(config.leads.metaLeadAdsEnabled ? META_LEAD_SCOPES : []), ...(config.integrations.metaAdsManagementEnabled ? [META_MANAGEMENT_SCOPE] : [])];
    providers.set('META_ADS', new MetaAdsProvider({ ...meta, ...(extraScopes.length && { extraScopes }) }, fetchImpl));
  }

  return {
    get: (provider) => providers.get(provider) ?? null,
    unavailableReason: (provider) => reasons.get(provider) ?? null,
  };
}

/** Registry built from explicit provider instances (tests, scripts). */
export function staticProviderRegistry(providers: AdvertisingProvider[]): ProviderRegistry {
  const map = new Map(providers.map((p) => [p.id, p]));
  return {
    get: (provider) => map.get(provider) ?? null,
    unavailableReason: (provider) => (map.has(provider) ? null : 'Provider not configured'),
  };
}
