# Operations

## Scheduled jobs (BullMQ scheduler queue, run by the worker)

| Job | Interval | Purpose |
|---|---|---|
| `enqueue-scheduled-syncs` | `INTEGRATION_SYNC_INTERVAL_MINUTES` | campaign metadata sync |
| `enqueue-performance-syncs` | `PERFORMANCE_SYNC_INTERVAL_MINUTES` | metrics sync + stale-data alerts |
| `enqueue-lead-polls` | `LEAD_POLL_INTERVAL_MINUTES` | lead polling safety net |
| `lead-maintenance` | periodic | ingestion recovery, raw payload purge |
| `crm-reminders` / `crm-retention` | 1 min / daily | task reminders, contact retention |
| `ai-maintenance` / `ai-scheduled-refresh` | 5 min / hourly | AI task recovery + usage reconcile, Marketing Brain refresh |
| `optimization-maintenance` | 2 min | expire proposals/approvals, recover executions, reconcile uncertain actions |
| `report-scheduler` | 5 min | due report schedules, run recovery, report file purge |

Schedulers are upserted at worker start (idempotent). Queues: metadata/performance sync per provider,
`lead-ingestion`, `ai-tasks`, `optimization-actions`, `report-runs`, `email`.

## Health and monitoring

- **Liveness** `GET /api/v1/health`; **readiness** `GET /api/v1/health/ready` → 503 if MongoDB is down or
  configured Redis is down; `checks.worker` reports the worker heartbeat (informational).
- **Logs**: structured JSON (pino) with request IDs; secrets, cookies and authorization headers are
  redacted; connection strings are stripped of credentials.

Recommended alerts:

| Signal | Source | Action |
|---|---|---|
| readiness 503 | health check | check MongoDB / Redis |
| `worker.status = down` > 3 min | readiness | restart the worker |
| failed sync jobs | Workspace → Integrations → failed jobs; worker logs `Sync job failed` | provider status, re-authorization |
| integrations `REAUTH_REQUIRED` | UI / audit `integration.reauth_required` | ask the owner to reconnect |
| optimization actions `UNCERTAIN` | Optimization → Approvals (Uncertain) | follow the manual recovery text |
| report runs `FAILED`/`PARTIAL` | Scheduled Reports history | SMTP / recipient permissions |
| AI budget warnings | AI activity | adjust budgets |
| error-level logs | log platform | investigate |

## Backup and restore

- **MongoDB Atlas**: enable continuous cloud backup (point-in-time restore). Test a restore into a
  separate cluster quarterly. Credentials in `integrationcredentials` are encrypted with
  `TOKEN_ENCRYPTION_KEY` — **back up the key(s) separately** (secret manager); without them restored
  tokens are unusable and integrations must be reconnected.
- **Redis** holds queues, limits and cache only. If lost, recovery jobs re-dispatch work from MongoDB
  state (AI tasks, optimization actions, report runs, lead events); schedules are re-created at worker
  start. Enable persistence anyway to avoid delays.
- Restore procedure: restore MongoDB → set the same secrets → start worker (recovery runs at startup) →
  API → web → check readiness and the run/execution histories.

## Recovery runbooks

- **Worker crashed / restarted**: leases expire and work is re-queued automatically (AI tasks, report
  runs). Optimization executions that had already sent a change become `UNCERTAIN` and are reconciled
  against the live campaign — never re-sent.
- **Redis outage**: API readiness fails (by design when Redis is configured); after Redis returns,
  restart the worker; maintenance jobs re-dispatch lost work.
- **Provider outage / rate limits**: sync jobs back off and retry; AI providers retry, then fail with a
  category; optimization executions fail before sending or become uncertain and reconcile.
- **Token encryption key rotation**: add the new key first, keep old keys in
  `TOKEN_ENCRYPTION_PREVIOUS_KEYS`, run `npm run vault:rotate -w @mp/api`, then remove old keys.
- **Compromised credential**: rotate the secret (JWT secrets invalidate sessions; provider keys in the
  provider console; database user password in Atlas), redeploy, review the audit log.
- **Suspected cross-tenant issue**: audit log per organization (`/workspace/settings` → audit), tenant
  guard errors in logs (`Tenant guard:`) indicate a bug that was blocked.

## Migrations and indexes

- `npm run db:sync-indexes -w @mp/api` after every deploy that adds models or indexes (autoIndex is off
  in production). TTL indexes (AI traces, chat, report runs, lead events, sync runs) need it too.
- Schema changes are additive; see DEPLOYMENT.md for data migrations.

## Capacity notes

- Report and chat generation run in the worker; increase worker instances for many schedules.
- Analytics responses are cached per organization in Redis (`ANALYTICS_CACHE_TTL_SECONDS`) and
  invalidated after syncs and applied optimization actions.
