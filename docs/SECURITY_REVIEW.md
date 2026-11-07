# Security review (M10)

Scope: the whole platform (M1–M9) as of the M10 hardening commit. Each area lists what is in place,
how it is verified, and what M10 changed. Residual risks are listed at the end — they are real and
must be weighed before production.

## Authentication and sessions

- Short-lived JWT access token (HttpOnly, `SameSite=Lax`) and rotating refresh token (HttpOnly,
  `SameSite=Strict`, path-limited to `/api/v1/auth`), `Secure` in production. Refresh reuse detection
  revokes the session family; logout-all; account lockout; password hashing (M1). The only
  non-HttpOnly cookie is a `1` "session present" hint. *Tests: `auth.test.ts`.*
- **M10:** production startup now refuses non-HTTPS `WEB_URL` / `API_URL` (secure cookies would not
  work) and a missing `REDIS_URL` (rate limits would be per-process).

## CSRF, CORS, headers, input

- Origin verification on state-changing API requests, explicit CORS allow-list (`WEB_URL` +
  `CORS_ALLOWED_ORIGINS`), Helmet headers, JSON body limit, rejection of `$`-prefixed / prototype keys,
  strict Zod validation (unknown keys rejected) on every endpoint. *Tests: `security-health.test.ts`.*

## Rate limiting and abuse

- Global, auth and refresh limiters (Redis-backed when configured); per-form public lead limits;
  per-member limits for AI submissions (20/min), optimization decisions (60/min), chat (15/min) and
  report generation (20/min); AI budgets and hourly/concurrent run limits.

## Tenant isolation and record-level authorization

- Every tenant collection uses the tenant-guard plugin: a query or update without `organizationId`
  throws. Background jobs carry only identifiers and re-load records within the job's organization.
  **M10:** `tenant-guard-coverage.test.ts` asserts all 47 organization-scoped models refuse unscoped
  reads, updates and counts — a new model without the guard fails CI.
- Permissions are checked server-side (403) and CRM record access is applied inside queries (404).
  Cross-tenant tests exist for every module (M1–M9).

## OAuth, credentials and webhooks

- OAuth state: single-use, hashed, browser-bound, PKCE for Google, expiry; consent and scope checks.
- Tokens: AES-256-GCM with AAD bound to tenant + integration + field, key rotation script, never
  returned by the API or logged (`SecretValue` redacts itself). Meta calls use `appsecret_proof`;
  tokens travel in headers, never URLs.
- Webhooks: Meta signatures (`X-Hub-Signature-256`, constant-time), Google lead webhook keys
  (constant-time), verify-token handshake.
- Provider permissions: Google `adwords`; Meta `ads_read` (+ `ads_management` only when explicitly
  enabled for approved execution).

## AI (M6–M9)

- Agents only use allow-listed, read-only, permission-filtered tools scoped by the server; model
  arguments cannot choose an organization or records. All untrusted text (research pages, records,
  questions, chat history, tool results) is fenced with per-request boundaries and neutralized;
  outputs are schema-validated and citations checked. Chat has no write tool. Budgets, limits and
  redacted traces (30-day TTL, admin-only, audited).

## Campaign execution safeguards (M7)

- Human approval with acknowledgement and version check; approver needs `optimization:approve` plus
  the campaign permission; execution re-validates approver membership, settings, limits, cooldown,
  tenant ownership, connection, provider capability and the **live** campaign state, dry-runs with the
  provider, verifies by read-back; uncertain outcomes are reconciled, never assumed. Execution is off
  by default. *Tests: `optimization.test.ts` (simulated providers).*

## Exports and report delivery (M9)

- Exports are generated within the reader's permissions and record access and audited.
- Scheduled reports go only to active members who pass the same checks at delivery time; external
  email addresses cannot be added; the owner's current permissions are re-resolved at every run.
- Report files: CSV formula-injection protection; PDF text is escaped; files expire after 30 days;
  downloads re-check authorization.

## Sensitive information in logs, errors and audit

- Pino redaction paths for credentials/cookies/authorization; audit metadata passes through
  `redactSensitive`; the error handler returns generic messages for unexpected errors (no stack traces
  or database errors); provider error bodies are reduced to safe messages.
- **M10:** connection strings embedded in startup or MongoDB driver errors are now redacted
  (`redactUrlCredentials`) before being logged or printed — closing the path through which a database
  password could appear in logs.

## Privacy, retention and deletion

- Lead erasure and contact anonymization (M4/M5), raw lead payload purge (`LEAD_RAW_PAYLOAD_RETENTION_DAYS`),
  CRM retention policy, AI traces 30 days, chat conversations 180 days after the last message,
  report files 30 days, report run history 1 year, AI tasks 180 days.
- **M10 — audience disclosure control:** besides suppressing segments under 5 leads,
  *complementary suppression* now also suppresses the smallest visible segment whenever the "Other"
  bucket is small (so it cannot be derived as total minus visible), and suppresses a saved/compared
  segment whose complement is 1–4 leads.

## Residual risks (not resolved by code in this repository)

1. **No live provider verification**: Google Ads / Meta OAuth, reporting, lead webhooks, campaign
   writes, AI providers, research search and SMTP delivery were tested only with simulated backends.
2. **Exposed database credential (M6 incident)**: an Atlas connection string with password was
   printed to a development session. Rotate that database user's password before production.
3. Differencing across *different* saved segments (A vs. A∧B) can still narrow small groups; segments
   are aggregate, organization-internal and member-only, but this is not formal differential privacy.
4. MongoDB-level append-only enforcement for `auditlogs` / event collections requires a restricted
   database role (documented in DEPLOYMENT.md); the application enforces it in code.
5. No dedicated error-tracking service is integrated; operational errors are in structured logs.
6. A penetration test by an independent party has not been performed.
