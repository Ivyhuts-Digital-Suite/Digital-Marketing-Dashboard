import { randomBytes } from 'node:crypto';
import type { Types } from 'mongoose';
import type { z } from 'zod';
import { AI_LIMITS, addUsage, redactSensitive, untrustedDataRule, type TokenUsage } from '@mp/shared';
import type { AiConfig } from '@mp/config/server-env';
import type { Logger } from '../../../lib/logger';
import { AiExecutionModel, AiExecutionTraceModel, AiTaskModel } from '../models/runtime.models';
import { extractJson, toProviderJsonSchema } from '../providers/json-schema';
import type { AiProviderRegistry, ProviderTarget } from '../providers/registry';
import { AiProviderError, type AiGenerateRequest, type AiMessage } from '../providers/types';
import type { AiToolRegistry, ToolName } from '../tools/registry';
import type { AiActor } from './tenant';

export interface RunLimits {
  maxOutputTokens: number;
  maxToolRounds: number;
}

/**
 * One agent execution. Agents talk to models only through this object, which enforces the
 * provider/model chosen by the orchestrator, timeouts, cancellation, context-size limits, the
 * tool allow-list and output validation, and accounts for every token (including failed
 * attempts) on the execution record.
 */
export class AgentRun {
  readonly boundary = randomBytes(6).toString('hex');
  usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  attempts = 0;
  provider: string;
  model: string;
  fallbackFrom: string | null = null;
  readonly toolCalls: Array<{ name: string; ok: boolean; durationMs: number; resultChars: number; error: string | null }> = [];
  /** Successful tool results of gather(), in order (citable sources for answers). */
  readonly sources: Array<{ tool: string; args: Record<string, unknown>; content: string }> = [];
  private trace: { prompt: string[]; response: string[] } = { prompt: [], response: [] };

  constructor(
    readonly actor: AiActor,
    readonly organizationId: Types.ObjectId,
    readonly taskId: Types.ObjectId,
    readonly executionId: Types.ObjectId,
    readonly target: ProviderTarget | null,
    readonly limits: RunLimits,
    private readonly deps: { registry: AiProviderRegistry; tools: AiToolRegistry; config: AiConfig; logger: Logger },
    readonly signal: AbortSignal,
  ) {
    this.provider = target?.provider ?? 'none';
    this.model = target?.model ?? 'none';
  }

  /** Standing rules every agent prompt begins with. */
  systemPreamble(role: string) {
    return [
      role,
      untrustedDataRule(this.boundary),
      'You only advise. You cannot create, change, pause or delete campaigns, budgets, ads, leads, contacts, deals or pipelines, and must not claim that anything was changed.',
      'Use only the data you are given or that the tools return. Do not invent statistics, benchmarks, competitors, sources, URLs or business facts. If data is missing, say it is unavailable.',
      'Never add amounts in different currencies together. Keep platform-reported conversions separate from CRM leads.',
      'Label predictions as estimates or hypotheses, never as guaranteed results. Separate facts from possible causes.',
    ].join('\n');
  }

  async progress(stage: string, percent: number, message: string | null = null) {
    this.throwIfCancelled();
    const task = await AiTaskModel.findOneAndUpdate({ _id: this.taskId, organizationId: this.organizationId }, { $set: { progress: { stage, percent, message } } }, { returnDocument: 'after', projection: { cancelRequested: 1 } }).lean();
    if (task?.cancelRequested) throw new AiProviderError('CANCELLED', 'The AI task was cancelled.');
  }

  throwIfCancelled() {
    if (this.signal.aborted) throw new AiProviderError('CANCELLED', 'The AI task was cancelled.');
  }

  private async record() {
    await AiExecutionModel.updateOne({ _id: this.executionId, organizationId: this.organizationId }, { $set: { usage: this.usage, attempts: this.attempts, toolCalls: this.toolCalls, provider: this.provider, model: this.model, fallbackFrom: this.fallbackFrom } });
  }

  /** The uploaded SOP of the objective this task works for. Every model call of the task carries it. */
  procedure: string | null = null;

  private async call(request: Omit<AiGenerateRequest, 'model' | 'timeoutMs' | 'maxOutputTokens' | 'signal' | 'temperature'>) {
    this.throwIfCancelled();
    const req = this.procedure ? { ...request, system: `${request.system}\n\n${this.procedure}` } : request;
    if (!this.target) throw new AiProviderError('NOT_CONFIGURED', 'No AI provider is configured for this agent.');
    const chars = req.system.length + JSON.stringify(req.messages).length + JSON.stringify(req.tools ?? []).length;
    if (chars > AI_LIMITS.maxContextChars * 1.5) throw new AiProviderError('LIMIT_EXCEEDED', 'The request context is larger than the configured maximum.');
    this.trace.prompt.push(`--- system ---\n${req.system}\n--- messages ---\n${req.messages.map((m) => (m.role === 'tool' ? `[tool results] ${m.results.map((r) => r.name).join(', ')}` : `[${m.role}] ${m.content}`)).join('\n')}`);
    try {
      const outcome = await this.deps.registry.generate(this.target, {
        ...req,
        maxOutputTokens: Math.min(this.limits.maxOutputTokens, this.deps.config.maxOutputTokens),
        timeoutMs: this.deps.config.timeoutMs,
        temperature: this.deps.config.temperature,
        signal: this.signal,
      });
      this.usage = addUsage(addUsage(this.usage, outcome.result.usage), outcome.failedUsage);
      this.attempts += outcome.attempts;
      this.provider = outcome.provider;
      this.model = outcome.model;
      this.fallbackFrom = outcome.fallbackFrom;
      this.trace.response.push(outcome.result.text || `[tool calls] ${outcome.result.toolCalls.map((c) => c.name).join(', ')}`);
      await this.record();
      if (outcome.result.stopReason === 'max_tokens') throw new AiProviderError('OUTPUT_INVALID', 'The AI response was cut off at the output token limit.', null, null, null, null);
      return outcome.result;
    } catch (error) {
      const e = error as AiProviderError & { attempts?: number };
      this.attempts += e.attempts ?? 1;
      if (e.usage) this.usage = addUsage(this.usage, e.usage);
      await this.record();
      throw error;
    }
  }

  /**
   * Optional data gathering: the model may call allow-listed read-only tools for up to
   * `maxToolRounds` rounds. Returns the tool results gathered (as untrusted data for the
   * final call); the model never sees tools it is not allowed or permitted to use.
   */
  async gather(system: string, prompt: string, allowed: readonly ToolName[]): Promise<string[]> {
    const specs = this.deps.tools.specs(this.actor, allowed);
    if (!specs.length || this.limits.maxToolRounds === 0) return [];
    const messages: AiMessage[] = [{ role: 'user', content: `${prompt}\n\nIf more data would help, call the available tools (at most ${this.limits.maxToolRounds} rounds). When you have enough, reply with the single word DONE.` }];
    const gathered: string[] = [];
    for (let round = 0; round < this.limits.maxToolRounds; round += 1) {
      const result = await this.call({ system, messages, tools: specs });
      if (!result.toolCalls.length) break;
      messages.push({ role: 'assistant', content: result.text, toolCalls: result.toolCalls, raw: result.raw, rawProvider: this.provider as never });
      const results = [];
      for (const call of result.toolCalls.slice(0, 5)) {
        const started = Date.now();
        const out = await this.deps.tools.run(this.actor, allowed, call.name, call.arguments);
        this.toolCalls.push({ name: call.name.slice(0, 60), ok: out.ok, durationMs: Date.now() - started, resultChars: out.content.length, error: out.error });
        results.push({ callId: call.id, name: call.name, content: out.content, isError: !out.ok });
        if (out.ok) {
          gathered.push(`Tool ${call.name} returned: ${out.content}`);
          this.sources.push({ tool: call.name, args: (call.arguments && typeof call.arguments === 'object' ? call.arguments : {}) as Record<string, unknown>, content: out.content });
        }
      }
      messages.push({ role: 'tool', results });
      await this.record();
    }
    return gathered;
  }

  /** Structured output validated against `schema`; one repair attempt, then OUTPUT_INVALID. */
  async structured<T>(system: string, prompt: string, schema: z.ZodType<T>, name: string): Promise<T> {
    const jsonSchema = toProviderJsonSchema(schema);
    const messages: AiMessage[] = [{ role: 'user', content: prompt }];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await this.call({ system, messages, responseSchema: { name, schema: jsonSchema } });
      let parsed: unknown;
      let issues: string;
      try {
        parsed = extractJson(result.text);
        const check = schema.safeParse(parsed);
        if (check.success) return check.data;
        issues = check.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      } catch {
        issues = 'The reply was not valid JSON.';
      }
      messages.push({ role: 'assistant', content: result.text.slice(0, 4000) }, { role: 'user', content: `Your reply did not match the required JSON schema (${issues}). Reply again with only the corrected JSON object.` });
    }
    throw new AiProviderError('OUTPUT_INVALID', 'The AI response did not match the expected structure.');
  }

  /** Stores redacted prompt/response excerpts for administrator inspection (30 days). */
  async saveTrace() {
    const clip = (parts: string[]) => redactSensitive(parts.join('\n\n')).slice(0, AI_LIMITS.maxTraceChars);
    if (!this.trace.prompt.length) return;
    await AiExecutionTraceModel.updateOne(
      { organizationId: this.organizationId, executionId: this.executionId },
      { $set: { prompt: clip(this.trace.prompt), response: clip(this.trace.response) } },
      { upsert: true },
    );
  }
}
