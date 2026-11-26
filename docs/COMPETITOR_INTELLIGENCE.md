# Competitor Intelligence and Meta Ads Library (Discover phase)

Implementation report and setup guide. Status: **implemented and verified with mocked Meta responses; not verified against the live Meta API** (no Meta token was available — see section 9).

## 1. Executive summary

The Discover phase now has a competitor-intelligence workspace (shown on `/workflow/discover`):

- **Discover** competitors from live public sources and the business's own Marketing Brain, with a reason and cited sources for each. Suggestions are never researched until a member confirms them.
- **Manage** the list: add manually, confirm, reject, correct, classify (direct / indirect / aspirational), and find the Facebook page id by name. Duplicates are refused by name and by website domain.
- **Collect** the public ads of confirmed competitors from the official Meta Ad Library API in a background job: paginated, paced, retried, resumable, de-duplicated, with change detection and weekly refresh.
- **Explore** the ads: filters, search, sort, gallery/list, ad detail, compare selected ads, compare competitors.
- **Analyse** the ads with the existing AI orchestrator. Every finding keeps its layer (observed → interpretation → hypothesis → recommendation), links to the ads behind it, and has a confidence capped by data coverage.
- **Share** the result with Analyse, Strategise and Create through the existing intelligence-context services.

Nothing is mocked in the product: with no Meta token the workspace shows a clear "not connected" state and ad collection is disabled. No fake ads exist anywhere.

## 2. Existing architecture inspected (and reused)

| Area | What existed | Reused / changed |
| --- | --- | --- |
| Competitors | `Competitor`, append-only `CompetitorSnapshot`, `/intelligence/competitors` routes, `COMPETITOR_SCAN` web scan, single-page `ads_archive` sync | Kept. `Competitor` extended; ad sync replaced by the collection pipeline; web scan untouched |
| AI | Orchestrator, research agent, budgets, audit, `fenceUntrusted`, `run.structured` | Two new task kinds on the research agent (`COMPETITOR_DISCOVERY`, `COMPETITOR_ANALYSIS`) |
| Jobs | BullMQ `IntegrationQueues`, worker, scheduler queue | New queue `competitor-ad-collection` and a 30-minute scheduler tick |
| Credentials | `adLibrary` service key (dashboard-managed or `META_AD_LIBRARY_ACCESS_TOKEN`) | Reused unchanged |
| Tenancy | `tenantGuardPlugin` on every model, `organizationId` from the session | All new models use it |
| Downstream | `IntelligenceContextService` (Content Studio), `intelligenceEvidence` (strategy evidence), tool registry (`get_competitor_intelligence`) | Extended with a `COMPETITORS` source and ad-analysis evidence |
| UI | Workflow stage panels, `useApi`, `TaskProgress`, UI primitives | New feature folder, mounted in Discover |

## 3. Architecture and data flow

```
Member ── discover ──▶ AI task COMPETITOR_DISCOVERY ──▶ Competitor (SUGGESTED, evidence, reason)
Member ── confirm ───▶ Competitor (CONFIRMED) ──▶ AdCollectionRun (QUEUED) ──▶ BullMQ ──▶ worker
worker: provider.fetchPage (cursor loop, paced, retried) ──▶ CompetitorAd (upsert, dedupe, revisions)
                                                        └──▶ AdCollectionRun progress / cursor
                                                        └──▶ CompetitorSnapshot(AD_LIBRARY) summary + event
Member ── analyse ──▶ AI task COMPETITOR_ANALYSIS ──▶ validate ──▶ CompetitorAnalysis
Analysis ──▶ competitorContextItems() ──▶ Content Studio context · strategy evidence · chat/strategy tool
```

Provider seam: `AdLibraryProvider` (`fetchPage`, `searchPages`) in `ad-library.ts`. The collection pipeline depends only on it, so an approved alternative source can be added without touching collection, storage, analysis or UI.

## 4. Database changes

All collections carry `organizationId` and the tenant guard. No data migration is required: new `Competitor` fields have defaults (existing competitors become `CONFIRMED`, `DIRECT`, `MANUAL`). **In production `autoIndex` is off, so run `npm run db:sync-indexes -w @mp/api` before rolling out the worker and API** (see `docs/DEPLOYMENT.md`). This matters for correctness, not just speed: ad de-duplication and the one-active-run-per-competitor guard rely on the unique indexes.

| Collection | Purpose | Key indexes |
| --- | --- | --- |
| `competitors` (extended) | + `discoveryStatus`, `classification`, `origin`, `discoveryReason`, `discoveryEvidence`, `positioning`, `confirmedAt` | `(org, discoveryStatus, status)`, `(org, domains)`, existing unique `(org, normalizedName)` |
| `competitorads` | One public ad; **unique `(org, source, externalId)`** for dedupe; `contentHash`, bounded `revisions` (10), `firstSeenAt`/`lastSeenAt` | `(org, competitorId, startedAt)`, `(org, competitorId, isActive)`, `(org, firstSeenAt)`, `(org, platforms)`, `lastSeenAt` |
| `adcollectionruns` | Progress, counts, resumable `cursor`, status, notes. **Partial unique `(org, competitorId, activeKey)`** → at most one queued/running run per competitor | `(org, competitorId, createdAt)`, TTL 365 days |
| `competitoranalyses` | Findings with layer/theme/confidence/ad ids, deterministic stats, coverage, limitations, hypotheses | `(org, competitorId, generatedAt)`; last 5 per scope kept |

**Retention:** ads not seen for 540 days are deleted by the scheduler; runs expire after 365 days; ad history is limited to 10 revisions per ad (previous copy truncated to 500 characters). Media files are **not stored** (the API provides none), so no media duplication exists.

## 5. Backend / API changes

New routes under `/api/v1/intelligence` (tenant from the session; read = `intelligence:read`, change = `intelligence:manage`, AI = `ai:use`):

| Route | Purpose |
| --- | --- |
| `GET /competitor-intel/overview` | Counts, capabilities, freshness, runs, latest analysis, completion checklist |
| `GET /competitor-intel/ads` · `/ads/:id` | Explorer: `competitorIds,q,status,platform,format,from,to,sort,order,page,limit` · detail |
| `GET /competitor-intel/runs` · `/compare` · `/analysis` | Run history, competitor comparison, latest analysis |
| `GET /competitor-intel/pages?term&countries` | Find Facebook page ids by name (manage) |
| `POST /competitor-intel/discover` · `/analyze` | Start AI discovery / analysis (202 + task id) |
| `POST /competitors/:id/ads` · `/ads/resume` | Start or resume collection (202; returns the existing run if one is active) |
| `PATCH /competitors/:id` | Now also `classification` and `discoveryStatus` (confirm/reject) |

New audit actions: `competitor_discover`, `competitor_review`, `ad_collection`, `competitor_analyze`. Rate limits: the existing 6/min/member scan limiter, 6 collections per competitor per day, 5 analyses per scope per day.

## 6. Frontend changes

`apps/web/src/features/intelligence/competitor-intel/` (`workspace.tsx`, `ads.tsx`, `analysis.tsx`, `hooks.ts`), mounted in `DiscoverPanels`. `competitors.tsx` gained classification, a "Find page" helper and a link to Discover. States covered: loading, empty, partial, failed, running (live progress, 3 s polling while a run is active), complete, and "not connected". Unavailable data is labelled ("Not available from the Ad Library"), never blank or estimated.

## 7. Meta Ads Library integration method

Official Graph API `GET /{version}/ads_archive` using one access token (existing `adLibrary` credential). No scraping, no browser automation, no bypass of access controls. Pagination follows `paging.next` + `paging.cursors.after`, up to 30 pages × 100 ads per run with a 400 ms pause between pages. Errors are classified from Meta codes: rate limit (4, 17, 32, 613, 80004 → retry with exponential backoff, then resumable *partial*), transient (1, 2, 5xx → retry), auth (190), permission (10, 200, 403), invalid.

**Secret handling:** Meta embeds the access token in `ad_snapshot_url`. The provider strips credential-like query parameters (and drops non-https URLs) before anything is stored or returned; tested. Tokens never appear in run errors, logs, prompts or API responses.

## 8. Verified capabilities (what the code can do) and 9. what is **not** verified

Verified by automated tests with mocked Meta responses: field mapping, cursor pagination, de-duplication across pages and runs, change/stop detection, retry/backoff, partial + resume, overlap prevention, scheduler selection, error classification, token stripping.

**Not verified against the live API.** No Meta token was configured, so the field list and error codes follow Meta's published reference and were not exercised against Meta. Requested fields: `id, page_id, page_name, ad_creation_time, ad_creative_bodies, ad_creative_link_titles, ad_creative_link_descriptions, ad_creative_link_captions, ad_delivery_start_time, ad_delivery_stop_time, publisher_platforms, languages, bylines, ad_snapshot_url`. If Meta rejects a field for your app/version, collection fails with Meta's message; adjust `FIELDS` in `ad-library.ts`. Meta documents no rate limit for this endpoint, so none is assumed beyond the self-imposed pacing. Use *Settings → Integrations → Meta Ad Library → Test* first.

## 10. Limitations of the competitor data (important)

- **Coverage is decided by Meta.** Ads that did not reach the EU/UK are returned only if they concern social issues, elections or politics. A competitor advertising only in India or the US will usually show **no ads**. Empty results never mean "not advertising".
- **No creative media.** The API provides no image/video files, only a Meta-hosted snapshot page. The gallery therefore shows text cards and an "open the creative on Meta" link; it never embeds Meta pages.
- **Not exposed, therefore never shown or inferred:** creative format, call-to-action, exact landing URL (only the link-caption domain shown on the ad), spend, impressions, reach, CTR, conversions, ROAS, targeting, revenue. The UI and analysis say so explicitly.
- Ad longevity is displayed as dates only and is never presented as effectiveness.
- Discovery depends on a configured web-search provider; without one, add competitors manually.

## 11. AI analysis and recommendation logic

*Discovery* (`competitor-intel.agent.ts`): queries are built from Marketing Brain products/markets; the model must cite retrieved source ids. A suggestion is **dropped** unless a cited source's text contains the business name; a website is kept **only if its domain appears in a cited source** (otherwise stored as empty); duplicates by name/domain, rejected competitors and unsupported names are skipped; at most 20 suggestions can be pending.

*Analysis*: up to 120 most recent ads are numbered `A1…`; text is fenced as untrusted data. Output is validated in code: observed/interpretation findings need valid ad references (else discarded); performance/effectiveness claims about competitors are discarded; `HIGH` needs ≥ 3 supporting ads; fewer than 8 ads caps everything at `LOW`; opportunity findings carry a "limited dataset" limitation. Deterministic statistics (counts by platform/language/domain/month, repeated headlines) are computed without AI. Hypotheses are stored with the metric to watch.

## 12. Downstream workflow integration

| Phase | How the intelligence is used |
| --- | --- |
| Analyse | `intelligenceEvidence` adds citable `K` evidence (observed findings with ad links; interpretations labelled as AI output) |
| Strategise | Same evidence plus `get_competitor_intelligence` is now an allowed tool of the Strategy agent (profiles, ad counts, analysis, hypotheses) |
| Create | Content Studio's context gains a `COMPETITORS` source; the content prompt forbids copying competitor copy, creatives, offers or logos |
| Execute | No change: nothing launches automatically; competitor-informed strategies flow through the existing approval-gated plans |
| Measure / Learn | Hypotheses (`hypotheses[]` with `metricToWatch`) are stored and exposed to chat/strategy tools. **Automatic comparison of own results with these hypotheses is not built**; it is a follow-up |

## 13. Security and tenant isolation

Every query includes `organizationId` from the authenticated tenant; the tenant-guard plugin rejects any query without it (cross-tenant scheduler queries opt out explicitly and re-scope by each document's own organization). Tested: another organization gets 404/empty for ads, runs, compare and analysis, and cannot start collection. Viewers can read but not manage, discover, collect or analyse. Competitor text is untrusted: fenced in prompts, never executed, rendered as plain text in the UI. Source links open with `rel="noopener noreferrer nofollow"`.

## 14. Background jobs and orchestration

Queue `competitor-ad-collection` (concurrency 2, 20-minute lock). One job per run, identifiers only; the run is claimed atomically (`QUEUED → RUNNING`). The scheduler (`competitor-ads-scheduler`, every 30 minutes) queues refreshes for confirmed competitors with a page id not collected in 7 days (a failed competitor is retried at most daily), re-queues interrupted runs (up to 3 attempts, resuming from the stored cursor) and applies retention. Without Redis (development) runs execute in-process.

## 15–16. Tests and results

`apps/api/test/competitor-intel.test.ts` (17 tests) plus the updated `intelligence.test.ts`.

| Check | Result |
| --- | --- |
| API test suite (full) | 520 passed, 24 skipped (Redis suites). One unrelated test timed out once under full-suite load and passed alone (known flake) |
| Lint (`eslint --max-warnings=0`) | clean |
| Typecheck (all workspaces) | clean |
| Web unit tests | 27 passed |
| `npm run build` (API + Next.js) | succeeded |

**Not performed:** live Meta API calls, Redis/BullMQ integration run of the new queue, live AI-provider runs, and visual/responsive browser testing of the new UI (it type-checks and builds; layouts use the existing responsive grid and wrapping patterns but were not viewed in a browser).

## 17. Files

Created: `apps/api/src/modules/intelligence/{ad-collection.service,ad-stats,competitor-context,competitor-intel.agent,competitor-intel.service}.ts`, `apps/api/test/competitor-intel.test.ts`, `apps/web/src/features/intelligence/competitor-intel/*`, this document.
Modified (this feature): `intelligence/{ad-library,models,intelligence.service,intelligence.routes,scans,strategy-evidence}.ts`, `ai/agents/{agent,research.agent,strategy.agent}.ts`, `ai/context/intelligence-context.service.ts`, `ai/runtime/orchestrator.ts`, `ai/tools/registry.ts`, `content-studio/content.agent.ts`, `queues/integration-queues.ts`, `integrations/sync/sync-processors.ts`, `worker.ts`, `models.ts`, `packages/{shared,types,validators}`, `intelligence.test.ts`, `features/intelligence/competitors.tsx`, `features/workflow/stage-panels.tsx`.

## 18. Remaining limitations / incomplete work

- Live Meta verification and a Redis queue integration test are outstanding.
- No creative media or format/CTA/landing-URL data (source limitation). A different permitted source (for example Meta Content Library access or an approved vendor) could be added behind `AdLibraryProvider`; none is implemented and no unofficial scraping fallback exists by design.
- Measure/Learn comparison of own results against stored hypotheses is not automated.
- The workflow stage badge for Discover still derives from the command-center summary; the detailed completion state is in the Discover workspace.
- Per-competitor analysis is supported by the API (`competitorId`) but the UI runs the market-wide analysis only.

---

# Required configuration and setup

## What works without any configuration

Adding, editing, confirming and rejecting competitors manually; duplicate prevention; the existing public-web scan if a search provider is configured; the workspace, with clear "not connected" states.

## What needs configuration

| Capability | Needs |
| --- | --- |
| Automatic discovery | An AI provider and a web search provider (*Settings → Integrations*; see `docs/AI_PROVIDER_CONFIGURATION.md`) and a filled Marketing Brain (products/markets) |
| Ad collection, page search | A Meta Ad Library access token (below), Redis + the worker process for background/scheduled runs |
| Ad analysis | AI provider + at least one collected ad |

## Meta Ad Library access (manual approval involved)

1. Go to <https://developers.facebook.com> and sign in with a Facebook account; register as a developer.
2. **Confirm your identity** at <https://www.facebook.com/ID> (Meta requires this for Ad Library API access; approval is by Meta and can take time).
3. Create an app (*My Apps → Create App*, any type), then add the **Ad Library API** product if offered, following Meta's guide: <https://www.facebook.com/ads/library/api>.
4. Generate an access token (Graph API Explorer: <https://developers.facebook.com/tools/explorer>). Explorer tokens are short-lived; for production exchange it for a long-lived token or use a system-user token, per Meta's current documentation.
5. Store it **either**:
   - in the dashboard: *Settings → Integrations → Meta Ad Library → Access token* (stored encrypted, per organization), then press *Test*; **or**
   - as a deployment default in `.env`:

```bash
META_AD_LIBRARY_ACCESS_TOKEN=<your-ad-library-token>   # placeholder, never commit a real token
META_GRAPH_API_VERSION=v26.0                          # optional, shared with the Meta Ads integration
```

No other environment variable is new. No data migration is required, but in production run `npm run db:sync-indexes -w @mp/api` first (unique indexes enforce ad de-duplication and prevent overlapping runs).

## Redis, worker, cron

- `REDIS_URL` must be set and `npm run start:worker` (or `dev:worker`) running; ad collection and the weekly refresh run in the worker. The scheduler registers itself on worker start-up (`competitor-ads-scheduler`, every 30 minutes). No external cron is needed.
- Without Redis the API runs collections in-process (development only).

## Verify the integration

1. *Settings → Integrations → Meta Ad Library → Test*: expect "The Ad Library accepted the token."
2. In Discover: add (or confirm) a competitor, open **Edit → Find page**, pick the page, set countries (e.g. `GB`), save.
3. Press **Collect ads**; watch *Collection status*. Then open **Ads and creatives**.
4. Press **Analyse competitor ads** once ads exist.

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| "Meta Ad Library not connected" | No token saved; add it as above |
| "The token is invalid or expired" (code 190) | Replace the token |
| "…may not have Ad Library API access (identity verification is required)" (code 10/200/403) | Complete identity verification / app setup; wait for Meta approval |
| Run **Failed** with a field error (code 100) | Meta rejected a requested field for your app/version; adjust `FIELDS` in `ad-library.ts` |
| Run **Partial** with a rate-limit message | Meta throttled the app; press **Resume** later (cursor is kept) |
| Run succeeded with 0 ads | Normal outside the EU/UK for commercial ads; see section 10 |
| "Find page" returns nothing | The name matched no exposed ads; try other spellings, add countries, or paste the page id |
| Discovery button disabled | No web-search or AI provider configured |
| Runs stay *Queued* | Worker not running or Redis down (`npm run dev:worker`) |

## What cannot be accessed because of external restrictions

Creative media files, call-to-action, exact landing URLs, and all spend/reach/performance/targeting data for ordinary commercial ads; any ad outside Meta's exposed scope (non-EU/UK commercial ads).
