import { Types } from 'mongoose';
import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import { GRANTABLE_PERMISSIONS } from '@mp/shared';
import { finalizeStrategy, strategyOutputSchema } from '../src/modules/ai/agents/strategy.agent';
import { researchQueries } from '../src/modules/ai/agents/research.agent';
import { AnthropicProvider } from '../src/modules/ai/providers/anthropic.provider';
import { GeminiProvider } from '../src/modules/ai/providers/gemini.provider';
import { extractJson, toProviderJsonSchema } from '../src/modules/ai/providers/json-schema';
import { OpenAiProvider } from '../src/modules/ai/providers/openai.provider';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import { AiProviderError, normalizeProviderError, type AiGenerateRequest, type AiProvider } from '../src/modules/ai/providers/types';
import { normalizeResults, TavilySearch } from '../src/modules/ai/search/search';
import { AiToolRegistry } from '../src/modules/ai/tools/registry';
import type { AiActor } from '../src/modules/ai/runtime/tenant';
import { buildContext, testConfig } from './helpers';

const baseReq: AiGenerateRequest = { model: 'm', system: 'sys', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 100, timeoutMs: 5_000 };
const aiConfig = (overrides: Record<string, unknown> = {}) => ({ ...testConfig().ai, ...overrides });

describe('provider adapters (official SDKs, stubbed transport)', () => {
  it('Anthropic: structured output via output_config, no temperature, tool_use parsing, refusal', async () => {
    const p = new AnthropicProvider('sk-ant-test');
    const create = vi.fn().mockResolvedValue({ model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2 }, content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 't1', name: 'get_x', input: { a: 1 } }] });
    (p as unknown as { client: unknown }).client = { messages: { create } };
    const r = await p.generate({ ...baseReq, temperature: 0.7, responseSchema: { name: 'n', schema: { type: 'object' } }, tools: [{ name: 'get_x', description: 'd', parameters: { type: 'object' } }] });
    const body = create.mock.calls[0]![0];
    expect(body.output_config).toEqual({ format: { type: 'json_schema', schema: { type: 'object' } } });
    expect(body).not.toHaveProperty('temperature');
    expect(body.tools[0]).toMatchObject({ name: 'get_x', input_schema: { type: 'object' } });
    expect(r).toMatchObject({ text: 'ok', stopReason: 'tool_use', usage: { inputTokens: 12, outputTokens: 5 }, toolCalls: [{ id: 't1', name: 'get_x', arguments: { a: 1 } }] });
    create.mockResolvedValueOnce({ model: 'x', stop_reason: 'refusal', usage: { input_tokens: 1, output_tokens: 1 }, content: [] });
    await expect(p.generate(baseReq)).rejects.toMatchObject({ category: 'REFUSAL' });
  });

  it('OpenAI: Responses API json_schema, store:false, function_call parsing', async () => {
    const p = new OpenAiProvider('sk-test');
    const create = vi.fn().mockResolvedValue({ model: 'gpt-x', status: 'completed', output_text: '', usage: { input_tokens: 7, output_tokens: 3 }, output: [{ type: 'function_call', call_id: 'c1', name: 'get_x', arguments: '{"a":2}' }] });
    (p as unknown as { client: unknown }).client = { responses: { create } };
    const r = await p.generate({ ...baseReq, responseSchema: { name: 'n', schema: { type: 'object' } }, tools: [{ name: 'get_x', description: 'd', parameters: { type: 'object' } }] });
    const body = create.mock.calls[0]![0];
    expect(body).toMatchObject({ store: false, instructions: 'sys', text: { format: { type: 'json_schema', name: 'n', strict: false } }, max_output_tokens: 100 });
    expect(r.toolCalls).toEqual([{ id: 'c1', name: 'get_x', arguments: { a: 2 } }]);
    expect(r.usage).toEqual({ inputTokens: 7, outputTokens: 3 });
  });

  it('Gemini: responseJsonSchema + function declarations, usage and safety refusal', async () => {
    const p = new GeminiProvider('AIza-test');
    const generateContent = vi.fn().mockResolvedValue({ text: '{"a":1}', functionCalls: [], usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4, thoughtsTokenCount: 1 }, candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: '{"a":1}' }] } }] });
    (p as unknown as { client: unknown }).client = { models: { generateContent } };
    const r = await p.generate({ ...baseReq, temperature: 0.2, responseSchema: { name: 'n', schema: { type: 'object' } } });
    expect(generateContent.mock.calls[0]![0].config).toMatchObject({ systemInstruction: 'sys', responseMimeType: 'application/json', responseJsonSchema: { type: 'object' }, temperature: 0.2 });
    expect(r).toMatchObject({ text: '{"a":1}', usage: { inputTokens: 9, outputTokens: 5 }, stopReason: 'end' });
    generateContent.mockResolvedValueOnce({ candidates: [{ finishReason: 'SAFETY' }], usageMetadata: {} });
    await expect(p.generate(baseReq)).rejects.toMatchObject({ category: 'REFUSAL' });
  });

  it('normalizes SDK errors by status and never exposes provider messages', () => {
    const e = normalizeProviderError(Object.assign(new Error('Incorrect API key sk-live-123 provided'), { status: 401 }), 'openai');
    expect(e).toMatchObject({ category: 'AUTH', retryable: false });
    expect(e.message).not.toContain('sk-live');
    expect(normalizeProviderError({ status: 429, headers: { 'retry-after': '3' } }, 'anthropic')).toMatchObject({ category: 'RATE_LIMIT', retryAfterMs: 3000, retryable: true });
    expect(normalizeProviderError({ status: 503 }, 'gemini').category).toBe('UNAVAILABLE');
    expect(normalizeProviderError(Object.assign(new Error('x'), { name: 'APIConnectionTimeoutError' }), 'openai').category).toBe('TIMEOUT');
    expect(normalizeProviderError({ status: 404 }, 'openai').category).toBe('INVALID_REQUEST');
  });
});

describe('structured output helpers', () => {
  it('converts Zod to a provider-neutral schema and extracts JSON', () => {
    const s = toProviderJsonSchema(z.object({ a: z.string().min(2).max(5), b: z.array(z.number().max(3)).max(2), c: z.string().nullable() }));
    expect(s).toMatchObject({ type: 'object', additionalProperties: false, required: ['a', 'b', 'c'] });
    expect(JSON.stringify(s)).not.toMatch(/minLength|maxLength|maxItems|maximum|\$schema/);
    expect(extractJson('```json\n{"x":1}\n```')).toEqual({ x: 1 });
    expect(() => extractJson('no json here')).toThrow();
  });
});

class FakeProvider implements AiProvider {
  calls = 0;
  constructor(
    readonly key: 'anthropic' | 'openai' | 'gemini',
    private readonly behave: (n: number) => Promise<unknown>,
  ) {}
  capabilities() {
    return { contextTokens: 1, maxOutputTokens: 1, structuredOutput: true, tools: true, temperature: false, known: true };
  }
  async generate() {
    this.calls += 1;
    return (await this.behave(this.calls)) as never;
  }
}
const ok = { text: 'ok', toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end', raw: null, model: 'm' };

describe('provider registry', () => {
  it('uses only the active provider; an agent may change the model but never the provider', async () => {
    const config = aiConfig({ providers: { anthropic: { apiKey: 'k', model: 'claude-opus-5-5' }, openai: { apiKey: 'k', model: 'gpt-test' } }, defaultProvider: 'anthropic', agentModels: { research: { provider: 'openai', model: 'gpt-research' }, strategy: { provider: 'anthropic', model: 'claude-sonnet-5-5' } }, testProvider: false });
    const r = new AiProviderRegistry(config, { anthropic: new FakeProvider('anthropic', async () => ok), openai: new FakeProvider('openai', async () => ok) });
    expect(await r.target('o1', 'analytics')).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5', organizationId: 'o1' });
    // A per-agent model of another provider is ignored (no hidden routing); same-provider models apply.
    expect((await r.target('o1', 'research'))?.provider).toBe('anthropic');
    expect(await r.target('o1', 'strategy')).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5-5' });
    expect(await r.target('o1', 'analytics', { provider: 'openai', model: 'gpt-x' })).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5' });
    expect(await r.target('o1', 'analytics', { provider: null, model: 'claude-haiku-5-5' })).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-5-5' });
    expect(await new AiProviderRegistry({ ...config, providers: {}, defaultProvider: null }).target('o1', 'strategy')).toBeNull();
  });

  it('retries transient errors, never retries auth errors and never falls back to another provider', async () => {
    const flaky = new FakeProvider('anthropic', async (n) => {
      if (n < 3) throw new AiProviderError('RATE_LIMIT', 'rl', 'anthropic', 429, 1);
      return ok;
    });
    const r = new AiProviderRegistry(aiConfig({ providers: { anthropic: { apiKey: 'k', model: 'a' } }, maxRetries: 2, testProvider: false }), { anthropic: flaky });
    const out = await r.generate({ provider: 'anthropic', model: 'a' }, baseReq);
    expect(out).toMatchObject({ attempts: 3, fallbackFrom: null, provider: 'anthropic' });

    const auth = new FakeProvider('anthropic', async () => {
      throw new AiProviderError('AUTH', 'bad key', 'anthropic', 401);
    });
    const r2 = new AiProviderRegistry(aiConfig({ providers: { anthropic: { apiKey: 'k', model: 'a' } }, maxRetries: 2, testProvider: false }), { anthropic: auth });
    await expect(r2.generate({ provider: 'anthropic', model: 'a' }, baseReq)).rejects.toMatchObject({ category: 'AUTH' });
    expect(auth.calls).toBe(1);

    // Even with a second provider configured and the legacy fallback setting present, a failure is reported, not rerouted.
    const down = new FakeProvider('anthropic', async () => {
      throw new AiProviderError('UNAVAILABLE', 'down', 'anthropic', 503, 1);
    });
    const backup = new FakeProvider('openai', async () => ok);
    const r3 = new AiProviderRegistry(aiConfig({ providers: { anthropic: { apiKey: 'k', model: 'a' }, openai: { apiKey: 'k', model: 'o' } }, maxRetries: 0, fallbackProviders: ['openai'], testProvider: false }), { anthropic: down, openai: backup });
    await expect(r3.generate({ provider: 'anthropic', model: 'a' }, baseReq)).rejects.toMatchObject({ category: 'UNAVAILABLE' });
    expect(backup.calls).toBe(0);
  });

  it('reports provider status without secrets', async () => {
    const r = new AiProviderRegistry(aiConfig({ providers: { anthropic: { apiKey: 'sk-ant-supersecret-value', model: 'claude-opus-5-5' } }, incomplete: { openai: 'OPENAI_MODEL is not set' }, defaultProvider: 'anthropic', testProvider: false }));
    const status = await r.status('o1');
    expect(JSON.stringify(status)).not.toContain('supersecret');
    expect(status.find((s) => s.provider === 'anthropic')).toMatchObject({ configured: true, isDefault: true });
    expect(status.find((s) => s.provider === 'openai')).toMatchObject({ configured: false, reason: 'Not the active provider' });
  });

  it('test provider answers schema-valid, labeled placeholders deterministically', async () => {
    const t = new TestAiProvider();
    const schema = toProviderJsonSchema(z.object({ summary: z.string(), items: z.array(z.object({ kind: z.enum(['A', 'B']), sourceIds: z.array(z.string()) })) }));
    const r = await t.generate({ ...baseReq, responseSchema: { name: 'x', schema } });
    expect(JSON.parse(r.text)).toEqual({ summary: expect.stringContaining('Test provider'), items: [{ kind: 'A', sourceIds: [] }] });
  });
});

describe('tools, research and strategy helpers', () => {
  it('refuses tools that are not allow-listed, not permitted or given invalid arguments', async () => {
    const tools = new AiToolRegistry(buildContext());
    const tenant = { organizationId: new Types.ObjectId(), organization: { timezone: 'UTC' }, permissions: ['ai:read'] } as unknown as AiActor['tenant'];
    const actor: AiActor = { tenant, viewer: { userId: 'x', oid: new Types.ObjectId(), all: false, canAssign: false }, userId: null };
    expect(await tools.run(actor, ['get_marketing_brain'], 'drop_database', {})).toMatchObject({ ok: false, error: 'NOT_ALLOWED' });
    expect(await tools.run(actor, ['get_campaign_performance'], 'get_campaign_performance', { from: '2026-01-01', to: '2026-01-31' })).toMatchObject({ ok: false, error: 'PERMISSION' });
    const full = { ...actor, tenant: { ...tenant, permissions: GRANTABLE_PERMISSIONS } } as AiActor;
    expect(await tools.run(full, ['get_campaign_performance'], 'get_campaign_performance', { from: '2020-01-01', to: '2026-01-31' })).toMatchObject({ ok: false, error: 'INVALID_ARGUMENTS' });
    expect(await tools.run(full, ['get_campaign_performance'], 'get_campaign_performance', { from: '2026-01-01', to: '2026-01-31', organizationId: String(new Types.ObjectId()) })).toMatchObject({ ok: false, error: 'INVALID_ARGUMENTS' });
    expect(tools.specs(actor, ['get_marketing_brain', 'get_campaign_performance']).map((s) => s.name)).toEqual(['get_marketing_brain']);
  });

  it('builds research queries from the request only', () => {
    expect(researchQueries({ type: 'COMPETITORS', topic: 'CRM for agencies', competitors: ['Acme CRM', 'Beta CRM'], region: 'UK' })).toEqual(['CRM for agencies competitors positioning pricing UK', 'Acme CRM CRM for agencies UK', 'Beta CRM CRM for agencies UK']);
  });

  it('keeps only real evidence citations and marks KPI targets as estimates', () => {
    const out = strategyOutputSchema.parse({
      executiveSummary: 'Grow qualified leads',
      businessObjective: 'o',
      currentSituation: 's',
      citedEvidenceIds: ['E1', 'E77'],
      targetAudience: 'a',
      positioning: 'p',
      channelStrategy: [{ channel: 'Search', role: 'r', rationale: 'x', evidenceIds: ['E2', 'E99'] }],
      campaignObjectives: [],
      campaignThemes: [],
      budgetAllocation: [],
      kpiTargets: [{ kpi: 'CPL', target: '-10%', basis: 'trend' }],
      timeline: [],
      risks: [],
      assumptions: [],
      measurementPlan: 'm',
      expectedOutcomes: [{ outcome: 'More leads', label: 'ESTIMATE' }],
    });
    const c = finalizeStrategy(out, [
      { id: 'E1', label: 'Spend', value: '10 USD', source: 'M3' },
      { id: 'E2', label: 'Leads', value: '5', source: 'M4' },
      { id: 'E3', label: 'Unused', value: '1', source: 'M5' },
    ]);
    expect(c.evidence.map((e) => e.id)).toEqual(['E1', 'E2']);
    expect(c.channelStrategy[0]!.evidenceIds).toEqual(['E2']);
    expect(c.kpiTargets[0]!.isEstimate).toBe(true);
  });

  it('search adapters keep only http(s) results and send the key as a header, not in the URL', async () => {
    expect(normalizeResults([{ url: 'javascript:alert(1)', title: 'x' }, { url: 'https://a.example/x', title: '<b>A</b>', content: 'text' }, { url: 'https://a.example/x' }])).toEqual([{ title: 'A', url: 'https://a.example/x', domain: 'a.example', content: 'text', publishedAt: null }]);
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [{ title: 'T', url: 'https://t.example', content: 'c', published_date: '2026-10-01' }] }), { status: 200 }));
    const results = await new TavilySearch('tvly-secret', fetchImpl as unknown as typeof fetch).search('q', { maxResults: 3, timeoutMs: 1000 });
    expect(results[0]).toMatchObject({ domain: 't.example', publishedAt: '2026-10-01' });
    expect(String(fetchImpl.mock.calls[0]![0])).not.toContain('tvly-secret');
    expect(fetchImpl.mock.calls[0]![1].headers.Authorization).toBe('Bearer tvly-secret');
  });
});

describe('Gemini grounded search', () => {
  it('turns grounding metadata into cited sources and records the real domain', async () => {
    const { GeminiGroundedSearch } = await import('../src/modules/ai/search/search');
    const response = {
      text: 'Summary text',
      candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc', title: 'example.com' } }, { web: { uri: 'https://other.org/page', title: 'Other' } }, {}], groundingSupports: [{ segment: { text: 'Fact one.' }, groundingChunkIndices: [0] }] } }],
    };
    const client = { models: { generateContent: async () => response } } as never;
    const fetchImpl = (async () => new Response(null, { status: 302, headers: { location: 'https://www.example.com/article' } })) as typeof fetch;
    const results = await new GeminiGroundedSearch('key', 'gemini-test', fetchImpl, client).search('coatings market', { maxResults: 5, timeoutMs: 5_000 });
    expect(results.map((r) => r.url)).toEqual(['https://www.example.com/article', 'https://other.org/page']);
    expect(results[0]).toMatchObject({ domain: 'example.com', content: 'Fact one.' });
    // A source without its own supported text falls back to the grounded answer.
    expect(results[1]!.content).toBe('Summary text');
  });

  it('keeps the title as domain when the redirect cannot be resolved', async () => {
    const { GeminiGroundedSearch } = await import('../src/modules/ai/search/search');
    const response = { text: '', candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/xyz', title: 'Example.com' } }] } }] };
    const client = { models: { generateContent: async () => response } } as never;
    const failing = (async () => { throw new Error('offline'); }) as typeof fetch;
    const [r] = await new GeminiGroundedSearch('key', 'gemini-test', failing, client).search('q', { maxResults: 3, timeoutMs: 5_000 });
    expect(r!.domain).toBe('example.com');
  });
});

describe('provider error messages', () => {
  it('explains a retired or unknown model (404) instead of blaming parameters', async () => {
    const { normalizeProviderError } = await import('../src/modules/ai/providers/types');
    const notFound = normalizeProviderError({ status: 404 }, 'gemini');
    expect(notFound.category).toBe('INVALID_REQUEST');
    expect(notFound.message).toMatch(/no longer offered/);
    expect(normalizeProviderError({ status: 400 }, 'gemini').message).toMatch(/parameters may be invalid/);
  });
});
