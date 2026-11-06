# AI provider configuration

Keys live only in your local `.env` (git-ignored). They are never sent to the browser,
returned by the API, logged, stored in the database or written to traces. Provider error
messages are replaced with fixed safe text because they can echo request content.

## Providers

| Provider | SDK (pinned) | Configured when | Structured output | Tools |
|---|---|---|---|---|
| Anthropic Claude | `@anthropic-ai/sdk@1.1.0` (Messages API) | `ANTHROPIC_API_KEY` set (model defaults to `claude-opus-5-5`, override with `ANTHROPIC_MODEL`) | `output_config.format` json_schema | `tool_use` blocks |
| OpenAI | `openai@7.43.0` (Responses API, `store: false`) | `OPENAI_API_KEY` **and** `OPENAI_MODEL` | `text.format` json_schema | `function_call` items |
| Google Gemini | `@google/genai@2.30.0` | `GOOGLE_GEMINI_API_KEY` **and** `GEMINI_MODEL` | `responseMimeType` + `responseJsonSchema` | function declarations |

OpenAI and Gemini model ids are deliberately not defaulted — set the model your account
should use. A key without a model is reported as "model not set", not used.

One configured provider is enough. Unconfigured providers are reported on **AI activity →
Providers & settings** with the reason.

## Variables

| Variable | Default | Meaning |
|---|---|---|
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GEMINI_API_KEY` | — | Provider keys |
| `ANTHROPIC_MODEL`, `OPENAI_MODEL`, `GEMINI_MODEL` | `claude-opus-5-5` / — / — | Default model per provider |
| `AI_DEFAULT_PROVIDER` | first configured (anthropic, openai, gemini) | Provider for agents without an override |
| `AI_AGENT_MODELS` | — | `research=anthropic:claude-opus-5-5,analytics=openai:<model>` |
| `AI_FALLBACK_PROVIDERS` | empty (off) | Providers tried after retries fail with rate limit / timeout / outage. Never used for auth, invalid-request, refusal or invalid-output errors. The provider that produced a result is recorded (`fallbackFrom`). |
| `AI_REQUEST_TIMEOUT_MS` | 120000 | Per provider request |
| `AI_MAX_RETRIES` | 2 | Retries for transient errors (exponential backoff, honours `retry-after`) |
| `AI_MAX_OUTPUT_TOKENS` | 8000 | Cap per response (agents may use less) |
| `AI_TEMPERATURE` | — | Sent only to models that accept it (never to current Claude models) |
| `AI_PRICING` | — | `provider:model=in/out@YYYY-MM-DD` (USD per million tokens). Without it, cost is shown as unknown. |
| `AI_DEFAULT_MONTHLY_TOKEN_BUDGET`, `AI_DEFAULT_MONTHLY_COST_BUDGET_USD` | unlimited | Defaults until an administrator saves AI settings |
| `AI_MAX_CONCURRENT_RUNS_PER_ORG` | 2 | Concurrent model runs per organization |
| `AI_MAX_RUNS_PER_HOUR_PER_ORG` | 30 | Model runs per organization per hour |
| `AI_BRAIN_REFRESH_HOURS` | 24 | Scheduled Marketing Brain refresh interval |
| `AI_TEST_PROVIDER_ENABLED`, `AI_TEST_PROVIDER_DELAY_MS` | false / 0 | Deterministic test provider (tests and isolated review only; refused in production). Its output is labeled “not real AI” everywhere. |
| `RESEARCH_SEARCH_PROVIDER` | none | `tavily` or `brave` for live research |
| `TAVILY_API_KEY`, `BRAVE_SEARCH_API_KEY` | — | Required for the chosen search provider |

Malformed values (unknown provider, bad pricing or agent-model syntax, search provider
without key, test provider in production) stop startup with a value-free message.

## Selection order

Per agent: organization override (AI settings, only configured providers) → `AI_AGENT_MODELS`
→ `AI_DEFAULT_PROVIDER`. A failed request is never silently retried on another provider
unless `AI_FALLBACK_PROVIDERS` is set.

## Capability metadata

`providers/catalog.ts` lists known models (context window, max output, structured output,
tools, temperature). Unknown model names are allowed with conservative defaults (no
temperature sent).

## Live verification

```
npm run ai:live-check -w @mp/api
```

Sends one tiny request per configured provider and prints only pass/fail, latency, the error
category and tokens. Each passing check costs a few tokens. Administrators can also run a
check per provider from **AI activity** (audited). Automated tests never call paid APIs.

Research search providers were implemented against their documented REST APIs (Tavily
`POST /search`, Brave `GET /res/v1/web/search`) and are covered by mocked tests; they are not
live-verified until keys are configured.
