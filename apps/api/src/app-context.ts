import type { Redis } from 'ioredis';
import type { ServerConfig } from './config';
import type { Logger } from './lib/logger';
import type { Mailer } from './lib/mailer';
import { TokenVault } from './lib/vault/token-vault';
import type { QueueRegistry } from './queues';
import { AuditService } from './modules/audit/audit.service';
import { TokenService } from './modules/auth/token.service';
import { AccessTokenManager } from './modules/integrations/credentials/access-token.manager';
import { IntegrationCredentialService } from './modules/integrations/credentials/credential.service';
import { createProviderRegistry, type ProviderRegistry } from './modules/integrations/providers/registry';
import { createMailer } from './lib/mailer';
import { AnalyticsCache } from './lib/cache/analytics-cache';
import { AiProviderRegistry, type ProviderFactory } from './modules/ai/providers/registry';
import { ServiceConfigService } from './modules/settings/service-config.service';
import { createSearchProvider, type SearchProvider } from './modules/ai/search/search';
import { createImageProvider, type ImageProvider } from './modules/content-studio/image-providers';
import { createStorage, type ObjectStorage } from './lib/storage';
import type { FetchLike } from './modules/integrations/providers/provider-error';

/** Advertising-integration runtime shared by the API and the worker. */
export interface IntegrationsRuntime {
  /** Null when TOKEN_ENCRYPTION_KEY is not configured (integrations unavailable). */
  vault: TokenVault | null;
  credentials: IntegrationCredentialService;
  providers: ProviderRegistry;
  tokens: AccessTokenManager;
}

import { pageTransport, type PageTransport } from './modules/google-campaigns/page-transport';

/**
 * Process-wide dependencies shared by routers and services. Built once at startup (or per
 * test) and passed explicitly, which keeps modules testable without global singletons.
 */
export interface AppContext {
  config: ServerConfig;
  logger: Logger;
  redis: Redis | undefined;
  queues: QueueRegistry | undefined;
  mailer: Mailer;
  tokens: TokenService;
  audit: AuditService;
  integrations: IntegrationsRuntime;
  /** Organization-scoped Redis cache for analytics responses (no-op without Redis). */
  analyticsCache: AnalyticsCache;
  /** Dashboard-managed credentials and per-organization configuration of external services (M14). */
  services: ServiceConfigService;
  /** AI providers and external research search (M6). */
  ai: { providers: AiProviderRegistry; search: SearchProvider | null };
  /** Generated media: image provider (null when none is configured) and object storage (M13). */
  media: { image: ImageProvider | null; storage: ObjectStorage };
  /** How the server requests a landing page a member typed in. Public addresses only; there is no setting to widen it. */
  pageCheck: { transport: PageTransport; anyPort?: (url: URL) => boolean };
  /** Outbound requests to Google Drive and its OAuth endpoints. */
  driveFetch: FetchLike;
}

export function createAppContext(options: {
  config: ServerConfig;
  logger: Logger;
  redis?: Redis | undefined;
  queues?: QueueRegistry | undefined;
  mailer?: Mailer;
  /** Override provider construction (tests inject providers with a mocked fetch). */
  providers?: ProviderRegistry;
  /** Override AI providers / search (tests inject deterministic fakes). */
  aiProviders?: AiProviderRegistry;
  search?: SearchProvider | null;
  imageProvider?: ImageProvider | null;
  storage?: ObjectStorage;
  /** Fetch used by connection tests of dashboard-configured services (tests inject a fake). */
  serviceFetch?: typeof fetch;
  /** Builds AI provider adapters (tests inject fakes; defaults to the real adapters). */
  aiFactory?: ProviderFactory;
  /** Tests inject a synthetic site here. */
  pageCheck?: AppContext['pageCheck'];
  /** Tests inject a synthetic Google Drive here. */
  driveFetch?: FetchLike;
}): AppContext {
  const { config, logger, redis, queues } = options;
  const audit = new AuditService(logger);
  const vault = config.tokenVault ? new TokenVault(config.tokenVault.keys) : null;
  const credentials = new IntegrationCredentialService(vault);
  const services = new ServiceConfigService({ config, vault, audit, logger, fetchImpl: options.serviceFetch, aiFactory: options.aiFactory });
  const providers = options.providers ?? createProviderRegistry(config, undefined, services);
  const aiProviders = options.aiProviders ?? new AiProviderRegistry(config.ai, {}, logger, options.aiFactory);
  aiProviders.attach({ aiFor: (org) => services.aiFor(org) });
  return {
    config,
    logger,
    redis,
    queues,
    mailer: options.mailer ?? createMailer(config, logger, queues),
    tokens: new TokenService(config),
    audit,
    integrations: {
      vault,
      credentials,
      providers,
      tokens: new AccessTokenManager(credentials, providers, audit, logger),
    },
    services,
    analyticsCache: new AnalyticsCache(redis, config.performance.cacheTtlSeconds, logger),
    ai: {
      providers: aiProviders,
      search: options.search !== undefined ? options.search : createSearchProvider(config.ai.search),
    },
    media: {
      image: options.imageProvider !== undefined ? options.imageProvider : createImageProvider(config.media, config.ai.testProvider),
      storage: options.storage ?? createStorage(config.storage),
    },
    pageCheck: options.pageCheck ?? { transport: pageTransport() },
    driveFetch: options.driveFetch ?? ((url, init) => fetch(url, init)),
  };
}
