import { z } from 'zod';
import { aiEnvIssues, toAiConfig, type AiConfig } from './ai-env';

export { DEFAULT_ANTHROPIC_MODEL, AI_PROVIDER_IDS, type AiConfig, type AiPrice, type AiProviderName } from './ai-env';
import { DURATION_PATTERN, parseDurationToSeconds } from './duration';

/**
 * Server-side environment contract for the API and worker processes.
 *
 * Rules:
 * - Required variables fail fast at startup.
 * - Integration credentials are optional, but a provider group must be either fully
 *   configured or fully empty, so half-configured providers never reach runtime.
 * - Error messages name the variable and the problem; values are never echoed.
 */

const PLACEHOLDER_SECRET = /change[-_]?me|placeholder|example|secret123/i;

const blankToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optionalString = z.preprocess(blankToUndefined, z.string().trim().min(1).optional());
const optionalUrl = z.preprocess(blankToUndefined, z.url().optional());
const duration = (fallback: string) =>
  z.preprocess(
    blankToUndefined,
    z.string().regex(DURATION_PATTERN, 'Must be a duration such as 15m, 12h or 30d').default(fallback),
  );

const rawServerEnvSchema = z.object({
  // Application
  NODE_ENV: z.preprocess(blankToUndefined, z.enum(['development', 'test', 'production']).default('development')),
  WEB_URL: z.preprocess(blankToUndefined, z.url().default('http://localhost:3000')),
  API_URL: z.preprocess(blankToUndefined, z.url().default('http://localhost:4000')),
  API_PORT: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(65535).default(4000)),
  LOG_LEVEL: z.preprocess(
    blankToUndefined,
    z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  ),
  CORS_ALLOWED_ORIGINS: optionalString,
  TRUST_PROXY: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).max(10).default(0)),
  COOKIE_DOMAIN: optionalString,

  // Database
  MONGODB_URI: z.preprocess(
    blankToUndefined,
    z
      .string({ error: 'Required' })
      .regex(/^mongodb(\+srv)?:\/\//, 'Must be a mongodb:// or mongodb+srv:// connection string'),
  ),
  MONGODB_DB_NAME: optionalString,
  /** 'true' allows production without Redis: background jobs do not run and rate limits are per instance. */
  ALLOW_NO_REDIS: z.preprocess(blankToUndefined, z.enum(['true', 'false']).default('false')),
  REDIS_URL: z.preprocess(
    blankToUndefined,
    z
      .string()
      .regex(/^rediss?:\/\//, 'Must be a redis:// or rediss:// connection string')
      .optional(),
  ),

  // Authentication
  JWT_ACCESS_SECRET: z.preprocess(
    blankToUndefined,
    z.string({ error: 'Required' }).min(32, 'Must be at least 32 characters'),
  ),
  JWT_REFRESH_SECRET: z.preprocess(
    blankToUndefined,
    z.string({ error: 'Required' }).min(32, 'Must be at least 32 characters'),
  ),
  JWT_ACCESS_EXPIRES_IN: duration('15m'),
  JWT_REFRESH_EXPIRES_IN: duration('30d'),

  // Integration credential vault
  TOKEN_ENCRYPTION_KEY: optionalString,
  TOKEN_ENCRYPTION_PREVIOUS_KEYS: optionalString,

  // Google Ads
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
  GOOGLE_REDIRECT_URI: optionalUrl,
  GOOGLE_ADS_API_VERSION: z.preprocess(
    blankToUndefined,
    z.string().regex(/^v\d+$/, 'Must look like v26').default('v26'),
  ),

  // Google Drive (file storage). Separate from Google Ads: its own variables, consent and tokens.
  GOOGLE_DRIVE_ENABLED: z.preprocess(blankToUndefined, z.enum(['true', 'false']).default('false')),
  GOOGLE_DRIVE_CLIENT_ID: optionalString,
  GOOGLE_DRIVE_CLIENT_SECRET: optionalString,
  GOOGLE_DRIVE_REDIRECT_URI: optionalUrl,

  // Meta
  META_APP_ID: optionalString,
  META_APP_SECRET: optionalString,
  META_REDIRECT_URI: optionalUrl,
  META_GRAPH_API_VERSION: z.preprocess(
    blankToUndefined,
    z.string().regex(/^v\d+\.\d+$/, 'Must look like v26.0').default('v26.0'),
  ),

  // Synchronization
  INTEGRATION_SYNC_INTERVAL_MINUTES: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().min(15).max(1440).default(360),
  ),

  // Performance reporting
  PERFORMANCE_BACKFILL_DAYS: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(1095).default(90)),
  PERFORMANCE_REFETCH_DAYS: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(28).default(7)),
  PERFORMANCE_SYNC_INTERVAL_MINUTES: z.preprocess(blankToUndefined, z.coerce.number().int().min(30).max(1440).default(360)),
  ANALYTICS_CACHE_TTL_SECONDS: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).max(86_400).default(600)),

  // Lead ingestion
  /** Meta webhook verification token (the "Verify token" entered in the Meta app dashboard). */
  META_WEBHOOK_VERIFY_TOKEN: optionalString,
  /** Request the Lead Ads permissions during Meta OAuth (the app must have them, see docs). */
  META_LEAD_ADS_ENABLED: z.preprocess(blankToUndefined, z.enum(['true', 'false']).default('false')),
  META_ADS_MANAGEMENT_ENABLED: z.preprocess(blankToUndefined, z.enum(['true', 'false']).default('false')),
  LEAD_POLL_INTERVAL_MINUTES: z.preprocess(blankToUndefined, z.coerce.number().int().min(15).max(1440).default(60)),
  LEAD_RAW_PAYLOAD_RETENTION_DAYS: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(730).default(90)),
  LEAD_FORM_RATE_LIMIT_PER_MINUTE: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(600).default(10)),

  // AI providers and intelligence (M6) — see docs/AI_PROVIDER_CONFIGURATION.md
  OPENAI_API_KEY: optionalString,
  ANTHROPIC_API_KEY: optionalString,
  GOOGLE_GEMINI_API_KEY: optionalString,
  ANTHROPIC_MODEL: optionalString,
  OPENAI_MODEL: optionalString,
  GEMINI_MODEL: optionalString,
  AI_DEFAULT_PROVIDER: optionalString,
  AI_AGENT_MODELS: optionalString,
  AI_FALLBACK_PROVIDERS: optionalString,
  AI_REQUEST_TIMEOUT_MS: z.preprocess(blankToUndefined, z.coerce.number().int().min(5_000).max(600_000).default(120_000)),
  AI_MAX_RETRIES: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).max(5).default(2)),
  AI_MAX_OUTPUT_TOKENS: z.preprocess(blankToUndefined, z.coerce.number().int().min(256).max(64_000).default(8_000)),
  AI_TEMPERATURE: z.preprocess(blankToUndefined, z.coerce.number().min(0).max(2).optional()),
  AI_PRICING: optionalString,
  AI_DEFAULT_MONTHLY_TOKEN_BUDGET: z.preprocess(blankToUndefined, z.coerce.number().int().min(1_000).optional()),
  AI_DEFAULT_MONTHLY_COST_BUDGET_USD: z.preprocess(blankToUndefined, z.coerce.number().min(0.01).optional()),
  AI_MAX_CONCURRENT_RUNS_PER_ORG: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(20).default(2)),
  AI_MAX_RUNS_PER_HOUR_PER_ORG: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(1_000).default(30)),
  AI_BRAIN_REFRESH_HOURS: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(168).default(24)),
  AI_TEST_PROVIDER_ENABLED: z.preprocess(blankToUndefined, z.enum(['true', 'false']).default('false')),
  AI_TEST_PROVIDER_DELAY_MS: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).max(60_000).optional()),
  RESEARCH_SEARCH_PROVIDER: z.preprocess(blankToUndefined, z.enum(['none', 'tavily', 'brave']).default('none')),
  TAVILY_API_KEY: optionalString,
  BRAVE_SEARCH_API_KEY: optionalString,

  // Storage
  STORAGE_PROVIDER: z.preprocess(blankToUndefined, z.enum(['local', 's3']).default('local')),
  S3_ACCESS_KEY: optionalString,
  S3_SECRET_KEY: optionalString,
  S3_BUCKET: optionalString,
  S3_REGION: optionalString,
  /** S3-compatible endpoint (e.g. R2, MinIO). Defaults to AWS S3 for the region. */
  S3_ENDPOINT: optionalUrl,
  /** Directory for local storage (development / single-server). */
  STORAGE_LOCAL_DIR: z.preprocess(blankToUndefined, z.string().default('./storage')),

  // Marketing intelligence (M13)
  /** Meta Ad Library API token (a user/system token of an identity-verified Meta developer). */
  META_AD_LIBRARY_ACCESS_TOKEN: optionalString,

  // Media generation (M13)
  IMAGE_PROVIDER: z.preprocess(blankToUndefined, z.enum(['openai', 'none']).default('none')),
  IMAGE_MODEL: z.preprocess(blankToUndefined, z.string().max(80).default('gpt-image-1')),
  MEDIA_MONTHLY_IMAGE_LIMIT: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).max(100_000).default(200)),
  VIDEO_RENDER_ENABLED: z.preprocess(blankToUndefined, z.enum(['true', 'false']).default('false')),
  VIDEO_MONTHLY_RENDER_LIMIT: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).max(10_000).default(20)),
  /** Directory of the @mp/video workspace (Remotion compositions and render entry). */
  VIDEO_RENDERER_DIR: optionalString,

  // Email
  SMTP_HOST: optionalString,
  SMTP_PORT: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(65535).optional()),
  SMTP_USER: optionalString,
  SMTP_PASSWORD: optionalString,
  EMAIL_FROM: optionalString,
});

type RawServerEnv = z.infer<typeof rawServerEnvSchema>;

const KEY_FORMAT_MESSAGE = 'Must be 32 random bytes encoded as 64 hex characters or base64 (see docs/OAUTH_SECURITY.md)';

/** Decodes a 256-bit key from hex or base64/base64url. Returns null when it is not exactly 32 bytes. */
export function decodeEncryptionKey(value: string): Buffer | null {
  const trimmed = value.trim();
  const bytes = /^[0-9a-f]{64}$/i.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : /^[A-Za-z0-9+/_-]{43,44}={0,2}$/.test(trimmed)
      ? Buffer.from(trimmed.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
      : null;
  return bytes && bytes.length === 32 ? bytes : null;
}

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

const CREDENTIAL_GROUPS: Array<{ name: string; keys: Array<keyof RawServerEnv> }> = [
  {
    name: 'Google Ads',
    keys: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'],
  },
  { name: 'Meta', keys: ['META_APP_ID', 'META_APP_SECRET', 'META_REDIRECT_URI'] },
  { name: 'SMTP', keys: ['SMTP_HOST', 'SMTP_PORT', 'EMAIL_FROM'] },
  { name: 'SMTP authentication', keys: ['SMTP_USER', 'SMTP_PASSWORD'] },
];

const serverEnvSchema = rawServerEnvSchema.superRefine((env, ctx) => {
  for (const issue of aiEnvIssues(env)) ctx.addIssue({ code: 'custom', path: [issue.path], message: issue.message });
  for (const group of CREDENTIAL_GROUPS) {
    const present = group.keys.filter((key) => env[key] !== undefined);
    if (present.length > 0 && present.length < group.keys.length) {
      for (const key of group.keys.filter((k) => env[k] === undefined)) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `Required when any ${group.name} variable is set (${group.name} is partially configured)`,
        });
      }
    }
  }

  if (env.STORAGE_PROVIDER === 's3') {
    for (const key of ['S3_ACCESS_KEY', 'S3_SECRET_KEY', 'S3_BUCKET', 'S3_REGION'] as const) {
      if (env[key] === undefined) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'Required when STORAGE_PROVIDER=s3' });
      }
    }
  }

  if (env.TOKEN_ENCRYPTION_KEY !== undefined && !decodeEncryptionKey(env.TOKEN_ENCRYPTION_KEY)) {
    ctx.addIssue({ code: 'custom', path: ['TOKEN_ENCRYPTION_KEY'], message: KEY_FORMAT_MESSAGE });
  }
  for (const [index, key] of splitList(env.TOKEN_ENCRYPTION_PREVIOUS_KEYS).entries()) {
    if (!decodeEncryptionKey(key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['TOKEN_ENCRYPTION_PREVIOUS_KEYS'],
        message: `Entry ${index + 1}: ${KEY_FORMAT_MESSAGE}`,
      });
    }
  }
  const providerConfigured = env.GOOGLE_CLIENT_ID !== undefined || env.META_APP_ID !== undefined;
  if (providerConfigured && env.TOKEN_ENCRYPTION_KEY === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['TOKEN_ENCRYPTION_KEY'],
      message: 'Required when an advertising provider is configured (OAuth tokens are encrypted at rest)',
    });
  }

  if (env.GOOGLE_DRIVE_ENABLED === 'true') {
    for (const key of ['GOOGLE_DRIVE_CLIENT_ID', 'GOOGLE_DRIVE_CLIENT_SECRET', 'GOOGLE_DRIVE_REDIRECT_URI', 'TOKEN_ENCRYPTION_KEY'] as const) {
      if (env[key] === undefined) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'Required when GOOGLE_DRIVE_ENABLED=true' });
      }
    }
  }

  if (env.JWT_ACCESS_SECRET && env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
    ctx.addIssue({
      code: 'custom',
      path: ['JWT_REFRESH_SECRET'],
      message: 'Must differ from JWT_ACCESS_SECRET',
    });
  }

  if (env.NODE_ENV === 'production') {
    // Cookies are Secure in production: both origins must be HTTPS.
    for (const key of ['API_URL', 'WEB_URL'] as const) {
      if (env[key] && !String(env[key]).startsWith('https://')) ctx.addIssue({ code: 'custom', path: [key], message: 'Must use https:// in production' });
    }
    // Queues (scheduled sync, reports, AI, approved execution), shared rate limits and caches need Redis.
    if (!env.REDIS_URL && env.ALLOW_NO_REDIS !== 'true') ctx.addIssue({ code: 'custom', path: ['REDIS_URL'], message: 'Required in production (background jobs and shared rate limits)' });
    for (const key of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'] as const) {
      if (env[key] && PLACEHOLDER_SECRET.test(env[key])) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'Looks like a placeholder; use a generated secret in production' });
      }
    }
  }
});

export interface ServerConfig {
  env: RawServerEnv['NODE_ENV'];
  isProduction: boolean;
  isTest: boolean;
  logLevel: RawServerEnv['LOG_LEVEL'];
  api: { port: number; url: string };
  web: { url: string };
  cors: { allowedOrigins: string[] };
  trustProxy: number;
  database: { uri: string; dbName: string | undefined };
  redis: { url: string | undefined };
  auth: {
    accessSecret: string;
    refreshSecret: string;
    accessTtlSeconds: number;
    refreshTtlSeconds: number;
    cookieDomain: string | undefined;
    secureCookies: boolean;
  };
  integrations: {
    /** OAuth redirect URIs (deployment URLs, not secrets). Used by dashboard-configured applications too. */
    redirectUris: { google: string; meta: string };
    googleAds:
      | {
          configured: true;
          clientId: string;
          clientSecret: string;
          redirectUri: string;
          apiVersion: string;
        }
      | { configured: false; apiVersion: string };
    meta:
      | { configured: true; appId: string; appSecret: string; redirectUri: string; graphApiVersion: string }
      | { configured: false; graphApiVersion: string };
    syncIntervalMinutes: number;
    /**
     * Whether Meta OAuth also requests `ads_management` (needed to pause/resume campaigns or change
     * budgets after an approved optimization action). Off by default; requires Meta App Review.
     */
    metaAdsManagementEnabled: boolean;
  };
  /** Google Drive file storage. `configured` only when enabled with every credential present. */
  googleDrive:
    | { configured: true; clientId: string; clientSecret: string; redirectUri: string }
    | { configured: false };
  performance: {
    /** Days of history imported when an account is first selected. */
    backfillDays: number;
    /** Recent days re-fetched on every incremental run (conversion attribution delay). */
    refetchDays: number;
    syncIntervalMinutes: number;
    /** 0 disables the analytics cache. */
    cacheTtlSeconds: number;
  };
  /** Present only when TOKEN_ENCRYPTION_KEY is set. The first key encrypts; all keys decrypt. */
  leads: {
    /** Meta webhook verify token; the Meta webhook is disabled without it. */
    metaWebhookVerifyToken: string | undefined;
    /** Whether Meta OAuth requests the Lead Ads permissions. */
    metaLeadAdsEnabled: boolean;
    /** Interval of the polling safety net for provider lead sources. */
    pollIntervalMinutes: number;
    /** Encrypted raw provider payloads are deleted after this many days. */
    rawPayloadRetentionDays: number;
    /** Public website-form submissions per client IP per form per minute. */
    formRateLimitPerMinute: number;
  };
  tokenVault: { keys: Buffer[] } | null;
  ai: AiConfig;
  storage:
    | { provider: 'local'; dir: string }
    | { provider: 's3'; accessKey: string; secretKey: string; bucket: string; region: string; endpoint: string | null };
  intelligence: { adLibrary: { accessToken: string; graphApiVersion: string } | null };
  media: {
    /** Image provider; 'openai' needs OPENAI_API_KEY. The test provider is used only when AI_TEST_PROVIDER_ENABLED. */
    image: { provider: 'openai'; model: string; apiKey: string } | null;
    monthlyImageLimit: number;
    videoRenderEnabled: boolean;
    monthlyRenderLimit: number;
    videoRendererDir: string | null;
  };
  email:
    | { configured: true; host: string; port: number; user?: string; password?: string; from: string }
    | { configured: false };
}

export interface EnvIssue {
  variable: string;
  message: string;
}

export class EnvValidationError extends Error {
  readonly issues: EnvIssue[];

  constructor(issues: EnvIssue[]) {
    super(
      `Invalid environment configuration:\n${issues.map((i) => `  - ${i.variable}: ${i.message}`).join('\n')}`,
    );
    this.name = 'EnvValidationError';
    this.issues = issues;
  }
}

function toConfig(env: RawServerEnv): ServerConfig {
  const isProduction = env.NODE_ENV === 'production';
  const extraOrigins = (env.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const ai = toAiConfig(env);

  return {
    env: env.NODE_ENV,
    isProduction,
    isTest: env.NODE_ENV === 'test',
    logLevel: env.LOG_LEVEL,
    api: { port: env.API_PORT, url: env.API_URL },
    web: { url: env.WEB_URL },
    cors: { allowedOrigins: [...new Set([new URL(env.WEB_URL).origin, ...extraOrigins])] },
    trustProxy: env.TRUST_PROXY,
    database: { uri: env.MONGODB_URI, dbName: env.MONGODB_DB_NAME },
    redis: { url: env.REDIS_URL },
    auth: {
      accessSecret: env.JWT_ACCESS_SECRET,
      refreshSecret: env.JWT_REFRESH_SECRET,
      accessTtlSeconds: parseDurationToSeconds(env.JWT_ACCESS_EXPIRES_IN),
      refreshTtlSeconds: parseDurationToSeconds(env.JWT_REFRESH_EXPIRES_IN),
      cookieDomain: env.COOKIE_DOMAIN,
      secureCookies: isProduction,
    },
    integrations: {
      redirectUris: {
        google: env.GOOGLE_REDIRECT_URI ?? `${env.WEB_URL.replace(/\/$/, '')}/api/v1/integrations/google/callback`,
        meta: env.META_REDIRECT_URI ?? `${env.WEB_URL.replace(/\/$/, '')}/api/v1/integrations/meta/callback`,
      },
      googleAds:
        env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REDIRECT_URI
          ? {
              configured: true,
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
              redirectUri: env.GOOGLE_REDIRECT_URI,
              apiVersion: env.GOOGLE_ADS_API_VERSION,
            }
          : { configured: false, apiVersion: env.GOOGLE_ADS_API_VERSION },
      meta:
        env.META_APP_ID && env.META_APP_SECRET && env.META_REDIRECT_URI
          ? {
              configured: true,
              appId: env.META_APP_ID,
              appSecret: env.META_APP_SECRET,
              redirectUri: env.META_REDIRECT_URI,
              graphApiVersion: env.META_GRAPH_API_VERSION,
            }
          : { configured: false, graphApiVersion: env.META_GRAPH_API_VERSION },
      syncIntervalMinutes: env.INTEGRATION_SYNC_INTERVAL_MINUTES,
      metaAdsManagementEnabled: env.META_ADS_MANAGEMENT_ENABLED === 'true',
    },
    googleDrive:
      env.GOOGLE_DRIVE_ENABLED === 'true' && env.GOOGLE_DRIVE_CLIENT_ID && env.GOOGLE_DRIVE_CLIENT_SECRET && env.GOOGLE_DRIVE_REDIRECT_URI
        ? { configured: true, clientId: env.GOOGLE_DRIVE_CLIENT_ID, clientSecret: env.GOOGLE_DRIVE_CLIENT_SECRET, redirectUri: env.GOOGLE_DRIVE_REDIRECT_URI }
        : { configured: false },
    performance: {
      backfillDays: env.PERFORMANCE_BACKFILL_DAYS,
      refetchDays: env.PERFORMANCE_REFETCH_DAYS,
      syncIntervalMinutes: env.PERFORMANCE_SYNC_INTERVAL_MINUTES,
      cacheTtlSeconds: env.ANALYTICS_CACHE_TTL_SECONDS,
    },
    leads: {
      metaWebhookVerifyToken: env.META_WEBHOOK_VERIFY_TOKEN,
      metaLeadAdsEnabled: env.META_LEAD_ADS_ENABLED === 'true',
      pollIntervalMinutes: env.LEAD_POLL_INTERVAL_MINUTES,
      rawPayloadRetentionDays: env.LEAD_RAW_PAYLOAD_RETENTION_DAYS,
      formRateLimitPerMinute: env.LEAD_FORM_RATE_LIMIT_PER_MINUTE,
    },
    tokenVault: env.TOKEN_ENCRYPTION_KEY
      ? {
          keys: [env.TOKEN_ENCRYPTION_KEY, ...splitList(env.TOKEN_ENCRYPTION_PREVIOUS_KEYS)].map(
            (key) => decodeEncryptionKey(key)!,
          ),
        }
      : null,
    ai,
    storage:
      env.STORAGE_PROVIDER === 's3'
        ? {
            provider: 's3',
            accessKey: env.S3_ACCESS_KEY!,
            secretKey: env.S3_SECRET_KEY!,
            bucket: env.S3_BUCKET!,
            region: env.S3_REGION!,
            endpoint: env.S3_ENDPOINT ?? null,
          }
        : { provider: 'local', dir: env.STORAGE_LOCAL_DIR },
    intelligence: { adLibrary: env.META_AD_LIBRARY_ACCESS_TOKEN ? { accessToken: env.META_AD_LIBRARY_ACCESS_TOKEN, graphApiVersion: env.META_GRAPH_API_VERSION } : null },
    media: {
      image: env.IMAGE_PROVIDER === 'openai' && env.OPENAI_API_KEY ? { provider: 'openai', model: env.IMAGE_MODEL, apiKey: env.OPENAI_API_KEY } : null,
      monthlyImageLimit: env.MEDIA_MONTHLY_IMAGE_LIMIT,
      videoRenderEnabled: env.VIDEO_RENDER_ENABLED === 'true',
      monthlyRenderLimit: env.VIDEO_MONTHLY_RENDER_LIMIT,
      videoRendererDir: env.VIDEO_RENDERER_DIR ?? null,
    },
    email:
      env.SMTP_HOST && env.SMTP_PORT && env.EMAIL_FROM
        ? {
            configured: true,
            host: env.SMTP_HOST,
            port: env.SMTP_PORT,
            from: env.EMAIL_FROM,
            ...(env.SMTP_USER && env.SMTP_PASSWORD && { user: env.SMTP_USER, password: env.SMTP_PASSWORD }),
          }
        : { configured: false },
  };
}

/**
 * Validates the given environment and returns a typed, structured configuration.
 * Throws EnvValidationError (which never contains secret values) when invalid.
 */
export function loadServerConfig(source: Record<string, string | undefined> = process.env): ServerConfig {
  const result = serverEnvSchema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((issue) => ({
        variable: issue.path.join('.') || '(root)',
        message: issue.message,
      })),
    );
  }
  return toConfig(result.data);
}
