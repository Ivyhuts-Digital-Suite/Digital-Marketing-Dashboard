import { describe, expect, it } from 'vitest';
import { aiEnvIssues, toAiConfig, type AiEnvInput } from '../src/ai-env';

const base: AiEnvInput = { AI_REQUEST_TIMEOUT_MS: 120_000, AI_MAX_RETRIES: 2, AI_MAX_OUTPUT_TOKENS: 8000, AI_MAX_CONCURRENT_RUNS_PER_ORG: 2, AI_MAX_RUNS_PER_HOUR_PER_ORG: 30, AI_BRAIN_REFRESH_HOURS: 24, AI_TEST_PROVIDER_ENABLED: 'false', RESEARCH_SEARCH_PROVIDER: 'none', NODE_ENV: 'development' };

describe('AI environment configuration', () => {
  it('configures a provider only with key and model; Anthropic has a default model', () => {
    const c = toAiConfig({ ...base, ANTHROPIC_API_KEY: 'k1', OPENAI_API_KEY: 'k2' });
    expect(c.providers.anthropic).toEqual({ apiKey: 'k1', model: 'claude-opus-5-5' });
    expect(c.providers.openai).toBeUndefined();
    expect(c.incomplete.openai).toMatch(/OPENAI_MODEL/);
    expect(c.defaultProvider).toBe('anthropic');
    expect(toAiConfig(base).defaultProvider).toBeNull();
  });

  it('parses agent models, fallback and timestamped pricing', () => {
    const c = toAiConfig({ ...base, GEMINI_API_KEY: undefined, AI_AGENT_MODELS: 'research=openai:gpt-research, strategy=anthropic:claude-opus-5-5', AI_FALLBACK_PROVIDERS: 'openai', AI_PRICING: 'anthropic:claude-opus-5-5=4/20@2026-10-06' } as AiEnvInput);
    expect(c.agentModels).toEqual({ research: { provider: 'openai', model: 'gpt-research' }, strategy: { provider: 'anthropic', model: 'claude-opus-5-5' } });
    expect(c.fallbackProviders).toEqual(['openai']);
    expect(c.pricing['anthropic:claude-opus-5-5']).toEqual({ inputPerMTok: 4, outputPerMTok: 20, asOf: '2026-10-06' });
  });

  it('rejects malformed values and the test provider in production', () => {
    expect(aiEnvIssues({ ...base, AI_DEFAULT_PROVIDER: 'mistral' })[0]?.path).toBe('AI_DEFAULT_PROVIDER');
    expect(aiEnvIssues({ ...base, AI_PRICING: 'anthropic:x=cheap' })[0]?.path).toBe('AI_PRICING');
    expect(aiEnvIssues({ ...base, AI_AGENT_MODELS: 'hacker=openai:x' })[0]?.path).toBe('AI_AGENT_MODELS');
    expect(aiEnvIssues({ ...base, AI_TEST_PROVIDER_ENABLED: 'true', NODE_ENV: 'production' })[0]?.path).toBe('AI_TEST_PROVIDER_ENABLED');
    expect(aiEnvIssues({ ...base, RESEARCH_SEARCH_PROVIDER: 'tavily' })[0]?.path).toBe('TAVILY_API_KEY');
    expect(toAiConfig({ ...base, AI_TEST_PROVIDER_ENABLED: 'true', NODE_ENV: 'production' }).testProvider).toBe(false);
  });
});
