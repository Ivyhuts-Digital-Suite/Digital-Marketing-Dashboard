# Strategise stage: automatically generated strategic planning

Route: `/workflow/strategise`. Code: `apps/api/src/modules/intelligence/strategise/`, `apps/api/src/modules/ai/agents/strategy.agent.ts`, `apps/web/src/features/strategise/`.

**Verification status in one line:** generation logic, eligibility, deduplication, locking, throttling, approval, supersession, tenant isolation, RBAC and failure handling are tested against an isolated test database and a scripted AI provider. Nothing was run against a live AI provider, the shared Atlas database or a browser. See section 9.

## 1. Root cause of the manual "Create a strategy" experience

An automatic generator already existed (the autopilot's `strategy` step), but the stage hid its output:

| # | Cause | Effect |
|---|---|---|
| 1 | The page showed only an **accepted** strategy. Everything the autopilot generates is `PENDING_REVIEW`, so it never appeared. | With drafts waiting, the page still said "No approved strategy yet" and offered "Create a strategy". Awaiting-review strategies were a small counter. |
| 2 | No readiness check and no generation state. | A user could not tell whether the system was working, waiting for evidence, blocked by missing AI, or had failed. |
| 3 | The autopilot only generated when a 30-day cadence had elapsed and either research or ad data existed. It never reassessed an approved strategy. | After the first strategy, new analysis or research never produced a proposed revision. |
| 4 | Strategies were a flat document: no prioritised initiatives, confidence, stated limits, change summary or link to recommendations. | Reviewers could not see what mattered most or what changed. |
| 5 | Replacing an approved strategy left both "accepted". | No clear history or "current direction". |
| 6 | Create used the accepted strategy through the shared context; Execute was not strategy-aware. | The lifecycle ended at Strategise. |

## 2. Automatic generation (one engine, extended)

There is still one strategy engine (the existing `STRATEGY` / `STRATEGY_REVISION` tasks and the strategy agent) and one approval system. `assessStrategy()` in `strategise/assess.ts` is the single decision path. The autopilot, page entry and the "Reassess" button all call it, so they share eligibility, deduplication, throttling and locking. The autopilot's old strategy logic was replaced by a call to it.

**Eligibility** (`readiness.ts`): a business description or goal is required. Then at least one evidence source among market research, competitor intelligence, market trends, or analysis/ad data. One source gives a *limited* strategy that must disclose its limits; two or more give a *full* one. CRM leads and approved recommendations enrich a strategy but are not market evidence on their own. Nothing about paid advertising is required: a business with no ad history is served by research, competitors, trends and its own context, and the strategy states "No paid advertising performance data is available…". When evidence is insufficient the page lists what is missing, why it matters and the link that unlocks it, and **no strategy is generated**.

## 3. Triggers and reassessment

| Trigger | When | Notes |
|---|---|---|
| `SCHEDULE` | autopilot cycle (hourly tick) | runs as the system actor |
| `VISIT` | the stage opens (browser asks at most every 30 minutes) | needs `ai:use` and `ai:strategy_manage`; otherwise a no-op |
| `MANUAL` | "Reassess strategy" | skips "nothing changed" and the interval, never the daily limit or in-flight checks |

Decision order: insufficient evidence → in-flight task → awaiting-review proposal (never pile up) → *unchanged approved strategy* → same inputs as the last assessment → throttles → AI available → lock → queue.

- **Initial strategy:** no strategy exists and none awaits review.
- **Revision:** an approved strategy exists and a meaningful input is newer than it (new analysis, research, competitor analysis, trends, newly approved recommendations, changed business goals), or the platform flagged it outdated, or it is older than 60 days. The revision instructions list exactly what changed and include any earlier reviewer rejection feedback. The approved strategy is never overwritten: the revision is a new `PENDING_REVIEW` document.
- **Deduplication:** an assessment fingerprint hashes only the meaningful inputs. Same fingerprint → "no meaningful change", no task, no cost. Repeated identical results update a counter instead of adding history rows.
- **Throttling and limits:** automatic generation at most once per 24 hours; at most 2 automatically generated strategies awaiting a decision; at most 6 automatic strategy tasks per rolling 30 days; at most 5 manual reassessments per day; a failed attempt is retried automatically no sooner than 2 hours later.
- **Locking:** a unique partial index (`organizationId`, `activeKey`) allows one in-flight generation per organization, even across processes; an in-flight `AiTask` check is a second guard. Locks are released when the strategy is saved, and stale locks of failed, cancelled or abandoned tasks are released on the next check.
- **Failure:** a failed task is shown as "failed" with its reason, releases its lock, and is not retried in a loop.
- Not built: instant regeneration the moment an analysis finishes (it is picked up by the next hourly cycle or page visit), and automatic generation of *additional* strategies (a manual "Generate additional direction" remains).

## 4. Strategy content

The same strategy document was extended (all new fields are optional, so older strategies still render):
priority; initiatives (id, title, objective, priority, rationale, channels, KPIs, dependencies, phase, cited evidence, grouped recommendations); a phased roadmap referencing initiatives; key insights each labelled **Verified data / Interpretation / Hypothesis / Assumption**; confidence with rationale; stated limitations; for revisions a change summary and assumption checks. Existing sections (summary, objective, situation, audience, positioning, channels, budget direction, KPIs as estimates, risks, timeline, outcomes as estimates/hypotheses) are unchanged.

New evidence available to the engine: **N** (what Analyse observed, computed from data only) and **P** (recommendations a member already approved). Validation in code, not just prompts: citations to nonexistent evidence are dropped; recommendation links must point to stored approved recommendations; roadmap references must exist; a "verified" insight without evidence is downgraded to a hypothesis; confidence is capped by the evidence actually cited (and cannot be high on thin evidence); change summaries and assumption checks are kept only on revisions and an unsupported check stays "uncertain"; the generation limits are always merged into the strategy's limitations.

## 5. Workspace UI

`/workflow/strategise` shows persisted strategies, not a button. Top to bottom: a status band (generating / preparing / up to date / failed / AI unavailable / needs evidence, last assessment and what it decided, freshness with the reasons a strategy may be stale, progress, counts); what the strategy is waiting for when evidence is missing; strategies grouped **Awaiting review**, **Revision proposed**, **Approved and active**, with **Declined** and **Superseded** collapsed; strategic priorities from active strategies; recommendations summary; collapsible strategic history. Cards are compact (objective, priority, status, "generated automatically", top initiatives, evidence counts linking to the stage each came from, confidence, limits, updated time). Manual creation is secondary: "Reassess strategy", "Generate additional direction", and the Strategy tool link.

The existing detail page was improved rather than replaced: initiatives, roadmap, labelled insights, confidence and limitations; evidence ids link to their source stage; a "What changed" card (a deterministic comparison of the two stored versions plus the revision's own summary); assumptions rechecked; grouped recommendations; supersession. Review, rejection with feedback, revise, archive and export are unchanged.

## 6. Lifecycle and approval

Generated → **Awaiting review** → Approved → Active direction. Statuses and permissions are the existing ones (`ai:strategy_manage` to submit/archive, `ai:recommendations_review` to approve or reject). Automatically generated strategies and revisions start as `PENDING_REVIEW`; a member's manual draft starts as `DRAFT`. Approving a revision **supersedes** the earlier approved revision: it is archived, points at its replacement via `supersededById`, and keeps its approval history (audited as `strategy.superseded`). Rejection keeps the approved strategy and the note is given to the next proposal. Approval never launches ads, changes budgets, publishes or sends anything. The manual route cannot claim system-only generation fields (`origin`, `assessmentId`, `limitations`).

## 7. Downstream integration

- **Create:** the strategy context item used by content generation now carries the objective, prioritised initiatives and the strategy's stated limits (not only positioning and themes). The Create stage shows the approved direction. Content plans still come from the strategy's pillars as before. Not built: forcing each asset to name the initiative it supports.
- **Execute:** the Execute stage shows approved objective, channel priorities and initiatives (`GET /intelligence/strategise/direction`), explicitly as guidance. Optimization proposals are not yet tagged with initiatives and approvals are unchanged.
- **Learn and Optimize:** the reassessment loop uses the newest analysis, research and competitor intelligence, rechecks earlier assumptions, and proposes a revision for approval instead of changing approved direction.
- **Measure:** not built. There is no stored mapping from strategic initiatives to campaigns or CRM outcomes, so strategy-level attribution is not claimed.
- **Recommendations:** unchanged workflow and API. A strategy groups approved recommendations under initiatives; the workspace shows how many are grouped and how many are not; recommendations are never auto-converted into strategies.

## 8. Database changes

- New collection `StrategyAssessment` (the assessment and generation history; TTL 365 days) with a **unique partial index** `{ organizationId, activeKey }`. Production has `autoIndex` off: run `npm run db:sync-indexes -w @mp/api` before relying on the one-in-flight guarantee. Without it the in-flight task check still prevents most duplicates, but not a simultaneous race.
- `Strategy` gains optional `supersededById`. Existing documents are untouched; no migration.
- New audit actions `strategy.assessed`, `strategy.superseded`. New finding evidence prefixes are code-only.

## 9. Tests

`apps/api/test/strategise.test.ts` (26 tests): readiness (insufficient, limited, full, no ad history), fingerprint, citation and confidence validation, "verified" downgrade, revision-only fields, version diff, no-evidence explanation and a single recorded decision however often the page opens, automatic first generation with limits disclosed and invented evidence dropped, lock release, no duplicate generation on repeated or concurrent calls, a two-request race producing one task, RBAC (viewer cannot generate, analyst cannot approve), approval to active, no reassessment when nothing changed, automatic revision on new evidence with the approved strategy untouched, no second revision while one awaits review, rejection feedback reaching the next prompt, supersession with preserved approval record, downstream direction and context, recommendation separation, spoofed generation fields ignored, provider failure (lock released, no retry loop, manual retry works), AI unavailable, tenant isolation. Web: 2 new tests (evidence prefix links, decision labels).

| Check | Result |
|---|---|
| Full API suite (`--maxWorkers=2`) | 571 passed, 24 skipped |
| Web tests | 32 passed |
| ESLint `--max-warnings=0` (api, web), typecheck, `npm run build` | clean |

**All AI output in tests is scripted and all data is seeded in an isolated in-memory database. No live provider, no Atlas, no browser.** The autopilot test and agent-schema test needed no behavioural change; the placeholder schema test forced the new fields to follow the existing naming rules.

## 10. Known limitations

- No live-AI verification: real strategy quality, prompt behaviour and cost are untested. The UI was never viewed in a browser (layout, responsive behaviour).
- Event timing: reassessment follows analysis through the hourly cycle or the next visit, not instantly.
- Only the first strategy and revisions are automatic; additional strategies are manual.
- Measure-stage attribution of outcomes to initiatives is not built; Execute and Create integration is guidance and context, not enforcement.
- The `strategy` cadence in autopilot settings no longer drives the strategy step (trigger logic replaces it); the setting remains but has no effect on strategies.
- Revisions are generated from the whole strategy; there is no partial or per-initiative refinement beyond the existing "Revise" instructions.

## 11. Configuration

No new environment variables. Needed for the full experience: an AI provider (AI settings), the worker with Redis so the hourly autopilot runs (the page-entry trigger works without the worker, running the task in process), and `npm run db:sync-indexes -w @mp/api` in production.

## 12. Risks and follow-up

- Run the index sync before production use (section 8).
- Review real generated strategies for quality before enabling automatic generation widely; the limits above bound spend (at most 6 automatic tasks per organization per 30 days) but not quality.
- Follow-ups: initiative-to-campaign tagging for Execute and Measure, instant triggers on analysis completion, per-initiative refinement.
