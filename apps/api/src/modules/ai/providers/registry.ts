import { createHash } from 'node:crypto';
import { AI_PROVIDER_LABELS, AI_PROVIDERS, type AiAgentId, type AiProviderId, type AiProviderKey, type ServiceSource } from '@mp/shared';
import type { AiConfig } from '@mp/config/server-env';
import type { Logger } from '../../../lib/logger';
import { AnthropicProvider } from './anthropic.provider';
import { GeminiProvider } from './gemini.provider';
import { OpenAiProvider } from './openai.provider';
import { TestAiProvider } from './test.provider';
import { AiProviderError, normalizeProviderError, type AiGenerateRequest, type AiGenerateResult, type AiProvider } from './types';

export interface ProviderTarget {
  provider: AiProviderKey;
  model: string;
  /** Organization whose active provider produced this target (null for the test provider / scripts). */
  organizationId?: string | null;
}

export interface GenerateOutcome {
  result: AiGenerateResult;
  provider: AiProviderKey;
  model: string;
  attempts: number;
  /** Always null: there is no cross-provider fallback. Kept so stored execution records stay readable. */
  fallbackFrom: null;
  /** Tokens consumed by failed attempts (still counted against budgets). */
  failedUsage: { inputTokens: number; outputTokens: number };
}

/** An organization's single active AI provider (resolved from dashboard settings at execution time). */
export interface OrgAiState {
  selected: AiProviderId | null;
  provider: AiProviderId | null;
  model: string | null;
  apiKey: string | null;
  source: ServiceSource;
  reason: string | null;
}

export interface OrgAiSource {
  aiFor(organizationId: string): Promise<OrgAiState>;
}

export type ProviderFactory = (provider: AiProviderId, apiKey: string) => AiProvider;

export const defaultProviderFactory: ProviderFactory = (provider, apiKey) => (provider === 'anthropic' ? new AnthropicProvider(apiKey) : provider === 'openai' ? new OpenAiProvider(apiKey) : new GeminiProvider(apiKey));

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(Object.assign(new Error('aborted'), { name: 'AbortError', cause: 'cancelled' }));
    });
  });

const keyHash = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 16);

/**
 * Calls the organization's ONE active provider with timeouts and bounded retries for transient
 * errors (rate limit, timeout, unavailable). The provider is chosen centrally per organization (from
 * dashboard settings, falling back to the server default only for organizations with no stored AI
 * configuration) — never per agent, and never rerouted to another provider on failure: a provider
 * error is reported as it is.
 */
export class AiProviderRegistry {
  private readonly cache = new Map<string, AiProvider>();
  private orgSource: OrgAiSource | null = null;
  readonly test: TestAiProvider | null;

  constructor(
    readonly config: AiConfig,
    private readonly overrides: Partial<Record<AiProviderKey, AiProvider>> = {},
    private readonly logger?: Logger,
    private readonly factory: ProviderFactory = defaultProviderFactory,
  ) {
    this.test = config.testProvider ? ((overrides.test as TestAiProvider | undefined) ?? new TestAiProvider(config.testProviderDelayMs)) : null;
  }

  /** Attaches the per-organization configuration source (dashboard settings). Idempotent. */
  attach(source: OrgAiSource) {
    this.orgSource ??= source;
  }

  /** Replaces the per-organization source (tests). */
  setSource(source: OrgAiSource | null) {
    this.orgSource = source;
  }

  /** The organization's active provider state. Without a source, the server environment decides. */
  async state(organizationId: string): Promise<OrgAiState> {
    if (this.orgSource) return this.orgSource.aiFor(organizationId);
    const selected = this.config.defaultProvider;
    const c = selected ? this.config.providers[selected] : null;
    if (!selected || !c) return { selected, provider: null, model: null, apiKey: null, source: 'none', reason: selected ? this.config.incomplete[selected] ?? `${selected} is not configured` : 'No AI provider is configured' };
    return { selected, provider: selected, model: c.model, apiKey: c.apiKey, source: 'environment', reason: null };
  }

  private instance(provider: AiProviderId, apiKey: string | null): AiProvider {
    const override = this.overrides[provider];
    if (override) return override;
    if (!apiKey) throw new AiProviderError('NOT_CONFIGURED', `${AI_PROVIDER_LABELS[provider]} has no API key`, provider);
    const id = `${provider}:${keyHash(apiKey)}`;
    let p = this.cache.get(id);
    if (!p) {
      p = this.factory(provider, apiKey);
      this.cache.set(id, p);
    }
    return p;
  }

  /** Builds a throw-away adapter for a connection test with explicit credentials (not cached). */
  adapterFor(provider: AiProviderId, apiKey: string): AiProvider {
    return this.overrides[provider] ?? this.factory(provider, apiKey);
  }

  /** Whether the organization can run model-backed AI work right now. */
  async available(organizationId: string): Promise<boolean> {
    if (this.test) return true;
    return Boolean((await this.state(organizationId)).provider);
  }

  /** Per-provider status for the organization (which is active, which are usable). */
  async status(organizationId: string) {
    const st = await this.state(organizationId);
    const rows = AI_PROVIDERS.map((p) => ({
      provider: p as AiProviderKey,
      label: AI_PROVIDER_LABELS[p],
      configured: st.provider === p,
      model: st.provider === p ? st.model : null,
      reason: st.provider === p ? null : st.selected === p ? st.reason : st.selected ? 'Not the active provider' : 'No active provider selected',
      isDefault: st.selected === p,
    }));
    if (this.test) rows.push({ provider: 'test', label: AI_PROVIDER_LABELS.test, configured: true, model: 'test-model', reason: null, isDefault: true });
    return rows;
  }

  /**
   * Target for an agent: always the organization's active provider. An agent may select a different
   * MODEL of that same provider; a different provider is never used.
   */
  async target(organizationId: string, agentId: AiAgentId, agentOverride?: { provider: AiProviderId | null; model: string | null }): Promise<ProviderTarget | null> {
    if (this.test) return { provider: 'test', model: 'test-model', organizationId };
    const st = await this.state(organizationId);
    if (!st.provider || !st.model) return null;
    const envModel = this.config.agentModels[agentId];
    const sameProvider = (p: AiProviderId | null | undefined) => !p || p === st.provider;
    const model = (agentOverride?.model && sameProvider(agentOverride.provider) ? agentOverride.model : null) ?? (envModel && envModel.provider === st.provider ? envModel.model : null) ?? st.model;
    return { provider: st.provider, model, organizationId };
  }

  private async providerFor(target: ProviderTarget): Promise<AiProvider> {
    if (target.provider === 'test') {
      if (!this.test) throw new AiProviderError('NOT_CONFIGURED', 'The test provider is not enabled', 'test');
      return this.test;
    }
    if (this.overrides[target.provider] && !this.orgSource) return this.overrides[target.provider]!;
    const st = await this.state(target.organizationId ?? '');
    // The active provider is decided centrally; a run never continues on a different provider.
    if (st.provider !== target.provider) throw new AiProviderError('NOT_CONFIGURED', `The active AI provider is no longer ${AI_PROVIDER_LABELS[target.provider]}. Run the task again.`, target.provider);
    return this.instance(target.provider, st.apiKey);
  }

  private async attempt(target: ProviderTarget, req: Omit<AiGenerateRequest, 'model'>, failedUsage: { inputTokens: number; outputTokens: number }) {
    const provider = await this.providerFor(target);
    let attempts = 0;
    for (;;) {
      attempts += 1;
      try {
        const result = await provider.generate({ ...req, model: target.model });
        return { result, attempts };
      } catch (raw) {
        const error = normalizeProviderError(raw, target.provider);
        if (error.usage) {
          failedUsage.inputTokens += error.usage.inputTokens;
          failedUsage.outputTokens += error.usage.outputTokens;
        }
        if (!error.retryable || attempts > this.config.maxRetries || req.signal?.aborted) throw Object.assign(error, { attempts });
        const backoff = error.retryAfterMs ?? Math.min(30_000, 500 * 2 ** (attempts - 1)) + Math.floor(Math.random() * 250);
        this.logger?.warn({ provider: target.provider, category: error.category, attempt: attempts, backoffMs: backoff }, 'AI provider call failed; retrying');
        await sleep(backoff, req.signal);
      }
    }
  }

  async generate(target: ProviderTarget, req: Omit<AiGenerateRequest, 'model'>): Promise<GenerateOutcome> {
    const failedUsage = { inputTokens: 0, outputTokens: 0 };
    const { result, attempts } = await this.attempt(target, req, failedUsage);
    return { result, provider: target.provider, model: target.model, attempts, fallbackFrom: null, failedUsage };
  }
}
