# API conventions

Base path: **`/api/v1`**. Breaking changes ship under a new version prefix.

## Response envelope

Success:

```json
{ "success": true, "data": { "organization": { "id": "…" } }, "meta": { "pagination": { "page": 1, "limit": 25, "total": 3, "totalPages": 1 } } }
```

Failure:

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The request is invalid",
    "details": [{ "path": "body.email", "message": "Must be a valid email address" }],
    "requestId": "3f2c…"
  }
}
```

- `data` is always an object with named keys (`{ "members": [...] }`), never a bare array,
  so fields can be added without breaking clients.
- `meta.pagination` accompanies paginated lists (`?page=&limit=`, max limit 100).
- `error.code` is stable and machine-readable (`@mp/shared` → `ERROR_CODES`). `message` is
  safe to show to users. Internal errors are always `INTERNAL_ERROR` with a generic message;
  stack traces and database errors are logged, never returned.

| Status | Codes |
|---|---|
| 400 | `VALIDATION_ERROR`, `BAD_REQUEST`, `ORGANIZATION_REQUIRED` |
| 401 | `UNAUTHENTICATED`, `TOKEN_EXPIRED` (refresh and retry), `INVALID_CREDENTIALS` |
| 403 | `FORBIDDEN`, `ORGANIZATION_ACCESS_DENIED`, `ACCOUNT_DISABLED` |
| 404 | `NOT_FOUND` |
| 409 | `CONFLICT` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 423 | `ACCOUNT_LOCKED` |
| 429 | `RATE_LIMITED` |
| 501 | `NOT_IMPLEMENTED` |
| 503 | readiness `not_ready` |

## Requests

- JSON only, 100 KB body limit. Query strings use the simple parser (no nested objects).
- Every input is validated with a strict Zod schema from `@mp/validators`. Unknown fields are
  rejected (prevents mass assignment such as `platformRole` or `organizationId` in bodies).
- Keys starting with `$` and prototype keys (`__proto__`, `constructor`, `prototype`) are
  rejected anywhere in body, query or params.
- **Tenant selection:** send `X-Organization-Id` on tenant-scoped routes. Routes under
  `/organizations/:organizationId` take it from the path. See [MULTI_TENANCY.md](MULTI_TENANCY.md).
- `X-Request-Id` is accepted if well-formed (8–64 chars `[A-Za-z0-9._-]`) and always echoed.

## Endpoints

| Method & path | Auth | Permission | Notes |
|---|---|---|---|
| `GET /health` | – | – | Liveness |
| `GET /health/ready` | – | – | MongoDB + Redis checks; 503 when not ready |
| `POST /auth/register` | – | – | Sets auth cookies; 201 |
| `POST /auth/login` | – | – | Sets auth cookies |
| `POST /auth/refresh` | refresh cookie | – | Rotates refresh token |
| `POST /auth/logout` | optional | – | Revokes current session, clears cookies |
| `POST /auth/logout-all` | ✓ | – | Revokes every session of the user |
| `GET /auth/me` | ✓ | – | User + accessible organizations with permissions |
| `GET /users/me` · `PATCH /users/me` | ✓ | – | Profile |
| `POST /users/me/password` | ✓ | – | Requires current password; revokes other sessions |
| `GET /organizations` | ✓ | – | Organizations the user is an active member of |
| `POST /organizations` | ✓ | – | Creator becomes owner |
| `GET /organizations/:organizationId` | ✓ | `organization:read` | |
| `PATCH /organizations/:organizationId` | ✓ | `organization:update` | |
| `DELETE /organizations/:organizationId` | ✓ | `organization:archive` | Archives (soft delete) |
| `GET /organization-members` | ✓ + org | `members:read` | |
| `PATCH /organization-members/:memberId` | ✓ + org | `members:update_role` | Role-rank rules apply |
| `DELETE /organization-members/:memberId` | ✓ + org | `members:remove` | Last owner protected |
| `GET /organization-members/invitations` | ✓ + org | `members:invite` | Pending only |
| `POST /organization-members/invitations` | ✓ + org | `members:invite` | Returns `acceptUrl` once if SMTP is unconfigured |
| `DELETE /organization-members/invitations/:invitationId` | ✓ + org | `members:invite` | Revoke |
| `POST /organization-members/invitations/accept` | ✓ | – | Token decides the organization; email must match |
| `GET /integrations` · `GET /integrations/status` | ✓ + org | `integrations:read` | Per provider: availability (+ reason), `backgroundSyncAvailable`, connections with `connectionState`, account counts, sync state |
| `POST /integrations/{google\|meta}/connect` | ✓ + org | `integrations:manage` | Body `{ integrationId? }` (re-authorize). Returns `{ authorizationUrl, expiresAt }`; sets the browser-binding cookie. 503 if the provider is not configured |
| `GET /integrations/{google\|meta}/callback` | **none** (provider redirect) | – | Always `303` to `WEB_URL/workspace/integrations/{slug}?connected=…` or `?error=invalid_state\|browser_mismatch\|not_authorized\|access_denied\|missing_permissions\|exchange_failed` |
| `GET /integrations/{google\|meta}/accounts` | ✓ + org | `integrations:read` | `?integrationId=` optional. Discovered accounts with hierarchy, selection, per-resource sync state, synced counts |
| `POST /integrations/{google\|meta}/accounts/select` | ✓ + org | `integrations:manage` | `{ integrationId, accountIds[] }` replaces the selection; queues initial sync for new accounts |
| `POST /integrations/{google\|meta}/sync` | ✓ + org | `integrations:manage` | `{ integrationId, scope: 'resources'\|'accounts', accountIds? }` → `202 { queued, alreadyQueued }`; 503 without Redis; 409 when reauthorization is required |
| `GET /integrations/sync-jobs/failed` | ✓ + org | `integrations:read` | This organization's failed sync jobs (last 7 days) |
| `GET /integrations/:integrationId` | ✓ + org | `integrations:read` | |
| `GET /integrations/:integrationId/ad-accounts` | ✓ + org | `integrations:read` | |
| `POST /integrations/:integrationId/disconnect` · `DELETE /integrations/:integrationId` | ✓ + org | `integrations:manage` | Revokes at the provider, destroys credentials, deselects accounts; audited |

| `GET /analytics/overview` · `/trends` · `/platform-comparison` · `/google` · `/meta` · `/budget` · `/campaigns` · `/metric-definitions` | ✓ + org | `campaigns:read` | Filters `preset, from, to, compare, providers, accountIds, currency` (+ `granularity` for trends; `search, statuses, sort, order, page, limit` for campaigns). See [ANALYTICS_ENGINE.md](ANALYTICS_ENGINE.md) |
| `GET /analytics/settings` · `PUT /analytics/settings` | ✓ + org | `campaigns:read` · `analytics:manage` | Conversion / lead definitions and alert thresholds; PUT recomputes stored conversions and is audited |
| `GET /campaigns` · `/campaigns/:campaignId` · `/:campaignId/performance` · `/:campaignId/ad-groups` · `/:campaignId/advertisements` | ✓ + org | `campaigns:read` | Campaign list (paginated, `meta.pagination`) and detail |
| `POST /performance/sync` | ✓ + org | `integrations:manage` | `{ accountIds?, mode: incremental\|backfill\|manual, from?, to? }` → `202 { accounts, queued, alreadyQueued }`; 503 without Redis; manual ≤ 370 days; audited |
| `GET /performance/sync/status` | ✓ + org | `campaigns:read` | Per selected account: status, coverage, last success, last error, latest run |
| `GET /performance/alerts` · `POST /performance/alerts/:alertId/acknowledge` | ✓ + org | `campaigns:read` · `analytics:manage` | `?status&types&page&limit`; acknowledge is audited |
| `GET /performance/export?type=accounts\|campaigns\|ad_groups\|ads\|daily\|platforms` | ✓ + org | `campaigns:read` + `reports:read` | CSV (UTF-8 BOM) honouring the analytics filters and `campaignId`; audited |
| `GET /leads` · `GET /leads/:leadId` | ✓ + org | `leads:read` | Filters `search, sourceTypes, providers, sourceIds, campaignIds, attributionStatuses, statuses, owners, duplicate, from, to`; `sort, order, page, limit` |
| `POST /leads` · `POST /leads/import` | ✓ + org | `leads:create` | Manual entry (never auto-merged; possible duplicates flagged) · batch import ≤ 100, idempotent on `externalId` |
| `PATCH /leads/:leadId` | ✓ + org | `leads:update` | Optional `version` → 409 on concurrent edits; audited (field names only) |
| `POST /leads/:leadId/attribution` · `POST /leads/:leadId/duplicate-resolution` · `GET /leads/:leadId/raw-payloads` | ✓ + org | `leads:manage` | Audited |
| `DELETE /leads/:leadId` | ✓ + org | `leads:delete` | Erasure of personal data; audited |
| `GET /leads/export` | ✓ + org | `leads:export` | CSV, same filters as the list; audited |
| `GET /leads/reconciliation?from&to` · `GET`/`PUT /leads/attribution-settings` | ✓ + org | `leads:read` (+ `campaigns:read`) / `leads:manage` | |
| `/lead-sources` (`GET`, `POST`, `PATCH /:id`, `POST /:id/rotate-key`, `POST /:id/meta/subscribe`, `POST /:id/poll`, `GET /meta/pages`) | ✓ + org | `leads:read` / `lead_sources:manage` | Status, health, webhook configuration |
| `GET /lead-ingestion/events` · `POST /lead-ingestion/events/:eventId/retry` | ✓ + org | `leads:manage` | Ingestion log and manual retry |
| `GET /public/forms/:formKey` · `POST /public/forms/:formKey/submissions` | **public** | – | Per-form CORS, rate limit, spam hooks; 202 on receipt. See [WEBSITE_FORM_INTEGRATION.md](WEBSITE_FORM_INTEGRATION.md) |
| `GET`/`POST /webhooks/meta/leadgen` · `POST /webhooks/google-ads/leads/:sourceKey` | **provider** | – | Verification token / `X-Hub-Signature-256` / `google_key`. Mounted before the dashboard CORS/CSRF middleware |

Tokens never appear in any response. Provider access is **read-only**; there are no
endpoints that change campaigns, budgets or ads.
| `GET /audit-logs` | ✓ + org | `audit:read` | `?page&limit&action&resourceType&since` |

## Security middleware order

`requestId → requestLogger → helmet → cors → json(100kb) → cookieParser → rejectDisallowedKeys →
/health → globalRateLimit → verifyOrigin → routes → notFound → errorHandler`

- **Rate limits** (per client IP): 300 req/min globally; 20 per 15 min on register/login/password
  change; 120 per 15 min on refresh. Shared via Redis when configured.
- **CSRF:** cookies are `SameSite` (Lax/Strict), and state-changing requests carrying an
  `Origin` outside the allowlist, or `Sec-Fetch-Site: cross-site`, are rejected with 403.
- **Logging:** pino JSON logs with request ID; `Authorization`, `Cookie`, `Set-Cookie` and
  password/token fields are redacted.

## Adding an endpoint

1. Add the Zod schema to `@mp/validators` and any DTO type to `@mp/types`.
2. Put logic in the module's service; use a `TenantRepository` for tenant data.
3. In the router: `requirePermission(PERMISSIONS.X)`, `input.body(req, schema)`, `sendSuccess`.
4. Record an audit entry for state changes (add the action to `AUDIT_ACTIONS`).
5. Add an integration test, including a cross-tenant case.
