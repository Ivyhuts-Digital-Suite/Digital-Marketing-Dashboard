# AI API

Under `/api/v1/ai`, session cookie + `X-Organization-Id`, standard envelope, Zod validation
(unknown keys rejected). Long operations return **202** `{task}`; poll `GET /ai/tasks/:id`.
Versioned resources take `version` (409 on conflict). Hidden or foreign records answer 404.

## Status, tasks, administration

| Method & path | Permission | Notes |
|---|---|---|
| `GET /ai/status` | `ai:read` | Providers (configured, model, reason — never keys), test mode, search provider, fallback, agents (enabled, available, reason) |
| `GET /ai/tasks` | `ai:read` | `kind, status, limit`; own tasks unless `ai:usage_read` |
| `GET /ai/tasks/:id` | `ai:read` | Status, progress `{stage, percent, message}`, result ref, error |
| `POST /ai/tasks/:id/cancel` | `ai:use` | Requester (or `ai:settings_manage`); queued → cancelled, running → stops at next step |
| `GET /ai/executions` | `ai:usage_read` | `agentId, status, page, limit` |
| `GET /ai/executions/:id/trace` | `ai:settings_manage` | Redacted prompt/response excerpts (audited) |
| `GET /ai/usage` | `ai:usage_read` | Month, limits, used/reserved, by provider:model and agent, pricing |
| `GET /ai/settings`, `PUT /ai/settings` | `ai:settings_manage` | `{budgets{monthlyTokens, monthlyCostUsd, warnAtPercent}, agents{research,strategy,analytics,brain:{enabled, provider, model, monthlyTokens}}, brainAutoRefresh, version}` |
| `POST /ai/providers/:provider/check` | `ai:settings_manage` | One minimal live request (audited) |

## Marketing Brain

| Method & path | Permission | Notes |
|---|---|---|
| `GET /ai/brain` | `ai:read` | Profile with provenance, items, context summary (scoped), refresh status, completeness |
| `PATCH /ai/brain/profile` | `ai:manage` | `{fields:{…}, version}` (null clears a field) |
| `POST /ai/brain/profile/verify` | `ai:manage` | `{field, state, version}` |
| `POST /ai/brain/items` | `ai:manage` | `{kind, title, description?, attributes?}` |
| `PATCH /ai/brain/items/:id` | `ai:manage` | `{title?, description?, attributes?, version}` |
| `POST /ai/brain/items/:id/verify` | `ai:manage` | `{state: VERIFIED|UNVERIFIED|REJECTED, version}` |
| `DELETE /ai/brain/items/:id` | `ai:manage` | Archives |
| `POST /ai/brain/refresh` | `ai:use` | 202; `{force?}` |
| `POST /ai/brain/suggest` | `ai:use` + `ai:manage` | 202; `{focus?}` |

## Research, strategies, analyses

| Method & path | Permission | Notes |
|---|---|---|
| `GET /ai/research`, `GET /ai/research/:id` | `ai:read` | `status, page, limit`; report with findings and sources |
| `POST /ai/research` | `ai:use` + `ai:research_manage` | 202; `{type, topic, objective?, competitors?, region?}` |
| `POST /ai/research/:id/decision` | `ai:research_manage` | `{action: archive, version}` |
| `POST /ai/research/:id/brain-items` | `ai:manage` | `{findingIndex, kind}` → unverified research fact |
| `GET /ai/strategies`, `GET /ai/strategies/:id` | `ai:read` | Detail includes revisions |
| `POST /ai/strategies` | `ai:use` + `ai:strategy_manage` | 202; `{title, objective, audience?, channels?, horizonMonths, budgetNote?, researchIds?}` |
| `POST /ai/strategies/:id/revise` | `ai:use` + `ai:strategy_manage` | 202; `{instructions, version}` |
| `POST /ai/strategies/:id/decision` | `ai:read` (+ manage / review per action) | `{action: submit|accept|reject|reopen|archive, note?, version}` |
| `GET /ai/strategies/:id/export` | `ai:read` | Markdown (audited) |
| `GET /ai/analyses`, `GET /ai/analyses/:id` | `ai:read` | Detail includes recommendation ids |
| `POST /ai/analyses` | `ai:use` | 202; `{from, to, compare: previous_period|none, providers?}` |
| `POST /ai/analyses/:id/decision` | `ai:use` | Archive |

## Recommendations

| Method & path | Permission | Notes |
|---|---|---|
| `GET /ai/recommendations` | `ai:read` | `status, category, sourceId, page, limit` |
| `POST /ai/recommendations/:id/decision` | `ai:read` + `ai:use` (submit/archive/reopen) or `ai:recommendations_review` (accept/reject) | `{action, note?, version}`; returns the recommendation with history. Approval only — no changes are executed. |

Error categories on tasks/executions: `AUTH, RATE_LIMIT, TIMEOUT, INVALID_REQUEST, REFUSAL,
UNAVAILABLE, OUTPUT_INVALID, BUDGET_EXCEEDED, LIMIT_EXCEEDED, NOT_CONFIGURED, PERMISSION,
CANCELLED, UNKNOWN` (messages are fixed safe text).
