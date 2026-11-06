import { AI_PROVIDER_LABELS, AI_PROVIDERS, type AiAgentId, type AiProviderId, type AiProviderKey } from '@mp/shared';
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
}

export interface GenerateOutcome {
  result: AiGenerateResult;
  provider: AiProviderKey;
  model: string;
  attempts: number;
  /** Set when a configured fallback produced the result instead of the selected provider. */
  fallbackFrom: string | null;
  /** Tokens consumed by failed attempts (still counted against budgets). */
  failedUsage: { inputTokens: number; outputTokens: number };
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(Object.assign(new Error('aborted'), { name: 'AbortError', cause: 'cancelled' }));
    });
  });

/**
 * Selects providers/models and calls them with timeouts, bounded retries for transient errors
 * (rate limit, timeout, unavailable) and — only when explicitly configured — fallback to other
 * providers. The provider that actually produced a result is always reported.
 */
export class AiProviderRegistry {
  private readonly providers = new Map<AiProviderKey, AiProvider>();
  readonly test: TestAiProvider | null;

  constructor(
    readonly config: AiConfig,
    overrides: Partial<Record<AiProviderKey, AiProvider>> = {},
    private readonly logger?: Logger,
  ) {
    for (const id of AI_PROVIDERS) {
      const c = config.providers[id];
      if (overrides[id]) this.providers.set(id, overrides[id]!);
      else if (c) this.providers.set(id, id === 'anthropic' ? new AnthropicProvider(c.apiKey) : id === 'openai' ? new OpenAiProvider(c.apiKey) : new GeminiProvider(c.apiKey));
    }
    this.test = config.testProvider ? ((overrides.test as TestAiProvider | undefined) ?? new TestAiProvider(config.testProviderDelayMs)) : null;
    if (this.test) this.providers.set('test', this.test);
  }

  isConfigured(provider: AiProviderKey) {
    return this.providers.has(provider);
  }

  get available() {
    return this.providers.size > 0;
  }

  modelFor(provider: AiProviderId): string | null {
    return this.config.providers[provider]?.model ?? null;
  }

  status() {
    const rows = AI_PROVIDERS.map((p) => ({
      provider: p as AiProviderKey,
      label: AI_PROVIDER_LABELS[p],
      configured: this.providers.has(p),
      model: this.modelFor(p) ?? null,
      reason: this.providers.has(p) ? null : (this.config.incomplete[p] ?? 'No API key configured'),
      isDefault: !this.test && this.config.defaultProvider === p,
    }));
    if (this.test) rows.push({ provider: 'test', label: AI_PROVIDER_LABELS.test, configured: true, model: 'test-model', reason: null, isDefault: true });
    return rows;
  }

  /**
   * Provider/model for an agent: organization override → AI_AGENT_MODELS → default provider.
   * When the test provider is enabled every agent uses it (tests / isolated review only).
   */
  resolve(agentId: AiAgentId, orgOverride?: { provider: AiProviderId | null; model: string | null }): ProviderTarget | null {
    if (this.test) return { provider: 'test', model: 'test-model' };
    const fromOrg = orgOverride?.provider && this.providers.has(orgOverride.provider) ? { provider: orgOverride.provider, model: orgOverride.model || this.modelFor(orgOverride.provider) } : null;
    if (fromOrg?.model) return { provider: fromOrg.provider, model: fromOrg.model };
    const fromEnv = this.config.agentModels[agentId];
    if (fromEnv && this.providers.has(fromEnv.provider)) return fromEnv;
    const p = this.config.defaultProvider;
    if (p && this.providers.has(p)) return { provider: p, model: this.modelFor(p)! };
    return null;
  }

  provider(key: AiProviderKey) {
    const p = this.providers.get(key);
    if (!p) throw new AiProviderError('NOT_CONFIGURED', `${AI_PROVIDER_LABELS[key]} is not configured`, key);
    return p;
  }

  private async attempt(target: ProviderTarget, req: Omit<AiGenerateRequest, 'model'>, failedUsage: { inputTokens: number; outputTokens: number }) {
    const provider = this.provider(target.provider);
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

  async generate(target: ProviderTarget, req: Omit<AiGenerateRequest, 'model'>, options: { allowFallback?: boolean } = {}): Promise<GenerateOutcome> {
    const failedUsage = { inputTokens: 0, outputTokens: 0 };
    try {
      const { result, attempts } = await this.attempt(target, req, failedUsage);
      return { result, provider: target.provider, model: target.model, attempts, fallbackFrom: null, failedUsage };
    } catch (error) {
      const e = error as AiProviderError & { attempts?: number };
      const canFallback = options.allowFallback !== false && ['RATE_LIMIT', 'UNAVAILABLE', 'TIMEOUT'].includes(e.category) && !req.signal?.aborted;
      if (!canFallback) throw e;
      let attempts = e.attempts ?? 1;
      for (const fallback of this.config.fallbackProviders) {
        if (fallback === target.provider || !this.providers.has(fallback)) continue;
        const model = this.modelFor(fallback)!;
        this.logger?.warn({ from: target.provider, to: fallback }, 'AI provider fallback (explicitly configured)');
        try {
          const { result, attempts: more } = await this.attempt({ provider: fallback, model }, req, failedUsage);
          return { result, provider: fallback, model, attempts: attempts + more, fallbackFrom: `${target.provider}:${target.model}`, failedUsage };
        } catch (next) {
          attempts += (next as { attempts?: number }).attempts ?? 1;
        }
      }
      throw e;
    }
  }

  /** Minimal live check: one tiny request. Never logs or returns provider messages. */
  async healthCheck(provider: AiProviderId): Promise<{ ok: boolean; latencyMs: number; category: string | null; usage: { inputTokens: number; outputTokens: number } | null }> {
    const model = this.modelFor(provider);
    if (!model || !this.providers.has(provider)) return { ok: false, latencyMs: 0, category: 'NOT_CONFIGURED', usage: null };
    const started = Date.now();
    try {
      const { result } = await this.attempt({ provider, model }, { system: 'You are a connectivity check.', messages: [{ role: 'user', content: 'Reply with the single word OK.' }], maxOutputTokens: 64, timeoutMs: Math.min(this.config.timeoutMs, 30_000) }, { inputTokens: 0, outputTokens: 0 });
      return { ok: true, latencyMs: Date.now() - started, category: null, usage: result.usage };
    } catch (error) {
      return { ok: false, latencyMs: Date.now() - started, category: (error as AiProviderError).category ?? 'UNKNOWN', usage: null };
    }
  }
}
