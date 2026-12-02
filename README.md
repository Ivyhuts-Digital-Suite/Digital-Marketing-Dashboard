# Marketing Platform

Multi-tenant platform combining **digital advertising management** (Google Ads, Meta Ads),
a **sales CRM** and **AI marketing intelligence**.

Current state: **Milestones 09 + 10 — automated reporting, marketing chat and production hardening** (roadmap complete; see the production status below) (summary below). Milestone 03 — campaign performance engine & marketing analytics: on top
of the M1 foundation (authentication, organizations, RBAC, tenant isolation, audit logging)
and M2 integrations (Google Ads and Meta Ads OAuth, account selection, read-only metadata
sync, encrypted tokens), the platform imports **daily performance data** (historical
backfill, incremental refresh with late-conversion re-fetch) and provides **Marketing
Analytics**, **All Campaigns** with campaign detail, **Google Ads** and **Meta Ads** analytics,
**budget monitoring**, rule-based **performance alerts** and **CSV exports**. Everything is
read-only towards the ad platforms.

> Live Google Ads / Meta reporting is **pending verification**: no provider credentials are
> configured in this environment. The pipeline is tested with fake provider responses and
> the UI was reviewed with clearly labeled synthetic fixtures, never presented as real data.

**Milestone 04 — Lead ingestion & attribution** adds individual leads from **website forms**
(public endpoint with per-form CORS, rate limits and spam hooks), **Google Ads lead forms**
(webhook + API polling), **Meta lead ads** (signed webhooks + Graph retrieval), **manual entry**
and **API import**, all through one normalization / de-duplication / attribution pipeline with
durable, retryable ingestion. The Leads section has list, detail, sources & monitoring and a
reconciliation of CRM leads against platform-reported leads.

> Live Google and Meta **lead** delivery is also pending verification for the same reason
> (no credentials); website forms and manual entry were verified end to end in a browser.

**Milestone 05 — Sales CRM** adds **contacts** and **companies** (unique emails/domains, merges),
**deals** with exact multi-currency amounts, configurable **pipelines and stages** (requirements,
history, drag-and-drop board with a keyboard alternative), **tasks** with in-app reminders,
**meetings**, **notes** and a unified **activity timeline**, transactional and idempotent
**lead → contact conversion**, **record-level access** (sales reps see only their own and shared
records), **forecasting** and rep performance, **won-revenue attribution** back to campaigns
through the lead's evidence, and a contact **retention / anonymization** policy. The CRM was
reviewed in a browser with labeled synthetic fixtures in a throwaway database only.

**Milestone 06 — AI marketing intelligence** adds a provider-independent AI layer (Anthropic Claude,
OpenAI, Google Gemini through their official SDKs), an orchestrator with an agent registry and
read-only tools, the **Marketing Brain** (business facts with provenance; AI hypotheses stay
unverified until a member confirms them), a **Research Agent** (cited live search or clearly labeled
model knowledge), a **Strategy Agent** (evidence-backed advisory strategies with revisions and review),
**Analytics Intelligence** (findings computed from M3/M4/M5 data, explained by AI), **recommendations**
with an approval workflow that never executes changes, and **AI activity** (usage, budgets,
executions). AI work runs as background tasks with budgets, limits and audit.

> Live AI provider verification is **pending**: no provider keys are configured in this environment.
> Automated tests and the browser review used a deterministic test provider whose output is labeled.

**Milestone 07 — Optimization & approved execution** finds underperforming campaigns, budget-limited
performers, declines, anomalies and tracking gaps from M3 metrics and M5 CRM outcomes, with facts,
estimates, assumptions and risks. It can pause/resume campaigns and change daily budgets on Google Ads
and Meta — **only after an authorized member approves the exact change**, with live re-validation, a
provider dry run, read-back verification, reconciliation of uncertain outcomes, rollback as a new
approved action, safety limits and an append-only history. Execution is off until enabled.

**Milestone 08 — Advanced analytics & audience intelligence** connects spend with CRM leads, deals and
won revenue (platform vs CRM side by side, per currency), adds trends with anomaly detection, lead
segments with significance-tested flags and privacy suppression, and platform audience breakdowns.

> Ad-platform **writes are not live-verified**: they were tested against simulated Google Ads and Meta
> backends only.

**Milestone 09 — Reporting & chat** adds report templates and custom reports (campaigns, marketing
performance, leads, attribution, pipeline, revenue, optimization, audiences) with preview, PDF and CSV
downloads, and scheduled reports delivered by email only to authorized members, with idempotent
BullMQ runs and delivery history. **Marketing Chat** answers questions from authorized data through the
AI orchestrator, cites its sources, separates verified data from hypotheses and never executes changes.

**Milestone 10 — Production hardening**: security review, complementary suppression for audiences,
tenant-guard coverage test, credential redaction in startup/database errors, production configuration
guards (HTTPS, Redis), worker heartbeat in readiness, removal of placeholder modules, and deployment and
operations documentation ([DEPLOYMENT.md](docs/DEPLOYMENT.md), [OPERATIONS.md](docs/OPERATIONS.md),
[SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md)).

> **Production status:** the code base is feature-complete and hardened, but **no live integration has
> been verified** in this environment (no Google Ads, Meta, AI provider, search or SMTP credentials were
> available). Do not consider the system production-ready until the live checks in DEPLOYMENT.md pass and
> the database credential exposed during development has been rotated. Run `npm run dev:worker` alongside `npm run dev`:
background synchronization and lead processing run in the worker.

## Quick start

Requirements: Node.js ≥ 22.12, npm ≥ 10, Docker (or MongoDB Atlas + a managed Redis).

```bash
npm install
docker compose up -d            # Redis + MongoDB replica set
cp .env.example .env            # set MONGODB_URI/REDIS_URL, generate JWT secrets + TOKEN_ENCRYPTION_KEY
npm run dev                     # API on :4000, web on :3000
npm run dev:worker              # background synchronization
```

Open http://localhost:3000, create an account, then create your first organization.

| Command | What it does |
|---|---|
| `npm run dev` | API (watch) + web (dev server) |
| `npm run dev:worker` | BullMQ worker (requires `REDIS_URL`) |
| `npm run typecheck` | TypeScript across all workspaces |
| `npm run lint` | ESLint (zero warnings allowed) |
| `npm test` | All test suites (API tests start an in-memory MongoDB) |
| `npm run build` | Production builds (API bundle + Next.js) |
| `npm run start:api` / `start:web` / `start:worker` | Run production builds |
| `npm run check` | typecheck → lint → test → build |

## Layout

```
apps/
  api/        Express 5 REST API (modular monolith, domain modules)
  web/        Next.js 16 App Router dashboard
  video/      Remotion compositions and render entry (run as a separate process)
packages/
  config/     Zod environment schemas, shared tsconfig
  shared/     Roles, permissions, constants, error codes
  types/      API contracts (response envelope, DTOs)
  validators/ Zod request schemas used by API and web
docs/         Architecture and convention documentation
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Database](docs/DATABASE.md)
- [API conventions](docs/API_CONVENTIONS.md)
- [Authentication](docs/AUTHENTICATION.md)
- [Multi-tenancy](docs/MULTI_TENANCY.md)
- [RBAC](docs/RBAC.md)
- [Environment variables](docs/ENVIRONMENT_VARIABLES.md)
- [Development](docs/DEVELOPMENT.md)
- [Google Ads integration](docs/GOOGLE_ADS_INTEGRATION.md)
- [Meta Ads integration](docs/META_ADS_INTEGRATION.md)
- [OAuth & credential security](docs/OAUTH_SECURITY.md)
- [Google Drive file storage](docs/GOOGLE_DRIVE.md)
- [Synchronization engine](docs/SYNCHRONIZATION.md)
- [CRM architecture](docs/CRM_ARCHITECTURE.md) · [Contacts & companies](docs/CONTACTS_AND_COMPANIES.md) · [Deals & pipelines](docs/DEALS_AND_PIPELINES.md) · [Lead conversion](docs/LEAD_CONVERSION.md)
- [Deployment](docs/DEPLOYMENT.md) · [Operations](docs/OPERATIONS.md) · [Security review](docs/SECURITY_REVIEW.md)
- [Reporting](docs/REPORTING.md) · [Marketing Chat](docs/MARKETING_CHAT.md) · [Content Studio](docs/CONTENT_STUDIO.md)
- [Credentials & active AI provider](docs/SERVICE_SETTINGS.md) · [Market workbook](docs/MARKET_WORKBOOK.md)
- [Unified intelligence](docs/INTELLIGENCE.md) · [Command Center](docs/COMMAND_CENTER.md) · [Video production](docs/VIDEO_PRODUCTION.md) · [Feature inventory & data flow](docs/PLATFORM_AUDIT.md)
- [Optimization & approved execution](docs/OPTIMIZATION_AND_EXECUTION.md) · [Advanced analytics](docs/ADVANCED_ANALYTICS.md) · [Audience intelligence](docs/AUDIENCE_INTELLIGENCE.md)
- [AI architecture](docs/AI_ARCHITECTURE.md) · [AI providers](docs/AI_PROVIDER_CONFIGURATION.md) · [Orchestrator & tools](docs/AI_ORCHESTRATOR.md) · [Marketing Brain](docs/MARKETING_BRAIN.md) · [Research Agent](docs/RESEARCH_AGENT.md) · [Strategy Agent](docs/STRATEGY_AGENT.md) · [Analytics Intelligence](docs/ANALYTICS_INTELLIGENCE.md) · [AI security & governance](docs/AI_SECURITY_AND_GOVERNANCE.md) · [AI cost controls](docs/AI_COST_CONTROLS.md) · [AI API](docs/AI_API.md)
- [Sales forecasting & revenue attribution](docs/SALES_FORECASTING.md) · [CRM permissions](docs/CRM_PERMISSIONS.md) · [CRM retention & privacy](docs/CRM_RETENTION_AND_PRIVACY.md) · [CRM API](docs/CRM_API.md)
