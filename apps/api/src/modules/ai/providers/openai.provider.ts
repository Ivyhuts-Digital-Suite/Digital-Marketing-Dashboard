import OpenAI from 'openai';
import { modelCapabilities } from './catalog';
import { AiProviderError, normalizeProviderError, parseJsonArguments, type AiGenerateRequest, type AiGenerateResult, type AiMessage, type AiProvider } from './types';

type InputItem = OpenAI.Responses.ResponseInputItem;

/**
 * OpenAI via the official SDK (Responses API, `store: false`). Structured output uses
 * `text.format` json_schema; function tools return `function_call` items. Only function calls
 * and messages are replayed in a tool loop (reasoning items are not stored server-side).
 */
export class OpenAiProvider implements AiProvider {
  readonly key = 'openai' as const;
  private readonly client: OpenAI;

  constructor(apiKey: string) {
    this.client = new OpenAI({ apiKey, maxRetries: 0 });
  }

  capabilities(model: string) {
    return modelCapabilities('openai', model);
  }

  private input(messages: AiMessage[]): InputItem[] {
    return messages.flatMap((m): InputItem[] => {
      if (m.role === 'user') return [{ role: 'user', content: m.content }];
      if (m.role === 'assistant') {
        if (m.rawProvider === 'openai' && Array.isArray(m.raw)) return m.raw as InputItem[];
        return [{ role: 'assistant', content: m.content || '(no text)' }];
      }
      return m.results.map((r) => ({ type: 'function_call_output' as const, call_id: r.callId, output: r.content }));
    });
  }

  async generate(req: AiGenerateRequest): Promise<AiGenerateResult> {
    let response: OpenAI.Responses.Response;
    const caps = this.capabilities(req.model);
    try {
      response = await this.client.responses.create(
        {
          model: req.model,
          instructions: req.system,
          input: this.input(req.messages),
          store: false,
          max_output_tokens: req.maxOutputTokens,
          ...(req.temperature !== null && req.temperature !== undefined && caps.temperature && { temperature: req.temperature }),
          ...(req.tools?.length && { tools: req.tools.map((t) => ({ type: 'function' as const, name: t.name, description: t.description, parameters: t.parameters, strict: false })) }),
          ...(req.responseSchema && { text: { format: { type: 'json_schema' as const, name: req.responseSchema.name, schema: req.responseSchema.schema, strict: false } } }),
        },
        { timeout: req.timeoutMs, ...(req.signal && { signal: req.signal }) },
      );
    } catch (error) {
      throw normalizeProviderError(error, 'openai');
    }
    const usage = { inputTokens: response.usage?.input_tokens ?? 0, outputTokens: response.usage?.output_tokens ?? 0 };
    const refused = response.output.some((item) => item.type === 'message' && item.content.some((c) => c.type === 'refusal'));
    if (refused) throw new AiProviderError('REFUSAL', 'The AI model declined to answer this request.', 'openai', null, null, usage);
    const calls = response.output.filter((item): item is OpenAI.Responses.ResponseFunctionToolCall => item.type === 'function_call');
    return {
      text: response.output_text ?? '',
      toolCalls: calls.map((c) => ({ id: c.call_id, name: c.name, arguments: parseJsonArguments(c.arguments) })),
      usage,
      stopReason: calls.length ? 'tool_use' : response.status === 'incomplete' && response.incomplete_details?.reason === 'max_output_tokens' ? 'max_tokens' : response.status === 'completed' ? 'end' : 'other',
      raw: response.output.filter((item) => item.type === 'function_call' || item.type === 'message'),
      model: response.model,
    };
  }
}
