# Performance synchronization

How performance data is imported from Google Ads and Meta and kept up to date. Entity
(metadata) synchronization from M2 is described in [SYNCHRONIZATION.md](SYNCHRONIZATION.md).

> Synchronization against the real Google Ads and Meta APIs is **pending live verification**:
> the pipeline is tested end to end with fake provider responses (unit, integration and real
> Redis/BullMQ tests), but no provider credentials are configured in this environment. See
> [GOOGLE_ADS_REPORTING.md](GOOGLE_ADS_REPORTING.md) and [META_ADS_REPORTING.md](META_ADS_REPORTING.md).

Code: `apps/api/src/modules/performance/sync/` (`performance-sync.service.ts`,
`performance-scheduler.ts`), queues in `apps/api/src/queues/integration-queues.ts`, workers
in `apps/api/src/modules/integrations/sync/sync-processors.ts` (started by `worker.ts`).

## Triggers

| Trigger | Mode | When |
|---|---|---|
| `initial` | backfill | An ad account is selected for synchronization (`POST /integrations/:provider/accounts/select`). The account shows "Synchronization in progress" until it completes. |
| `scheduled` | incremental (or backfill if never completed) | Every `PERFORMANCE_SYNC_INTERVAL_MINUTES` (default 360) for each selected account of an active integration. |
| `manual` | incremental, backfill, or an explicit range | `POST /api/v1/performance/sync` (`integrations:manage`, audited). A manual range is at most 370 days and cannot end in the future. |

Requests return `202` with counts of queued and already-queued accounts. Without Redis the
API answers `503`: background synchronization requires `REDIS_URL`.

## Queues and workers

| Queue | Jobs |
|---|---|
| `google-ads-performance-sync` | One job per Google Ads account. |
| `meta-insights-sync` | One job per Meta ad account. |
| `integration-sync-scheduler` | Repeating `scheduled-performance-sync` job: enqueues due accounts and runs the staleness check. |

- **Deduplication**: BullMQ deduplication keyed by account, so while a sync is queued or running for an account, further requests are no-ops.
- **Retries**: 6 attempts, exponential backoff from 30 s.
- **Rate limits**: a provider rate limit raises `SyncRateLimitedError`; the job is moved back to *delayed* (`DelayedError`) for the provider's retry delay **without** consuming an attempt.
- **Permanent errors** (revoked token, account access removed) raise `UnrecoverableError`: no retries; the integration is marked as needing re-authorization and a `SYNC_FAILURE` alert is raised.
- Worker lock duration: 15 minutes, renewed while the job runs.

## Lease

Besides queue deduplication, each run takes a **lease** on the ad account
(`performanceSync.lockedUntil` / `lockToken`, 60 minutes) with an atomic conditional update.
A second worker that picks up the same account skips it. The lease is released when the run
finishes or fails.

## Date ranges

Computed by `resolveRange` in the organization's time zone (`today`):

- **Backfill**: the last `PERFORMANCE_BACKFILL_DAYS` days (default 90) up to today. **Resumable**: if a previous backfill stopped part-way, the next run continues the day after the covered range instead of starting over.
- **Incremental**: from the day after `coveredTo`, but always including the last `PERFORMANCE_REFETCH_DAYS` days (default 7). Conversions are attributed after the click and platforms adjust recent numbers, so recent days are re-read every time.
- **Manual**: exactly the requested range, clamped to the last 3 years and to today.
- An account without a completed backfill always runs a backfill.

The range is split into chunks (31 days for Google, 7 for Meta) processed **oldest first**.
Coverage (`coveredFrom`, `coveredTo`) is recorded after each chunk.

## Writing rows (idempotent)

For each report part and chunk:

1. Rows are normalized ([PERFORMANCE_DATA_ARCHITECTURE.md](PERFORMANCE_DATA_ARCHITECTURE.md)) and conversion definitions applied.
2. Each row is **upserted** on the fact table's unique key (`bulkWrite`, unordered). Existing rows keep `firstSyncedAt`, get `revision + 1` and `source.syncRunId` = this run. Re-running the same range therefore never creates duplicates.
3. **Partition replacement**: rows of that part, account and chunk that were not written by this run are deleted. A campaign whose numbers were retroactively removed by the platform does not leave stale rows behind.

If a part fails (an incompatible query, an unavailable breakdown), the error is recorded on
the run, the part's existing rows for that chunk are **kept**, and the other parts continue.
The run ends as `PARTIAL`.

## Run records

Each run writes a `performancesyncruns` document: mode, trigger, requested range, completed
range, per-chunk progress, records imported/failed, errors (part, code, message), API
version, start and finish. Statuses: `RUNNING`, `SUCCEEDED`, `PARTIAL`, `RATE_LIMITED`,
`FAILED`. The account's `performanceSync` summarizes the latest state (status, last
attempt, last success, coverage, backfill completion, records, last error). Both appear in
the campaign page's synchronization history and `GET /performance/sync/status`.

## After a run

On success or partial success:

1. The organization's analytics cache version is incremented (dashboards show new data immediately).
2. Open `SYNC_FAILURE` and `STALE_DATA` alerts for the account are resolved, then alert rules are evaluated ([ANALYTICS_ENGINE.md](ANALYTICS_ENGINE.md#alerts)).

On a failed final attempt the account is marked `FAILED` with the error, a `SYNC_FAILURE`
alert is raised, and, if any records were written before the failure, the cache is still
invalidated.

The scheduler also raises `STALE_DATA` for selected accounts without a successful sync for
`staleAfterHours` (default 36) and resolves it once data is fresh.

## Operating

- Start the worker: `npm run dev:worker` (development) or `node apps/api/dist/worker.js`.
- Check status: `GET /api/v1/performance/sync/status` or Workspace → Integrations.
- Force a re-import of a range (for example after changing attribution settings in Meta): `POST /api/v1/performance/sync` with `{ "mode": "manual", "from": "2026-10-01", "to": "2026-10-31" }`.
- Re-run a full backfill: `{ "mode": "backfill" }`.

## Tests

| Test | Covers |
|---|---|
| `apps/api/test/performance-sync.test.ts` | Backfill, resume, incremental refetch, idempotent re-sync, partition replacement, partial failure, rate-limit and permanent failure classification, Meta de-duplication, Google lead categories. |
| `apps/api/test/queues-redis.test.ts` | Real Redis/BullMQ: a backfill job through the performance worker, then the scheduler enqueuing an incremental run; schedule registration is idempotent. |
| `apps/api/test/analytics-api.test.ts`, `analytics-cache.test.ts` | API results, permissions, tenant isolation, cache isolation and invalidation. |

All of these use fakes for the provider HTTP APIs. They are not live provider verification.
