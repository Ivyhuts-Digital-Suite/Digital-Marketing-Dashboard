# Autopilot and the evidence-based recommendation engine

Autopilot keeps analysis, research, trend and competitor scans, strategy drafts, optimization
proposals and **evidence-backed recommendations** current without anyone filling in a form. A member
reviews and approves; the dashboard home (`/dashboard`, also `/command-center`) is where that happens.

**Never automatic:** creating ads or campaigns, changing budgets, bids, targeting or campaign status,
executing an optimization action, publishing content. Approving a recommendation records a decision
only; the work happens in the linked existing workflow, which has its own approval.

## Architecture (what was reused, what is new)

```mermaid
flowchart LR
  subgraph Worker["Worker (BullMQ job ai-autopilot, hourly)"]
    A[AutopilotService.tick] -->|per organization, Redis lock| R[run]
  end
  R -->|deterministic, every cycle| O[OpportunityService]
  R -->|system actor, budgets apply| T[AI tasks: ANALYSIS, OPTIMIZATION,\nRESEARCH, TREND_SCAN, COMPETITOR_SCAN, STRATEGY]
  O --> C[CampaignIntelligenceService\n(existing)] & S[Competitor snapshots +\nMarket trends (existing)]
  T --> D[Research / Analytics / Strategy / Optimization agents (existing)]
  O --> REC[(Recommendation)]
  D --> DOC[(Research / Analysis / Strategy, PENDING_REVIEW)]
  REC & DOC --> CC[Command Center /dashboard]
  CC -->|approve, reject, start, complete| API[/ai/recommendations/:id/decision/]
  REC --> CHAT[Marketing Chat tools:\nget_recommendations, get_autopilot_activity]
```

Reused unchanged: the orchestrator, agents, provider selection (one active provider per
organization, no cross-provider fallback), budgets, idempotent tasks, recovery, RBAC, audit log,
`CampaignIntelligenceService`, competitor/trend scans, the shared evidence vocabulary and the
Command Center service. New: `AutopilotService` (run records, lock, cadence), `OpportunityService`,
the `AutopilotRun` collection, recommendation lifecycle/fields, two chat tools, the dashboard.

## Cycle

`AutopilotService.run` (`modules/ai/runtime/autopilot.service.ts`):

1. Skips if Autopilot is off for the organization; takes a **per-organization Redis lock** (15 min;
   in-process lock without Redis) so cycles never overlap. Stuck cycles from a crashed worker are
   closed as failed on the next tick.
2. Records an `AutopilotRun` (trigger, status, per-step outcome and reason, duration, counts). Kept 90 days.
3. **Opportunities** (no model call, every cycle, even without an AI provider or budget): see below.
4. **Model-backed steps**, each skipping itself with a reason when it has no data or is not due:

| Step | Needs | Default interval | Result awaiting approval |
|---|---|---|---|
| Analysis | performance data in the last 60 days | 24 h, or sooner when new data synced (min 4 h) | analysis + recommendations |
| Optimization | performance data | 24 h | opportunities / proposed actions |
| Research | Brain description or industry | one report / 12 h, rotating type, each refreshed weekly | research report |
| Trend scan | Brain topic + web search | 7 days | market trends |
| Competitor scan | tracked competitors + web search | 7 days each (24 h scan cache) | competitor snapshots |
| Strategy | Brain objective + research or data | when none exists from the last 30 days | strategy draft |

At most three model-backed tasks start per organization per cycle; a failed task is retried after
two hours; a task already queued or running is never duplicated (also for manual reruns).
Intervals are configurable per organization (AI settings → Autopilot, 1–2160 h).

## Recommendations

`OpportunityService` (`modules/intelligence/opportunities.service.ts`) turns existing evidence into
recommendations, never from a model's imagination:

* **Campaign findings** (underperformer, spend without outcomes, declining, lead quality, budget
  concentration, top performer, data gap) from `CampaignIntelligenceService`. The finding's "why" is
  stored as an *assumption labelled hypothesis*.
* **Competitor opportunities** from the latest scan (≤ 14 days) with its retrieved sources.
* **Market trends** with at least one retrievable source and content ideas.

Each recommendation has: title, category, proposed action, business objective, why it matters,
evidence (label, value, evidence type, source URL, observed date, period), related entities,
expected impact (an estimate with assumptions), confidence, priority (Critical/High/Medium/Low),
basis (`YOUR_DATA`, `SOURCED`, `INTERPRETATION`, `HYPOTHESIS`), a link into the existing workflow,
timestamps and history.

* **De-duplication:** one active recommendation per finding (`dedupeKey`). A repeat refreshes the
  evidence of an unreviewed one and never rewrites approved or in-progress work. A **rejected or
  completed** one is not raised again for 30 days.
* **Expiry:** an unreviewed recommendation whose evidence is gone, or whose review date passed,
  becomes `EXPIRED` (reopenable). Campaign recommendations are resolved only while campaign data is
  at most 3 days old: a sync gap or missing data is never treated as "resolved".
* **Lifecycle:** New (draft) → Pending review → Approved → In progress → Completed; also Rejected,
  Expired, Archived. Approve/reject need `ai:recommendations_review`; start/complete need `ai:use`.
  Every transition is audit-logged and kept in the recommendation's history.
* AI analysis recommendations may only use High/Medium/Low; **Critical** is reserved for findings
  computed in code.

## Control and visibility

* AI settings → "Autopilot" switch and per-job intervals; Command Center → "Run now" for members with
  `ai:use` + `ai:research_manage` (audit action `ai.autopilot_run`).
* `GET /ai/autopilot` (status: enabled, running, last run, last success, next scheduled run, recent
  cycles with skipped/failed steps), `POST /ai/autopilot/run` (manual, forced rerun).
* Dashboard filters: period (7–90 days) and recommendation category.
* No "marketing health score" is shown: no calculation for one is defined or documented.

## AI provider and web research

Every task uses the organization's active provider (AI settings). With only
`GOOGLE_GEMINI_API_KEY` and `AI_DEFAULT_PROVIDER=gemini`, all AI work uses Gemini. Models are
retired by providers: a 404 is reported as "model not found or no longer offered", and
`GEMINI_MODEL` must name a current model (it was `gemini-2.5-flash`, now retired for new keys).

Without a Tavily/Brave key and with Gemini active, research and scans use Gemini's Google Search
grounding (`GeminiGroundedSearch`). This needs grounding quota on the Google project; without it,
research falls back to labelled model knowledge and scans/trends produce nothing (recommendations
from trends and competitors then only come from earlier, sourced scans).

## Not yet implemented

* Audience Intelligence is not a dashboard section; audience insights are not yet turned into
  recommendations by `OpportunityService`.
* No event-driven triggers beyond "new performance data re-triggers the analysis" (no triggers on
  new leads or content performance; there is no organic content performance data).
* SEO/keyword opportunities: there is no search-console or keyword data source.
* Recommendations do not yet pre-fill the Content Studio brief; they link to it.
* "Winning creatives" and creative-fatigue findings need ad-level data the campaign intelligence
  service does not yet analyse.
