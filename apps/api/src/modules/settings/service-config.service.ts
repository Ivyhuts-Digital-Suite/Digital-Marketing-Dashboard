import type { Request } from 'express';
import { Types } from 'mongoose';
import {
  AI_PROVIDERS,
  AUDIT_ACTIONS,
  SERVICE_DEFINITIONS,
  aiServiceKey,
  maskSecret,
  type AiProviderId,
  type ServiceDef,
  type ServiceKey,
  type ServiceSource,
  type ServiceState,
} from '@mp/shared';
import type { ServerConfig } from '@mp/config/server-env';
import type { ServiceConfigDto, ServiceSettingsDto, ServiceTestResultDto } from '@mp/types';
import { AppError, Errors } from '../../lib/errors';
import type { ProviderFactory } from '../ai/providers/registry';
import type { Logger } from '../../lib/logger';
import type { TokenVault } from '../../lib/vault/token-vault';
import type { AuditService } from '../audit/audit.service';
import { ServiceConfigModel, type ServiceConfig } from './models';
import { assertPublicHttpUrl } from './url-safety';
import { normalizeInsightBaseUrl, resolveAllowed } from '../ivyhuts-insight/address';

export type FetchLike = typeof fetch;

/** A service configuration ready for use at execution time. Secrets are plaintext in memory only. */
export interface ResolvedService {
  organizationId: Types.ObjectId;
  service: ServiceKey;
  source: Exclude<ServiceSource, 'none'>;
  values: Record<string, string>;
  secrets: Record<string, string>;
  /** Required fields that are not set. Empty means usable. */
  missing: string[];
}

const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
const BUCKET_PATTERN = /^[a-z0-9][a-z0-9.-]{1,62}$/;
const REGION_PATTERN = /^[a-z0-9-]{2,30}$/;
const IDENT_PATTERN = /^[A-Za-z0-9._~-]{1,120}$/;

const aad = (org: Types.ObjectId | string, service: ServiceKey, field: string) => `svc:${String(org)}:${service}:${field}`;

/** Server-default (environment) configuration for a service, in the same shape as stored configuration. */
export function environmentDefaults(config: ServerConfig, service: ServiceKey): { values: Record<string, string>; secrets: Record<string, string> } | null {
  const none = { values: {}, secrets: {} };
  switch (service) {
    case 'ai':
      return config.ai.defaultProvider ? { values: { provider: config.ai.defaultProvider }, secrets: {} } : null;
    case 'ai.anthropic':
    case 'ai.openai':
    case 'ai.gemini': {
      const c = config.ai.providers[service.slice(3) as AiProviderId];
      return c ? { values: { model: c.model }, secrets: { apiKey: c.apiKey } } : null;
    }
    case 'search':
      return config.ai.search ? { values: { provider: config.ai.search.provider }, secrets: config.ai.search.provider === 'tavily' ? { tavilyApiKey: config.ai.search.apiKey } : { braveApiKey: config.ai.search.apiKey } } : null;
    case 'adLibrary':
      return config.intelligence.adLibrary ? { values: {}, secrets: { accessToken: config.intelligence.adLibrary.accessToken } } : null;
    case 'image':
      return config.media.image ? { values: { provider: 'openai', model: config.media.image.model }, secrets: { apiKey: config.media.image.apiKey } } : null;
    case 'storage':
      return config.storage.provider === 's3' ? { values: { bucket: config.storage.bucket, region: config.storage.region, ...(config.storage.endpoint && { endpoint: config.storage.endpoint }) }, secrets: { accessKey: config.storage.accessKey, secretKey: config.storage.secretKey } } : null;
    case 'googleAds': {
      const g = config.integrations.googleAds;
      return g.configured ? { values: { clientId: g.clientId }, secrets: { clientSecret: g.clientSecret } } : null;
    }
    case 'meta': {
      const m = config.integrations.meta;
      return m.configured ? { values: { appId: m.appId }, secrets: { appSecret: m.appSecret } } : null;
    }
    default:
      return none;
  }
}

/** Required fields that are missing, including conditional requirements. */
export function missingFields(def: ServiceDef, values: Record<string, string>, secrets: Record<string, unknown>): string[] {
  const has = (k: string) => Boolean(values[k] ?? (secrets[k] ? 'x' : ''));
  const missing = def.fields.filter((f) => f.required && !has(f.key)).map((f) => f.key);
  if (def.key === 'search' && values.provider) {
    const need = values.provider === 'tavily' ? 'tavilyApiKey' : 'braveApiKey';
    if (!secrets[need]) missing.push(need);
  }
  return missing;
}

export interface ServiceConfigDeps {
  config: ServerConfig;
  vault: TokenVault | null;
  audit: AuditService;
  logger: Logger;
  fetchImpl?: FetchLike | undefined;
  /** Builds provider adapters for connection tests (tests inject fakes). */
  aiFactory?: ProviderFactory | undefined;
}

/**
 * Dashboard-managed credentials and configuration (M14).
 *
 * - Secrets are encrypted with the existing token vault (AAD binds organization, service, field) and
 *   returned only masked; the last test result is stored so "Verified" always reflects a real request.
 * - Runtime code reads configuration through `resolve()` at execution time (workers included). An
 *   organization that has stored configuration for a service uses ONLY that configuration; the
 *   server environment is a deployment default for organizations that have stored none.
 * - Infrastructure secrets are never part of this service.
 */
export class ServiceConfigService {
  constructor(readonly deps: ServiceConfigDeps) {}

  get vaultReady() {
    return Boolean(this.deps.vault);
  }

  get fetchImpl(): FetchLike {
    return this.deps.fetchImpl ?? ((...args) => fetch(...args));
  }

  private def(service: ServiceKey) {
    return SERVICE_DEFINITIONS[service];
  }

  private async doc(org: Types.ObjectId, service: ServiceKey, withSecrets = false) {
    const q = ServiceConfigModel.findOne({ organizationId: org, service });
    return (withSecrets ? q.select('+secrets') : q).lean<ServiceConfig>();
  }

  /** Effective configuration for a service, or null when nothing (usable or partial) is configured. */
  async resolve(org: Types.ObjectId | string, service: ServiceKey): Promise<ResolvedService | null> {
    const orgId = new Types.ObjectId(String(org));
    const def = this.def(service);
    const stored = await this.doc(orgId, service, true);
    if (stored && (Object.keys(stored.values ?? {}).length || Object.keys(stored.secrets ?? {}).length)) {
      const secrets: Record<string, string> = {};
      for (const [k, enc] of Object.entries(stored.secrets ?? {})) {
        if (!this.deps.vault) throw new AppError(503, 'SERVICE_UNAVAILABLE', 'The server cannot decrypt stored credentials (TOKEN_ENCRYPTION_KEY is not configured).');
        secrets[k] = this.deps.vault.decrypt(enc, aad(orgId, service, k));
      }
      return { organizationId: orgId, service, source: 'organization', values: { ...stored.values }, secrets, missing: missingFields(def, stored.values ?? {}, secrets) };
    }
    const env = environmentDefaults(this.deps.config, service);
    if (!env || (!Object.keys(env.values).length && !Object.keys(env.secrets).length)) return null;
    return { organizationId: orgId, service, source: 'environment', values: env.values, secrets: env.secrets, missing: missingFields(def, env.values, env.secrets) };
  }

  /** Usable configuration only (complete). */
  async usable(org: Types.ObjectId | string, service: ServiceKey): Promise<ResolvedService | null> {
    const r = await this.resolve(org, service);
    return r && !r.missing.length ? r : null;
  }

  private toDto(def: ServiceDef, stored: ServiceConfig | null, resolved: ResolvedService | null): ServiceConfigDto {
    const source: ServiceSource = stored && (Object.keys(stored.values ?? {}).length || Object.keys(stored.masks ?? {}).length) ? 'organization' : resolved ? 'environment' : 'none';
    const fields = def.fields.map((f) => {
      if (f.secret) {
        const set = source === 'organization' ? Boolean(stored?.masks?.[f.key]) : Boolean(resolved?.secrets[f.key]);
        const masked = source === 'organization' ? (stored?.masks?.[f.key] ?? null) : set ? maskSecret(resolved!.secrets[f.key]!) : null;
        return { key: f.key, value: null, masked, set };
      }
      const value = source === 'organization' ? (stored?.values?.[f.key] ?? null) : (resolved?.values[f.key] ?? null);
      return { key: f.key, value, masked: null, set: Boolean(value) };
    });
    let state: ServiceState = 'NOT_CONFIGURED';
    if (resolved && !resolved.missing.length) {
      state = source === 'organization' ? (stored?.lastTest ? (stored.lastTest.ok ? 'VERIFIED' : 'ERROR') : 'CONFIGURED') : 'CONFIGURED';
    } else if (source === 'organization') state = 'NOT_CONFIGURED';
    return {
      service: def.key,
      state,
      source,
      fields,
      lastTest: source === 'organization' && stored?.lastTest ? { at: stored.lastTest.at.toISOString(), ok: stored.lastTest.ok, message: stored.lastTest.message, category: stored.lastTest.category } : null,
      updatedAt: stored?.updatedAt ? stored.updatedAt.toISOString() : null,
      updatedBy: stored?.updatedBy ? String(stored.updatedBy) : null,
    };
  }

  async get(org: Types.ObjectId, service: ServiceKey): Promise<ServiceConfigDto> {
    const [stored, resolved] = await Promise.all([this.doc(org, service), this.resolve(org, service)]);
    return this.toDto(this.def(service), stored, resolved);
  }

  async list(org: Types.ObjectId): Promise<ServiceSettingsDto> {
    const services = await Promise.all((Object.keys(SERVICE_DEFINITIONS) as ServiceKey[]).map((s) => this.get(org, s)));
    const ai = await this.aiFor(org);
    return {
      services,
      activeAiProvider: ai.selected,
      effectiveAi: { provider: ai.provider, model: ai.model, source: ai.source, reason: ai.reason },
      vaultReady: this.vaultReady,
      deployment: {
        googleRedirectUri: this.deps.config.integrations.redirectUris.google,
        metaRedirectUri: this.deps.config.integrations.redirectUris.meta,
        metaWebhookUrl: `${this.deps.config.api.url.replace(/\/$/, '')}/api/v1/webhooks/meta/leadgen`,
        metaWebhookVerifyTokenSet: Boolean(this.deps.config.leads.metaWebhookVerifyToken),
      },
    };
  }

  private validateField(service: ServiceKey, key: string, raw: string) {
    const def = this.def(service);
    const field = def.fields.find((f) => f.key === key);
    if (!field) throw Errors.badRequest(`Unknown field "${key}" for ${def.label}`);
    const value = raw.trim();
    if (!value) return value;
    if (value.length > field.maxLength) throw Errors.badRequest(`${field.label} is too long`);
    if (field.type === 'select' && !field.options?.includes(value)) throw Errors.badRequest(`${field.label} must be one of: ${field.options?.join(', ')}`);
    if (key === 'model' && !MODEL_PATTERN.test(value)) throw Errors.badRequest('Model names may contain letters, digits and . _ : / - only');
    if (key === 'bucket' && !BUCKET_PATTERN.test(value)) throw Errors.badRequest('Enter a valid bucket name');
    if (key === 'region' && !REGION_PATTERN.test(value)) throw Errors.badRequest('Enter a valid region, for example eu-west-1');
    if ((key === 'clientId' || key === 'appId') && !IDENT_PATTERN.test(value)) throw Errors.badRequest(`${field.label} contains invalid characters`);
    if (field.type === 'url') {
      try {
        const u = new URL(value);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('protocol');
        if (u.username || u.password) throw new Error('credentials');
      } catch {
        throw Errors.badRequest(`${field.label} must be a valid http(s) URL without embedded credentials`);
      }
    }
    if (field.secret && /\s/.test(value)) throw Errors.badRequest(`${field.label} must not contain spaces or line breaks`);
    if (service === 'insightApi' && key === 'apiSecret' && (value.length < 32 || !/^[\x21-\x7e]+$/.test(value))) throw Errors.badRequest('The API secret is at least 32 characters');
    return value;
  }

  async update(req: Request, org: Types.ObjectId, userId: Types.ObjectId, service: ServiceKey, input: { values: Record<string, string>; secrets: Record<string, string | null> }): Promise<ServiceConfigDto> {
    const def = this.def(service);
    const set: Record<string, unknown> = {};
    const unset: Record<string, 1> = {};
    const changed: string[] = [];
    const cleared: string[] = [];
    const isSecret = (k: string) => def.fields.find((f) => f.key === k)?.secret;

    for (const [k, v] of Object.entries(input.values)) {
      if (!def.fields.some((f) => f.key === k)) throw Errors.badRequest(`Unknown field "${k}" for ${def.label}`);
      if (isSecret(k)) throw Errors.badRequest(`"${k}" is a secret; send it as a secret`);
      const value = this.validateField(service, k, v);
      if (value) {
        set[`values.${k}`] = value;
        changed.push(k);
      } else {
        unset[`values.${k}`] = 1;
        cleared.push(k);
      }
    }
    for (const [k, v] of Object.entries(input.secrets)) {
      if (!isSecret(k)) throw Errors.badRequest(`"${k}" is not a secret field of ${def.label}`);
      const value = v === null ? '' : this.validateField(service, k, v);
      if (value) {
        if (!this.deps.vault) throw new AppError(503, 'SERVICE_UNAVAILABLE', 'The server cannot encrypt credentials: TOKEN_ENCRYPTION_KEY is not configured.');
        set[`secrets.${k}`] = this.deps.vault.encrypt(value, aad(org, service, k));
        set[`masks.${k}`] = maskSecret(value);
        changed.push(k);
      } else {
        unset[`secrets.${k}`] = 1;
        unset[`masks.${k}`] = 1;
        cleared.push(k);
      }
    }
    if (!changed.length && !cleared.length) throw Errors.badRequest('Nothing to update');
    if (service === 'storage' && set['values.endpoint']) await assertPublicHttpUrl(String(set['values.endpoint']), this.deps.config.isProduction);
    if (service === 'ivyhutsInsight' && set['values.baseUrl']) {
      const u = new URL(String(set['values.baseUrl']));
      if (u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) throw Errors.badRequest('Enter the website address only (for example https://www.example.com), without a path or query.');
      await assertPublicHttpUrl(u.origin, this.deps.config.isProduction);
      set['values.baseUrl'] = u.origin;
    }

    if (service === 'insightApi' && set['values.baseUrl']) {
      const production = this.deps.config.isProduction;
      const base = normalizeInsightBaseUrl(String(set['values.baseUrl']), production);
      // Tests answer through an injected fetch; real requests check the address again when they connect.
      if (!this.deps.fetchImpl) await resolveAllowed(new URL(base).hostname, production);
      set['values.baseUrl'] = base;
      const before = (await this.doc(org, service))?.values?.baseUrl;
      // A saved secret is never carried over to another host: it has to be entered again.
      if (before && new URL(before).origin !== new URL(base).origin && !set['secrets.apiSecret']) {
        unset['secrets.apiSecret'] = 1;
        unset['masks.apiSecret'] = 1;
        cleared.push('apiSecret');
      }
    }

    // Any change invalidates the previous test result; the dashboard shows "Saved, not verified".
    await ServiceConfigModel.updateOne(
      { organizationId: org, service },
      { $set: { ...set, state: 'CONFIGURED', lastTest: null, updatedBy: userId }, ...(Object.keys(unset).length && { $unset: unset }), $inc: { version: 1 }, $setOnInsert: { organizationId: org, service } },
      { upsert: true },
    );
    await this.deps.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.SERVICE_CONFIG_UPDATE, resourceType: 'ServiceConfig', metadata: { service, changedFields: changed, clearedFields: cleared } });
    return this.get(org, service);
  }

  /**
   * Copies the server-default (environment) configuration of the given services into an organization's
   * stored configuration (migration). Existing organization configuration is never overwritten.
   * Returns what was (or, in a dry run, would be) copied; secret values are never returned.
   */
  async importFromEnvironment(org: Types.ObjectId, services: readonly ServiceKey[], options: { apply: boolean }): Promise<Array<{ service: ServiceKey; action: 'copied' | 'would_copy' | 'skipped_existing' | 'nothing_to_copy'; fields: string[] }>> {
    const out: Array<{ service: ServiceKey; action: 'copied' | 'would_copy' | 'skipped_existing' | 'nothing_to_copy'; fields: string[] }> = [];
    for (const service of services) {
      const env = environmentDefaults(this.deps.config, service);
      const fields = env ? [...Object.keys(env.values), ...Object.keys(env.secrets)] : [];
      if (!env || !fields.length) {
        out.push({ service, action: 'nothing_to_copy', fields: [] });
        continue;
      }
      const stored = await this.doc(org, service);
      if (stored && (Object.keys(stored.values ?? {}).length || Object.keys(stored.masks ?? {}).length)) {
        out.push({ service, action: 'skipped_existing', fields });
        continue;
      }
      if (!options.apply) {
        out.push({ service, action: 'would_copy', fields });
        continue;
      }
      if (!this.deps.vault && Object.keys(env.secrets).length) throw new AppError(503, 'SERVICE_UNAVAILABLE', 'TOKEN_ENCRYPTION_KEY is not configured.');
      const set: Record<string, unknown> = { state: 'CONFIGURED', lastTest: null };
      for (const [k, v] of Object.entries(env.values)) set[`values.${k}`] = v;
      for (const [k, v] of Object.entries(env.secrets)) {
        set[`secrets.${k}`] = this.deps.vault!.encrypt(v, aad(org, service, k));
        set[`masks.${k}`] = maskSecret(v);
      }
      await ServiceConfigModel.updateOne({ organizationId: org, service }, { $set: set, $inc: { version: 1 }, $setOnInsert: { organizationId: org, service } }, { upsert: true });
      await this.deps.audit.record({ action: AUDIT_ACTIONS.SERVICE_CONFIG_UPDATE, actorType: 'system', organizationId: org, resourceType: 'ServiceConfig', metadata: { service, migratedFromEnvironment: true, fields } }, { critical: true });
      out.push({ service, action: 'copied', fields });
    }
    return out;
  }

  async disconnect(req: Request, org: Types.ObjectId, service: ServiceKey): Promise<ServiceConfigDto> {
    await ServiceConfigModel.deleteOne({ organizationId: org, service });
    await this.deps.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.SERVICE_CONFIG_DISCONNECT, resourceType: 'ServiceConfig', metadata: { service } });
    return this.get(org, service);
  }

  /** Selects the single active AI provider. The provider must be completely configured. */
  async setActiveAi(req: Request, org: Types.ObjectId, userId: Types.ObjectId, provider: AiProviderId): Promise<ServiceSettingsDto> {
    const cfg = await this.resolve(org, aiServiceKey(provider));
    if (!cfg || cfg.missing.length) throw new AppError(409, 'CONFLICT', `${provider} is not completely configured${cfg?.missing.length ? ` (missing: ${cfg.missing.join(', ')})` : ''}. Save its API key and model first.`);
    const before = await this.aiFor(org);
    await ServiceConfigModel.updateOne(
      { organizationId: org, service: 'ai' },
      { $set: { 'values.provider': provider, state: 'CONFIGURED', updatedBy: userId }, $inc: { version: 1 }, $setOnInsert: { organizationId: org, service: 'ai' } },
      { upsert: true },
    );
    await this.deps.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_ACTIVE_PROVIDER_SET, resourceType: 'ServiceConfig', metadata: { from: before.provider, to: provider } });
    return this.list(org);
  }

  /**
   * The organization's single active AI provider, model and key for execution. Never falls back to
   * another provider: when the active provider is not usable the reason says why.
   */
  async aiFor(org: Types.ObjectId | string): Promise<{ selected: AiProviderId | null; provider: AiProviderId | null; model: string | null; apiKey: string | null; source: ServiceSource; reason: string | null }> {
    const orgId = new Types.ObjectId(String(org));
    const stored = await this.doc(orgId, 'ai');
    const selected = ((stored?.values?.provider as AiProviderId | undefined) ?? this.deps.config.ai.defaultProvider ?? null) as AiProviderId | null;
    if (!selected || !AI_PROVIDERS.includes(selected)) {
      return { selected: null, provider: null, model: null, apiKey: null, source: 'none', reason: 'No AI provider is configured. Select one in AI settings.' };
    }
    const cfg = await this.resolve(orgId, aiServiceKey(selected));
    if (!cfg) return { selected, provider: null, model: null, apiKey: null, source: 'none', reason: `${selected} is selected but has no API key or model configured.` };
    if (cfg.missing.length) return { selected, provider: null, model: null, apiKey: null, source: cfg.source, reason: `${selected} is selected but is missing: ${cfg.missing.join(', ')}.` };
    return { selected, provider: selected, model: cfg.values.model!, apiKey: cfg.secrets.apiKey!, source: cfg.source, reason: null };
  }

  async recordTest(org: Types.ObjectId, service: ServiceKey, result: { ok: boolean; message: string; category: string | null }) {
    const state: ServiceState = result.ok ? 'VERIFIED' : 'ERROR';
    const at = new Date();
    // Keep the newest proof that it worked, and the newest failure, apart from the latest test result.
    const history = result.ok ? { lastSuccessAt: at } : { lastError: { at, category: result.category, message: result.message.slice(0, 300) } };
    const r = await ServiceConfigModel.updateOne({ organizationId: org, service }, { $set: { state, lastTest: { at, ...result }, ...history } });
    return r.matchedCount > 0 ? state : ((await this.usable(org, service)) ? 'CONFIGURED' : 'NOT_CONFIGURED');
  }

  async test(req: Request | null, org: Types.ObjectId, service: ServiceKey): Promise<ServiceTestResultDto> {
    const { runServiceTest } = await import('./service-tests');
    const cfg = await this.resolve(org, service);
    const started = Date.now();
    let result: { ok: boolean; message: string; category: string | null };
    if (!cfg) result = { ok: false, message: 'Not configured.', category: 'NOT_CONFIGURED' };
    else if (cfg.missing.length) result = { ok: false, message: `Missing: ${cfg.missing.join(', ')}.`, category: 'NOT_CONFIGURED' };
    else {
      try {
        result = await runServiceTest(this, cfg);
      } catch (error) {
        // Never echo provider payloads or keys; the category is enough for diagnosis.
        this.deps.logger.warn({ service, error: error instanceof Error ? error.name : 'unknown' }, 'Service test failed unexpectedly');
        result = { ok: false, message: 'The connection test failed unexpectedly.', category: 'UNKNOWN' };
      }
    }
    const state = cfg?.source === 'organization' ? await this.recordTest(org, service, result) : ((cfg && !cfg.missing.length ? 'CONFIGURED' : 'NOT_CONFIGURED') as ServiceState);
    if (req) await this.deps.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.SERVICE_CONFIG_TEST, resourceType: 'ServiceConfig', metadata: { service, ok: result.ok, category: result.category } });
    return { service, ok: result.ok, message: result.message, category: result.category, latencyMs: Date.now() - started, state };
  }
}
