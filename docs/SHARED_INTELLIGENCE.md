# Shared intelligence and integration foundation (Phase 3)

Objective-independent research that any objective workflow can use, plus one registry of every
external connection. It reuses what existed (credential vault, search providers, AI orchestrator,
Competitor Intelligence) and adds no second vault, provider system or competitor database.

## What was reused

| Need | Existing system | How it is used |
| --- | --- | --- |
| Credentials | `ServiceConfig` vault (AES-GCM, masked, audited) | One new service `ivyhutsInsight`; `lastSuccessAt` / `lastError` added |
| Web search | `searchFor()` (Tavily, Brave, Gemini grounding) | Wrapped as the `web-search` research provider |
| AI | `AiOrchestrator` + research agent | New operation `RESEARCH_SYNTHESIS` (budgets, usage, traces, permissions come with it) |
| Competitors | `Competitor`, `CompetitorAd`, snapshots, analyses | Read-only `CompetitorAccess`; scanning and Ad Library collection stay where they were |
| Objectives | Phase 2 evidence, activity, material-change flags | Research sessions are referenced as evidence; `flagStep` marks one step |
| Integrations UI | `/workspace/service-settings` | The new service appears there; a health panel was added |

## Ivyhuts Insight data

The Insight data lives in the separate Ivyhuts website project, which owns it. Its **public** endpoints are
used read-only: `/api/search-data` (countries, cities, universities) and `/api/country-listings?cities=`
(listings with price, amenities, bills, offers, availability, nearby universities). The website's
market-insight crawl endpoint (sold-out counts and price statistics) is not public and is not used.
Nothing is copied: responses are cached for five minutes in memory, and every research run and refresh
re-reads the website. The address is set under Integrations; it must be an origin with no path, and is
checked against private and metadata addresses.

## Model

`ResearchSession` (embedded queries, sources, findings, recommendations, run history, links to objective
steps), `ResearchSettings` (per-organization freshness overrides, provider order, limits) and
`IntakeRecord`. All tenant-guarded. A session keeps its category, context, deterministic queries and
provider references, so it is reproducible and a refresh re-asks the same questions.

## Provenance rules

* Every source keeps URL, title, publisher, publication date, retrieval date, type, provider, an excerpt
  (instruction-like sentences removed, source flagged) and a reliability tier.
* Findings are never blended: `VERIFIED_FACT` (a person confirmed it against a cited, non-AI source),
  `PROVIDER_METRIC`, `OBSERVATION` (attributed to a source), `INFERENCE`, `RECOMMENDATION`. Providers
  produce only metrics and observations. AI may produce only observations and inferences; an AI
  observation with no valid citation becomes an inference; inferences are capped at medium confidence;
  recommendations are always marked AI-generated. Citations to unknown source ids are dropped.
* Nothing is fabricated: with no provider connected a query is `UNAVAILABLE` with the reason, and the
  session has no sources or findings.

## Providers

A query asks for a capability (`web_search`, `insight_locations`, `insight_inventory`,
`competitor_profiles`, `competitor_ads`, `competitor_content`, `keyword_metrics`). The registry picks
available providers by the organization's preferred order, then cost, then reliability, and falls back to
the next on failure (up to `maxAttemptsPerQuery`), with an hourly per-provider call limit. A provider
failure is stored only as a generic message. `keyword_metrics` has no provider yet and says so.
Adding a provider means implementing `ResearchProvider` and registering it; nothing else changes.

## Freshness

Per-category policies (`freshHours`, `staleHours`) with organization overrides; the state (fresh, aging,
stale, refresh requested, refreshing, refresh failed) is computed when read from the time the data was
collected. A failed refresh keeps the earlier results.

## Country and intake intelligence

Nothing is seeded. Records are entered with a source class: official university date and official
education authority (need a link and an exact date), industry estimate and inferred seasonal pattern
(month windows only, never high confidence, always shown as estimates). Overview shows official records
first and states how much is official versus estimated.

## Objective hooks

Research is started from a workflow step, linked and attached as evidence in one action; existing
research can be reused in other objectives; links, refreshes and attachments appear in the objective
history. A refresh that changes the findings flags **only the linking step** for a second look (the
Phase 2 confirmation mechanism); later steps are never touched. UI: a research add-on registered in
`features/objectives/instances/addons.tsx` for every step whose workflow marks a research surface.

## API

`/api/v1/research`: `availability`, `settings`, `sessions` (list, create, get, rename, `refresh`,
`synthesize`, `link`, `findings/:id/verify`), `intake`, `insight/{status,locations,inventory}`,
`competitors`, `competitors/:id/patterns`. `/api/v1/integration-health`: registry with health, and
per-service change history (administrators). Reads need `intelligence:read`; writes `intelligence:manage`;
AI synthesis also `ai:use`. Starting and refreshing are rate-limited per member (6 per minute by default).

## Not in this phase

Live validation of Tavily/Brave/Meta/Gemini (no credentials were configured); a keyword-volume provider;
Google Analytics, LinkedIn, rendering and publishing integrations (listed as not built); a UI for intake
records and for browsing Insight data (the APIs exist); promoting a research finding into an intake
record from the UI; the Ivyhuts market-insight crawl data.
