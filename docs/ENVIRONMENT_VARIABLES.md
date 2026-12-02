# Environment variables

A single `.env` at the repository root (copy `.env.example`; never commit `.env`). Real
environment variables override the file.

- **API / worker** validate everything with Zod at startup (`packages/config/src/server-env.ts`).
  Invalid configuration prints the variable names and problems, never the values, and exits 1.
- **Web** reads only `API_URL` and `NEXT_PUBLIC_*` from the root `.env` (`apps/web/next.config.ts`).
  Backend secrets never enter the Next.js process, and only `NEXT_PUBLIC_*` reaches the browser.
- Blank values count as unset.
- **Credential groups are all-or-nothing:** setting some of a provider's variables but not all
  is a startup error, so a half-configured provider never reaches runtime.

## Application

| Variable | Required | Default | Description |
|---|---|---|---|
| `NODE_ENV` | no | `development` | `development` \| `test` \| `production`. Production enables `Secure` cookies and placeholder-secret rejection. |
| `WEB_URL` | no | `http://localhost:3000` | Public web URL. Always in the CORS/origin allowlist; used in invitation links. |
| `API_URL` | no | `http://localhost:4000` | API base URL. The web server proxies `/api/*` here. |
| `API_PORT` | no | `4000` | API listen port. |
| `LOG_LEVEL` | no | `info` | pino level (`fatal`…`trace`, `silent`). |
| `CORS_ALLOWED_ORIGINS` | no | – | Extra comma-separated origins allowed for CORS and CSRF origin checks. |
| `TRUST_PROXY` | no | `0` | Number of trusted proxy hops for client-IP detection. Use `1` behind the Next.js proxy or one load balancer. Do not set it when the API is directly exposed, or `X-Forwarded-For` becomes spoofable. |
| `COOKIE_DOMAIN` | no | – | Cookie domain, e.g. `.example.com` for sibling subdomains. |

## Database

| Variable | Required | Default | Description |
|---|---|---|---|
| `MONGODB_URI` | **yes** | – | `mongodb+srv://` (Atlas) or `mongodb://`. Must be a **replica set** (transactions); startup fails on a standalone `mongod`. Local: `mongodb://127.0.0.1:27017/marketing_platform?replicaSet=rs0&directConnection=true` with `docker compose up -d`. |
| `MONGODB_DB_NAME` | no | from URI | Overrides the database name. |
| `REDIS_URL` | no* | – | `redis://` / `rediss://`. Enables BullMQ queues, the worker (*required for background synchronization*) and shared rate limits. If set but unreachable, startup fails. |

## Authentication

| Variable | Required | Default | Description |
|---|---|---|---|
| `JWT_ACCESS_SECRET` | **yes** | – | ≥ 32 chars. HS256 key for access tokens. |
| `JWT_REFRESH_SECRET` | **yes** | – | ≥ 32 chars and different from the access secret. |
| `JWT_ACCESS_EXPIRES_IN` | no | `15m` | Duration: `<n>s\|m\|h\|d`. |
| `JWT_REFRESH_EXPIRES_IN` | no | `30d` | Absolute session lifetime. |

Generate secrets: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.
In production, values that look like placeholders (`change-me`, `example`, …) are rejected.

## Integration token vault

| Variable | Required | Description |
|---|---|---|
| `TOKEN_ENCRYPTION_KEY` | **when any ad provider is configured** | 32 random bytes as 64 hex chars or base64. AES-256-GCM key for OAuth tokens at rest. No fallback is generated. |
| `TOKEN_ENCRYPTION_PREVIOUS_KEYS` | no | Comma-separated previous keys, decrypt-only, during rotation. |

Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
Rotation procedure: [OAUTH_SECURITY.md](OAUTH_SECURITY.md#key-management).

The application starts without any advertising credentials; providers are then reported as
`NOT_CONFIGURED` with the exact reason (missing credentials or missing vault key), and the
API logs it at startup.

## Google Ads

> M14: the Google Ads and Meta application credentials are deployment defaults too; each organization can register its own application in the dashboard. OAuth redirect URIs default to `<WEB_URL>/api/v1/integrations/{google,meta}/callback` when not set.

All three or none. Setup: [GOOGLE_ADS_INTEGRATION.md](GOOGLE_ADS_INTEGRATION.md).

| Variable | Default | Description |
|---|---|---|
| `GOOGLE_CLIENT_ID` | – | OAuth client ID (Web application) |
| `GOOGLE_CLIENT_SECRET` | – | OAuth client secret |
| `GOOGLE_REDIRECT_URI` | – | Must be `<WEB_URL>/api/v1/integrations/google/callback` and registered in Google Cloud |
| `GOOGLE_ADS_API_VERSION` | `v26` | Google Ads API version (`vNN`), used for every Ads request |

## Google Drive file storage

Setup, scope and troubleshooting: [GOOGLE_DRIVE.md](GOOGLE_DRIVE.md). Separate from the Google Ads variables; server only.

| Variable | Default | Notes |
| --- | --- | --- |
| `GOOGLE_DRIVE_ENABLED` | `false` | `true` requires the three values below and `TOKEN_ENCRYPTION_KEY` |
| `GOOGLE_DRIVE_CLIENT_ID` | – | OAuth client (Web application) |
| `GOOGLE_DRIVE_CLIENT_SECRET` | – | Secret; never a `NEXT_PUBLIC_` variable |
| `GOOGLE_DRIVE_REDIRECT_URI` | – | `<WEB_URL>/api/v1/drive/callback`, registered in Google Cloud |

## Meta

All three credential variables or none. Setup: [META_ADS_INTEGRATION.md](META_ADS_INTEGRATION.md).

| Variable | Default | Description |
|---|---|---|
| `META_APP_ID` | – | Meta app ID (Business app with Marketing API) |
| `META_APP_SECRET` | – | App secret (also signs `appsecret_proof`) |
| `META_REDIRECT_URI` | – | Must be `<WEB_URL>/api/v1/integrations/meta/callback` and registered in the app |
| `META_GRAPH_API_VERSION` | `v26.0` | Graph / Marketing API version (`vNN.N`), used for every Graph and dialog URL |

## Synchronization

| Variable | Default | Description |
|---|---|---|
| `INTEGRATION_SYNC_INTERVAL_MINUTES` | `360` | Scheduled incremental sync interval (15–1440). Read by the worker. |
| `PERFORMANCE_BACKFILL_DAYS` | `90` | Days of history imported on an ad account's first performance sync (1–1095). Interrupted backfills resume where they stopped. |
| `PERFORMANCE_REFETCH_DAYS` | `7` | Most recent days re-fetched on every incremental sync, so late-attributed conversions and provider adjustments are picked up (1–28). |
| `PERFORMANCE_SYNC_INTERVAL_MINUTES` | `360` | Scheduled performance sync interval (30–1440). Read by the worker. |
| `ANALYTICS_CACHE_TTL_SECONDS` | `600` | TTL of the Redis analytics cache (organization-scoped keys, invalidated after every successful sync and settings change). `0` disables caching. Without Redis, analytics are computed per request. |

See [PERFORMANCE_SYNCHRONIZATION.md](PERFORMANCE_SYNCHRONIZATION.md) and [ANALYTICS_ENGINE.md](ANALYTICS_ENGINE.md).

## Lead ingestion

| Variable | Default | Description |
|---|---|---|
| `META_WEBHOOK_VERIFY_TOKEN` | — | Random string entered as the *Verify token* of the Meta app's Page webhook. Without it the Meta leadgen webhook refuses verification. Signatures are checked with `META_APP_SECRET`. |
| `META_LEAD_ADS_ENABLED` | `false` | `true` adds `leads_retrieval`, `pages_show_list`, `pages_read_engagement`, `pages_manage_metadata`, `pages_manage_ads` to the Meta OAuth request. Enable only after the Meta app has these permissions (App Review for people outside the app's roles). |
| `LEAD_POLL_INTERVAL_MINUTES` | `60` | Interval of the polling safety net for Google lead form sources (with selected accounts) and Meta Pages (15–1440). Read by the worker. |
| `LEAD_RAW_PAYLOAD_RETENTION_DAYS` | `90` | Raw provider/form payloads (encrypted with `TOKEN_ENCRYPTION_KEY`) are purged after this many days (1–730). |
| `LEAD_FORM_RATE_LIMIT_PER_MINUTE` | `10` | Public website-form submissions per client IP per form per minute (Redis-backed when `REDIS_URL` is set). |

See [LEAD_INGESTION_ARCHITECTURE.md](LEAD_INGESTION_ARCHITECTURE.md), [META_LEAD_ADS_INGESTION.md](META_LEAD_ADS_INGESTION.md) and [LEAD_DATA_PRIVACY.md](LEAD_DATA_PRIVACY.md).

## AI providers and intelligence (M6)

**Since M14 these are deployment defaults.** Organizations configure their own provider, keys and models in
the dashboard ([SERVICE_SETTINGS.md](SERVICE_SETTINGS.md)); the variables below apply only to organizations that
have saved nothing for that service. Keys are server-only.

| Variable | Default | Description |
|---|---|---|
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` | — / `claude-opus-5-5` | Anthropic Claude |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | — / — | OpenAI (model required) |
| `GOOGLE_GEMINI_API_KEY` / `GEMINI_MODEL` | — / — | Google Gemini (model required) |
| `AI_DEFAULT_PROVIDER` | first configured | `anthropic` \| `openai` \| `gemini` |
| `AI_AGENT_MODELS` | — | `agent=provider:model,…` per-agent **model** overrides; only entries for the organization's active provider apply |
| `AI_FALLBACK_PROVIDERS` | — | **Ignored.** There is no cross-provider fallback (M14) |
| `AI_REQUEST_TIMEOUT_MS`, `AI_MAX_RETRIES`, `AI_MAX_OUTPUT_TOKENS`, `AI_TEMPERATURE` | 120000, 2, 8000, — | Request limits |
| `AI_PRICING` | — | `provider:model=in/out@YYYY-MM-DD` (USD / 1M tokens); without it costs are unknown |
| `AI_DEFAULT_MONTHLY_TOKEN_BUDGET`, `AI_DEFAULT_MONTHLY_COST_BUDGET_USD` | unlimited | Default organization budgets |
| `AI_MAX_CONCURRENT_RUNS_PER_ORG`, `AI_MAX_RUNS_PER_HOUR_PER_ORG` | 2, 30 | Run limits |
| `AI_BRAIN_REFRESH_HOURS` | 24 | Scheduled Marketing Brain refresh interval |
| `AI_TEST_PROVIDER_ENABLED`, `AI_TEST_PROVIDER_DELAY_MS` | false, 0 | Deterministic labeled test provider; refused in production |
| `RESEARCH_SEARCH_PROVIDER` | `none` | `tavily` \| `brave` |
| `TAVILY_API_KEY`, `BRAVE_SEARCH_API_KEY` | — | Key for the chosen search provider |

Details: [AI_PROVIDER_CONFIGURATION.md](AI_PROVIDER_CONFIGURATION.md), [AI_COST_CONTROLS.md](AI_COST_CONTROLS.md).

## Production requirements (M10)

With `NODE_ENV=production` startup additionally requires `https://` `WEB_URL` and `API_URL` and a `REDIS_URL`
(background jobs, shared rate limits), and rejects placeholder JWT secrets and the AI test provider.
SMTP (`SMTP_HOST`, `SMTP_PORT`, `EMAIL_FROM`) is needed for invitation emails and scheduled report delivery.
See [DEPLOYMENT.md](DEPLOYMENT.md).

## Optimization (M7)

| Variable | Default | Description |
|---|---|---|
| `META_ADS_MANAGEMENT_ENABLED` | `false` | Requests `ads_management` in Meta OAuth so approved optimization actions can be executed on Meta. Requires Meta App Review; existing connections must reconnect. Google uses the existing `adwords` scope. |

Execution itself is switched on per organization in Optimization settings (off by default).

## Storage (M13)

Generated images and rendered videos. Reports stay in MongoDB.

| Variable | Default | Description |
|---|---|---|
| `STORAGE_PROVIDER` | `local` | `local` \| `s3` |
| `STORAGE_LOCAL_DIR` | `./storage` | Directory for `local` (development / single server; git-ignored) |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `S3_REGION` | – | All required when `STORAGE_PROVIDER=s3` |
| `S3_ENDPOINT` | – | Optional S3-compatible endpoint (Cloudflare R2, MinIO) |

## Intelligence, media and video (M13)

The credentials in this table (`META_AD_LIBRARY_ACCESS_TOKEN`, the image key, S3 values) are also deployment defaults
since M14; organizations can save their own in the dashboard. Limits and `VIDEO_*` switches stay here.

| Variable | Default | Description |
|---|---|---|
| `META_AD_LIBRARY_ACCESS_TOKEN` | – | Meta Ad Library (Graph `ads_archive`) for competitor ads. Requires a Meta developer account with identity verification. Without it the feature shows as unavailable. |
| `IMAGE_PROVIDER` | `none` | `openai` \| `none`. `openai` also needs `OPENAI_API_KEY`. With `none`, only the test provider produces labeled placeholder images. |
| `IMAGE_MODEL` | `gpt-image-1` | OpenAI image model |
| `MEDIA_MONTHLY_IMAGE_LIMIT` | `200` | Generated images per organization per month (0 disables) |
| `VIDEO_RENDER_ENABLED` | `false` | Enables Remotion rendering on this server |
| `VIDEO_MONTHLY_RENDER_LIMIT` | `20` | Renders per organization per month |
| `VIDEO_RENDERER_DIR` | `apps/video` | Path to the renderer package |

See [INTELLIGENCE.md](INTELLIGENCE.md) and [VIDEO_PRODUCTION.md](VIDEO_PRODUCTION.md).

## Email

| Variable | Description |
|---|---|
| `SMTP_HOST`, `SMTP_PORT`, `EMAIL_FROM` | Group: all or none. Enables invitation emails (port 465 uses implicit TLS). |
| `SMTP_USER`, `SMTP_PASSWORD` | Group: both or neither. SMTP authentication. |

Without SMTP, invitation links are returned once to the inviter for manual sharing.

## Web (public)

| Variable | Default | Description |
|---|---|---|
| `NEXT_PUBLIC_APP_NAME` | `Marketing Platform` | Product name in the UI. Never put secrets in `NEXT_PUBLIC_*`. |

## Test-only

| Variable | Description |
|---|---|
| `TEST_MONGODB_URI` | Run API tests against an existing MongoDB **replica set** instead of an in-memory one. |
| `MONGOMS_SYSTEM_BINARY` | Path to a local `mongod` for the in-memory replica set (skips the binary download). |
| `TEST_REDIS_URL` | Enables `test/queues-redis.test.ts` (BullMQ against a real Redis). Without it those tests are reported as **skipped**. |
| `TEMP` / `TMP` | Where the in-memory MongoDB writes data. It needs ≥ 500 MB free; point it at a roomy drive if the system drive is full. |
