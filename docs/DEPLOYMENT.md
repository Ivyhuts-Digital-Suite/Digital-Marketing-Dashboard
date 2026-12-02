# Deployment

The platform is three Node.js processes built from this monorepo, plus MongoDB and Redis:

| Process | Command | Scale | Notes |
|---|---|---|---|
| API | `npm run start:api` (`node dist/server.js`) | horizontally | stateless; behind HTTPS |
| Web | `npm run start:web` (`next start`) | horizontally | serves the UI and proxies `/api/*` to `API_URL` |
| Worker | `npm run start:worker` (`node dist/worker.js`) | 1+ instances | all background jobs; BullMQ coordinates instances |
| MongoDB | Atlas (replica set required — transactions are used) | | |
| Redis | managed Redis 7 (`rediss://` recommended) | | queues, rate limits, analytics cache, worker heartbeat |

Node.js ≥ 22.12, npm ≥ 10.

## 1. Provision

1. **MongoDB Atlas**: a dedicated cluster (M10+ for production), a database user with `readWrite` on
   the application database, network access limited to your hosts (or private endpoint). Use the
   `mongodb+srv://` URI and set `MONGODB_DB_NAME`. Optionally a second, restricted role without
   `update`/`remove` on `auditlogs` and `optimizationactionevents` for database-level append-only.
2. **Redis**: TLS, password, `maxmemory-policy noeviction` (BullMQ requires that jobs are never evicted).
3. **SMTP** (invitations and scheduled reports): `SMTP_HOST`, `SMTP_PORT`, `EMAIL_FROM` (+ credentials).
4. **TLS / proxy**: terminate HTTPS at a load balancer; set `TRUST_PROXY` to the number of proxies.

## 2. Configure

Copy `.env.example` into your secret manager (never into the repository). Required in production:
`NODE_ENV=production`, `WEB_URL` and `API_URL` (https), `MONGODB_URI`, `MONGODB_DB_NAME`, `REDIS_URL`,
`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` (generated, distinct), `TOKEN_ENCRYPTION_KEY` (as soon as an ad
provider is configured). Startup validates everything and exits with a value-free message on errors.
See [ENVIRONMENT_VARIABLES.md](ENVIRONMENT_VARIABLES.md).

Provider setup:

| Integration | Configure | Callback / webhook URLs (on the WEB origin) |
|---|---|---|
| Google Ads | OAuth client; Explorer, Basic or Standard API access on its Cloud project for live accounts — [GOOGLE_ADS_INTEGRATION.md](GOOGLE_ADS_INTEGRATION.md) | `https://<web>/api/v1/integrations/google/callback` |
| Meta | App with Marketing API, App Review for `ads_read`/`business_management` (+ `ads_management` for approved execution, lead permissions for lead ads) — [META_ADS_INTEGRATION.md](META_ADS_INTEGRATION.md) | `https://<web>/api/v1/integrations/meta/callback`; webhook `https://<web>/api/v1/webhooks/meta/leadgen` |
| Google lead forms | Webhook URL + key per source — [LEAD_INGESTION_ARCHITECTURE.md](LEAD_INGESTION_ARCHITECTURE.md) | shown on the lead source page |
| Website forms | Allowed origins per form | public form endpoint |
| AI | provider keys and models — [AI_PROVIDER_CONFIGURATION.md](AI_PROVIDER_CONFIGURATION.md) | — |

## 3. Build and release

```bash
npm ci
npm run check                                  # typecheck, lint, tests, build
npm run db:sync-indexes -w @mp/api             # create/sync indexes (autoIndex is off in production)
# deploy the build output (apps/api/dist, apps/web/.next) and start the three processes
```

Rollout order: sync indexes → worker → API → web. All schema changes in this codebase are additive
(new fields have defaults; new collections are created on first write), so a rolling deploy does not
need a data migration. If a future change requires one, write an idempotent script under
`apps/api/src/scripts` and run it between the index sync and the API rollout.

## 4. Verify after deploy

- `GET /api/v1/health` (liveness) and `GET /api/v1/health/ready` — `mongodb: up`, `redis: up`,
  `worker: up` (heartbeat within 90 s).
- Sign in, open Workspace → Integrations: providers show "available" (or the configuration reason).
- `npm run ai:live-check -w @mp/api` (costs a few tokens) when AI is configured.
- Connect a **test** Google Ads / Meta account, select it, wait for the first sync.
- Keep **optimization execution disabled** until the live checks in
  [OPTIMIZATION_AND_EXECUTION.md](OPTIMIZATION_AND_EXECUTION.md) pass on test campaigns.

## Production checklist

- [ ] All secrets in a secret manager; `.env` never committed; the Atlas password exposed during
      development has been rotated.
- [ ] HTTPS everywhere; `TRUST_PROXY` correct; `COOKIE_DOMAIN` only if web and API use sibling domains.
- [ ] Redis `noeviction`, persistence enabled; MongoDB backups enabled (see OPERATIONS.md).
- [ ] At least one worker running; readiness shows `worker: up`.
- [ ] SMTP configured if invitations or scheduled reports are used.
- [ ] OAuth redirect URIs and webhooks registered on the provider side with the WEB origin.
- [ ] Live verification of each enabled integration completed and recorded.
- [ ] Monitoring and alerts configured (OPERATIONS.md).
