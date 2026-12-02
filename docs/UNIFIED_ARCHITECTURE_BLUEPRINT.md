# Unified AI Marketing Intelligence — Architecture Blueprint

Status: proposal (no implementation). Audited against branch `milestone-2-integrations` at commit `54bee5a`.
Every "exists" statement below was verified in code, not docs. Paths are relative to the repo root.

---

## 1. Existing architecture audit

### 1.1 Monorepo

| Package | Role | Notes |
|---|---|---|
| `packages/shared` | Domain vocabulary, RBAC, audit actions, date/metric helpers | `src/ai/constants.ts`, `src/analytics/*`, `src/content/index.ts` (M11), `src/rbac/*` |
| `packages/validators` | Zod request schemas | `src/ai.ts`, `src/content.ts` (M11), and others |
| `packages/types` | API DTOs | `src/content.ts` (M11) and others |
| `packages/config` | Env parsing | `src/ai-env.ts` (providers, budgets, per-agent models) |
| `apps/api` | Express 5, Mongoose 9, BullMQ, tsup | Entry points `src/server.ts`, `src/worker.ts`; router `src/app.ts` |
| `apps/web` | Next 16, React 19, Tailwind 4, React Query | `src/app/(app)/*`, `src/features/*`, nav in `src/lib/navigation.ts` |

### 1.2 Backend modules (`apps/api/src/modules`) and mounted APIs (`src/app.ts`)

| Module | Mounted at `/api/v1/…` | What it actually does |
|---|---|---|
| `auth`, `users`, `organizations`, `members` | `/auth`, `/users`, `/organizations`, `/organization-members` | Sessions, invitations, membership roles |
| `integrations` | `/integrations` | OAuth (`oauth/`), encrypted credentials (`credentials/`, `lib/vault`), Google Ads and Meta Ads providers, entity sync (`sync/`) |
| `performance` | `/analytics`, `/campaigns`, `/performance` | `PerformanceMetric` (levels `ACCOUNT…KEYWORD, SEARCH_TERM`; breakdowns device/network/country/age_gender/region/placement/publisher_platform/device_platform), sync, alerts, export |
| `leads` | `/leads`, `/lead-sources`, `/lead-ingestion` | Google/Meta lead forms, website forms, identity, attribution (`leads/attribution/attribution.service.ts`) |
| `crm` | `/contacts`, `/companies`, `/deals`, `/pipelines`, `/tasks`, `/meetings`, `/notes`, `/crm` | Full CRM with record-level visibility (`crm/access.ts` → `crmViewer`) |
| `ai` | `/ai` | Orchestrator, providers, Brain, Research, Strategy, Analysis, Recommendations, tasks, executions, usage, settings |
| `optimization` | `/optimization` | Opportunities → approved actions → queued execution with recovery (`actions.service.ts`, `engine.ts`) |
| `insights` | `/insights`, `/audiences` | Advanced analytics, spend-to-revenue, audience segments (`audiences.service.ts`) |
| `reports` | `/reports` | Report builder, schedules, PDF, delivery history |
| `chat` | `/chat` | Marketing Chat (tool-using, read-only, cited claims) |
| `content-studio` | `/content-studio` | **M11 backend only** (see 1.6) |
| `audit`, `health` | `/audit-logs`, `/health` | Append-only audit; readiness includes worker heartbeat |

### 1.3 AI layer (`apps/api/src/modules/ai`)

- **Orchestrator** `runtime/orchestrator.ts`: `submit()` → `AiTask` (per-minute idempotency) → BullMQ `ai-tasks` → agent `run()`; `availability()` returns a reason when no provider is configured; recovery of orphaned runs; `scheduledRefresh()` (hourly Brain refresh for stale orgs with auto-refresh on); usage reconciliation.
- **Agents** (`AI_AGENT_IDS` in `packages/shared/src/ai/constants.ts`): `research`, `strategy`, `analytics`, `brain` (`ai/agents/*.agent.ts`), `optimization` (`modules/optimization/optimization.agent.ts`), `chat` (`modules/chat/chat.agent.ts`), `content` (`modules/content-studio/content.agent.ts`). 12 task kinds.
- **Providers** `providers/`: Anthropic, OpenAI, Gemini, and a deterministic test provider; per-agent model routing with org overrides (`registry.ts`). There are no API keys configured in the current environment (providers are paused).
- **Search** `search/search.ts`: optional Tavily or Brave web search, used by Research `LIVE_SEARCH`.
- **Tools** `tools/registry.ts`: 11 read-only tools (`get_marketing_brain`, `get_performance_summary`, `get_campaign_performance`, `get_crm_summary`, `get_pipeline_summary`, `get_revenue_attribution`, `search_research`, `get_approved_strategies`, `get_optimization_summary`, `get_funnel_summary`, `get_audience_segments`).
- **Context** `context/context.service.ts` (CRM/performance aggregates, permission-scoped) and `ContextSnapshotModel` (versioned CRM summary snapshot with `sourceWatermark`).
- **Governance** `runtime/budget.service.ts` (monthly token/cost budgets, concurrency, runs/hour), `AiExecution` + `AiExecutionTrace` + `AiUsageMonth`, prompt-injection fencing (`fenceUntrusted` in shared), and permission re-checks at run time.

### 1.4 Data models (51 registered in `apps/api/src/models.ts`)

Intelligence-relevant models:

- `BrainProfile` and `BrainItem` (`ai/models/brain.models.ts`). These carry the **only** first-class provenance today: `origin` (USER/IMPORTED/DERIVED/AI_HYPOTHESIS/RESEARCH), `verification`, `sourceLabel/Url/Id`, `verifiedBy/At`. Item kinds include `COMPETITOR` as free text.
- `ResearchReport`, `Strategy` (revision chain), `AnalysisReport`, `Recommendation` (`ai/models/documents.models.ts`). Research findings are `Mixed`, typed by `CLAIM_KINDS` (SOURCED/INTERNAL_DATA/INTERPRETATION/HYPOTHESIS), and sources are embedded per report.
- `PerformanceMetric`, `Campaign/AdGroup/Ad/AdAccount`. **Ads store only `creativeId`**, with no creative text or images.
- `AudienceSegment`, `OptimizationRun/Action/ActionEvent` (`optimization/models.ts`).
- `Lead`, `LeadIdentity`, `Contact`, `Company`, `Deal`, `Pipeline`, `CrmActivity`, …
- `ReportDefinition/Run/Schedule`, `ChatConversation`.
- M11: `ContentItem`, `ContentVersion`, `ContentReview`, `ContentGenerationRun`, `ContentCalendarEntry`, `ContentAsset`, `ContentSettings`.

All organization-scoped models use `tenantGuardPlugin`, and `test/tenant-guard-coverage.test.ts` enforces this.

### 1.5 Background jobs

`apps/api/src/queues/index.ts` (`email`) and `queues/integration-queues.ts`: `google-ads-campaign-sync`, `meta-account/campaign/adset/ad-sync`, `google-ads-performance-sync`, `meta-insights-sync`, `lead-ingestion`, `ai-tasks`, `optimization-actions` (single attempt, state-based recovery), reports. Schedulers: `ai-maintenance` (5 min), `ai-scheduled-refresh` (hourly), `optimization-maintenance`, `report-scheduler`. Workers start from `src/worker.ts` and `integrations/sync/sync-processors.ts`.

There is **no domain-event bus**. Cross-module propagation is pull-based: each consumer re-reads source collections when it builds context.

### 1.6 Content Studio (M11) — real state

- **Committed** (`54bee5a`): `modules/content-studio/{models,context,content.agent,content.service,content-studio.routes,sanitize}.ts`; shared vocabulary, permissions, validators and DTOs; `test/content-studio.test.ts`.
- **Not yet done:** the test file has **never been run**, and its first test contains a placeholder that must be rewritten. There is **no web UI**, no nav entry and no redirects. `apps/web/src/app/(app)/intelligence/creative` and `campaigns/creatives` are still `notFound()` pages. Documentation has not been written.
- `ContentContextBuilder` (`context.ts`) duplicates much of `AiContextService`, and it introduces a **fourth** evidence vocabulary (`CONTEXT_EVIDENCE_TYPES`).

### 1.7 Frontend

Routes live under `apps/web/src/app/(app)`. Sections in `lib/navigation.ts`: Dashboard, Marketing Analytics, Campaigns, CRM, Intelligence (Brain, Research, Strategy, Analytics, Recommendations, Activity, Chat, Optimization, Audience, Advanced), Reports, Workspace. `/dashboard` is a workspace and integration activity page, not an intelligence command center. Legacy routes already redirect: `/ai-insights` and `/intelligence/attribution` go to `/intelligence/advanced`, and `/intelligence/ai-analyst` goes to `/intelligence/chat`.

### 1.8 Tests and docs

339 API test cases across about 33 files in `apps/api/test`, including Redis queue suites, tenant isolation and guard coverage. Browser review scripts with seed fixtures are in `e2e/`. There are 50 docs in `docs/`, most of them per-milestone.

---

## 2. Implemented vs missing

| Capability | Status | Evidence / gap |
|---|---|---|
| Business intelligence (Marketing Brain) | ✅ Implemented | Provenance-aware profile and items, deterministic refresh, AI suggestions |
| Historical campaign performance | ✅ Implemented | Google Ads and Meta metrics down to keyword and search term, with breakdowns |
| CRM and lead intelligence, attribution | ✅ Implemented | Full CRM, attribution service, revenue tools |
| Audience intelligence | ✅ Implemented (paid + CRM) | Segments and breakdown efficiency. No organic or social audience data |
| Research | ✅ Partial | One-off reports (8 types incl. COMPETITORS, MARKET_TRENDS). Findings are not reusable entities, there is no recurring tracking, and live search is optional |
| Competitor intelligence | ❌ Missing | Only free-text `BrainItem` COMPETITOR and ad-hoc research. No competitor entity, no ad monitoring |
| Industry / market trends | ❌ Missing as a capability | Ad-hoc research only. No trend entity, cadence or staleness |
| SEO intelligence | ❌ Missing (organic) | Paid keyword and search-term data exist. No Search Console, keyword volume or SERP data |
| Marketing strategy | ✅ Implemented | Revisions, acceptance workflow, evidence IDs |
| Content strategy | ❌ Missing | Strategy has `campaignThemes` only. No pillars, cadence or briefs |
| Recommendations / optimization | ✅ Implemented | Analysis and strategy recommendations, approved execution with recovery |
| Content generation | 🟡 Backend only (M11) | API and agent exist; UI and test run are pending |
| Content brief | ❌ Missing | Brief is embedded in `ContentItem.inputs` |
| Content publishing | ❌ Missing (by design so far) | Internal calendar only |
| Content performance | ❌ Missing | No organic insights or web analytics integrations |
| Image / video generation | ❌ Missing | `CreativeAssetProvider` interface with an empty registry |
| Marketing Chat (advisor) | ✅ Implemented | Has no tools for competitors, trends, content or SEO yet |
| Unified evidence / provenance | ❌ Fragmented | Four vocabularies (Brain origin+verification, research `CLAIM_KINDS`, chat claim kinds, content `CONTEXT_EVIDENCE_TYPES`) |
| Cross-module events / staleness | ❌ Missing | Pull-only; only `ContextSnapshot` is versioned |
| Central intelligence dashboard | ❌ Missing | `/dashboard` covers workspace activity only |

---

## 3. Proposed unified architecture

Principle: **extend, don't rebuild.** The design adds four horizontal capabilities and plugs existing modules into them.

1. **Evidence and provenance contract** (`packages/shared/src/evidence/`). One vocabulary and one embedded `Provenance` sub-schema, with adapters from the four existing vocabularies.
2. **Intelligence store** (`apps/api/src/modules/intelligence/`). Durable, deduplicated, tenant-scoped entities for things the system currently re-derives or loses: competitors, observed competitor ads, trends, normalized findings, keyword insights, campaign and audience insights.
3. **Unified context service** (`modules/intelligence/context/`). It replaces the parallel builders (`ai/context/context.service.ts` aggregates and `content-studio/context.ts`) with **context packs** per consumer. Packs are versioned by source watermarks and cached in Redis.
4. **Domain events** (outbox + BullMQ `intelligence-events`). Writers emit events, and consumers invalidate caches, mark dependents stale and run deterministic recomputes. **Events never trigger LLM calls on their own.**

```mermaid
flowchart LR
  subgraph Sources
    INT[Ad integrations<br/>Google Ads · Meta Ads]
    CRM[CRM & Leads]
    EXT[External intel<br/>Web search · Meta Ad Library · Search Console · GA4 · organic insights]
    MEM[Members<br/>Brain edits · settings]
  end
  subgraph Owners["System-of-record modules"]
    PERF[performance]
    CRMM[crm / leads]
    BRAIN[ai/brain]
    INTEL[intelligence ★new]
    DOCS[ai/documents<br/>Research · Strategy · Analysis · Recommendation]
    CS[content-studio]
  end
  subgraph Shared
    EV[(Evidence & Provenance ★)]
    OUT[(Domain event outbox ★)]
    CTX[Unified Context Service ★<br/>context packs, cached, versioned]
  end
  ORCH[AI Orchestrator<br/>budgets · permissions · tracking]
  AG[Agents: research · analytics · strategy · content · optimization · chat · brain]
  UI[Command Center · Studios · Chat]

  INT-->PERF; CRM-->CRMM; EXT-->INTEL; MEM-->BRAIN
  PERF & CRMM & BRAIN & INTEL & DOCS & CS --> OUT
  OUT --> CTX
  PERF & CRMM & BRAIN & INTEL & DOCS & CS --> CTX
  CTX --> ORCH --> AG
  AG --> DOCS & INTEL & CS
  DOCS & INTEL & CS & PERF --> UI
  CS -- content performance --> INTEL
  EV -. embedded in .- INTEL & DOCS & CS & BRAIN
```

---

## 4. Agent responsibility map

**Recommendation: no new LLM agents.** Every proposed capability maps onto an existing agent as a new *operation* (task kind), or onto a **deterministic collector**: a non-LLM job that calls an API and writes intelligence entities. This keeps one budget, permission and tracking path.

| Capability | Owner | Type | New task kinds / jobs |
|---|---|---|---|
| Competitor research | `research` agent + collector | LLM synthesis + deterministic | `COMPETITOR_SCAN` (LLM: positioning and messaging from sources); job `competitor-ads-sync` (Meta Ad Library, no LLM) |
| Market trends | `research` agent | LLM + search | `TREND_SCAN` writes `MarketTrend` entities with staleness dates |
| Audience intelligence | `insights/audiences.service` (deterministic) + `analytics` agent | Mostly deterministic | `AUDIENCE_INSIGHT` (LLM narrative only on request) |
| Campaign insight | `analytics` agent | Existing | `ANALYSIS` also persists `CampaignInsight` entities (adapter) |
| SEO intelligence | Collector + `research` agent | Deterministic first | Job `search-console-sync`; `KEYWORD_RESEARCH` op (LLM clustering of real keyword data only) |
| Content strategy | `strategy` agent | LLM | `CONTENT_STRATEGY` (pillars, cadence, channel mix) and `CONTENT_BRIEFS` (brief batch from an accepted strategy) |
| SEO content / social / blog | `content` agent | Existing (M11) | Brief-driven `CONTENT_GENERATE` |
| Image creative | `content` agent (prompt) + `CreativeAssetProvider` (media) | LLM prompt + media API | `ASSET_GENERATE` job (not an LLM task) |
| Video production | `content` agent | LLM | Reel scenes exist; adds a `STORYBOARD` section. Rendering is out of scope until a provider is chosen |
| Marketing advisor | `chat` agent | Existing | New read-only tools: `get_competitors`, `get_trends`, `get_keyword_insights`, `get_content_calendar`, `get_content_performance`, `get_evidence` |
| Optimization | `optimization` agent | Existing | Unchanged. Human approval is still required for execution |

Orchestrator additions:
- `AiTask.parentTaskId` and `workflowId` for **human-gated chains**, for example Strategy accepted → `CONTENT_STRATEGY` → briefs → generation. Each step waits for review; nothing chains past an approval gate automatically.
- **Content-hash idempotency** in addition to the existing per-minute check. For `RESEARCH`, `TREND_SCAN` and `COMPETITOR_SCAN`, the same normalized input within a TTL (default 7 days) returns the existing document unless the member forces a refresh.
- Agents receive context packs (section 5) instead of each building their own context.

---

## 5. Shared data model and ownership

### 5.1 Evidence and provenance contract (new, `packages/shared/src/evidence/`)

```ts
type EvidenceClass =
  | 'VERIFIED_FACT'       // member-verified or system-of-record (CRM, Brain verified)
  | 'PLATFORM_REPORTED'   // ad/organic platform metrics, as reported
  | 'CALCULATION'         // deterministic derivation from the above
  | 'EXTERNAL_SOURCED'    // third-party source with URL and retrieval date
  | 'ESTIMATE'            // model or projection with stated basis
  | 'HYPOTHESIS'          // reasoning without direct support
  | 'AI_SUGGESTION'       // generated proposal awaiting review
  | 'MEMBER_INPUT';       // unverified member-provided text

interface Provenance {
  evidenceClass: EvidenceClass;
  sourceType: 'INTEGRATION' | 'CRM' | 'BRAIN' | 'WEB' | 'AD_LIBRARY' | 'SEARCH_CONSOLE' | 'ANALYTICS' | 'AI' | 'MEMBER';
  sourceRef: { collection: string; id: string } | null;   // internal record
  url: string | null;                                     // external, never model-invented
  title: string | null;
  publishedAt: Date | null;
  retrievedAt: Date;                                      // when we fetched/derived it
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  verification: 'VERIFIED' | 'UNVERIFIED' | 'REJECTED';
  verifiedBy: ObjectId | null; verifiedAt: Date | null;
  supportingEvidenceIds: string[];                        // other Provenance/finding ids
  producedBy: { agentId: AiAgentId; executionId: ObjectId } | null;
  staleAfter: Date | null;
}
```

Adapter mapping (read-time, no data rewrite):

| Existing | → `EvidenceClass` |
|---|---|
| Brain `origin=USER/IMPORTED` + `VERIFIED` | `VERIFIED_FACT` |
| Brain `origin=USER` + `UNVERIFIED` | `MEMBER_INPUT` |
| Brain `origin=DERIVED` | `CALCULATION` |
| Brain `origin=RESEARCH` / research `SOURCED` with URL | `EXTERNAL_SOURCED` |
| Brain `origin=AI_HYPOTHESIS` / research `HYPOTHESIS` / chat `HYPOTHESIS` | `HYPOTHESIS` |
| research `INTERNAL_DATA` | `VERIFIED_FACT` or `PLATFORM_REPORTED` (by tool) |
| research `INTERPRETATION` / chat `CALCULATION` | `CALCULATION` if deterministic, else `HYPOTHESIS` |
| content `APPROVED_PLAN` | `VERIFIED_FACT` (sourceRef = accepted Strategy) |
| strategy `expectedOutcomes.label=ESTIMATE` | `ESTIMATE` |

### 5.2 Shared contracts

| Contract | Storage | Owner module | Key fields (beyond `organizationId`, `provenance`, `version`) | Dedup key |
|---|---|---|---|---|
| **BusinessContext** | Read model (projection) of `BrainProfile` + `BrainItem` | `ai/brain` | profile fields, products, personas, differentiators, guidelines, exclusions, `brainVersion` | — (projection) |
| **CompetitorProfile** | **New** `intelligence.competitors` | `intelligence` | name, domains[], social handles, Ad Library page IDs, positioning, products, `status` (TRACKED/ARCHIVED), linked `BrainItem` | normalized domain or name |
| **CompetitorCampaign** | **New** `intelligence.competitor_ads` | `intelligence` (collector) | competitorId, platform, externalAdId, first/lastSeen, creative text, landing URL, regions, snapshot URL | (platform, externalAdId) |
| **MarketTrend** | **New** `intelligence.trends` | `intelligence` (research op) | topic, direction (RISING/STABLE/DECLINING/UNKNOWN), timeframe, markets[], findingIds[], `staleAfter` | normalized topic + market |
| **ResearchFinding** | **New** `intelligence.findings` (normalized from `ResearchReport.findings`) | `intelligence` | claim, kind, entityRefs (competitor/trend/keyword), sources[], reportId | sha256(normalized claim + source URLs) |
| **AudienceInsight** | **New** `intelligence.audience_insights` (snapshot) | `insights` | segmentRef, metric basis (PLATFORM_REPORTED vs CRM), efficiency index, range | (segment, range) |
| **CampaignInsight** | **New** `intelligence.campaign_insights` | `ai/analytics` | campaignRef, finding, metrics snapshot, range, analysisId | (campaign, finding hash, range) |
| **KeywordInsight** (SEO) | **New** `intelligence.keywords` | `intelligence` (collectors) | keyword, source (SEARCH_CONSOLE/ADS_KEYWORD/ADS_SEARCH_TERM/THIRD_PARTY), clicks, impressions, position, volume (if sourced), intent, cluster | (keyword, source, market) |
| **MarketingStrategy** | Existing `Strategy` | `ai/documents` | unchanged; adds `basedOn: {brainVersion, findingIds, insightIds}` | rootId + revision |
| **ContentStrategy** | Existing `Strategy` with `kind: 'CONTENT'` and `parentStrategyId` | `ai/documents` | pillars[], cadence per platform, channel roles, audience → pillar map | rootId + revision |
| **ContentBrief** | **New** `content_briefs` | `content-studio` | strategyRef, pillar, platform/format, objective, audience, keywords, evidenceIds[], status | — |
| **GeneratedContent** | Existing `ContentItem` | `content-studio` | adds `briefId`; `generation.sources` migrate to `Provenance[]` | — |
| **ContentPerformance** | **New** `content_metrics` (daily rows, shaped like `PerformanceMetric`) | `content-studio` (collector) | contentId, platform, externalPostId, date, reach, impressions, engagements, clicks, sessions, conversions | (contentId, platform, date) |
| **Recommendation** | Existing `Recommendation` | `ai/documents` | `source.type` extends with COMPETITOR/TREND/CONTENT/SEO; `evidence: Provenance[]` | source + title hash |

Rules:
- **One owner writes.** Agents write only through the owner module's service. For example, the research agent calls `IntelligenceService.upsertFinding()` and never writes the collection directly.
- Entities link by reference and are not copied. Context packs denormalize at read time only.
- `BrainItem` with kind `COMPETITOR` becomes a pointer to `CompetitorProfile` (see section 9).

---

## 6. End-to-end data flow

```mermaid
sequenceDiagram
  participant Sync as Integration sync jobs
  participant Coll as Intel collectors (Ad Library, GSC, organic insights)
  participant Own as Owner services
  participant Outbox as Event outbox → intelligence-events
  participant Ctx as Context service (Redis cache)
  participant Orch as Orchestrator
  participant Agent as Agent
  participant User as Member (review)

  Sync->>Own: metrics / campaigns / leads upserted
  Coll->>Own: competitor ads, keywords, content metrics
  Own->>Outbox: performance.synced, crm.changed, intel.updated …
  Outbox->>Ctx: bump watermark → invalidate packs
  Outbox->>Own: mark dependents stale (e.g. Strategy based on brain v3, now v5)
  User->>Orch: "Generate content from brief"
  Orch->>Ctx: get pack(content, brief) → cached or rebuilt
  Orch->>Agent: run with pack (fenced, permission-scoped)
  Agent->>Own: write output through owner service (with Provenance)
  Own->>Outbox: content.generated
  User->>Own: review → approve → (publish via integration, externally confirmed)
  Coll->>Own: content metrics → ContentPerformance
  Own->>Outbox: content.metrics_synced → insights & recommendations (deterministic)
```

**Context packs** (`modules/intelligence/context/packs/*`): `business`, `performance`, `crm` (scope ORG/OWN, as today), `competitors`, `trends`, `audience`, `seo`, `strategy`, `content-history`, `content-performance`. Each pack:
- declares its source collections and a **watermark function** (max `updatedAt` or version per source);
- caches as `ctx:{org}:{pack}:{paramsHash}:{watermark}` in Redis (TTL 1 h) and falls back to compute when Redis is absent;
- returns `{ items: ContextItem[] (with Provenance), availability, version }`. Its contextVersion is what M11 already stores on content.

**Cost controls on repeated LLM calls:**
- Packs are deterministic, so they cost no LLM calls.
- Content-hash idempotency (section 4) applies to research-type tasks.
- Web search results are cached per org and normalized query for 24 h.
- Section regeneration (M11) already sends only one section.
- Prompt caching applies where the provider supports it. The static system preamble and the pack block go first.
- Events never auto-run LLM tasks. Scheduled LLM work (for example a weekly trend refresh) is opt-in per org and counts against the existing budgets.

---

## 7. API and event integration plan

### 7.1 New and extended endpoints (all `/api/v1`, Zod plus `requirePermission`, tenant from server)

| Route | Purpose | Permission |
|---|---|---|
| `GET/POST/PATCH /intelligence/competitors[/:id]`, `POST …/:id/scan` | Competitor CRUD; scan runs a `COMPETITOR_SCAN` task | `intel:read` / `intel:manage` / `ai:use` |
| `GET /intelligence/competitors/:id/ads` | Observed ads (Ad Library) | `intel:read` |
| `GET /intelligence/trends`, `POST /intelligence/trends/scan` | Trends | `intel:read` / `ai:use` |
| `GET /intelligence/findings?entity=` | Normalized findings | `intel:read` |
| `GET /intelligence/keywords`, `POST /intelligence/keywords/research` | SEO keyword insights | `intel:read` / `ai:use` |
| `GET /intelligence/evidence/:id` | Resolve provenance for "why?" panels | inherits from the owning record |
| `GET /intelligence/context-status` | Pack availability and freshness (powers onboarding and Command Center) | `ai:read` |
| `POST /ai/strategies/:id/content-strategy`, `POST /ai/strategies/:id/briefs` | Content strategy and brief batch | `ai:use` + `content:create` |
| `GET/POST/PATCH /content-studio/briefs[/:id]`, `POST …/:id/generate` | Briefs | `content:*` |
| `POST /content-studio/items/:id/publish` | Publish through a connected integration (approved items only; status becomes `PUBLISHED` only after the platform confirms) | new `content:publish` |
| `GET /content-studio/performance` | Real `ContentPerformance` | `content:performance_read` |
| `GET /dashboard/command-center` | Journey status, top recommendations with evidence, upcoming content, freshness | `dashboard` read perms, filtered per section |

New integration providers plug into the existing OAuth and credential vault framework (`integrations/providers/registry.ts`): `META_ORGANIC` (Instagram/Facebook insights and publishing), `SEARCH_CONSOLE`, `GA4`, `LINKEDIN`, `WORDPRESS`. Meta Ad Library and keyword data providers use server-side API keys or tokens in `.env`, documented with placeholders in `.env.example` only.

New permissions: `intel:read`, `intel:manage`, `content:publish`. Role mapping follows `role-permissions.ts`: Owner/Admin get all; Marketing Manager gets all; Marketing Analyst gets `intel:read`/`intel:manage`; Sales Manager and Viewer get `intel:read`; Sales Rep gets none.

### 7.2 Domain events

`DomainEvent` collection (org-scoped, append-only, `tenantGuardPlugin`, TTL 30 days). It is written **in the same operation** as the state change (best-effort outbox), then relayed to the BullMQ `intelligence-events` queue by a relay job every few seconds. If Redis is unavailable, the relay runs in-process.

| Event | Emitted by | Consumers (deterministic) |
|---|---|---|
| `performance.synced {accountId, range}` | performance sync | invalidate `performance`/`audience` packs; recompute `AudienceInsight`; alerts |
| `crm.changed {kind}` (debounced) | crm/leads | invalidate `crm` pack; ContextSnapshot staleness |
| `brain.updated {version}` | brain service | invalidate `business`; flag strategies and briefs built on older versions |
| `research.accepted {id}` | documents | normalize findings → `ResearchFinding`; link to competitors and trends |
| `intel.competitor_ads_synced`, `intel.keywords_synced` | collectors | invalidate packs; "new competitor activity" notification |
| `strategy.accepted {id}` | documents | enable "Create content strategy"; Command Center step |
| `content.approved / scheduled / published` | content-studio | calendar, Command Center, publish queue |
| `content.metrics_synced {contentId}` | collector | `content-performance` pack; deterministic recommendations (e.g. underperforming pillar) |

Staleness is surfaced in the UI ("Built on Brain v3 — 2 updates since") and never auto-regenerates.

---

## 8. Frontend navigation and user journey

Keep every existing URL and only regroup the navigation into the journey (`apps/web/src/lib/navigation.ts`):

| Journey step | Nav section | Routes (★ new) |
|---|---|---|
| Home | **Command Center** | `/dashboard` (rebuilt: journey progress, freshness, top evidence-backed recommendations, upcoming content). Workspace activity moves to `/workspace/activity` ★ |
| Understand business | Understand | `/intelligence/brain`, `/workspace/integrations` |
| Research market | Research | `/intelligence/research`, `/intelligence/competitors` ★, `/intelligence/trends` ★, `/intelligence/seo` ★ |
| Analyse performance | Analyse | `/marketing-analytics`, `/campaigns/*`, `/intelligence/analytics`, `/intelligence/audience`, `/intelligence/advanced`, `/crm/*` |
| Develop strategy | Plan | `/intelligence/strategy`, `/intelligence/recommendations`, `/intelligence/optimization` |
| Generate → Review → Publish | Create | `/content-studio`, `/calendar`, `/social`, `/instagram`, `/blog`, `/library`, `/content-studio/briefs` ★ |
| Measure → Improve | Measure | `/performance` (content), `/reports`, `/reports/scheduled` |
| Ask | Chat | `/intelligence/chat` (global "Ask" button) |

Shared UX components:
- **EvidenceDrawer** ("Why am I seeing this?"): opens from any recommendation, finding, strategy section or content claim. It lists `Provenance` with evidence-class badges, retrieval dates, source links and verification state.
- **FreshnessBadge** shows pack watermark age and the "based on older data" warning.
- **NextStep** card: every page ends with the next journey action (for example Strategy accepted → "Plan content from this strategy").
- **Provider-paused banner** (from M11) is shown wherever an action needs AI.

---

## 9. Migration and backward compatibility

- **Additive only.** New collections, new optional fields and new routes. No existing endpoint changes shape; new DTO fields are optional. API stays `/v1`.
- **Read-time adapters first** (section 5.1) and backfills second. Backfill scripts go in `apps/api/src/scripts/`, are idempotent, org-batched and resumable:
  1. `ResearchReport.findings` → `ResearchFinding`. Originals stay untouched.
  2. `BrainItem(kind=COMPETITOR)` → `CompetitorProfile`, with `BrainItem.attributes.competitorId` back-reference. The Brain UI keeps showing them.
  3. `ContentItem.generation.sources` (`StoredSource`) → `Provenance` via adapter. No rewrite.
- **Feature flags per organization** in `AiSettings` (`intelligence.competitors`, `intelligence.seo`, `content.publishing`), off by default and enabled by Owner/Admin.
- **Context service swap**: `AiContextService` and `ContentContextBuilder` become thin facades over packs. Existing agent tests must pass unchanged before the old code is removed.
- **Indexes** go through `db:sync-indexes`. `tenant-guard-coverage.test.ts` automatically covers new models.
- **Navigation regroup** keeps URLs; `lib.test.ts` nav expectations are updated. Any retired route gets a permanent redirect in `next.config.ts`.

---

## 10. Implementation milestones

```mermaid
flowchart LR
  M11[M11 finish:<br/>Content Studio UI + tests] --> M12
  M12[M12 Evidence, context packs,<br/>events, cache] --> M13[M13 Competitor &<br/>trend intelligence]
  M12 --> M14[M14 SEO intelligence]
  M12 --> M15[M15 Content strategy & briefs]
  M11 --> M15
  M13 -.-> M15
  M14 -.-> M15
  M15 --> M16[M16 Publishing &<br/>content performance]
  M11 --> M17[M17 Creative assets]
  M13 & M14 & M16 --> M18[M18 Command Center,<br/>journey nav, advisor tools,<br/>feedback loop]
```

| # | Scope | Depends on | External requirements |
|---|---|---|---|
| **M11 (finish)** | Run and fix `content-studio.test.ts`; web UI (overview, social/Instagram/blog studios, editor, calendar, library, performance, settings); nav; redirects for `/intelligence/creative`; docs; browser review | — | None (test provider) |
| **M12** | `Provenance` contract and adapters; `modules/intelligence` skeleton; context packs and Redis cache; outbox, relay and `intelligence-events`; content-hash idempotency; EvidenceDrawer; migrate both context builders to packs | M11 | None |
| **M13** | CompetitorProfile (+ Brain migration), `competitor-ads-sync` (Meta Ad Library), `COMPETITOR_SCAN`, `TREND_SCAN`, MarketTrend, finding normalization; UI `/intelligence/competitors`, `/trends`; chat tools | M12 | Meta Ad Library access; web search key (Tavily/Brave) for sourced scans |
| **M14** | `SEARCH_CONSOLE` integration and `search-console-sync`; KeywordInsight from GSC plus existing Ads keyword/search-term metrics; optional keyword-volume provider; `KEYWORD_RESEARCH`; `/intelligence/seo`; SEO pack consumed by blog generation | M12 | Google Search Console OAuth scope; optional DataForSEO / Keyword Planner |
| **M15** | `CONTENT_STRATEGY`, `CONTENT_BRIEFS`, ContentBrief, brief-driven generation, calendar from cadence and strategy, workflow chaining with approval gates | M11, M12 (M13/M14 enrich) | None |
| **M16** | `META_ORGANIC`, `LINKEDIN`, `WORDPRESS`, `GA4` integrations; publish with approval and external confirmation (`PUBLISHED` only on platform ack); ContentPerformance sync; real `/performance` | M11, M15 | Meta app review (`instagram_content_publish`, `instagram_manage_insights`, `pages_read_engagement`…), LinkedIn Community Management API approval, GA4 property access |
| **M17** | `CreativeAssetProvider` implementation(s), object storage, asset moderation and retention, `ASSET_GENERATE` jobs | M11 | Image/video generation API; S3-compatible storage |
| **M18** | Command Center, journey navigation, NextStep and freshness UX, advisor tools for all packs, deterministic feedback (content performance → recommendations, Brain suggestions as `AI_SUGGESTION` pending review) | M13, M14, M16 | None |

---

## 11. Risks, external APIs and operating costs

### 11.1 Key risks

| Risk | Mitigation |
|---|---|
| Hallucinated competitor, trend or SEO facts | Only `EXTERNAL_SOURCED` with retrieved URL can carry numbers; model output can't add URLs (pattern already in M11 `blogBody`); unsourced claims downgrade to `HYPOTHESIS` |
| Meta Ad Library coverage: outside the EU/UK, the API returns mainly political/social-issue ads | Treat coverage per market as a known limitation in the UI; don't infer "competitor isn't advertising" from absence |
| Platform approval lead time (Meta app review, LinkedIn partner access) blocks M16 | Start reviews early; ship M16 per platform; keep internal calendar as fallback |
| Context duplication drift during the M12 migration | Facade first, parity tests, then delete old builders |
| LLM cost growth from new scans | Content-hash idempotency, opt-in schedules, existing budgets per org and agent |
| Event storms after large syncs | Debounce per org/pack; events only invalidate and do deterministic recompute |
| Cross-tenant leakage via cache keys | Org ID in every key, tenant-guarded models, isolation tests for packs and events |
| Publishing mistakes | `content:publish` permission, approved-only, explicit confirm dialog, audit, `PUBLISHED` only on platform acknowledgement |
| Copyright and brand risk in generated media | Prompt-only by default; moderation; human approval before use |

### 11.2 External APIs

Verify current terms and pricing before committing; they change often.

| API | Use | Access requirement | Cost model |
|---|---|---|---|
| Anthropic / OpenAI / Gemini | All LLM operations (already integrated) | API key in `.env` | Per token |
| Tavily or Brave Search | Sourced research, competitor and trend scans (already integrated) | API key | Per query, free tier then paid |
| Meta Ad Library API | Competitor ads | Meta developer app + identity verification | Free |
| Google Search Console API | Organic queries, pages, positions | OAuth per property | Free (quotas) |
| Google Ads KeywordPlanIdeaService | Keyword volume | Google Ads API access (a level that includes keyword planning) | Free with Ads access |
| DataForSEO / Semrush (optional) | Volumes, difficulty, SERP | Account + key | Pay-per-request or subscription |
| Google Trends | Trend signal | No broadly available official API (limited alpha); otherwise third-party | Varies |
| Instagram/Facebook Graph API | Organic insights, publishing | Meta app review for listed permissions | Free |
| LinkedIn Marketing / Community Management API | Page posts and analytics | Partner program approval | Free once approved |
| X API | Posts and analytics | Paid tier | Monthly subscription |
| GA4 Data API | Blog sessions and conversions | OAuth to property | Free (quotas) |
| WordPress REST API | Blog publishing | Application password / OAuth per site | Free |
| Image / video generation API | M17 media | Provider key | Per image or per second of video |
| S3-compatible storage | M17 assets | Bucket + credentials | Storage + egress |

### 11.3 Estimated LLM operating cost per organization

These are assumptions, not measurements. Prices from Anthropic's current list: Sonnet 5.5 at $2 input / $10 output per million tokens; Haiku 5.5 at $0.10 / $0.50 (≤100K-token prompts). Token sizes come from agent `limits` (for example the content agent: about 14K input, up to 8K output). Output includes thinking tokens.

| Operation | Tokens per run (in / out) | Sonnet 5.5 cost | Runs per month (active org) | Monthly |
|---|---|---|---|---|
| Social post generation | 14K / 6K | ≈ $0.09 | 60 | ≈ $5.40 |
| Blog article | 16K / 10K | ≈ $0.13 | 8 | ≈ $1.04 |
| Section regeneration / variations | 10K / 2K | ≈ $0.04 | 80 | ≈ $3.20 |
| Research / competitor / trend scan (multi-call) | 40K / 8K | ≈ $0.16 | 12 | ≈ $1.92 |
| Strategy / content strategy | 30K / 10K | ≈ $0.16 | 3 | ≈ $0.48 |
| Analysis | 25K / 6K | ≈ $0.11 | 8 | ≈ $0.88 |
| Chat message (tool rounds) | 10K / 1.5K | ≈ $0.035 | 300 | ≈ $10.50 |
| **Total** | | | | **≈ $23 per active org per month** |

Routing extraction and classification steps (finding normalization, keyword clustering) to Haiku 5.5 costs fractions of a cent per run. Prompt caching of the static preamble and context pack reduces input cost further on repeated runs. Web search adds roughly 5–15 queries per scan, at the provider's per-query price. Media generation (M17) is likely to dominate costs if enabled, so it should be budgeted separately with its own per-org cap.

---

## 12. Testing and acceptance criteria

**Cross-cutting (every milestone):**
- Typecheck, lint, unit, API and Redis queue suites, build, `npm audit` and `db:sync-indexes` all pass.
- Every new org-scoped model is covered by `tenant-guard-coverage.test.ts`. Isolation tests show org B cannot read org A's competitors, packs, events, briefs or metrics.
- RBAC tests run per role for every new route, including that Sales Rep has no access.
- With providers paused, AI actions return 409 with a reason, nothing is fabricated, and deterministic features still work.
- Prompt-injection tests confirm that member, web and competitor-ad text is fenced and instruction-like text is neutralized.
- Audit entries exist for every write.
- A browser review covers roles, mobile and dark mode, redirects and the paused state, using isolated review DB fixtures that are deleted afterwards.

**Per capability:**

| Area | Acceptance criteria |
|---|---|
| Evidence (M12) | Adapters map all four legacy vocabularies (table tests). Every recommendation, finding and content claim resolves through `/intelligence/evidence/:id`. Numbers without `EXTERNAL_SOURCED`/`VERIFIED_FACT`/`PLATFORM_REPORTED`/`CALCULATION` provenance are rejected or downgraded |
| Context packs (M12) | Parity: existing agent tests pass unchanged on packs. A cache hit avoids DB recompute. A watermark change invalidates the pack. No cross-org key reuse |
| Events (M12) | Outbox relay is at-least-once with idempotent consumers. A Redis outage falls back to in-process relay. No event triggers an LLM task |
| Idempotency (M12) | Same research input within TTL returns the existing report with zero provider calls (asserted via the test provider call count) |
| Competitors/trends (M13) | Ad Library sync dedups by external ad ID; first/last seen update correctly; scans cite only fetched URLs; coverage limitation shown |
| SEO (M14) | GSC rows are stored with source and retrieval date. Volumes are shown only when sourced. Blog SEO checklist uses real keyword data when available |
| Content strategy and briefs (M15) | Briefs carry evidence IDs. Generation from a brief records the brief and pack versions. Chains stop at every approval gate |
| Publishing and performance (M16) | Only APPROVED or SCHEDULED items with `content:publish` can publish. Status becomes `PUBLISHED` only after platform acknowledgement. Failures are retried safely without duplicate posts (idempotency key per platform). Metrics are stored daily and shown as platform-reported |
| Assets (M17) | Generation is refused without a provider. Assets stay org-private, moderated, and are deleted on retention |
| Command Center (M18) | No fabricated stats: every tile traces to a pack or record. Each recommendation shows its evidence and a next action. Freshness is visible |
