import { modelCapabilities } from './catalog';
import type { AiGenerateRequest, AiGenerateResult, AiProvider } from './types';

export type TestHandler = (req: AiGenerateRequest) => AiGenerateResult | Promise<AiGenerateResult>;

export const TEST_NOTICE = 'Test provider output: generated without a real AI model.';

/** Builds a schema-valid placeholder value: deterministic, clearly labeled, never "insight". */
function placeholder(schema: Record<string, unknown>, key = ''): unknown {
  if (Array.isArray(schema.enum)) return schema.enum[0];
  const type = Array.isArray(schema.type) ? (schema.type as string[]).find((t) => t !== 'null') : schema.type;
  if (schema.anyOf) return placeholder((schema.anyOf as Record<string, unknown>[]).find((s) => s.type !== 'null') ?? {}, key);
  if (type === 'object') {
    const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    return Object.fromEntries(Object.entries(props).map(([k, v]) => [k, placeholder(v, k)]));
  }
  if (type === 'array') return /ids?$/i.test(key) ? [] : [placeholder((schema.items ?? {}) as Record<string, unknown>, key)];
  if (type === 'integer' || type === 'number') return 0;
  if (type === 'boolean') return false;
  if (type === 'null') return null;
  return TEST_NOTICE;
}

/**
 * Deterministic provider for automated tests and isolated browser review. It never calls a
 * network service. By default it answers with clearly labeled placeholders that satisfy the
 * requested schema; tests install handlers to script exact replies.
 */
export class TestAiProvider implements AiProvider {
  readonly key = 'test' as const;
  handler: TestHandler | null = null;
  readonly calls: AiGenerateRequest[] = [];

  constructor(private readonly delayMs = 0) {}

  capabilities(model: string) {
    return modelCapabilities('test', model);
  }

  async generate(req: AiGenerateRequest): Promise<AiGenerateResult> {
    this.calls.push(req);
    if (req.signal?.aborted) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    }
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.handler) return this.handler(req);
    const text = req.responseSchema ? JSON.stringify(placeholder(req.responseSchema.schema)) : TEST_NOTICE;
    const inputChars = req.system.length + JSON.stringify(req.messages).length;
    return { text, toolCalls: [], usage: { inputTokens: Math.ceil(inputChars / 4), outputTokens: Math.ceil(text.length / 4) }, stopReason: 'end', raw: null, model: req.model };
  }
}
