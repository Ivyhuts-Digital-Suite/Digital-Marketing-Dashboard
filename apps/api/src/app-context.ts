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

/** Advertising-integration runtime shared by the API and the worker. */
export interface IntegrationsRuntime {
  /** Null when TOKEN_ENCRYPTION_KEY is not configured (integrations unavailable). */
  vault: TokenVault | null;
  credentials: IntegrationCredentialService;
  providers: ProviderRegistry;
  tokens: AccessTokenManager;
}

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
}

export function createAppContext(options: {
  config: ServerConfig;
  logger: Logger;
  redis?: Redis | undefined;
  queues?: QueueRegistry | undefined;
  mailer?: Mailer;
  /** Override provider construction (tests inject providers with a mocked fetch). */
  providers?: ProviderRegistry;
}): AppContext {
  const { config, logger, redis, queues } = options;
  const audit = new AuditService(logger);
  const vault = config.tokenVault ? new TokenVault(config.tokenVault.keys) : null;
  const credentials = new IntegrationCredentialService(vault);
  const providers = options.providers ?? createProviderRegistry(config);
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
    analyticsCache: new AnalyticsCache(redis, config.performance.cacheTtlSeconds, logger),
  };
}
