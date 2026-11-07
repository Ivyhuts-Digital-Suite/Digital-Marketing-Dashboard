# AI orchestrator, agents and tools

## Request lifecycle

1. `POST /api/v1/ai/...` — authentication, organization resolution and route permission.
2. `AiOrchestrator.submit` — agent operation lookup, operation permissions, Zod input
   validation, agent enabled + provider available (deterministic operations need no
   provider), budget pre-check, **idempotent task** (same member + operation + input within a
   minute returns the existing task), audit `ai.task_create`, dispatch.
3. Dispatch — BullMQ job `run-task` on queue `ai-tasks` (worker), or in-process timer when
   Redis is not configured (local development / tests). Never inside the HTTP request.
4. `process` — atomic claim with a 10-minute lease (renewed every minute); a task already
   claimed or finished is skipped, so duplicate jobs cannot run it twice.
5. The requester's **current** membership is re-loaded; permissions are re-checked.
6. Budget reservation (see [AI_COST_CONTROLS.md](AI_COST_CONTROLS.md)); execution record.
7. Agent run via `AgentRun` (provider calls, tools, structured output, progress, cancellation).
8. Result stored; execution settled (tokens, cost, tool calls, attempts, fallback); task
   `SUCCEEDED`; audit `ai.task_complete`. On error: execution `FAILED` / `BLOCKED` /
   `CANCELLED` with a normalized category and safe message; budget settled with the usage
   actually consumed.

Recovery (`ai-maintenance`, every 5 minutes, and at worker start): expired leases are
re-queued (max 3 attempts) or failed; executions left running by a crashed worker are settled;
queued tasks without a job are re-dispatched. Usage ledgers are reconciled from executions.

## Agent registry

| Agent | Operations | Permissions | Model | Tools | Limits |
|---|---|---|---|---|---|
| `research` v1.0.0 | `RESEARCH` | `ai:use` + `ai:research_manage` | yes | none (search is deterministic) | 6k output, ~2 calls |
| `strategy` v1.0.0 | `STRATEGY`, `STRATEGY_REVISION` | `ai:use` + `ai:strategy_manage` | yes | brain, performance, campaigns, CRM, pipeline, revenue attribution, research search, approved strategies | 8k output, 2 tool rounds |
| `analytics` v1.0.0 | `ANALYSIS` | `ai:use` | yes (skipped when nothing is found) | none (facts computed in code) | 6k output |
| `optimization` v1.0.0 | `OPTIMIZATION`, `OPTIMIZATION_EXPLAIN` | `optimization:propose` + `campaigns:read` / + `ai:use` | analysis: no · explain: yes | none | 6k output (see [OPTIMIZATION_AND_EXECUTION.md](OPTIMIZATION_AND_EXECUTION.md)) |
| `brain` v1.0.0 | `BRAIN_REFRESH`, `BRAIN_SUGGEST` | `ai:use` (+ `ai:manage` for suggest) | refresh: no · suggest: yes | none | 3k output |

Each definition declares id, name, description, purpose, version, operations with input
schemas, allowed tools, output schema names and limits. Agents can be disabled per
organization in AI settings; their provider/model can be overridden there.

## `AgentRun`

- Builds every system prompt from a fixed preamble: advisory only, no invented data or
  citations, no cross-currency sums, platform conversions ≠ CRM leads, estimates labeled,
  and the untrusted-data rule.
- `gather()` — optional bounded tool loop (allow-listed, permission-filtered tools; at most 5
  calls per round). Tool results are passed to the final call as fenced untrusted data.
- `structured()` — structured output against a Zod schema (converted to a provider-neutral
  JSON schema), validated after parsing; one repair round, then `OUTPUT_INVALID`.
- Enforces the maximum context size, output token cap, timeouts and cancellation; records
  usage after every call (including failed attempts) and stores a redacted trace.

## Tool registry

`get_marketing_brain`, `get_performance_summary`, `get_campaign_performance`,
`get_crm_summary`, `get_pipeline_summary`, `get_revenue_attribution`, `search_research`,
`get_approved_strategies`.

All tools are **read-only**, run with the actor's tenant and record access (never with ids
from model arguments), validate arguments strictly (unknown keys such as `organizationId`
are rejected), limit date ranges to 400 days and results to 12,000 characters, and return
errors to the model instead of throwing. There is no write tool, free-form query tool, HTTP
tool, code execution or file access. Unknown / non-allow-listed / unpermitted tool requests
are refused and recorded on the execution.
