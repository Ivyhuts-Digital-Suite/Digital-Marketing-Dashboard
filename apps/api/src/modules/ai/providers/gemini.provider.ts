import { GoogleGenAI, type Content } from '@google/genai';
import { modelCapabilities } from './catalog';
import { AiProviderError, normalizeProviderError, type AiGenerateRequest, type AiGenerateResult, type AiMessage, type AiProvider } from './types';

/**
 * Google Gemini via the official `@google/genai` SDK. Structured output uses
 * `responseMimeType: application/json` + `responseJsonSchema`; tools are function
 * declarations with `parametersJsonSchema`. The model's own content is replayed unchanged in a
 * tool loop (it can carry thought signatures).
 */
export class GeminiProvider implements AiProvider {
  readonly key = 'gemini' as const;
  private readonly client: GoogleGenAI;

  constructor(apiKey: string) {
    this.client = new GoogleGenAI({ apiKey });
  }

  capabilities(model: string) {
    return modelCapabilities('gemini', model);
  }

  private contents(messages: AiMessage[]): Content[] {
    return messages.map((m): Content => {
      if (m.role === 'user') return { role: 'user', parts: [{ text: m.content }] };
      if (m.role === 'assistant') {
        if (m.rawProvider === 'gemini' && m.raw) return m.raw as Content;
        return { role: 'model', parts: [{ text: m.content || '(no text)' }] };
      }
      return { role: 'user', parts: m.results.map((r) => ({ functionResponse: { id: r.callId, name: r.name, response: r.isError ? { error: r.content } : { output: r.content } } })) };
    });
  }

  async generate(req: AiGenerateRequest): Promise<AiGenerateResult> {
    const caps = this.capabilities(req.model);
    let response;
    try {
      response = await this.client.models.generateContent({
        model: req.model,
        contents: this.contents(req.messages),
        config: {
          systemInstruction: req.system,
          maxOutputTokens: req.maxOutputTokens,
          httpOptions: { timeout: req.timeoutMs },
          ...(req.signal && { abortSignal: req.signal }),
          ...(req.temperature !== null && req.temperature !== undefined && caps.temperature && { temperature: req.temperature }),
          ...(req.tools?.length && { tools: [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }] }),
          ...(req.responseSchema && { responseMimeType: 'application/json', responseJsonSchema: req.responseSchema.schema }),
        },
      });
    } catch (error) {
      throw normalizeProviderError(error, 'gemini');
    }
    const meta = response.usageMetadata;
    const usage = { inputTokens: meta?.promptTokenCount ?? 0, outputTokens: (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0) };
    const candidate = response.candidates?.[0];
    const finish = String(candidate?.finishReason ?? '');
    if (response.promptFeedback?.blockReason || /SAFETY|PROHIBITED|BLOCKLIST|SPII/.test(finish)) throw new AiProviderError('REFUSAL', 'The AI model declined to answer this request.', 'gemini', null, null, usage);
    const calls = response.functionCalls ?? [];
    return {
      text: response.text ?? '',
      toolCalls: calls.map((c, i) => ({ id: c.id ?? `${c.name ?? 'call'}-${i}`, name: c.name ?? '', arguments: c.args ?? {} })),
      usage,
      stopReason: calls.length ? 'tool_use' : finish === 'MAX_TOKENS' ? 'max_tokens' : finish === 'STOP' || finish === '' ? 'end' : 'other',
      raw: candidate?.content ?? null,
      model: response.modelVersion ?? req.model,
    };
  }
}
