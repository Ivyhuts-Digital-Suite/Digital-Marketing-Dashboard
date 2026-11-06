import type { AiProviderKey } from '@mp/shared';
import type { ModelCapabilities } from './types';

/**
 * Capability metadata for models this code was written against. Unknown model names are
 * allowed (providers release models often) with conservative defaults: structured output and
 * tools assumed, temperature not sent unless the model is known to accept it.
 */
const KNOWN: Record<string, Omit<ModelCapabilities, 'known'>> = {
  // Anthropic (temperature is not accepted by current Claude models)
  'anthropic:claude-opus-5-5': { contextTokens: 1_000_000, maxOutputTokens: 128_000, structuredOutput: true, tools: true, temperature: false },
  'anthropic:claude-sonnet-5-5': { contextTokens: 1_000_000, maxOutputTokens: 128_000, structuredOutput: true, tools: true, temperature: false },
  'anthropic:claude-haiku-5-5': { contextTokens: 1_000_000, maxOutputTokens: 128_000, structuredOutput: true, tools: true, temperature: false },
  'anthropic:claude-fable-5-1': { contextTokens: 1_000_000, maxOutputTokens: 128_000, structuredOutput: true, tools: true, temperature: false },
};

const DEFAULTS: Record<AiProviderKey, Omit<ModelCapabilities, 'known'>> = {
  anthropic: { contextTokens: 200_000, maxOutputTokens: 32_000, structuredOutput: true, tools: true, temperature: false },
  openai: { contextTokens: 128_000, maxOutputTokens: 16_000, structuredOutput: true, tools: true, temperature: false },
  gemini: { contextTokens: 1_000_000, maxOutputTokens: 8_192, structuredOutput: true, tools: true, temperature: true },
  test: { contextTokens: 1_000_000, maxOutputTokens: 64_000, structuredOutput: true, tools: true, temperature: true },
};

export function modelCapabilities(provider: AiProviderKey, model: string): ModelCapabilities {
  const known = KNOWN[`${provider}:${model}`];
  return known ? { ...known, known: true } : { ...DEFAULTS[provider], known: provider === 'test' };
}
