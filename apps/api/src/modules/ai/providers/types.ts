import type { AiErrorCategory, AiProviderKey, TokenUsage } from '@mp/shared';
import { RETRYABLE_AI_ERRORS } from '@mp/shared';

/** A tool the model may request; the server decides whether and how it runs. */
export interface AiToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the arguments (object). */
  parameters: Record<string, unknown>;
}

export interface AiToolCall {
  id: string;
  name: string;
  /** Parsed arguments (untrusted until validated by the tool registry). */
  arguments: unknown;
}

export type AiMessage =
  | { role: 'user'; content: string }
  /** `raw` is the provider's own assistant content, replayed unchanged on the next request to the same provider. */
  | { role: 'assistant'; content: string; toolCalls?: AiToolCall[]; raw?: unknown; rawProvider?: AiProviderKey }
  | { role: 'tool'; results: Array<{ callId: string; name: string; content: string; isError?: boolean }> };

export interface AiGenerateRequest {
  model: string;
  system: string;
  messages: AiMessage[];
  tools?: AiToolSpec[];
  /** Structured output: the response must be JSON matching this schema. */
  responseSchema?: { name: string; schema: Record<string, unknown> };
  maxOutputTokens: number;
  /** Applied only where the model supports it. */
  temperature?: number | null;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface AiGenerateResult {
  text: string;
  toolCalls: AiToolCall[];
  usage: TokenUsage;
  stopReason: 'end' | 'tool_use' | 'max_tokens' | 'other';
  /** Provider assistant content for replay in a tool loop. */
  raw: unknown;
  model: string;
}

export interface ModelCapabilities {
  contextTokens: number;
  maxOutputTokens: number;
  structuredOutput: boolean;
  tools: boolean;
  temperature: boolean;
  known: boolean;
}

export interface AiProvider {
  readonly key: AiProviderKey;
  generate(req: AiGenerateRequest): Promise<AiGenerateResult>;
  capabilities(model: string): ModelCapabilities;
}

/** Normalized provider error: callers never see SDK-specific error classes or raw messages. */
export class AiProviderError extends Error {
  constructor(
    readonly category: AiErrorCategory,
    message: string,
    readonly provider: AiProviderKey | null = null,
    readonly status: number | null = null,
    readonly retryAfterMs: number | null = null,
    /** Tokens consumed before the failure (e.g. output rejected after generation). */
    readonly usage: TokenUsage | null = null,
  ) {
    super(message);
    this.name = 'AiProviderError';
  }

  get retryable() {
    return RETRYABLE_AI_ERRORS.includes(this.category);
  }
}

const SAFE_MESSAGES: Record<AiErrorCategory, string> = {
  AUTH: 'The AI provider rejected the credentials. Check the API key in the server configuration.',
  RATE_LIMIT: 'The AI provider is rate limiting requests. Try again later.',
  TIMEOUT: 'The AI provider did not respond in time.',
  INVALID_REQUEST: 'The AI provider rejected the request (model name or parameters may be invalid).',
  REFUSAL: 'The AI model declined to answer this request.',
  UNAVAILABLE: 'The AI provider is temporarily unavailable.',
  OUTPUT_INVALID: 'The AI response did not match the expected structure.',
  BUDGET_EXCEEDED: 'The AI budget does not allow this request.',
  LIMIT_EXCEEDED: 'An AI usage limit was reached.',
  NOT_CONFIGURED: 'No AI provider is configured for this agent.',
  PERMISSION: 'You do not have permission for this AI operation.',
  CANCELLED: 'The AI task was cancelled.',
  UNKNOWN: 'The AI request failed.',
};
export const safeErrorMessage = (category: AiErrorCategory) => SAFE_MESSAGES[category];

function headerValue(headers: unknown, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === 'function') return (headers as Headers).get(name);
  const v = (headers as Record<string, unknown>)[name];
  return typeof v === 'string' ? v : null;
}

/**
 * Maps any SDK / network error to a category by HTTP status and error name, so retry and
 * fallback decisions never depend on a provider's message wording. Messages are replaced with
 * fixed safe text — provider messages can echo request content.
 */
export function normalizeProviderError(error: unknown, provider: AiProviderKey): AiProviderError {
  if (error instanceof AiProviderError) return error;
  const e = error as { status?: number; code?: number | string; name?: string; headers?: unknown };
  const status = typeof e?.status === 'number' ? e.status : typeof e?.code === 'number' ? e.code : null;
  const name = String(e?.name ?? '');
  let category: AiErrorCategory = 'UNKNOWN';
  if (name === 'AbortError' && (error as { cause?: unknown })?.cause === 'cancelled') category = 'CANCELLED';
  else if (/timeout/i.test(name) || status === 408) category = 'TIMEOUT';
  else if (status === 401 || status === 403) category = 'AUTH';
  else if (status === 429) category = 'RATE_LIMIT';
  else if (status === 400 || status === 404 || status === 409 || status === 413 || status === 422) category = 'INVALID_REQUEST';
  else if (status !== null && status >= 500) category = 'UNAVAILABLE';
  else if (/connection|network|fetch|ECONN|ENOTFOUND|socket/i.test(`${name} ${(error as Error)?.message ?? ''}`)) category = 'UNAVAILABLE';
  else if (name === 'AbortError') category = 'TIMEOUT';
  const retryAfter = headerValue(e?.headers, 'retry-after');
  const retryAfterMs = retryAfter && /^\d+(\.\d+)?$/.test(retryAfter) ? Math.min(Number(retryAfter) * 1000, 60_000) : null;
  // A 404 means the model name is unknown or retired (providers do retire models): say so instead of "invalid parameters".
  const message = category === 'INVALID_REQUEST' && status === 404 ? 'The AI model was not found or is no longer offered by the provider. Choose a current model in AI settings.' : SAFE_MESSAGES[category];
  return new AiProviderError(category, message, provider, status, retryAfterMs);
}

export function parseJsonArguments(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? {};
  try {
    return JSON.parse(value);
  } catch {
    return { __invalidJson: true };
  }
}
