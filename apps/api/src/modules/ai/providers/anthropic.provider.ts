import Anthropic from '@anthropic-ai/sdk';
import { modelCapabilities } from './catalog';
import { AiProviderError, normalizeProviderError, type AiGenerateRequest, type AiGenerateResult, type AiMessage, type AiProvider } from './types';

/**
 * Anthropic Claude via the official SDK (Messages API). Structured output uses
 * `output_config.format` (json_schema); tool calls come back as `tool_use` blocks. Retries are
 * handled by the registry, so the SDK's own retries are disabled. No temperature is sent:
 * current Claude models do not accept sampling parameters.
 */
export class AnthropicProvider implements AiProvider {
  readonly key = 'anthropic' as const;
  private readonly client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey, maxRetries: 0 });
  }

  capabilities(model: string) {
    return modelCapabilities('anthropic', model);
  }

  private messages(messages: AiMessage[]): Anthropic.MessageParam[] {
    return messages.map((m): Anthropic.MessageParam => {
      if (m.role === 'user') return { role: 'user', content: m.content };
      if (m.role === 'assistant') {
        // Replay Claude's own content blocks unchanged (including thinking blocks) in a tool loop.
        if (m.rawProvider === 'anthropic' && Array.isArray(m.raw)) return { role: 'assistant', content: m.raw as Anthropic.ContentBlockParam[] };
        return { role: 'assistant', content: m.content || '(no text)' };
      }
      return { role: 'user', content: m.results.map((r) => ({ type: 'tool_result' as const, tool_use_id: r.callId, content: r.content, is_error: r.isError ?? false })) };
    });
  }

  async generate(req: AiGenerateRequest): Promise<AiGenerateResult> {
    let response: Anthropic.Message;
    try {
      response = await this.client.messages.create(
        {
          model: req.model,
          max_tokens: req.maxOutputTokens,
          system: req.system,
          messages: this.messages(req.messages),
          ...(req.tools?.length && { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Tool.InputSchema })) }),
          ...(req.responseSchema && { output_config: { format: { type: 'json_schema' as const, schema: req.responseSchema.schema } } }),
        },
        { timeout: req.timeoutMs, ...(req.signal && { signal: req.signal }) },
      );
    } catch (error) {
      throw normalizeProviderError(error, 'anthropic');
    }
    const usage = {
      inputTokens: response.usage.input_tokens + (response.usage.cache_creation_input_tokens ?? 0) + (response.usage.cache_read_input_tokens ?? 0),
      outputTokens: response.usage.output_tokens,
    };
    if (response.stop_reason === 'refusal') throw new AiProviderError('REFUSAL', 'The AI model declined to answer this request.', 'anthropic', null, null, usage);
    const text = response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    const toolCalls = response.content.flatMap((b) => (b.type === 'tool_use' ? [{ id: b.id, name: b.name, arguments: b.input }] : []));
    return {
      text,
      toolCalls,
      usage,
      stopReason: response.stop_reason === 'tool_use' ? 'tool_use' : response.stop_reason === 'max_tokens' ? 'max_tokens' : response.stop_reason === 'end_turn' ? 'end' : 'other',
      raw: response.content,
      model: response.model,
    };
  }
}
