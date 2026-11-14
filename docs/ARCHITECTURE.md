# Architecture

## Shape

A **modular monolith** in an npm-workspaces monorepo. One API process, one optional worker
process, one web app. Domain boundaries live in code (modules), not in network hops.

```
Browser ──► Next.js web (:3000) ──/api/* rewrite──► Express API (:4000) ──► MongoDB
                                                         │
                                                         └──► Redis (optional) ◄── Worker (BullMQ)
```

- The browser only ever talks to the web origin. Next.js rewrites `/api/*` to `API_URL`, so
  auth cookies are first-party and no CORS preflights occur in normal use. CORS is still
  configured (allowlist) for direct API access. **Rewrites are resolved at build time**: set
  `API_URL` before `next build`; changing it later requires a rebuild.
- The worker (`apps/api/src/worker.ts`) runs the same codebase with a different entry point,
  so jobs share models and services without duplication.

## Packages

| Package | Responsibility | Consumed by |
|---|---|---|
| `@mp/config` | Zod env schemas (`server-env`, `web-env`), duration parsing, base tsconfig | api, web |
| `@mp/shared` | Roles, permissions + role matrix, error codes, statuses, audit actions, integration catalog | api, web |
| `@mp/types` | Response envelope and DTO interfaces — the API contract | api, web |
| `@mp/validators` | Zod request schemas (one source for API validation and form validation) | api, web |

Workspace packages ship TypeScript source (`exports` → `src/*.ts`). The API bundles them with
tsup (`noExternal: [/^@mp\//]`); Next.js compiles them via `transpilePackages`. There is no
separate package build step.

## API structure (`apps/api/src`)

```
config/            env loading + fail-fast validation
lib/               infrastructure: database, redis, logger, errors, http helpers, crypto, mailer, redaction
lib/mongoose/      base schema conventions, tenant-guard plugin, append-only plugin, TenantRepository
middleware/        request id/logging, security (CSRF origin check, key sanitization, CORS), rate limits,
                   authenticate, requireOrganization (tenant context), requirePermission, error handler
modules/<domain>/  model · repository · service · routes (+ mapper) per business domain
  auth/  users/  organizations/  members/  integrations/  audit/  health/
queues/            BullMQ queue registry
app.ts             express app factory (createApp(ctx))
app-context.ts     explicit dependency container (config, logger, redis, queues, mailer, tokens, audit)
bootstrap.ts       connects infrastructure, graceful shutdown, signal handling
server.ts / worker.ts / scripts/
```

Key decisions:

- **Explicit dependency context.** `createApp(ctx)` receives everything it needs; tests build
  a context with an in-memory MongoDB and a no-op mailer. No module-level singletons besides
  Mongoose's connection.
- **Routes are thin.** Parse input (`input.body(req, schema)`), call a service, send the
  envelope. Business rules (role assignment, last-owner protection, invitation lifecycle)
  live in services.
- **Repositories for tenant data.** `TenantRepository` scopes every query by
  `organizationId`; see [MULTI_TENANCY.md](MULTI_TENANCY.md).
- **DTO mappers.** Responses are built field-by-field from documents, never by serializing
  documents, so internal fields cannot leak.
- **Express 5 async errors.** Handlers throw `AppError`s; the central error handler turns
  every error into the standard envelope.

## Web structure (`apps/web/src`)

```
app/(auth)/        login, register (public)
app/(app)/         authenticated shell + all module routes
app/onboarding     first organization
app/invitations/accept
proxy.ts           optimistic redirect based on the session-hint cookie (not a security boundary)
components/ui      buttons, form fields, cards, badges, menu, dialog, states (loading/empty/error)
components/shell   app shell, sidebar, header, organization switcher, user menu, breadcrumbs, theme
features/          page-level feature code (dashboard chart, organization form, workspace queries)
lib/               api client (single-flight refresh), session/workspace context, navigation config
```

- **Server state via TanStack Query.** Tenant data is keyed `['org', organizationId, …]`;
  switching organizations removes other tenants' cached data.
- **Navigation is configuration.** `lib/navigation.ts` lists every module with its status
  (`available` / `planned`), permission and planned capabilities. Planned modules render an
  honest placeholder and never sample data.
- **Theming.** Semantic CSS tokens (`--surface`, `--muted`, …) mapped into Tailwind v4's
  `@theme`; dark mode swaps tokens via a `.dark` class set before first paint.

## Background processing

Redis + BullMQ are optional in this milestone. With `REDIS_URL`:
queues are created, rate-limit counters are shared across instances, and invitation emails are
queued for the worker. Without it: queues are disabled, rate limits are per-process, and email
is sent inline (or not at all when SMTP is unconfigured). A configured-but-unreachable Redis
fails startup rather than silently dropping jobs.

## Advertising integrations (M2)

```
modules/integrations/
  oauth/          OAuthService — connect start + callback (state, browser binding, PKCE)
  credentials/    IntegrationCredentialService (token vault) · AccessTokenManager (refresh, reauth)
  providers/      AdvertisingProvider contract · registry · google/ · meta/ · ProviderError
  sync/           SyncEngine (leases, persistence) · BullMQ processors · scheduler · account discovery
  models/         Integration · IntegrationCredential · OAuthState · AdAccount · Campaign/AdGroup/Ad
lib/vault/        TokenVault (AES-256-GCM + AAD) · SecretValue (self-redacting secret)
queues/integration-queues.ts   per-provider/resource queues, deduplicated enqueue, failed-job view
```

- **Provider abstraction.** OAuth, credentials, selection, scheduling and persistence talk
  only to `AdvertisingProvider`; Google and Meta are two implementations. A new provider is
  an implementation plus its queues. The interface is read-only; future write operations
  will be separate, approval-gated methods.
- **Token vault.** Tokens are encrypted with AES-256-GCM, bound to tenant + integration +
  field through AAD, stored in their own collection, and handled in memory as `SecretValue`.
  See [OAUTH_SECURITY.md](OAUTH_SECURITY.md).
- **Unauthenticated callback, authenticated state.** The provider redirect carries no
  session guarantees, so everything it acts on comes from the server-side state record.
- **Worker-side sync.** The API only enqueues; the worker runs the provider calls. Rate
  limits, retries, leases and deduplication are covered in [SYNCHRONIZATION.md](SYNCHRONIZATION.md).
- **Inline discovery at callback.** Accounts are discovered during the callback so the
  selection screen is immediately populated (Redis is not needed to connect); later
  rediscovery runs as jobs.

### Transactions

The API requires a replica set (Atlas, or the single-node set in `docker-compose.yml`) and
checks this at startup. Membership changes, invitation acceptance, organization creation and
the OAuth credential upsert run in transactions. Ownership changes first write the
organization document (`membershipVersion`), so concurrent changes conflict and retry instead
of both passing a "more than one owner" check (write skew).

## Performance analytics (M3)

```
packages/shared/src/analytics/   metric registry · calculations · date presets · conversions · alert config
modules/performance/
  reporting/      PerformanceReporter contract · google-ads.reporter (GAQL) · meta-insights.reporter
  sync/           PerformanceSyncService (ranges, chunks, idempotent upserts, partition replacement, leases) · scheduler
  analytics/      AnalyticsService (KPIs, trends, campaigns, platforms, budget) · aggregation · ExportService (CSV)
  alerts/         AlertService (rules, dedupe, cooldown, staleness)
  models/         PerformanceMetric · PerformanceSyncRun · PerformanceAlert · AnalyticsSettings
  settings.service.ts · conversion-mapping.ts · performance.routes.ts (/analytics, /campaigns, /performance)
lib/cache/analytics-cache.ts     organization-scoped Redis cache with version-key invalidation
apps/web/src/features/analytics/ overview, campaigns, detail, platform, budget, alerts, settings
```

- **One fact table, explicit grain.** Daily rows per entity and optional breakdown; totals come only from campaign-level unbroken rows; money in integer micros, never summed across currencies. See [PERFORMANCE_DATA_ARCHITECTURE.md](PERFORMANCE_DATA_ARCHITECTURE.md).
- **Reporters per provider** behind `PerformanceReporter`, attached to each `AdvertisingProvider`. See [GOOGLE_ADS_REPORTING.md](GOOGLE_ADS_REPORTING.md) and [META_ADS_REPORTING.md](META_ADS_REPORTING.md).
- **Shared math.** Derivations, comparisons and date presets live in `@mp/shared`, so the API and web compute identically. See [METRIC_DEFINITIONS.md](METRIC_DEFINITIONS.md) and [ANALYTICS_ENGINE.md](ANALYTICS_ENGINE.md).
- **Worker-side ingestion** on dedicated queues with resumable backfill and a re-fetch window. See [PERFORMANCE_SYNCHRONIZATION.md](PERFORMANCE_SYNCHRONIZATION.md).

## Lead ingestion and attribution (M4)

```
packages/shared/src/leads/       vocabulary · normalization (email, phone, UTM, click IDs) · channel classification · touch selection
modules/leads/
  ingestion/      LeadInput contract · normalization · LeadIngestionService (match → create | merge | flag, transactions)
  sources/        website-forms · google-lead-forms (webhook + lead_form_submission_data) · meta-lead-ads (webhook, retrieval, Pages)
  events/         LeadEventService (durable events, lease, retry, recovery, retention) · LeadPollingService
  attribution/    LeadAttributionService (evidence-based first/last touch, manual)
  models/         Lead · LeadIdentity · LeadSource · LeadIngestionEvent
  lead.service.ts · lead-source.service.ts · lead.routes.ts (dashboard, /public/forms, /webhooks)
apps/web/src/features/leads/     list, detail, manual entry, sources & monitoring, reconciliation
```

- **One pipeline, many adapters.** Every source produces a `LeadInput`; normalization, matching, attribution and persistence are shared. See [LEAD_INGESTION_ARCHITECTURE.md](LEAD_INGESTION_ARCHITECTURE.md).
- **Store first, process after.** Deliveries are durable events before any processing; the worker (or inline processing without Redis) completes them, and recovery re-dispatches anything unfinished.
- **External callers are isolated.** Public form and webhook routers are mounted before the dashboard's CORS/CSRF middleware, with their own parsing, rate limits and authentication (per-form origins, `X-Hub-Signature-256`, `google_key`); the organization always comes from server-side configuration.
- **Evidence-based attribution** kept separate from platform-reported conversions. See [LEAD_ATTRIBUTION.md](LEAD_ATTRIBUTION.md) and [LEAD_DATA_PRIVACY.md](LEAD_DATA_PRIVACY.md).

## Sales CRM (M5)

```
packages/shared/src/crm/   money (exact minor units) · normalization · pipeline rules · visibility helpers
modules/crm/
  models/      Contact · Company · Deal · Pipeline · Task · Meeting · Note · CrmActivity · CrmNotification · CrmIdentity · CrmSettings
  access.ts · references.ts   record-level access filters, 404-on-invisible, batched references
  contacts · companies · deals · pipelines · work (tasks, meetings, notes, reminders) · conversion · assignment · report · retention · activity services
  crm.routes.ts
apps/web/src/features/crm/   overview, contacts, companies, deals, pipeline board, tasks & meetings, sales reports, settings, lead conversion
```

- **Two-layer authorization**: permissions (403) then record-level access applied inside every query (404). See [CRM_PERMISSIONS.md](CRM_PERMISSIONS.md).
- **Leads stay intact**: conversion only sets status and a pointer; attribution is read from the lead. See [LEAD_CONVERSION.md](LEAD_CONVERSION.md).
- **Exact money, no cross-currency totals**; forecasts and revenue attribution only from CRM deals. See [SALES_FORECASTING.md](SALES_FORECASTING.md).
- **Worker jobs**: `crm-reminders` (every minute) and `crm-retention` (daily) on the scheduler queue. See [CRM_ARCHITECTURE.md](CRM_ARCHITECTURE.md).

## AI marketing intelligence (M6)

```
packages/shared/src/ai/      vocabulary · prompt-injection defenses · redaction · usage/budget math
modules/ai/
  providers/   Anthropic · OpenAI · Gemini adapters (official SDKs) · test provider · registry · catalog
  search/      Tavily · Brave
  runtime/     orchestrator (agent registry, tasks, recovery) · AgentRun · budget service · tenant helpers
  agents/      research · strategy · analytics · brain
  tools/       read-only tool registry
  context/     Marketing Brain context + versioned snapshots
  services/    brain · documents (review workflow) · admin (status, executions, usage, settings)
apps/web/src/features/ai/   Marketing Brain, Research, Strategy, Analytics Intelligence, Recommendations, AI activity
```

- **Advisory only**: no tool or endpoint changes campaigns, budgets or CRM records; accepting a recommendation records approval.
- **Background tasks** on the `ai-tasks` queue with leases, idempotency, cancellation and recovery; `ai-maintenance` (5 min) and `ai-scheduled-refresh` (hourly) on the scheduler queue.
- **Facts from data**: metrics and evidence are computed from M3/M4/M5 services; models interpret and must cite.
- See [AI_ARCHITECTURE.md](AI_ARCHITECTURE.md) and the linked AI documents.

## Optimization & approved execution (M7), advanced analytics & audiences (M8)

```
packages/shared/src/optimization/   action types, statuses, safety limits, limit checks, state comparison
packages/shared/src/insights/       anomaly detection, two-proportion test, segment vocabulary
modules/integrations/providers/campaign-writer.ts   Google / Meta campaign writers (read live state, dry run, apply)
modules/optimization/   engine (opportunities) · optimization agent (M6 orchestrator) · actions service (approval, execution, reconciliation, recovery) · settings · routes
modules/insights/       advanced analytics (funnel, trends) · audiences (segments, platform breakdowns) · routes
apps/web/src/features/optimization · features/insights
```

- **Human approval is the only trigger** for a provider write; execution re-validates everything against the live campaign. See [OPTIMIZATION_AND_EXECUTION.md](OPTIMIZATION_AND_EXECUTION.md).
- **Queue** `optimization-actions` (one job per approval, no automatic retries) and `optimization-maintenance` (every 2 minutes) on the scheduler queue.
- **M8 is read-only aggregates** over M3/M4/M5 with record-level access. See [ADVANCED_ANALYTICS.md](ADVANCED_ANALYTICS.md) and [AUDIENCE_INTELLIGENCE.md](AUDIENCE_INTELLIGENCE.md).

## Reporting and marketing chat (M9)

```
packages/shared/src/reports/   sections, permissions per section, templates, schedules (DST-aware), chat vocabulary
modules/reports/   builder (sections from M3–M8 services) · PDF writer · CSV · service (schedules, runs, delivery) · routes
modules/chat/      chat agent (M6 orchestrator) · private conversations · routes
apps/web/src/features/reports · features/chat
```

- Scheduled reports: `report-scheduler` (every 5 minutes) claims due occurrences; `report-runs` queue generates and delivers with leases, per-recipient idempotency and history. See [REPORTING.md](REPORTING.md).
- Chat answers are AI tasks with read-only tools and cited sources. See [MARKETING_CHAT.md](MARKETING_CHAT.md).
- Content Studio generation runs as AI tasks (`CONTENT_GENERATE` / `CONTENT_REGENERATE` / `CONTENT_VARIATIONS`) on the shared intelligence context (`ai/context/intelligence-context.service.ts`). See [CONTENT_STUDIO.md](CONTENT_STUDIO.md).
- Operations, deployment and the security review: [OPERATIONS.md](OPERATIONS.md), [DEPLOYMENT.md](DEPLOYMENT.md), [SECURITY_REVIEW.md](SECURITY_REVIEW.md).

## Unified intelligence, Command Center and video (M13)

```
modules/intelligence/  events (change flags) · campaign intelligence · competitors + Ad Library · trends · strategy evidence · command center · routes
modules/video/         SOPs · plan (content agent VIDEO_PLAN) · deterministic SOP QA · process renderer · routes
modules/content-studio/image-providers.ts · lib/storage.ts (local / S3 SigV4)
apps/video/            Remotion compositions (SopVideo) and render entry (separate process)
apps/web/src/features/intelligence · features/content-studio/video.tsx · lib/navigation.ts (journey)
```

- One evidence foundation (`ai/context/intelligence-context.service.ts`) feeds strategy, content, video and chat; no new agents. See [INTELLIGENCE.md](INTELLIGENCE.md).
- Source changes emit intelligence events that only flag dependent strategies/briefs as potentially outdated — never AI calls. See [PLATFORM_AUDIT.md](PLATFORM_AUDIT.md).
- [COMMAND_CENTER.md](COMMAND_CENTER.md) · [VIDEO_PRODUCTION.md](VIDEO_PRODUCTION.md).

## Credentials, single provider, workbook and SOP policy (M14)

```
modules/settings/            ServiceConfig (encrypted per organization) · resolve/test/migrate · runtime resolvers · routes
modules/ai/providers/        registry: one active provider per organization, resolved at execution time, no fallback
modules/integrations/providers/registry.ts   per-organization Google/Meta applications
modules/market-intelligence/ xlsx reader · header mapping · versioned import · records · routes
modules/video/               SOP policy checks · workflow · source document
apps/web/src/features/settings · features/intelligence/workbook.tsx · features/content-studio/sop-panel.tsx
```

- See [SERVICE_SETTINGS.md](SERVICE_SETTINGS.md), [MARKET_WORKBOOK.md](MARKET_WORKBOOK.md) and [VIDEO_PRODUCTION.md](VIDEO_PRODUCTION.md).
- Infrastructure secrets stay in the environment; external-service credentials live encrypted in MongoDB, scoped by organization.

## Out of scope (by design)

Campaign, ad set and ad creation, campaign edits beyond approved pause/resume and daily budget changes, autonomous execution, creating audiences on ad platforms, email sending / inbox or calendar sync,
messaging (SMS, WhatsApp) and other automation, external CRM sync, AI-driven changes to campaigns or CRM records, lead/deal scoring, AI chat, report
builder, email verification and password reset. The permission catalog,
provider interface and queue registry are shaped so these slot in without restructuring.
