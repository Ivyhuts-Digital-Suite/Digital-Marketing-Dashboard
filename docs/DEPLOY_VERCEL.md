# Deploy on Vercel, with cron-job.org for background jobs

One Vercel project from this repository (the API runs inside the web app), plus managed services:

| Service | Purpose |
|---|---|
| Vercel project (Root Directory `apps/web`) | dashboard, API and job runner |
| MongoDB Atlas | database; allow `0.0.0.0/0` under Network Access (Vercel has no fixed IPs) |
| Managed Redis (for example Upstash, TCP `rediss://` URL, eviction off) | queues and rate limits |
| S3-compatible storage (AWS S3 or Cloudflare R2) | files; Vercel has no persistent disk |
| cron-job.org | triggers background jobs |

## 1. Vercel project

Import the repository, set Root Directory to `apps/web`, keep "include files outside the root directory" on.
`apps/web/vercel.json` supplies the build command. Environment variables:

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `WEB_URL`, `API_URL` | both `https://<domain>` |
| `TRUST_PROXY` | `1` |
| `NEXT_PUBLIC_APP_NAME` | `Pulse Grow` |
| `MONGODB_URI`, `MONGODB_DB_NAME` | from Atlas |
| `REDIS_URL` | `rediss://…` |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `TOKEN_ENCRYPTION_KEY` | newly generated |
| `CRON_SECRET` | random string, at least 32 characters |
| `STORAGE_PROVIDER` | `s3`, with `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `S3_REGION` (`S3_ENDPOINT` for R2) |
| `VIDEO_RENDER_ENABLED` | `false` |
| `GOOGLE_REDIRECT_URI` | `https://<domain>/api/v1/integrations/google-ads/callback` |
| `META_REDIRECT_URI` | `https://<domain>/api/v1/integrations/meta/callback` |
| `GOOGLE_DRIVE_REDIRECT_URI` | `https://<domain>/api/v1/integrations/google-drive/callback` |
| Others | the Google, Meta, Gemini and SMTP values from `.env.example` |

## 2. Database indexes

Run once, and after schema changes, from a machine whose `.env` points at the production database:

```bash
npm run db:sync-indexes -w @mp/api
```

## 3. cron-job.org

| Setting | Value |
|---|---|
| URL | `https://<domain>/api/v1/cron/run` |
| Schedule | every minute |
| Method | `GET` |
| Header | `Authorization: Bearer <CRON_SECRET>` |

The endpoint answers `202` immediately and processes jobs for `CRON_RUN_SECONDS` (default 45).
`401` means the header or secret is wrong. Enable failure notifications on cron-job.org.

## 4. Provider consoles

Register the three redirect URIs above, and the Meta webhook
`https://<domain>/api/v1/webhooks/meta/leadgen`.

## 5. Verify

`https://<domain>/api/v1/health/ready` shows `mongodb`, `redis` and, after the first cron call, `worker` as `up`.

## Limits on Vercel

- Request bodies over 4.5 MB are rejected, so large workbook and footage uploads fail.
- Video rendering and carousel export need Chrome and a long-running process; they are unavailable.
- Background work starts with the next cron call, so expect up to about a minute of delay.
- A job that outlasts the function limit (300 s) is retried by the queue; very large imports may not finish.
- Frequent polling uses many Redis commands; check your Redis plan's quota.

For these features without limits, run `npm run start:worker` on an always-on server; it uses the same queues.
