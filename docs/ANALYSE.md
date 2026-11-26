# Analyse stage: functional and UX redesign

Route: `/workflow/analyse`. Code: `apps/api/src/modules/intelligence/analyse/`, `apps/web/src/features/analyse/`.

**Verification status in one line:** logic, accuracy rules, tenant isolation, permissions and the analysis life cycle are tested against seeded data and a scripted AI provider. Nothing was run against live Google Ads, live Meta Ads, a live AI provider or a browser. See section 9.

## 1. Root causes of the empty page

The data pipeline underneath was largely sound (the Advanced Analytics funnel already joins platform metrics with CRM outcomes correctly). The page was empty because of how the stage used it:

| # | Cause | Effect |
|---|---|---|
| 1 | `CampaignIntelligenceService.available` only checked permissions, never whether data existed. | An organization with no connected account, no spend, or a failed sync was "available" with an empty summary: every figure showed `—` and the findings list said "No notable changes between the two periods", which reads as a result when it was an absence. |
| 2 | The summary showed `crmLeads` from campaign-attributed leads only, and rendered `null` as `—`. | CRM leads without campaign evidence were invisible; a null looked like a missing feature. |
| 3 | The stage never looked at connection or sync state (`AnalyticsDataState` was computed and discarded). | Failed or still-running syncs, unselected accounts, and stale data were indistinguishable from "no activity". |
| 4 | The stage never used the existing AI analysis (`ANALYSIS` task, `AnalysisReport`, `Recommendation`). | There was no interpretation, no recommendations and no way to run or refresh one from the stage. |
| 5 | Competitor Intelligence was not connected to Analyse. | No market context. |
| 6 | "Missing information" was a flat list of caveats with no actions. | It drew attention without helping. |

Not root causes (checked): tenant filtering (every query carries `organizationId`), date ranges (both periods are equal length and end yesterday in the organization's time zone), aggregation (currency grouping and attribution rules were correct and are retained), frontend data binding.

## 2. Architecture

```
GET /intelligence/analyse?days=N          read model, computed from stored data; never waits for AI
POST /intelligence/analyse/ensure         called once when the stage opens (server decides if anything is needed)
POST /intelligence/analyse/refresh        member pressed a button (manual)
POST /intelligence/analyse/send-to-strategy
```

`AnalyseService` composes existing services instead of rebuilding them: `AnalyticsService` (KPIs, trends, data state), `CampaignIntelligenceService` (funnels per campaign/currency, rule findings), `CompetitorIntelService.latestAnalysis` (Discover analysis and ad evidence), the AI orchestrator, and the existing `AnalysisReport` / `Recommendation` documents. Pure helpers: `analyse-findings.ts`, `analyse-coverage.ts`, `analyse-state.ts`, `analyse-math.ts`.

**Life cycle** is derived from stored state, not a separate flag: `NEEDS_CONFIGURATION` (no data and nothing connected), `COLLECTING_DATA` (an ad-account sync is queued or running), `ANALYZING` (an `ANALYSIS` task is queued or running, with progress), `COMPLETED`, `PARTIAL` (a report exists but a sync failed or a newer analysis failed), `FAILED` (latest task failed, no report), `NOT_STARTED` (data exists, no report yet; the numbers are still shown).

**Execution rules** (no expensive work on every visit):
- Data: on entry, a performance sync is queued per selected ad account only if its newest success is older than 6 hours, it is not already queued or running, and it was not attempted in the last 30 minutes. It needs `integrations:manage`; members without it still get the analysis.
- AI: queued on entry only if none is running, newer data (metrics, leads, competitor analysis) exists than the stored report, and the last analysis is at least 12 hours old. The first analysis for an organization with data runs automatically once. A manual refresh skips the newer-data and interval checks. Both are capped at 6 analyses per day.
- Both use the existing BullMQ integration queue and AI task queue. Without Redis the data step reports why and the AI step still runs in process.
- The browser also remembers the last request for 30 minutes.

## 3. Data sources and mappings

| Section | Source | Notes |
|---|---|---|
| Spend, impressions, reach, clicks, CTR, CPC, conversions, platform leads, cost per platform lead | `PerformanceMetric` via `AnalyticsService.overview` | Per currency. Reach is Meta-only and labelled so. |
| Previous period | same, equal-length period ending the day before | A change from zero is `null`, not a percentage. |
| CRM leads, qualified, disqualified, won, won revenue | `Lead` (by received date) and `Deal` (WON, by close date) via the funnel | Counted once. `disqualified` is new (status `UNQUALIFIED`). Totals are the sum over channels, so unattributed leads are included. |
| Cost per campaign-linked CRM lead / qualified lead, revenue per spend | funnel `derived` | Only leads whose stored attribution names the campaign; same currency only. |
| Website traffic | none | No analytics integration exists (only Google Ads and Meta Ads). Shown as unavailable. |
| Competitor insights | `CompetitorAnalysis`, `CompetitorAd`, `Competitor` | Reused as is, with ad evidence links to the Meta Ad Library. |
| AI findings and recommendations | `AnalysisReport`, `Recommendation` | Produced by the existing analytics agent, extended below. |

## 4. Backend and API changes

- New: `analyse/` module and four routes above (own rate limit: 20 per member per minute).
- `CampaignIntelligenceService`: `available` now requires synced data in range; the reason names the actual cause (no account, none selected, sync failed, first sync running, no spend in range, nothing synced). New `run()` returns the funnels so callers do not recompute them.
- `InsightsService`: `disqualified` count on `FunnelCrmDto`; `dataState` on `InsightsFunnelDto`.
- `Recommendation` gains an optional `approach` field (no index, no migration).
- Shared types: `packages/types/src/analyse.ts`; validators `analyseQuerySchema`, `analyseRefreshSchema`, `analyseSendSchema`; finding kinds `COMPETITIVE`, `CAMPAIGN_SIGNAL`.
- No new collections and **no new indexes**, so `db:sync-indexes` is not needed for this change.

## 5. Frontend and UX

The stage page is one numbered workspace answering the five questions in order: 1 Marketing health, 2 Performance, 3 AI marketing intelligence, 4 Competitor and market insights, 5 Problems and opportunities, 6 Recommended actions, 7 Data coverage and reliability.

- A status bar shows the state, the period and its comparison period, when the AI analysis was written, a "new data since" marker, a period selector (7 to 90 days), "Refresh data" and "Run / Re-run analysis", and live progress.
- Every metric card shows the value, the change against the previous equal period (coloured by whether a rise is good for that metric), a plain-language "What this means", and its source. Unavailable metrics say why and are never zero.
- Charts: spend by channel (bars), daily spend and conversions per currency (lines, with screen-reader tables), funnel and lead sources (bars), campaign table with an efficiency assessment. Existing chart components and colour tokens are reused.
- "Missing information" is replaced by a compact **Data coverage and reliability** panel at the bottom: one line per source with one of Available / Unavailable / Sync failed / Needs setup / Not enough data, and the fixing action (Connect an ad account, Retry synchronization, Open Discover, Review attribution, Open AI settings). It opens by itself only when something needs attention and never blocks the page.
- Responsive: grids collapse to one column, tables scroll horizontally, no fixed widths.

## 6. AI analysis

The existing analytics agent was extended, not replaced. Numbers are computed; the model never writes them.
- New evidence candidates: campaign findings that use CRM outcomes (cost per qualified lead, lead quality, cost-per-lead trend, budget concentration) and competitor findings from the Discover analysis, each carrying the ads it cites.
- The business profile and goals are given to the model as fenced, untrusted context.
- Output is layered and labelled in the UI: **Verified data** (computed observation), **AI interpretation**, **Hypothesis**, and recommendations whose expected outcome is always phrased as a hypothesis. Possible causes are never presented as proven.
- Guards in code, not just in the prompt: recommendation finding references that do not exist are dropped; model text that calls a competitor message successful, effective, converting, winning or similar is replaced by a statement that results are not published, and such hypotheses are removed.
- Recommendations store an `approach`, related campaigns/competitors, and a finding class (`HYPOTHESIS` when a competitor finding is cited).
- Until an AI report exists, rule-based recommendations are derived from the same findings and labelled "Rule-based" (confidence never above medium).

## 7. Competitor Intelligence integration

Analyse reuses the Discover analysis rather than duplicating its UI: counts, summary, observed/interpreted statements with a "N ads behind this" disclosure linking to each ad in the Meta Ad Library, possible market gaps (from `OPPORTUNITY` findings and stored hypotheses), the competitor limitations, and an explicit list of what cannot be known (spend, impressions, reach, CTR, conversions, ROAS, targeting, revenue). Competitor opportunities appear in Problems and opportunities as hypotheses with ad evidence. A competitor ad being active is never treated as success.

## 8. Accuracy and attribution verification

Asserted in `apps/api/test/analyse.test.ts` against seeded data:
- CRM leads counted once, including unattributed ones (27 = 10 + 3 + 14; test and merged-duplicate leads excluded); won deals by close date.
- Currencies never combined (USD and INR in separate groups; no combined figure in the payload); a change from a zero base is `null`.
- Platform leads (28) and CRM leads (27) are reported separately and never summed.
- Cost per CRM lead and revenue per spend use only campaign-credited records in the ad account's currency; an unlinked won deal is counted in CRM revenue but credited to no campaign.
- Unattributed records are not distributed across campaigns; the attribution gap is a finding and a coverage item.
- Another organization's data never appears; a viewer cannot send recommendations.

## 9. Tests and results

| Check | Result |
|---|---|
| New `analyse.test.ts` (API) | 22 tests pass: root causes, accuracy rules, isolation and permissions, life cycle (queue once, reuse, interval, manual refresh), competitor guard, hand-off, helpers |
| API suite, run with 2 workers | 544 passed, 24 skipped. A run with default parallelism crashed vitest workers under memory pressure on this machine; the same suite passes with `--maxWorkers=2` (unrelated to this change) |
| Web tests | 30 passed (3 new) |
| Typecheck (api, web) and ESLint `--max-warnings=0` | clean |
| `npm run build` | succeeds |

## 10. Remaining limitations

- **Not verified live:** Google Ads and Meta Ads sync, a real AI provider, Redis/BullMQ for the new sync trigger, and the page in a browser (layout, charts, responsive behaviour). Data was seeded and the AI provider scripted. The development database is a shared Atlas cluster and was not used.
- Website traffic is unavailable until a website analytics integration exists.
- "Won deals per qualified lead" is a same-period ratio, not a cohort conversion rate, and says so.
- Competitor data is limited by Meta (mainly EU/UK ads) and has no performance metrics.
- Comparing the business's own results with the stored competitor hypotheses automatically (Measure and Learn) is still not built; the hypotheses and metrics to watch are shown.
- Strategise reads only approved recommendations. "Send to Strategise" is the existing approval step, so members without the review permission submit for approval instead.
- Rule-based recommendation text is generic by area; AI recommendations are more specific but need an AI provider.

## 11. Setup

No new configuration. For the full experience: connect and select Google Ads or Meta Ads accounts (Settings, Integrations), run the worker with Redis so syncs and AI tasks run in the background, configure an AI provider in AI settings, and complete competitor research in Discover. Without those, the page still shows whatever exists and explains the rest under Data coverage.
