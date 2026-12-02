# Meta Campaign objective (Phase 8)

The Meta Campaign objective takes a campaign from an idea to a prepared, approved draft: find an opportunity, research it, plan the
strategy, audiences, budget and creatives, build the campaign / ad set / ad hierarchy, have it reviewed, have the **budget approved
separately**, prepare it for launch, and look at its results. It is the **META_CAMPAIGN** definition version 2 (version 1 instances
keep working).

**Nothing here creates, changes or launches anything in Meta, and no approval spends money.** A person creates the campaign in Meta
Ads Manager. The module has no code path to the existing Meta campaign writer.

## Architecture decisions

| Decision | Why |
| --- | --- |
| The plan is a server-only record, `MetaCampaignPlan` (strategy, audiences, budget, creatives, configuration, each versioned; 10 versions kept) | Step outputs can be written through the generic objective APIs, so approvals cannot rest on them. The objective step stores only the version it refers to. |
| Approvals are an append-only ledger, `MetaApproval`, bound to a hash of the content it covered | "Approved" is computed from the ledger and the current content, never read from editable data. Any material change makes an approval stale by itself. |
| Decisions are made in the Phase 2 review, with an approval guard, a review listener and a new completion guard | One review system. The completion guard (`ObjectiveService.completionGuards`) stops the review, budget approval and launch steps being completed or confirmed through generic step APIs. |
| Research, AI, assets, analytics, audit, RBAC and rate limiting are the existing services | No parallel systems. New collections: `MetaOpportunity`, `MetaCampaignPlan`, `MetaApproval`. |
| Platform rules, budget arithmetic and forecasting are shared code (`packages/shared/src/meta-campaigns`) | The same checks drive the screens, the review request, the approval guard and launch readiness. Money is calculated in integer minor units. |

## Workflow (11 steps)

Opportunity discovery → Research → Campaign strategy → Audience planning → Budget & forecast → Creative planning → Campaign builder →
Review → Budget approval → Launch preparation → Measurement *(optional)*. All other steps are required. Save, resume, revise and
"needs a second look" come from the Phase 2 engine; after a change, flagged steps are confirmed with **Still correct**.

## What each part does

- **Opportunities** – discovery asks for two locations: where the ads run (required) and what they are about (countries,
  cities or universities; empty means all Ivyhuts listings). The first is passed to the AI strategy, the audience research
  and new audiences; the second drives matching, market research and campaign titles. Competitor ads collected from the Meta
  Ad Library are shown with counts, how many mention the place, sample headlines, platforms, collection countries and a
  library link. That text reaches the AI strategy as context and never counts as support for a figure in our own ad copy.
  Ideas are deterministic, from campaign templates matched to a place and recorded data: synchronized Meta results (per
  campaign objective, account-wide), leads (only for roles that may read leads), intake records, Ivyhuts data, competitor website
  scans, public Meta Ad Library records, research sessions, earlier objectives and approved content. Each shows why it exists, the
  suggestion (kept apart from evidence), audience, what is missing and the limits. No demand, competitor spend, audience size,
  conversion rate or lead count is predicted. Filter, sort, dismiss, restore, create an objective or attach to one.
- **Recommendations** – audience, budget, creative and campaign draft steps open on a prepared proposal with its reasons
  and what is still needed; the long form opens only on Edit, and nothing is saved until accepted. Proposals are calculated
  (no AI call) from the opportunity, the saved earlier steps, approved assets and synchronized Meta results. Daily budget:
  average spend per day with spend, raised towards the learning-phase level (50 results a week at the past cost) by at most
  half; fewer than 7 days of spend means no amount is proposed. Creative copy is shortened from the saved strategy.
- **Research** – the Phase 3 service. Research that cannot run is reported with the reason.
- **Strategy** – generated through the AI orchestrator (`META_STRATEGY`) or written by hand; editable, versioned, restorable, one part
  regenerated at a time, research attached as evidence. The destination address is never written by AI. Assumptions, risks and missing
  information are listed separately.
- **Audience planning** – locations, ages, gender, languages, interests, behaviors, custom and lookalike references, exclusions,
  retargeting and overlap notes. Every audience is a *proposed specification*; a reference can be marked "I saw it in Ads Manager",
  which records a person's statement and is not a verification. People under 18 and sensitive characteristics are refused. With a
  special ad category, the planner's restrictions are enforced as blockers (18–65+, no gender or postcode targeting, city radius of at
  least 25 km, no lookalikes or detailed exclusions).
- **Budget and forecast** – daily or lifetime, currency, dates, allocation (must total 100%), up to 4 scenarios, rationale,
  assumptions and risks. Forecast lines (impressions, clicks, leads) come from the organization's own synchronized Meta history in the
  same currency (at least 7 days and 1,000 impressions / 50 clicks / 20 leads) or from a person's labelled assumption; otherwise the
  line says it cannot be forecast and why.
- **Creative planning** – concept, hook, copy, CTA, destination, placements and one linked asset: an approved Content Studio item with
  generated images (a carousel needs two), or an approved and rendered Remotion or UGC video. Readiness is verified by the server.
  There is no second editor; links lead to Content Studio and the video objectives.
- **Builder** – Campaign → ad sets → ads in Meta's vocabulary, with the special ad category, optimization goal, conversion location,
  schedule, destination and UTM tracking, labelled as a local draft.
- **Review** – checks for strategy consistency, audience policy, budget, configuration, creative readiness, addresses, tracking,
  claims and brand phrases. Blockers stop the request and the approval. The plan is locked while a review is pending.
- **Launch preparation** – readiness list, exports (JSON configuration, CSV ad copy, Markdown brief, each stating it is not created in
  Meta and whether it is approved), and a record of manual preparation tied to the approved versions. It never records a launch.
- **Measurement** – shown only after a person marks the campaign as created (Launch preparation, once preparation is
  recorded). Synchronized campaigns with the same name (ignoring case and spacing) are then shown by themselves, and others
  can be linked by hand; spend, impressions, reach (sum of daily), clicks, CTR, CPC, CPM,
  leads, conversions and cost per lead come from the existing analytics service, with comparison, ad sets, ads, source and sync time,
  and a link to the full analytics page. Manual notes are stored and labelled separately.

## The budget approval gate

1. The campaign review must be approved for the current content.
2. A member with campaign update permission requests budget approval. The server records the total, currency, type, dates, duration,
   allocation amounts, rationale, assumptions, risks and budget version.
3. A **different** member with `campaigns:budget:update` acknowledges the risks of that exact version, then approves in the Reviews
   panel. The approver, time, comment and version are stored; each event is audited.
4. Any change to the amount, type, currency, level, dates, allocation, rationale, assumptions or risks makes the approval stale.
   So does a change to what decides how or where the money is spent: the campaign objective, buying type or special ad category;
   any ad set's audience, placements, optimization goal, conversion location, budget share or dates, or adding or removing an ad
   set; and any audience's target locations. Names, ad copy, interests, scenarios and forecast assumptions do not. Every such
   change also makes the campaign review stale; the others make only the campaign review stale. Restoring the approved values
   makes the same approval apply again. Each withdrawal is audited, and the earlier decision stays in the history. This planner
   has no bid strategy or bid limit field.

The campaign review also covers the linked assets: a new video render, edited content, different images or a withdrawn asset
approval makes it stale and blocks launch preparation. The review step keeps its "done" mark until the plan is next saved, but the
approval is shown as outdated.

Closing an objective (for example pausing it) withdraws its pending reviews and the matching approval requests, so no request is left
waiting after the objective is restored.

## Strategy generation completion

A generation is reported as completed only after the plan, the deliverable, any stale approvals and the strategy step have all been
written (the step is written last). If one of those writes fails, the task fails and the strategy shows as failed; running it again
reuses the version already saved by that task instead of creating another.

Direct API calls are covered by tests: requesting early, completing or confirming gate steps, writing approval data into step
outputs, creating a generic review for the budget deliverable, self-approval, approving without acknowledgement, unauthorized roles,
and a plan changed underneath a pending request.

## API

All under `/api/v1/meta-campaigns`, authenticated, organization-scoped, `Cache-Control: no-store`.

- Opportunities: `POST /opportunities/generate`, `GET /opportunities`, `PATCH /opportunities/:id`,
  `POST /opportunities/:id/objective`, `POST /opportunities/:id/attach`
- List: `GET /status?ids=`
- Plan: `GET /:id/plan`, `POST /:id/research`, `POST /:id/strategy/generate`, `GET /:id/strategy/status`, `PUT /:id/strategy`,
  `PUT /:id/strategy/evidence`, `PUT /:id/audiences`, `PUT /:id/budget`, `GET /:id/assets`, `PUT /:id/creatives`,
  `PUT /:id/configuration`, `POST /:id/restore`
- Gates: `POST /:id/review/request`, `POST /:id/budget-approval/request`, `POST /:id/budget-approval/acknowledge`
- Launch and results: `GET /:id/launch`, `POST /:id/launch/preparation`, `GET /:id/export`, `GET /:id/measurement`,
  `PUT /:id/measurement/campaigns`, `POST /:id/measurement/notes`

Permissions: read `campaigns:read`; plan and request `campaigns:update`; approve `campaigns:budget:update`; AI generation also needs
AI use. `campaigns:create` stays reserved and ungranted. Saves carry the version the person saw; a mismatch is a conflict. AI and
research calls and approval actions are rate limited per member.

## Verification

- `apps/api/test/meta-campaigns-unit.test.ts` – budget arithmetic, forecasts, policy and campaign checks.
- `apps/api/test/meta-campaigns.test.ts` – the workflow, approvals and bypass attempts, isolation, permissions and limits, on an
  isolated in-memory database with synthetic data.
- `apps/web/src/features/meta-campaigns/meta-campaigns.test.ts` – a workspace for every step.
- `e2e/meta-review.mjs` with `e2e/seed-meta-fixture.mts` – browser review on a throwaway local stack. The ad account, campaign,
  metrics, video and images are **synthetic records**; AI output comes from the test provider.

## Limitations

- Not verified against a real Meta account. No campaign creation, audience, targeting-search, delivery-estimate or minimum-budget API
  is used; interests and behaviors are free text.
- The policy rules are this product's understanding of Meta's advertising rules. They can be out of date and differ by country; a
  person must check them in Ads Manager. The sensitive-term check is a keyword list and does not catch every wording or language.
- Forecasts are straight-line projections from account-wide history of up to 180 days, not specific to the market, audience or
  objective.
- Budget approval needs two people. An organization with one budget approver cannot approve a budget that approver requested.
- The campaign review (not the budget) follows the Phase 2 rule, so a manager may approve a review they requested.
- Claim checks find banned phrases, guarantee wording and unsupported figures; they are not legal review.
- Linking a synchronized campaign to an objective is a person's statement; nothing matches it to the draft.
