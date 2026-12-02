import { createHash } from 'node:crypto';
import type { IntegrationProvider } from '@mp/shared';
import type { ServerConfig } from '../../../config';
import { GoogleAdsProvider } from './google/google-ads.provider';
import { MetaAdsProvider } from './meta/meta.provider';
import { META_LEAD_SCOPES } from '../../leads/sources/meta-lead-ads';
import type { ServiceConfigService } from '../../settings/service-config.service';
import type { FetchLike } from './provider-error';
import type { AdvertisingProvider } from './types';
import { META_MANAGEMENT_SCOPE } from './campaign-writer';

/** A Google client ID is public: it goes into the consent address. A secret pasted there would be shown in the browser. */
const isClientSecret = (clientId: string) => clientId.startsWith('GOCSPX-');
const SECRET_AS_ID = 'The Google OAuth client ID holds a client secret. Set it to the ID ending in .apps.googleusercontent.com.';

export interface ProviderRegistry {
  /** Server-default provider (environment credentials). Used by startup checks; request and worker code uses `forOrg`. */
  get(provider: IntegrationProvider): AdvertisingProvider | null;
  /** Human-readable reason a server-default provider cannot be used, or null when it is available. */
  unavailableReason(provider: IntegrationProvider): string | null;
  /** The provider for one organization: its dashboard-configured application, else the server default. */
  forOrg(provider: IntegrationProvider, organizationId: { toString(): string }): Promise<AdvertisingProvider | null>;
  unavailableReasonFor(provider: IntegrationProvider, organizationId: { toString(): string }): Promise<string | null>;
}

const hash = (parts: string[]) => createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 24);

/**
 * Builds the providers this server can offer. A provider is available only when its application
 * credentials are complete AND the token vault key is configured, because connecting would
 * otherwise require storing tokens unencrypted.
 *
 * Each organization may register its own Google/Meta application in the dashboard. An organization
 * that has stored an application uses ONLY that one (an incomplete one is reported, never silently
 * replaced by the server's); organizations without one use the server-default application.
 */
export function createProviderRegistry(config: ServerConfig, fetchImpl: FetchLike = fetch, services: ServiceConfigService | null = null): ProviderRegistry {
  const providers = new Map<IntegrationProvider, AdvertisingProvider>();
  const reasons = new Map<IntegrationProvider, string>();
  const vaultReady = Boolean(config.tokenVault);
  const metaScopes = () => [...(config.leads.metaLeadAdsEnabled ? META_LEAD_SCOPES : []), ...(config.integrations.metaAdsManagementEnabled ? [META_MANAGEMENT_SCOPE] : [])];

  const google = config.integrations.googleAds;
  if (!google.configured) {
    reasons.set('GOOGLE_ADS', 'Google Ads API credentials are not configured on this server.');
  } else if (isClientSecret(google.clientId)) {
    reasons.set('GOOGLE_ADS', SECRET_AS_ID);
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
    const extraScopes = metaScopes();
    providers.set('META_ADS', new MetaAdsProvider({ ...meta, ...(extraScopes.length && { extraScopes }) }, fetchImpl));
  }

  const cache = new Map<string, AdvertisingProvider>();
  const remember = (key: string, make: () => AdvertisingProvider) => {
    let p = cache.get(key);
    if (!p) {
      if (cache.size > 200) cache.clear();
      p = make();
      cache.set(key, p);
    }
    return p;
  };

  async function orgProvider(provider: IntegrationProvider, org: { toString(): string }): Promise<{ provider: AdvertisingProvider | null; reason: string | null }> {
    if (!services) return { provider: providers.get(provider) ?? null, reason: reasons.get(provider) ?? null };
    const service = provider === 'GOOGLE_ADS' ? 'googleAds' : 'meta';
    const cfg = await services.resolve(org.toString(), service);
    if (cfg?.source === 'organization') {
      if (!vaultReady) return { provider: null, reason: 'TOKEN_ENCRYPTION_KEY is not configured on this server.' };
      if (cfg.missing.length) return { provider: null, reason: `The ${provider === 'GOOGLE_ADS' ? 'Google Ads' : 'Meta'} application in Settings is incomplete (missing: ${cfg.missing.join(', ')}).` };
      if (provider === 'GOOGLE_ADS') {
        if (isClientSecret(cfg.values.clientId!)) return { provider: null, reason: SECRET_AS_ID };
        const key = hash(['g', cfg.values.clientId!, cfg.secrets.clientSecret!]);
        return { provider: remember(key, () => new GoogleAdsProvider({ clientId: cfg.values.clientId!, clientSecret: cfg.secrets.clientSecret!, redirectUri: config.integrations.redirectUris.google, apiVersion: config.integrations.googleAds.apiVersion }, fetchImpl)), reason: null };
      }
      const extraScopes = metaScopes();
      const key = hash(['m', cfg.values.appId!, cfg.secrets.appSecret!, ...extraScopes]);
      return { provider: remember(key, () => new MetaAdsProvider({ appId: cfg.values.appId!, appSecret: cfg.secrets.appSecret!, redirectUri: config.integrations.redirectUris.meta, graphApiVersion: config.integrations.meta.graphApiVersion, ...(extraScopes.length && { extraScopes }) }, fetchImpl)), reason: null };
    }
    return { provider: providers.get(provider) ?? null, reason: reasons.get(provider) ?? null };
  }

  return {
    get: (provider) => providers.get(provider) ?? null,
    unavailableReason: (provider) => reasons.get(provider) ?? null,
    forOrg: async (provider, org) => (await orgProvider(provider, org)).provider,
    unavailableReasonFor: async (provider, org) => {
      const r = await orgProvider(provider, org);
      return r.provider ? null : (r.reason ?? 'Provider not configured');
    },
  };
}

/** Registry built from explicit provider instances (tests, scripts). */
export function staticProviderRegistry(providers: AdvertisingProvider[]): ProviderRegistry {
  const map = new Map(providers.map((p) => [p.id, p]));
  return {
    get: (provider) => map.get(provider) ?? null,
    unavailableReason: (provider) => (map.has(provider) ? null : 'Provider not configured'),
    forOrg: async (provider) => map.get(provider) ?? null,
    unavailableReasonFor: async (provider) => (map.has(provider) ? null : 'Provider not configured'),
  };
}
