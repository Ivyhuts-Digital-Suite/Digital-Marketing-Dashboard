# Database

MongoDB (Atlas in production) via Mongoose 9. Atlas Vector Search compatibility: nothing in M1
precludes it — future embedding collections will add `$vectorSearch` indexes through Atlas.

## Connection lifecycle (`apps/api/src/lib/database.ts`)

- `connectDatabase()` — one shared connection, pool size 20, 10s server-selection timeout,
  `strictQuery` on. Startup fails if MongoDB is unreachable.
- Connection events are logged without the connection string.
- `checkDatabase()` pings the primary (2s timeout) for `/api/v1/health/ready`.
- Graceful shutdown: HTTP server stops accepting → in-flight requests finish → queues, Redis
  and MongoDB close (15s hard timeout).
- `autoIndex` is on outside production. In production run `npm run db:sync-indexes -w @mp/api`
  as a deployment step.

## Conventions

Every schema is created with `createSchema()` (`lib/mongoose/base-schema.ts`):

- `createdAt` / `updatedAt` timestamps (audit logs: `createdAt` only).
- Strict mode — unknown paths are dropped.
- `toJSON` safety net: `id` instead of `_id`, no `__v`, secret fields (`passwordHash`,
  `tokenHash`, refresh-token hashes) removed. API responses still use explicit DTO mappers.
- References are `ObjectId` with `ref`.
- Secret-bearing fields use `select: false`.

### Deletion and archival

| Collection | Convention |
|---|---|
| Organization | `status: ARCHIVED` + `archivedAt` / `archivedBy`. Never hard-deleted via the API. |
| OrganizationMember | `status: REMOVED` + `removedAt` / `removedBy`. Re-inviting reactivates the same document. |
| Invitation | Terminal statuses `ACCEPTED`, `REVOKED`, `EXPIRED`; documents are kept. |
| Integration | `status: DISCONNECTED` + `disconnectedAt` / `disconnectedBy`; kept for history. |
| AdAccount | `archivedAt` when an account disappears upstream. |
| User | `status: SUSPENDED` / `DEACTIVATED`. |
| AuditLog | Append-only. Never updated or deleted by the application. |
| Session | Removed automatically by a TTL index at `expiresAt` (not business data). |

## Collections

| Collection | Tenant-owned | Purpose | Indexes |
|---|---|---|---|
| `users` | no | Global identity, password hash, lockout state, platform role | `email` unique; `status, createdAt` |
| `sessions` | no | One per signed-in device; refresh-token rotation state | `userId, revokedAt`; TTL on `expiresAt` |
| `organizations` | tenant root | Name, slug, timezone, currency, status | `slug` unique; `status, createdAt` |
| `organizationmembers` | yes | User ↔ organization with role and status | `organizationId, userId` unique; `organizationId, status, role`; `userId, status` |
| `invitations` | yes | Pending invitations (token stored as SHA-256 hash) | `tokenHash` unique; `organizationId, status, createdAt`; partial unique `organizationId, email` where `PENDING` |
| `integrations` | yes | One OAuth grant per provider user: status, provider user, granted scopes, token expiry, account-discovery sync state, last error, non-secret provider metadata. **No tokens** | `organizationId, provider, status`; `status, tokenExpiresAt`; partial unique `organizationId, provider, externalAccountId` for live statuses |
| `integrationcredentials` | yes | **Token vault**: AES-256-GCM-encrypted access/refresh tokens (AAD-bound to tenant + integration + field), expiries, scopes | `organizationId, integrationId` unique; `accessToken.kid` (rotation) |
| `oauthstates` | carries org (lookups by token hash) | In-flight OAuth authorizations: state hash, browser-binding hash, org/user/session, encrypted PKCE verifier; single-use | `stateHash` unique; TTL on `expiresAt` |
| `adaccounts` | yes | Discovered ad accounts: hierarchy (`parentExternalId`, `hierarchyPath`, `loginCustomerId`), business, selection, per-resource sync state map (`sync.campaigns`, `sync.adSets`, `sync.ads`), `performanceSync` (status, coverage, backfill completion, lease) | `organizationId, provider, externalId` unique; `organizationId, integrationId, archivedAt`; `organizationId, integrationId, selected`; `selected, provider, archivedAt` (scheduler) |
| `campaigns` | yes | Google/Meta campaigns: normalized status, objective/channel, bidding, budget (micros), schedule, `providerData` | `organizationId, adAccountId, externalId` unique; `organizationId, adAccountId, status`; `organizationId, provider, status` |
| `adgroups` | yes | Google ad groups (`kind: AD_GROUP`) and Meta ad sets (`kind: AD_SET`), parent campaign ref + external ID | as campaigns, plus `organizationId, campaignId` |
| `ads` | yes | Meta ads (Google ads in a later milestone), parent ad set/campaign refs, creative ID | as campaigns, plus `organizationId, adGroupId` |
| `performancemetrics` | yes | Daily performance fact table: entity × day × optional breakdown; normalized metrics (money in micros), raw Meta actions / Google conversion categories, source + revision. See [PERFORMANCE_DATA_ARCHITECTURE.md](PERFORMANCE_DATA_ARCHITECTURE.md) | `unique_fact` unique (organizationId, adAccountId, level, entityExternalId, date, breakdownType, breakdownValue); `organizationId, level, breakdownType, date, provider`; `organizationId, campaignId, level, date`; `organizationId, adAccountId, level, breakdownType, date` |
| `performancesyncruns` | yes | One per performance sync run: mode, trigger, ranges, chunks, records, errors | `organizationId, adAccountId, startedAt`; `organizationId, status, startedAt`; TTL 180 days on `startedAt` |
| `performancealerts` | yes | Rule-based alerts: type, severity, status, metric, observed / baseline / threshold, detection and acknowledgement | partial unique `organizationId, dedupeKey` while OPEN/ACKNOWLEDGED; `organizationId, status, detectedAt`; `organizationId, campaignId, detectedAt`; `organizationId, dedupeKey, resolvedAt` |
| `analyticssettings` | yes | Conversion / lead definitions, alert thresholds and lead attribution model / window per organization | `organizationId` unique |
| `leads` | yes | Unified lead per person: contact, source, UTMs, click IDs, touchpoints, attribution, consent, owner, status, custom fields, submissions, duplicate state, version. See [LEAD_INGESTION_ARCHITECTURE.md](LEAD_INGESTION_ARCHITECTURE.md) | unique partial `organizationId, providerLeadKeys`; `organizationId` + `receivedAt` / `status` / `ownerId` / `source.type` / `source.sourceId` / `attribution.campaignId` / `attribution.status` / `duplicate.status`; `contact.emailNormalized`; `contact.phoneKey` |
| `leadidentities` | yes | SHA-256 of normalized email / phone → lead (concurrency-safe matching) | `organizationId, kind, valueHash` unique; `organizationId, leadId` |
| `leadsources` | yes | Website forms, Google lead form sources, Meta Page links, health counters | `publicKey` unique; `organizationId, type, status`; unique partial `meta.pages.pageId` among active Meta sources |
| `leadingestionevents` | yes | Every inbound delivery: status, attempts, lease, outcome, safe error, encrypted payload, non-personal summary | `organizationId, dedupeKey` unique; `organizationId, status, receivedAt`; `status, receivedAt` (recovery); TTL 365 days on `receivedAt` |
| `contacts` | yes | CRM people: names, emails (normalized), phones (key/E.164), company, owner, `sharedWith`, status, consent + history, linked leads, source, last activity, version | `organizationId` + `ownerId, status` / `sharedWith` / `companyId` / `status, updatedAt` / `status, searchName` / `emails.normalized` / `phones.key` / `leadIds` / `lastActivityAt` |
| `companies` | yes | Accounts: name, normalized name, domain, details, owner, sharing, status | unique partial `organizationId, domain`; `organizationId` + `normalizedName` / `ownerId, status` / `sharedWith` / `status, searchName` |
| `deals` | yes | Opportunities: `amountMinor` + `currency`, pipeline/stage, status, probability (+ override flag), dates, contacts, company, source + leads, append-only `stageHistory`, version | `organizationId` + `pipelineId, stageId, status` / `ownerId` / `sharedWith` / `companyId` / `contactIds` / `primaryContactId` / `leadIds` / `status, expectedCloseDate` / `status, actualCloseDate` / `createdAt` / `updatedAt` |
| `pipelines` | yes | Pipelines with embedded ordered stages (category, probability, requirements, archived) | unique partial `organizationId` where `isDefault` |
| `tasks` | yes | Tasks linked to a contact/company/deal/lead: assignee, due, priority, status, reminder | `organizationId, assignedTo, status, dueAt`; `organizationId, status, dueAt`; per linked record; `reminderSentAt, reminderAt, status` (worker) |
| `meetings` | yes | Meetings (CRM records only, no calendar sync): time, organizer, attendees, contacts, links, outcome | `organizationId` + `startAt` / `organizerId` / `attendeeUserIds` / `dealId` / `contactIds` / `companyId` |
| `notes` | yes | Notes (`RECORD` or `PRIVATE`) linked to 1–4 records | `organizationId, links.type, links.id, createdAt` |
| `crmactivities` | yes | **Append-only** timeline events: type, actor, primary record, links, data (no personal data) | `organizationId, links.type, links.id, occurredAt`; `organizationId, occurredAt` |
| `crmnotifications` | yes | In-app task reminders | `organizationId, dedupeKey` unique; `organizationId, userId, readAt, createdAt`; TTL 90 days |
| `crmidentities` | yes | SHA-256 of normalized contact emails → contact (uniqueness) | `organizationId, kind, valueHash` unique; `organizationId, recordId` |
| `crmsettings` | yes | Retention policy and last run | `organizationId` unique |
| `brainprofiles`, `brainitems` | yes | Marketing Brain facts with provenance (origin, verification, source). See [MARKETING_BRAIN.md](MARKETING_BRAIN.md) | `organizationId` unique; `organizationId, kind, archivedAt, createdAt` |
| `contextsnapshots` | yes | **Append-only** versioned aggregate context (no personal data) | `organizationId, version` unique |
| `aisettings` | yes | AI budgets, agent switches and provider overrides | `organizationId` unique |
| `aitasks` | yes | Background AI work: status, progress, lease, idempotency key | `organizationId, idempotencyKey` unique; `status, lease.expiresAt`; TTL 180 days |
| `aiexecutions` | yes | Agent runs: provider, model, tokens, cost, tool calls, outcome (no prompt text) | `organizationId, startedAt`; `reservation.settled, status`; TTL 400 days |
| `aiexecutiontraces` | yes | Redacted prompt/response excerpts (admin-only) | `organizationId, executionId` unique; TTL 30 days |
| `aiusagemonths` | yes | Monthly token/cost ledger with reservations | `organizationId, month` unique |
| `researchreports`, `strategies`, `analysisreports`, `recommendations` | yes | Generated documents with generation metadata, CRM scope and review history. See [AI_ARCHITECTURE.md](AI_ARCHITECTURE.md) | `organizationId, status, createdAt` (+ thread / revision / source) |
| `optimizationruns` | yes | Optimization analyses: opportunities with facts, evidence, estimates, proposed changes, optional AI explanation | `organizationId, createdAt` |
| `optimizationactions` | yes | Proposed campaign changes: before/after, approval, execution state (lease, validation, live values, request ID), failure, version. `openLock` allows one open action per campaign | partial unique `organizationId, openLock`; `organizationId, status, createdAt`; `organizationId, campaign.id, createdAt`; `status, execution.leaseExpiresAt`; `status, expiresAt` |
| `optimizationactionevents` | yes | **Append-only** history of every action step and provider response (no tokens) | `organizationId, actionId, at` |
| `optimizationsettings` | yes | Execution switch, safety limits, daily execution counter | `organizationId` unique |
| `audiencesegments` | yes | Saved segment definitions (whitelisted rules) | `organizationId, archivedAt, createdAt` |
| `reportdefinitions` | yes | Saved report configurations | `organizationId, archivedAt, updatedAt` |
| `reportschedules` | yes | Report schedules: config, frequency, time zone, recipients, formats, owner, next run | `organizationId, archivedAt, createdAt`; `enabled, archivedAt, nextRunAt` |
| `reportruns` | yes | Generated runs: status, lease, files (30 days), per-recipient deliveries | `organizationId, idempotencyKey` unique; `status, lease.expiresAt`; `filesExpireAt`; TTL 365 days |
| `chatconversations` | yes | Private chat conversations with answers, claims and source references | `organizationId, userId, updatedAt`; TTL on `expiresAt` (180 days after last activity) |
| `auditlogs` | yes (nullable for user-level events) | Append-only audit trail | `organizationId, createdAt`; `organizationId, resourceType, resourceId, createdAt`; `organizationId, action, createdAt`; `actorUserId, createdAt` |

Collections beyond the initial M1 list exist only where state could not live elsewhere:
`sessions` (refresh rotation/revocation), `integrationcredentials` (tokens isolated from
connection records, never loaded or serialized with them), `oauthstates` (single-use flow
state), and one collection per advertising entity type.

Every tenant-owned index starts with `organizationId`, so tenant-scoped queries are always
index-prefixed.

### Advertising entity conventions

- Upserts are keyed by `(organizationId, adAccountId, externalId)`; synchronization is idempotent.
- Monetary values are stored in **micros** of the account currency (`amountMicros`).
- Entities no longer returned by a full sync get `status: REMOVED` and `removedAt`; they are not deleted.
- Normalized fields sit beside `providerData` (the provider's raw field names and values).
- Parent references are stored as both the external ID (always) and the ObjectId (when resolved).

## Integration credentials

See [OAUTH_SECURITY.md](OAUTH_SECURITY.md). Credential documents are created and changed only
through `IntegrationCredentialService`; disconnecting overwrites and deletes them.

## Transactions

The API requires a **replica set** (MongoDB Atlas is one; locally use `docker compose up -d`)
and refuses to start on a standalone `mongod`. Transactions protect:

- organization creation (organization + owner membership);
- membership role changes and removals, and invitation acceptance. These first increment
  `organizations.membershipVersion`, so concurrent ownership changes in one organization
  conflict and are retried against fresh data. This closes the last-owner write-skew race,
  which snapshot isolation alone allows. The actor's own role is also re-read inside the
  transaction;
- the OAuth callback's connection upsert together with its encrypted credentials.
