/**
 * AI configuration parsing (M6). Kept separate from the main env schema so the list formats
 * (agent models, pricing) are validated with precise messages.
 */

export const AI_PROVIDER_IDS = ['anthropic', 'openai', 'gemini'] as const;
export type AiProviderName = (typeof AI_PROVIDER_IDS)[number];
const AGENTS = ['research', 'strategy', 'analytics', 'brain', 'optimization', 'chat', 'content'] as const;

/** Default Claude model; OpenAI and Gemini models must be configured explicitly. */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';

export interface AiPrice {
  inputPerMTok: number;
  outputPerMTok: number;
  asOf: string;
}

export interface AiConfig {
  /** Providers with both an API key and a model. */
  providers: Partial<Record<AiProviderName, { apiKey: string; model: string }>>;
  /** Providers whose key is set but which lack a model (reported, not used). */
  incomplete: Partial<Record<AiProviderName, string>>;
  defaultProvider: AiProviderName | null;
  agentModels: Partial<Record<(typeof AGENTS)[number], { provider: AiProviderName; model: string }>>;
  fallbackProviders: AiProviderName[];
  timeoutMs: number;
  maxRetries: number;
  maxOutputTokens: number;
  temperature: number | null;
  /** Keyed by "provider:model". */
  pricing: Record<string, AiPrice>;
  defaults: { monthlyTokens: number | null; monthlyCostMicros: number | null; maxConcurrent: number; maxRunsPerHour: number };
  brainRefreshHours: number;
  /** Deterministic test provider (tests / isolated review only; never in production). */
  testProvider: boolean;
  /** Artificial latency of the test provider (review of progress states only). */
  testProviderDelayMs: number;
  search: { provider: 'tavily' | 'brave'; apiKey: string } | null;
}

export interface AiEnvInput {
  OPENAI_API_KEY?: string | undefined;
  ANTHROPIC_API_KEY?: string | undefined;
  GOOGLE_GEMINI_API_KEY?: string | undefined;
  ANTHROPIC_MODEL?: string | undefined;
  OPENAI_MODEL?: string | undefined;
  GEMINI_MODEL?: string | undefined;
  AI_DEFAULT_PROVIDER?: string | undefined;
  AI_AGENT_MODELS?: string | undefined;
  AI_FALLBACK_PROVIDERS?: string | undefined;
  AI_REQUEST_TIMEOUT_MS: number;
  AI_MAX_RETRIES: number;
  AI_MAX_OUTPUT_TOKENS: number;
  AI_TEMPERATURE?: number | undefined;
  AI_PRICING?: string | undefined;
  AI_DEFAULT_MONTHLY_TOKEN_BUDGET?: number | undefined;
  AI_DEFAULT_MONTHLY_COST_BUDGET_USD?: number | undefined;
  AI_MAX_CONCURRENT_RUNS_PER_ORG: number;
  AI_MAX_RUNS_PER_HOUR_PER_ORG: number;
  AI_BRAIN_REFRESH_HOURS: number;
  AI_TEST_PROVIDER_ENABLED: 'true' | 'false';
  AI_TEST_PROVIDER_DELAY_MS?: number | undefined;
  RESEARCH_SEARCH_PROVIDER: 'none' | 'tavily' | 'brave';
  TAVILY_API_KEY?: string | undefined;
  BRAVE_SEARCH_API_KEY?: string | undefined;
  NODE_ENV: string;
}

const isProvider = (v: string): v is AiProviderName => (AI_PROVIDER_IDS as readonly string[]).includes(v);

/** Validation problems for the AI variables (empty when valid). */
export function aiEnvIssues(env: AiEnvInput): Array<{ path: string; message: string }> {
  const issues: Array<{ path: string; message: string }> = [];
  if (env.AI_DEFAULT_PROVIDER && !isProvider(env.AI_DEFAULT_PROVIDER)) issues.push({ path: 'AI_DEFAULT_PROVIDER', message: `Must be one of ${AI_PROVIDER_IDS.join(', ')}` });
  for (const p of (env.AI_FALLBACK_PROVIDERS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!isProvider(p)) issues.push({ path: 'AI_FALLBACK_PROVIDERS', message: `Unknown provider "${p}"` });
  }
  for (const entry of (env.AI_AGENT_MODELS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^([a-z]+)=([a-z]+):([\w.:/-]+)$/.exec(entry);
    if (!m || !(AGENTS as readonly string[]).includes(m[1]!) || !isProvider(m[2]!)) issues.push({ path: 'AI_AGENT_MODELS', message: `Expected agent=provider:model with agent in ${AGENTS.join(', ')} (got "${entry}")` });
  }
  for (const entry of (env.AI_PRICING ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!/^[a-z]+:[\w.:/-]+=\d+(\.\d+)?\/\d+(\.\d+)?@\d{4}-\d{2}-\d{2}$/.test(entry)) issues.push({ path: 'AI_PRICING', message: `Expected provider:model=inputUSDperMTok/outputUSDperMTok@YYYY-MM-DD (got "${entry}")` });
  }
  if (env.AI_TEST_PROVIDER_ENABLED === 'true' && env.NODE_ENV === 'production') issues.push({ path: 'AI_TEST_PROVIDER_ENABLED', message: 'The test provider cannot be enabled in production' });
  if (env.RESEARCH_SEARCH_PROVIDER === 'tavily' && !env.TAVILY_API_KEY) issues.push({ path: 'TAVILY_API_KEY', message: 'Required when RESEARCH_SEARCH_PROVIDER=tavily' });
  if (env.RESEARCH_SEARCH_PROVIDER === 'brave' && !env.BRAVE_SEARCH_API_KEY) issues.push({ path: 'BRAVE_SEARCH_API_KEY', message: 'Required when RESEARCH_SEARCH_PROVIDER=brave' });
  return issues;
}

export function toAiConfig(env: AiEnvInput): AiConfig {
  const keys: Record<AiProviderName, string | undefined> = { anthropic: env.ANTHROPIC_API_KEY, openai: env.OPENAI_API_KEY, gemini: env.GOOGLE_GEMINI_API_KEY };
  const models: Record<AiProviderName, string | undefined> = { anthropic: env.ANTHROPIC_MODEL ?? DEFAULT_ANTHROPIC_MODEL, openai: env.OPENAI_MODEL, gemini: env.GEMINI_MODEL };
  const providers: AiConfig['providers'] = {};
  const incomplete: AiConfig['incomplete'] = {};
  for (const p of AI_PROVIDER_IDS) {
    if (keys[p] && models[p]) providers[p] = { apiKey: keys[p]!, model: models[p]! };
    else if (keys[p]) incomplete[p] = `${p.toUpperCase()}_MODEL is not set`;
  }
  const requested = env.AI_DEFAULT_PROVIDER && isProvider(env.AI_DEFAULT_PROVIDER) ? env.AI_DEFAULT_PROVIDER : null;
  const defaultProvider = requested ?? AI_PROVIDER_IDS.find((p) => providers[p]) ?? null;
  const agentModels: AiConfig['agentModels'] = {};
  for (const entry of (env.AI_AGENT_MODELS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^([a-z]+)=([a-z]+):([\w.:/-]+)$/.exec(entry);
    if (m && (AGENTS as readonly string[]).includes(m[1]!) && isProvider(m[2]!)) agentModels[m[1] as (typeof AGENTS)[number]] = { provider: m[2], model: m[3]! };
  }
  const pricing: Record<string, AiPrice> = {};
  for (const entry of (env.AI_PRICING ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^([a-z]+:[\w.:/-]+)=(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)@(\d{4}-\d{2}-\d{2})$/.exec(entry);
    if (m) pricing[m[1]!] = { inputPerMTok: Number(m[2]), outputPerMTok: Number(m[3]), asOf: m[4]! };
  }
  return {
    providers,
    incomplete,
    defaultProvider,
    agentModels,
    fallbackProviders: (env.AI_FALLBACK_PROVIDERS ?? '').split(',').map((s) => s.trim()).filter(isProvider),
    timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
    maxRetries: env.AI_MAX_RETRIES,
    maxOutputTokens: env.AI_MAX_OUTPUT_TOKENS,
    temperature: env.AI_TEMPERATURE ?? null,
    pricing,
    defaults: {
      monthlyTokens: env.AI_DEFAULT_MONTHLY_TOKEN_BUDGET ?? null,
      monthlyCostMicros: env.AI_DEFAULT_MONTHLY_COST_BUDGET_USD === undefined ? null : Math.round(env.AI_DEFAULT_MONTHLY_COST_BUDGET_USD * 1_000_000),
      maxConcurrent: env.AI_MAX_CONCURRENT_RUNS_PER_ORG,
      maxRunsPerHour: env.AI_MAX_RUNS_PER_HOUR_PER_ORG,
    },
    brainRefreshHours: env.AI_BRAIN_REFRESH_HOURS,
    testProvider: env.AI_TEST_PROVIDER_ENABLED === 'true' && env.NODE_ENV !== 'production',
    testProviderDelayMs: env.AI_TEST_PROVIDER_DELAY_MS ?? 0,
    search:
      env.RESEARCH_SEARCH_PROVIDER === 'tavily' && env.TAVILY_API_KEY
        ? { provider: 'tavily', apiKey: env.TAVILY_API_KEY }
        : env.RESEARCH_SEARCH_PROVIDER === 'brave' && env.BRAVE_SEARCH_API_KEY
          ? { provider: 'brave', apiKey: env.BRAVE_SEARCH_API_KEY }
          : null,
  };
}
