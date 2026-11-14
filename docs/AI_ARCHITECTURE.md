# AI architecture (M6)

The AI Marketing Intelligence layer lives inside the existing modular monolith
(`apps/api/src/modules/ai`). It advises; it never changes campaigns, budgets, ads, leads,
contacts, deals or pipelines.

```
 Dashboard ──/api/v1/ai──► Orchestrator ──► Agent (research | strategy | analytics | brain)
                              │  authorize (permissions + record access, server-side)
                              │  idempotent task ──► BullMQ `ai-tasks` (or in-process without Redis)
                              ▼
                         AgentRun ── provider registry ──► Anthropic / OpenAI / Gemini (official SDKs)
                              │      (timeouts, retries, one active provider per organization — no fallback — token usage)
                              ├── tool registry (read-only, tenant-bound, allow-listed)
                              ├── context service (Marketing Brain + aggregates from M3/M4/M5)
                              ├── budget service (atomic reservation → settlement)
                              └── execution record + redacted trace + audit
```

## Modules

| Path | Responsibility |
|---|---|
| `packages/shared/src/ai/` | Vocabulary, prompt-injection defenses (`fenceUntrusted`, `detectInjection`), secret/PII redaction, token/cost/budget math |
| `packages/validators/src/ai.ts`, `packages/types/src/ai.ts` | Request schemas and DTOs |
| `packages/config/src/ai-env.ts` | AI environment parsing (`AiConfig`) |
| `modules/ai/providers/` | Provider interface, Anthropic / OpenAI / Gemini adapters, deterministic test provider, registry, capability catalog, JSON-schema conversion |
| `modules/ai/search/` | Research search interface (Tavily, Brave) |
| `modules/ai/context/` | Context builder, versioned snapshots, citable evidence |
| `modules/ai/tools/` | Tool registry (see [AI_ORCHESTRATOR.md](AI_ORCHESTRATOR.md)) |
| `modules/ai/agents/` | Agent definitions |
| `modules/ai/runtime/` | Orchestrator, `AgentRun`, budget service, tenant/actor helpers |
| `modules/ai/services/` | Marketing Brain, documents/review, admin (status, executions, usage, settings) |
| `modules/ai/models/` | Collections (see below) |
| `apps/web/src/features/ai/` | Marketing Brain, Research, Strategy, Analytics Intelligence, Recommendations, AI activity |

## Collections

| Collection | Purpose | Key indexes |
|---|---|---|
| `brainprofiles` | One per org: profile fields with provenance, refresh state, version | `organizationId` unique |
| `brainitems` | List facts (products, personas, competitors, …) with provenance | `organizationId, kind, archivedAt, createdAt` |
| `contextsnapshots` | Append-only, versioned org-wide aggregates (no personal data) | `organizationId, version` unique |
| `aisettings` | Budgets, agent switches / provider overrides, auto-refresh | `organizationId` unique |
| `aitasks` | Background AI work: status, progress, lease, idempotency key | `organizationId, idempotencyKey` unique; `status, lease.expiresAt`; TTL 180 d |
| `aiexecutions` | One per agent run: provider, model, tokens, cost, tools, outcome (no prompt text) | `organizationId, startedAt`; `reservation.settled, status`; TTL 400 d |
| `aiexecutiontraces` | Redacted prompt/response excerpts for administrators | `organizationId, executionId` unique; TTL 30 d |
| `aiusagemonths` | Monthly ledger: used / reserved tokens and cost, by model and agent, running count | `organizationId, month` unique |
| `researchreports`, `strategies`, `analysisreports` | Generated documents with generation metadata, CRM scope and review history | `organizationId, status, createdAt` (+ thread / revision chain) |
| `recommendations` | Proposals with evidence and review history | `organizationId, status, createdAt`; `organizationId, source.id` |

## Principles

- **Server context is authoritative.** Organization, member, permissions and record access
  come from the authenticated request (or, in the worker, the member's *current* membership).
  The model never chooses an organization, record, tool scope or provider.
- **Facts come from data, not models.** Analytics findings and evidence values are computed
  from M3/M4/M5 services; models explain, hypothesize and recommend, and every citation is
  checked against the evidence ids it was given.
- **Long work is never inside a request.** Endpoints return `202` with a task; the UI polls.
- **No execution.** Accepting a recommendation or strategy records approval of a proposal.
- **Honesty about providers.** No provider → explicit empty state; the test provider is
  labeled on every screen and document; there is no fallback between providers; live verification is separate.

See also [AI_PROVIDER_CONFIGURATION.md](AI_PROVIDER_CONFIGURATION.md),
[AI_ORCHESTRATOR.md](AI_ORCHESTRATOR.md), [MARKETING_BRAIN.md](MARKETING_BRAIN.md),
[RESEARCH_AGENT.md](RESEARCH_AGENT.md), [STRATEGY_AGENT.md](STRATEGY_AGENT.md),
[ANALYTICS_INTELLIGENCE.md](ANALYTICS_INTELLIGENCE.md),
[AI_SECURITY_AND_GOVERNANCE.md](AI_SECURITY_AND_GOVERNANCE.md),
[AI_COST_CONTROLS.md](AI_COST_CONTROLS.md), [AI_API.md](AI_API.md).
