# Development

## Prerequisites

- Node.js ≥ 22.12 (developed on Node 25) and npm ≥ 10
- MongoDB **replica set**: Atlas, or the single-node set from `docker-compose.yml`
- Redis 6.2+ for background synchronization (compose provides 7.4)
- Docker Desktop for the local infrastructure (optional when using Atlas + managed Redis)

## Setup

```bash
npm install
docker compose up -d              # Redis 7.4 + MongoDB 8 single-node replica set (rs0)
cp .env.example .env
# MONGODB_URI=mongodb://127.0.0.1:27017/marketing_platform?replicaSet=rs0&directConnection=true
# REDIS_URL=redis://127.0.0.1:6379
# Generate the two JWT secrets (48 bytes) and TOKEN_ENCRYPTION_KEY (32 bytes, hex):
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
npm run dev                       # API + web
npm run dev:worker                # second terminal: BullMQ workers + scheduler
```

- Web: http://localhost:3000 (proxies `/api/*` to the API)
- API: http://localhost:4000/api/v1/health/ready (reports MongoDB and Redis)

Advertising providers are optional: without credentials the app runs and reports them as
not configured. To enable them follow [GOOGLE_ADS_INTEGRATION.md](GOOGLE_ADS_INTEGRATION.md)
and [META_ADS_INTEGRATION.md](META_ADS_INTEGRATION.md).

**Using MongoDB Atlas:** create a cluster, add a database user and your IP to the access
list, and set `MONGODB_URI=mongodb+srv://USER:PASSWORD@CLUSTER.mongodb.net/marketing_platform?retryWrites=true&w=majority`.
`GET /api/v1/health/ready` shows `mongodb: up` once it connects; startup fails with a
clear message if the deployment does not support transactions.

**Build-time setting:** the web app's `/api` rewrite target (`API_URL`) is fixed when
`next build` runs. Rebuild after changing it.

> npm 11 may warn that install scripts for `argon2`, `esbuild` and `mongodb-memory-server` were
> not run. The packages ship prebuilt binaries and work without them; approve with
> `npm install-scripts approve <pkg>` if your policy requires it.

## Scripts

| Root script | Description |
|---|---|
| `npm run dev` | API (tsx watch) + web (Next dev, Turbopack) |
| `npm run dev:api` / `dev:web` / `dev:worker` | Individual processes |
| `npm run typecheck` | `tsc --noEmit` in every workspace (`next typegen` first for web) |
| `npm run lint` / `lint:fix` | ESLint flat config at the root, zero warnings |
| `npm test` | Vitest in every workspace |
| `npm run build` | tsup API bundle → `apps/api/dist`; `next build` → `apps/web/.next` |
| `npm run check` | typecheck + lint + test + build |
| `npm run db:sync-indexes -w @mp/api` | Create/sync MongoDB indexes (production deploy step) |
| `npm run user:grant-super-admin -w @mp/api -- <email> [--revoke]` | Platform role CLI |
| `npm run vault:rotate -w @mp/api` | Re-encrypt integration credentials with the current key |
| `npm run ai:live-check -w @mp/api` | One minimal request per configured AI provider (prints pass/fail and error category only; costs a few tokens) |
| `node e2e/ui-review.mjs [baseUrl] [outDir]` | Browser review (Playwright): flows, responsive layouts, dark mode, console/HTTP errors, screenshots |

## Tests

- **API** (`apps/api/test`): Vitest + Supertest against a real single-node **replica set**
  started by `mongodb-memory-server` (one per run, one database per test file). The first
  run downloads a MongoDB binary. To use a local install instead:
  `MONGOMS_SYSTEM_BINARY="C:\Program Files\MongoDB\Server\8.0\bin\mongod.exe" npm test`
  or point at an existing replica set with `TEST_MONGODB_URI`. The in-memory server needs
  ≥ 500 MB free in `TEMP`; if the system drive is full, run with `TEMP`/`TMP` pointing at
  the project's ignored `.test-tmp/` folder.
- **Provider integrations** are tested against simulated Google/Meta backends
  (`test/fakes/*`): no network calls, and **never reported as a live connection**.
- **Real Redis:** `TEST_REDIS_URL=redis://127.0.0.1:6379 npm test` runs the BullMQ suite
  against a real server; without it those suites are reported as skipped.
- **Packages**: unit tests for env validation (`config`), the RBAC matrix (`shared`) and
  schemas (`validators`).
- **Web**: unit tests for redirect safety, navigation, form-error mapping, chart bucketing, analytics formatting, empty-state classification and trend pivoting.
- **Browser review isolation:** start the review API with **both** `MONGODB_URI` and `MONGODB_DB_NAME` set to the `*_ui_review` database — `MONGODB_DB_NAME` from `.env` otherwise overrides the database name in the URI. The CRM and AI seed scripts verify this and refuse to run otherwise. Drop the review database afterwards.
- **Optimization / insights review**: seed with `npx tsx e2e/seed-optimization-fixture.mts <apiUrl> <webOrigin> <mongoUri ui_review> <password> <owner> <manager> <analyst> <rep> <viewer>` and run `node e2e/optimization-review.mjs <baseUrl> <mongoUri ui_review> <password> <owner> <manager> <analyst> <rep> <viewer>`. Start the review API with placeholder Google app settings and no stored ad-platform tokens, so execution can never reach Google or Meta.
- **AI**: automated tests use only the deterministic fake/test provider — no paid API is ever called. Browser review of the AI screens: start the review API with `AI_TEST_PROVIDER_ENABLED=true` (non-production only; every result is labeled as test output), seed with `npx tsx e2e/seed-ai-fixture.mts <apiUrl> <webOrigin> <mongoUri> <password> <owner> <marketer> <rep> <viewer>`, then `node e2e/ai-review.mjs test <baseUrl> <password> <owner> <marketer> <rep> <viewer>` (phase `empty` with the test provider disabled reviews the no-provider state). AI tasks run in the worker when `REDIS_URL` is set (`npm run dev:worker`), otherwise in-process.
- **Objective Center review** (`e2e/objectives-review.mjs`): run against a throwaway replica set (port 27099) and a review API on its own port (`REDIS_URL=` blank, `MONGODB_DB_NAME=ui_review`), seeded with `npx tsx e2e/seed-ai-fixture.mts …`, then `node e2e/objectives-review.mjs <baseUrl> <password> <owner> <viewer>`. Each objective has its own `e2e/<name>-review.mjs`. A second `next dev` needs its own dist dir while another dev server holds `.next`. See [OBJECTIVE_WORKFLOWS.md](OBJECTIVE_WORKFLOWS.md).
- **Command Center / Autopilot review** (`e2e/command-center-review.mjs`, 48 checks): needs a throwaway replica set (not the Windows service on 27017, which is standalone), the review API with `AI_TEST_PROVIDER_ENABLED=true`, `REDIS_URL=` and `GOOGLE_GEMINI_API_KEY=` blank, then `npx tsx e2e/seed-ai-fixture.mts …`, `npx tsx e2e/seed-command-center-fixture.mts <mongoUri ui_review> <organizationId>` and `node e2e/command-center-review.mjs <baseUrl> <mongoUri ui_review> <password> <owner> <viewer>`. AI output is the test provider's and the competitor/trend observations are seeded, so this is **not** live provider verification. See [AUTOPILOT.md](AUTOPILOT.md).
- **Browser review** (`e2e/`): `ui-review.mjs` (M1/M2 flows), `analytics-review.mjs` (analytics pages, 96 checks) and `crm-review.mjs` (CRM, 56 checks incl. the full lead → deal → won → reporting journey and Owner / Sales Manager / Sales Rep / Viewer; seed with `npx tsx e2e/seed-crm-fixture.mts <apiUrl> <webOrigin> <mongoUri> <password> <owner> <manager> <rep> <viewer>`, which refuses databases without `ui_review`; run the review API without Redis and restart it between runs, since its in-memory auth limiter allows 20 sign-ins per 15 minutes), `leads-review.mjs` (Leads section, 53 checks; seed with `npx tsx e2e/seed-lead-fixture.mts <apiUrl> <webOrigin> <mongoUri> <ownerEmail> <viewerEmail> <password>`, which drives the real API pipeline and also refuses databases without `ui_review` in the name). The analytics review needs data: `npx tsx e2e/seed-performance-fixture.mts <apiUrl> <mongoUri> <email> <password>` seeds **labeled synthetic** Google/Meta data and refuses any database whose name does not contain `ui_review`. Drop that database afterwards.

| Suite | Covers |
|---|---|
| `auth.test.ts` | registration, login/logout, logout-all, refresh rotation + reuse detection + race grace, unauthorized/forged/expired tokens, suspended users, lockout, rate limiting, password change |
| `organizations.test.ts` | organization CRUD/archive, invitations, memberships, RBAC enforcement, role-rank rules, last-owner protection, super-admin support access |
| `tenant-isolation.test.ts` | Organization A vs Organization B cross-tenant rejection |
| `integrations-audit.test.ts` | integration catalog availability, unknown providers, disconnect + audit, audit API, secret-free audit metadata |
| `ownership-race.test.ts` | concurrent demotions/removals never leave an organization without an owner |
| `integration-oauth.test.ts` | connect contract, state (missing/forged/expired/replayed), browser binding, session & permission re-checks, consent denial, missing scopes, Google PKCE, Meta long-lived tokens, encryption at rest, no tokens in API responses |
| `integration-management.test.ts` | account selection rules, permissions, cross-tenant isolation, disconnect (provider revoke + credential destruction), no-Redis behaviour |
| `sync-engine.test.ts` | Google full/incremental sync, pagination, budgets, removals, idempotency, token refresh + single-flight, `invalid_grant` → reauth, rate limits, transient retries, permanent errors, leases, forged cross-tenant jobs, Meta paging/budgets/incremental filter/usage backoff/error codes |
| `vault.test.ts` | AES-GCM round-trip, AAD tenant binding, tamper detection, rotation + re-encryption, SecretValue redaction in logs |
| `queues-redis.test.ts` | real Redis: end-to-end worker sync, Meta job chain, deduplication, backoff retries, rate-limit delay without attempts, permanent failure visibility per tenant, scheduler, performance backfill through the performance worker, idempotent schedules |
| `performance-sync.test.ts` | performance backfill / resume / incremental re-fetch, idempotent upserts, partition replacement, partial failures, rate limits, Meta action de-duplication, Google lead categories |
| `analytics-api.test.ts` | KPIs, currency separation, comparisons, trends, campaigns list/detail, platform pages, budget, alerts + acknowledge, settings recompute, exports, permissions, tenant isolation |
| `analytics-cache.test.ts` | stable cache keys, Redis-down fallback, real-Redis caching per organization and invalidation |
| `leads.test.ts` | website forms (CORS, origin, spam, consent, custom fields, rate limit, org-ID spoofing), dedupe (email/phone/possible, concurrency, cross-org), Google webhook (key, idempotency, test data, raw payload encryption) and API polling, Meta webhook (verification, signatures, retrieval, permission failure + retry, polling, Page uniqueness), manual entry, permissions, optimistic concurrency, raw payload access, export, duplicate merge, attribution model change, erasure, tenant isolation, monitoring, reconciliation, crash recovery, retention, no PII in logs |
| `leads-queue-redis.test.ts` | real Redis: webhook → queue → worker, job de-duplication, rate-limit hand-back, scheduled polling, recovery through maintenance |
| `security-health.test.ts` | health/readiness (incl. Redis down → 503), envelopes, headers, NoSQL/prototype injection, body limits, CORS, CSRF origin check |
| `database.test.ts` | connection lifecycle + fail-fast, hidden fields, unique indexes, tenant guard, append-only audit log, critical audit writes |
| `reports.test.ts` | M9 reports: origins and unavailable values, section permissions and record scope, PDF structure and CSV injection safety, definitions, schedule validation (members only, relative ranges, time zones), occurrence idempotency, authorized deliveries, retries without re-sending, owner removal, missing SMTP, file purge, downloads, DST scheduling, credential redaction |
| `chat.test.ts` | M9 chat: cited sources and claim downgrading, refused tools, prompt-injection fencing, no execution, follow-ups and pending lock, privacy across members and organizations, rep record scope, provider-unavailable and failed answers, deletion audit |
| `reports-queue-redis.test.ts` | real Redis: report run through the worker, scheduler registration, worker heartbeat in readiness |
| `tenant-guard-coverage.test.ts` | M10: every organization-scoped model refuses unscoped reads, updates and counts |
| `optimization.test.ts` | M7 with simulated Google/Meta write backends: opportunities and evidence, roles, tenant isolation, proposal limits and support, per-campaign lock, disabled execution, acknowledgement and versions, success with dry run and verification, stale live state, provider rejection, timeouts → UNCERTAIN → reconciliation, unprovable outcomes and lock release, concurrent approvals and duplicate executions, revoked approver, expiry, crash recovery, daily limit, cooldown, separate approver, rollback, Meta minor units and scopes, append-only history |
| `optimization-queue-redis.test.ts` | real Redis: approved action executed once by the worker, duplicate job, maintenance scheduler |
| `insights.test.ts` | M8: anomaly and significance helpers, funnel per currency (platform vs CRM, no double counting, unavailable not zero, unattributed outcomes), record scoping, trends, segment suppression and flags, consent filter, whitelisted rules / injection, compare, platform audiences |
| `ai.test.ts` | AI integration with the fake provider: provider-less empty state, Brain provenance/verification/refresh, research modes + citation validation + injection fencing, strategies (evidence, revisions, review flow, export), analytics findings + recommendations, permissions per role, record-level visibility, tenant isolation, budgets / limits / reservation races, idempotency, cancellation, recovery, traces + audit without secrets |
| `ai-unit.test.ts` | provider adapters with stubbed SDK transport (request shapes, error normalization, refusals, tool calls), provider selection order, retries / explicit-only fallback, JSON-schema conversion, test provider labeling, tool registry guards, research queries, evidence citation filtering, search adapters |
| `ai-queue-redis.test.ts` | real Redis: tasks through the `ai-tasks` worker run exactly once; AI schedulers registered; stalled tasks recovered by the maintenance job |
| `unit.test.ts` | redaction, mailer delivery strategy |

## Conventions

- TypeScript strict everywhere, `verbatimModuleSyntax` (use `import type`).
- Backend modules by domain: `modules/<domain>/{model,repository,service,routes,mapper}.ts`.
- Validation schemas live in `@mp/validators`, response types in `@mp/types`.
- Tenant data only through `TenantRepository`; see [MULTI_TENANCY.md](MULTI_TENANCY.md).
- State changes record an audit entry; secrets never go into logs or audit metadata.
- UI uses semantic color tokens (`bg-surface`, `text-muted`, …), not raw palette classes.
- Planned modules render `ModulePlaceholder`. Never show sample data that could be mistaken
  for real account data.

## Production notes

- `NODE_ENV=production` → `Secure` cookies, autoIndex off (run `db:sync-indexes`), and
  placeholder secrets rejected.
- Run the API, worker and web as separate processes. Set `TRUST_PROXY` to the number of proxies
  in front of the API.
- Health checks: liveness `GET /api/v1/health`, readiness `GET /api/v1/health/ready`.
- Recommended: give the API a MongoDB user without `update`/`remove` on `auditlogs`
  (database-level append-only).
