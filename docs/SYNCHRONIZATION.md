# Synchronization engine

Background synchronization of advertising metadata on BullMQ + Redis. Code:
`apps/api/src/modules/integrations/sync/` and `apps/api/src/queues/integration-queues.ts`.

## Processes

- **API**: produces jobs (initial sync after account selection, manual "Sync now",
  "Refresh accounts").
- **Worker** (`npm run dev:worker` / `start:worker`): one BullMQ worker per queue plus the
  scheduler worker. Requires `REDIS_URL`; the API runs without Redis, but then reports
  `backgroundSyncAvailable: false` and returns 503 for manual syncs.

## Queues

| Queue | Job | Concurrency |
|---|---|---|
| `google-ads-account-sync` | Discover accounts / hierarchy of a Google connection | 2 |
| `google-ads-campaign-sync` | Campaigns + budgets + ad groups of one customer | 4 |
| `meta-account-sync` | Discover ad accounts of a Meta connection | 2 |
| `meta-campaign-sync` | Campaigns of one ad account | 3 |
| `meta-adset-sync` | Ad sets of one ad account | 3 |
| `meta-ad-sync` | Ads of one ad account | 3 |
| `integration-sync-scheduler` | Repeating tick that enqueues the jobs above | 1 |

Job payload: `{ organizationId, integrationId, adAccountId?, resource, trigger, chain }`.
**Payloads contain identifiers only** — never tokens. Meta jobs chain
`campaigns → adSets → ads` so parent references resolve.

## Guarantees

| Requirement | Mechanism |
|---|---|
| Tenant isolation | Every run loads the integration/account with `{ _id, organizationId }` from the job and reads credentials by `(organizationId, integrationId)` (with AAD binding). A forged job naming another organization's records finds nothing and is skipped |
| Duplicate prevention | BullMQ deduplication key `queue__org__account`: while a job is waiting/active, identical requests are no-ops (`alreadyQueued`) |
| Job locking | A lease per account+resource (`sync.<resource>.lockedUntil/lockToken`, 30 min) acquired atomically; a second run is skipped (`locked`); an expired lease (crashed worker) can be taken over; only the lease holder can release |
| Idempotency | Upserts keyed by unique `(organizationId, adAccountId, externalId)`; re-running a job converges to the same state |
| Retries | 6 attempts, exponential backoff from 30 s for transient errors (network, 5xx) |
| Rate limits | Provider throttling → job moved to *delayed* for the provider-indicated time **without consuming an attempt**; state `RATE_LIMITED` |
| Permanent errors | Permission / invalid request → `UnrecoverableError` (no retries); state `FAILED` |
| Revoked access | AUTH errors (refresh `invalid_grant`, Meta 190) mark the connection `REAUTH_REQUIRED` + audit; further jobs are skipped until reconnect |
| No redundant downloads | Google `change_status`, Meta `updated_time` filtering; "unchanged" runs write nothing |
| Visibility | Per-resource state on each account (`status`, `lastStartedAt`, `lastCompletedAt`, `lastSuccessfulAt`, `itemsSynced`, `consecutiveFailures`, `lastError`, `cursor`); integration-level `accountSync`, `lastSyncedAt`, `lastError`; failed jobs kept 7 days and listed per organization at `GET /integrations/sync-jobs/failed` |

Sync states: `IDLE → QUEUED → RUNNING → SUCCEEDED | FAILED | RATE_LIMITED`. A non-final
failed attempt shows `QUEUED` (a retry is pending). Runs skipped because the account was
deselected or the connection became inactive clear their pending `QUEUED` marker.

## Scheduling

The worker registers a job scheduler (`upsertJobScheduler`, idempotent) running every
`INTEGRATION_SYNC_INTERVAL_MINUTES` (default 360). Each tick:

1. marks connections with an expired `tokenExpiresAt` as `REAUTH_REQUIRED`;
2. enqueues an incremental chain for every **selected** account of `ACTIVE`/`ERROR` connections;
3. enqueues account discovery for connections not rediscovered in 24 h.

The tick reads across tenants (a system job), but only enqueues jobs that carry each
record's own organization ID.

## Normalized data

| Collection | Google | Meta |
|---|---|---|
| `campaigns` | campaign (+ budget) | campaign |
| `adgroups` | ad group (`kind: AD_GROUP`) | ad set (`kind: AD_SET`) |
| `ads` | — (later milestone) | ad |

Each document keeps normalized fields (status, budget in micros, objective/channel…) and
`providerData` with the provider's own fields. Status values: `ACTIVE`, `PAUSED`,
`REMOVED`, `ARCHIVED`, `UNKNOWN`, with the provider value kept in `providerStatus` /
`effectiveStatus`.

## Operating

- Start: `docker compose up -d redis` (or a managed Redis), then the worker.
- Inspect: failed jobs via the API endpoint above; sync health in the Integrations UI.
- Restart-safe: jobs persist in Redis; leases expire; the scheduler upsert is idempotent.
- Production Redis must use `maxmemory-policy noeviction` (BullMQ requirement); the compose
  file sets it.

## Adding a provider

Implement `AdvertisingProvider` (`providers/types.ts`): authorization URL, code exchange,
refresh, revoke, account discovery, and `syncResource` returning normalized changes. Add its
queues in `integration-queues.ts` and its resources in `SYNC_RESOURCES`. OAuth, the vault,
selection, scheduling and persistence need no changes. Write operations (budget changes,
pause/resume, creation) will be separate, permission- and approval-gated provider methods;
the read-only interface does not expose them.
