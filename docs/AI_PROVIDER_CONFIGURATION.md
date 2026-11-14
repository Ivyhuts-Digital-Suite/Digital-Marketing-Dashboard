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

## One active provider per organization (M14)

Since M14 each organization uses **exactly one** AI provider at a time, chosen centrally in
**Workspace → Integration & AI settings** (administrators). Every agent, background worker, research
analysis, strategy, content workflow and Marketing Chat resolves that provider at execution time.

- There is **no automatic fallback**: if the active provider fails, the task fails with the provider's
  normalized error. `AI_FALLBACK_PROVIDERS` is ignored; `fallbackFrom` is always empty (kept so older
  execution records stay readable).
- Agents never choose a provider. An agent may select a different **model of the active provider**
  (AI settings, or `AI_AGENT_MODELS` entries for the same provider); entries for other providers are ignored.
- Switching providers keeps conversations, strategies, research, content and history. Provider-specific
  content (for example Claude thinking blocks) is replayed only to the provider that produced it.
- A task that is running when the provider changes is not rerouted: it fails with "the active provider is
  no longer …" and can be run again.
- Provider status is honest: **Not configured / Saved, not verified / Verified / Error**. A key being
  present never counts as working; "Verified" means a real request succeeded with the saved key and model
  (Test connection sends one small request).

Credentials and models are stored per organization, encrypted (see [SERVICE_SETTINGS.md](SERVICE_SETTINGS.md)).
The server environment below acts only as a **deployment default** for organizations that have saved no AI
configuration of their own (an organization with a saved configuration never uses the environment's).

## Server-default variables

| Variable | Default | Meaning |
|---|---|---|
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GEMINI_API_KEY` | — | Default provider keys |
| `ANTHROPIC_MODEL`, `OPENAI_MODEL`, `GEMINI_MODEL` | `claude-opus-5-5` / — / — | Default model per provider |
| `AI_DEFAULT_PROVIDER` | first configured (anthropic, openai, gemini) | Default active provider for organizations without one |
| `AI_AGENT_MODELS` | — | Per-agent **model** overrides; only entries for the active provider apply |
| `AI_FALLBACK_PROVIDERS` | — | **Ignored** (no cross-provider fallback exists) |
| `AI_REQUEST_TIMEOUT_MS` | 120000 | Per provider request |
| `AI_MAX_RETRIES` | 2 | Retries for transient errors (exponential backoff, honours `retry-after`) |
| `AI_MAX_OUTPUT_TOKENS` | 8000 | Cap per response (agents may use less) |
| `AI_TEMPERATURE` | — | Sent only to models that accept it (never to current Claude models) |
| `AI_PRICING` | — | `provider:model=in/out@YYYY-MM-DD` (USD per million tokens). Without it, cost is shown as unknown. |
| `AI_DEFAULT_MONTHLY_TOKEN_BUDGET`, `AI_DEFAULT_MONTHLY_COST_BUDGET_USD` | unlimited | Defaults until an administrator saves AI settings |
| `AI_MAX_CONCURRENT_RUNS_PER_ORG` | 2 | Concurrent model runs per organization |
| `AI_MAX_RUNS_PER_HOUR_PER_ORG` | 30 | Model runs per organization per hour |
| `AI_BRAIN_REFRESH_HOURS` | 24 | Scheduled Marketing Brain refresh interval |
| `AI_TEST_PROVIDER_ENABLED`, `AI_TEST_PROVIDER_DELAY_MS` | false / 0 | Deterministic test provider (tests and isolated review only; refused in production). Every agent uses it while enabled. Its output is labeled “not real AI” everywhere. |
| `RESEARCH_SEARCH_PROVIDER`, `TAVILY_API_KEY`, `BRAVE_SEARCH_API_KEY` | none | Default web search (organizations can save their own) |

Malformed values (unknown provider, bad pricing or agent-model syntax, search provider
without key, test provider in production) stop startup with a value-free message.

## Resolution at execution time

1. `ServiceConfigService.aiFor(organization)` — the organization's saved active provider, its model and
   decrypted key; otherwise the server default (`AI_DEFAULT_PROVIDER`).
2. `AiProviderRegistry.target(organization, agent)` — that provider plus the model (agent override of the
   same provider, else the provider's model).
3. A saved but incomplete configuration is **unavailable** with a reason; it never falls back to another
   provider or to the environment.
4. Budgets, concurrency, retries, timeouts, structured outputs and tool calling are unchanged (M6).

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
