# AI cost and usage controls

## Accounting

- Every provider call's tokens (input + output) are added to the execution, **including
  failed attempts and repair rounds**. Retries happen inside one execution under one budget
  reservation.
- Cost = tokens × configured price (`AI_PRICING`, USD per million tokens, with the date the
  price was taken). Models without pricing have **unknown** cost; their tokens are tracked as
  “unpriced” and the UI says so instead of showing an amount. The test provider has no cost.
- Monthly ledger per organization (`aiusagemonths`): used and reserved tokens/cost, unpriced
  tokens, per provider:model and per agent (runs, failures, tokens), running executions. The
  `ai-maintenance` job reconciles it from executions.

## Budgets and limits

| Control | Where | Behaviour |
|---|---|---|
| Monthly token budget | AI settings (default `AI_DEFAULT_MONTHLY_TOKEN_BUDGET`) | Reservation refused when used + reserved + estimate would exceed it → task `FAILED`, execution `BLOCKED`, `BUDGET_EXCEEDED` |
| Monthly cost budget | AI settings (default `AI_DEFAULT_MONTHLY_COST_BUDGET_USD`) | Same; with an unpriced model the cost cannot be checked, so the request is refused rather than guessed |
| Per-agent monthly tokens | AI settings | Same, per agent |
| Warning threshold | AI settings (default 80%) | Warning on AI activity |
| Per-request output | `AI_MAX_OUTPUT_TOKENS` + agent limit | Responses cut at the cap fail as invalid output |
| Context size | 60,000 characters (refused at 1.5×) | `LIMIT_EXCEEDED` |
| Concurrency | `AI_MAX_CONCURRENT_RUNS_PER_ORG` | Task waits and is re-queued |
| Hourly runs | `AI_MAX_RUNS_PER_HOUR_PER_ORG` | `LIMIT_EXCEEDED` |
| Submissions | 20 per member per minute | 429 |

## Reservation

Before any model call the orchestrator reserves the agent's worst-case tokens (and cost when
priced) with a **compare-and-set update** on the ledger that also increments the running
count — concurrent requests cannot both pass a limit only one fits. Settlement replaces the
reservation with actual usage exactly once (guarded by `reservation.settled`). Crashed runs
are settled by recovery with the usage they recorded. Duplicate or repeated jobs cannot run a
task twice (lease claim), and identical submissions within a minute return the same task.

Expensive external work (research search and model calls) only starts after the reservation
succeeded.
