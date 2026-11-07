# Optimization and approved execution (M7)

The platform finds optimization opportunities and can apply a small set of campaign changes —
**only** after an authorized member approves the exact change, and only if every safety check
passes again immediately before execution. Nothing is executed autonomously.

## Opportunities

`modules/optimization/engine.ts` computes opportunities deterministically (no AI provider needed)
from M3 campaign rows (M3 metric definitions, per currency) and, for members with organization-wide
CRM access, M5 outcomes (attributed CRM leads, qualification, won revenue).

| Kind | Rule (per currency) | Proposed change |
|---|---|---|
| Spend without results | Active, ≥ 10% of spend, 0 platform conversions and leads, 0 attributed CRM leads | Pause |
| Tracking gap | 0 platform conversions but CRM leads exist; or platform leads ≥ 10 and CRM leads ≤ 50% of them | — (investigate) |
| High cost per lead | CPL ≥ 1.5× currency average, ≥ 10% of spend | Daily budget −20% (within limits) |
| Budget-limited performer | ≥ 5 leads, CPL ≤ 0.7× average, and ≥ 10% search impressions lost to budget or ≥ 90% budget utilization | Daily budget +20% (within limits) |
| Paused performer | Paused, ≥ 5 leads in range at CPL ≤ 0.7× average | Resume |
| Low CRM lead quality | ≥ 10 attributed leads, qualified rate ≤ half the organization's | — |
| Performance decline | CPL +30% vs previous period (≥ 5 leads both) | — |
| Spend anomaly | Spend +100% / −60% vs previous period | — |

Each opportunity stores measured facts (metrics, evidence with sources), a deterministic
**estimate** with its basis (labeled "estimate, not a promise"), assumptions, risks and confidence.
`POST /optimization/runs/:id/explain` (optional, needs an AI provider) adds explanations and
hypotheses, stored separately from facts; the model never changes numbers or proposals.

## Supported actions

| Action | Google Ads | Meta Ads |
|---|---|---|
| Pause / resume campaign | `campaigns:mutate` (status) | `POST /{campaign-id}` status |
| Change daily budget | `campaignBudgets:mutate` amount — unshared **daily** budgets only | campaign-level `daily_budget` (CBO) only, in minor units |

Not supported (disabled with a reason, never simulated): shared, lifetime or custom-period budgets,
ad-set budgets, campaigns removed on the platform, Meta connections without `ads_management`
(set `META_ADS_MANAGEMENT_ENABLED=true` and reconnect; requires Meta App Review). Campaign, ad set
and ad creation are out of scope.

## Lifecycle

```
propose ──► PENDING_APPROVAL ──approve──► APPROVED ──worker──► EXECUTING ──► SUCCEEDED
              │ reject / cancel / expire     │ cancel / expire              ├► FAILED (nothing applied)
                                                                            └► UNCERTAIN ──reconcile──► SUCCEEDED | FAILED | stays UNCERTAIN
```

- **Propose** (`optimization:propose`): campaign must belong to the organization, account selected,
  connection active, provider support confirmed, limits satisfied. `before` = synced state.
  One open action per campaign (unique `openLock` index) prevents conflicting changes.
- **Approve** (`optimization:approve` **and** `campaigns:budget_update` / `campaigns:pause_resume`):
  requires execution enabled, `acknowledge: true`, the current `version` (stale approvals are
  refused), unexpired proposal, separate approver if configured, cooldown. Atomic compare-and-set;
  concurrent approvals → one 200, others 409. Audited as **critical** (fails if not auditable).
- **Execute** (worker, queue `optimization-actions`, no automatic job retries): atomic claim
  (APPROVED → EXECUTING), then pre-checks — approval within 30 minutes, approver's **current**
  membership and permissions, settings and limits, cooldown, tenant ownership of campaign/account/
  connection, provider capability and scopes, daily execution slot (atomic counter), access token,
  **live state equals the approved "before"** (otherwise `STALE_STATE`), provider dry run
  (Google `validateOnly`, Meta `execution_options=validate_only`). Then the write, then a
  read-back to verify.
- **Outcomes**: HTTP 4xx from the provider → `FAILED` (nothing changed). Timeout, network error,
  5xx, missing confirmation or a crash after sending → `UNCERTAIN`; reconciliation reads the live
  campaign: shows "after" → `SUCCEEDED` (verified), shows "before" → `FAILED / NOT_APPLIED`,
  anything else → stays `UNCERTAIN` with manual-recovery instructions; an approver can release the
  campaign lock after reviewing it on the platform (the action remains `UNCERTAIN` in history).
  A write is never retried automatically.
- **Rollback**: for applied changes only, as a **new** proposal with before/after swapped that needs
  its own approval; it fails as stale if the campaign changed meanwhile. Otherwise the action shows
  manual recovery instructions.
- **Recovery** (`optimization-maintenance` every 2 minutes and at worker start): expires proposals
  and stale approvals, re-dispatches lost jobs, recovers crashed executions (re-runs pre-checks if
  nothing was sent; `UNCERTAIN` otherwise), reconciles `UNCERTAIN` actions (max 12 attempts).

## Safety settings (`optimization:settings_manage`)

| Setting | Default | Ceiling |
|---|---|---|
| Execution enabled | **off** | — |
| Allowed actions | all three | — |
| Max budget increase / decrease per action | 30% / 50% | 100% / 90% |
| Max executions per day (organization) | 20 | 200 |
| Cooldown per campaign | 6 h | 168 h |
| Proposal expiry | 72 h | 336 h |
| Separate approver | off | — |

## Audit and history

Every step is an append-only `optimizationactionevents` record (approvals, pre-check failures,
validation, sends, provider responses — status, error code, request ID — outcomes,
reconciliation) and an audit entry (`optimization.action_propose/approve/reject/cancel/expire`,
`optimization.execution_attempt/result/reconcile`, `optimization.settings_update`) with before/after
values. Tokens never appear in events, audit metadata, logs or API responses.

## Permissions

| | Owner | Admin | Mkt Mgr | Mkt Analyst | Sales Mgr | Sales Rep | Viewer |
|---|---|---|---|---|---|---|---|
| `optimization:read` | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ |
| `optimization:propose` | ✓ | ✓ | ✓ | ✓ | | | |
| `optimization:approve` | ✓ | ✓ | ✓ | | | | |
| `optimization:settings_manage` | ✓ | ✓ | | | | | |

Runs that used organization-wide CRM outcomes are hidden (404) from members without
`crm:access_all`.

## API (`/api/v1/optimization`)

`GET /overview` · `GET /runs` · `POST /runs` (202, task) · `GET /runs/:id` · `POST /runs/:id/explain`
(202) · `GET /actions?group=open|history&status=` · `GET /actions/:id` (with events, allowed
decisions, rollback availability, manual recovery) · `POST /actions` `{campaignId, type,
dailyBudget?, reason?, source?}` · `POST /actions/:id/approve` `{version, acknowledge: true, note?}` ·
`/reject`, `/cancel`, `/release` `{version, note?}` · `/recheck` · `/rollback` `{version}` ·
`GET|PUT /settings`. Decisions are rate limited to 60 per member per minute.

## Verification status

Provider writes were tested **only against simulated Google Ads and Meta backends** (request
shapes, dry runs, rejections, timeouts, lost responses, reconciliation). No live campaign was
changed. Live verification requires a Google Ads developer token with write access to a test
account and, for Meta, an app with `ads_management` approved.
