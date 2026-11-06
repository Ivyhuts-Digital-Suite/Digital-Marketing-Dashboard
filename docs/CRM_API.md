# CRM API

All routes are under `/api/v1`, require a session cookie and the `X-Organization-Id` header, and
use the standard envelope (`{success, data}` / `{success: false, error}`) — see
[API_CONVENTIONS.md](API_CONVENTIONS.md). Bodies and queries are validated with the Zod schemas in
`packages/validators/src/crm.ts` (unknown keys rejected). Lists return
`{items, pagination: {page, limit, total, totalPages}}`.

Status codes: 400 validation, 403 missing permission, **404 missing or not visible to you**,
409 version conflict / duplicate / invalid state, 429 rate limit.

Mutations that change a versioned record take `version` (the value you last read); a mismatch
answers 409.

## Contacts

| Method & path | Permission | Notes |
|---|---|---|
| `GET /contacts` | `contacts:read` | `search, statuses, owners (ids, me, unassigned), companyId, tag, sort (name, createdAt, updatedAt, lastActivityAt), order, page, limit` |
| `GET /contacts/export` | `contacts:read` + `crm:export` | CSV, same filters |
| `POST /contacts` | `contacts:create` | `firstName, lastName, emails[{value,label,primary}], phones[], jobTitle, companyId, ownerId, tags, customFields, communicationPreferences, consent` → 201 `{contact}`; 409 if an email exists |
| `GET /contacts/:id` | `contacts:read` | Detail incl. leads, visible deals, possible duplicates |
| `PATCH /contacts/:id` | `contacts:update` | Partial update + `version`; `status` ACTIVE/INACTIVE/ARCHIVED |
| `POST /contacts/:id/merge` | `contacts:update` + `crm:assign` | `{sourceId, version}` |
| `PUT /contacts/:id/assignment` | `contacts:update` + `crm:assign` | `{ownerId?, sharedWith?, version}` |
| `POST /contacts/:id/anonymize` | `contacts:delete` | `{confirm: "ANONYMIZE", eraseLeads?}` (`eraseLeads` needs `leads:delete`) |

## Companies

| Method & path | Permission | Notes |
|---|---|---|
| `GET /companies` | `companies:read` | `search, statuses, owners, industry, size, sort, order, page, limit` |
| `GET /companies/export` | `companies:read` + `crm:export` | CSV |
| `POST /companies` | `companies:create` | `name, website, domain, industry, size, revenueRange, address, description, ownerId, tags, customFields`; 409 if the domain exists |
| `GET /companies/:id` | `companies:read` | Visible contacts/deals + hidden counts, duplicates |
| `PATCH /companies/:id` | `companies:update` | + `version`; `status` ACTIVE/ARCHIVED |
| `POST /companies/:id/merge` | `companies:update` + `crm:assign` | `{sourceId, version}` |
| `PUT /companies/:id/assignment` | `companies:update` + `crm:assign` | |

## Deals

| Method & path | Permission | Notes |
|---|---|---|
| `GET /deals` | `deals:read` | `search, pipelineId, stageIds, owners, statuses, currency, amountMin/amountMax (need currency), expectedFrom/To, companyId, contactId, includeArchived, sort (title, amount, expectedCloseDate, probability, createdAt, updatedAt), order, page, limit` |
| `GET /deals/board` | `deals:read` | `pipelineId, owners, currency` → columns with per-currency totals |
| `GET /deals/export` | `deals:read` + `crm:export` | CSV |
| `POST /deals` | `deals:create` | `title, amount ("1234.56" or null), currency, pipelineId, stageId (open stage), expectedCloseDate, companyId, primaryContactId, contactIds, leadIds, ownerId, probability (needs deals:set_probability), source{type,note}, competitor, tags, customFields, description` |
| `GET /deals/:id` | `deals:read` | Detail incl. stage history and attribution |
| `PATCH /deals/:id` | `deals:update` | + `version`; changing currency requires re-entering the amount; `probability: null` removes an override |
| `POST /deals/:id/transition` | `deals:update` | `{stageId, pipelineId?, actualCloseDate?, lostReason?, competitor?, note?, version}` — see [DEALS_AND_PIPELINES.md](DEALS_AND_PIPELINES.md) |
| `POST /deals/:id/archive` | `deals:delete` | `{version}`; 409 for won deals |
| `PUT /deals/:id/assignment` | `deals:update` + `crm:assign` | |

## Pipelines

| Method & path | Permission | Notes |
|---|---|---|
| `GET /pipelines` | `deals:read` | Creates the starter pipeline on first use; stage deal counts |
| `GET /pipelines/:id` | `deals:read` | |
| `POST /pipelines` | `pipelines:manage` | `{name, description?, isDefault?, stages?}` (template stages if omitted) |
| `PATCH /pipelines/:id` | `pipelines:manage` | `{name?, description?, isActive?, isDefault?: true, version}` |
| `PUT /pipelines/:id/stages` | `pipelines:manage` | `{stages[{id?, name, category, probability, archived, requirements}], migrations[{fromStageId, toStageId}], version}` |

## Tasks, meetings, notes, timeline, notifications

| Method & path | Permission | Notes |
|---|---|---|
| `GET /tasks` | `tasks:read` | `statuses, assignees (ids, me), due (overdue, today, upcoming, none), priorities, recordType+recordId, sort (dueAt, createdAt, priority), order, page, limit` |
| `POST /tasks` | `tasks:create` | `title, description, type, contactId/companyId/dealId/leadId, assignedTo, dueAt, timezone, priority, reminderAt, notes` |
| `GET /tasks/:id`, `PATCH /tasks/:id` | `tasks:read` / `tasks:update` | PATCH + `version`; `status: COMPLETED` records completion |
| `GET /meetings` | `meetings:read` | `from, to, statuses, mine, recordType+recordId, order, page, limit` |
| `POST /meetings` | `meetings:create` | `title, startAt, endAt (> start), timezone, location, meetingUrl (http/https), attendeeUserIds, contactIds, companyId, dealId, leadId` |
| `GET /meetings/:id`, `PATCH /meetings/:id` | `meetings:read` / `meetings:update` | `status: COMPLETED/CANCELLED`, `outcome` |
| `POST /notes` | `notes:create` | `{content, visibility: RECORD/PRIVATE, links[{type, id}] (1–4)}` |
| `PATCH /notes/:id`, `DELETE /notes/:id` | `notes:create` | Author only (403 otherwise) |
| `GET /crm/timeline` | read permission for `recordType` | `recordType, recordId, before, limit` |
| `GET /crm/notifications` | `tasks:read` | `unread, limit` → `{items, unread}` |
| `POST /crm/notifications/read` | `tasks:read` | `{ids: [...] | "all"}` |

## Leads (CRM additions)

| Method & path | Permission | Notes |
|---|---|---|
| `GET /leads/:id/conversion-preview` | `leads:read` + `contacts:read` | See [LEAD_CONVERSION.md](LEAD_CONVERSION.md) |
| `POST /leads/:id/convert` | `leads:update` + `contacts:create` (+ `companies:create`, `deals:create`) | Idempotent |
| `PUT /leads/:id/assignment` | `leads:update` + `crm:assign` | |

All existing `/leads` routes now apply record-level access (reps: own and shared leads).

## Overview, reports, retention

| Method & path | Permission | Notes |
|---|---|---|
| `GET /crm/overview` | `deals:read` + `tasks:read` | Task counts, my tasks, upcoming meetings, open pipeline, recent activity, counts |
| `GET /crm/reports/pipeline` | `crm_reports:read` | `pipelineId, ownerId, companyId, currency` |
| `GET /crm/reports/forecast` | `crm_reports:read` | + `from, to, granularity (month, quarter)` |
| `GET /crm/reports/performance` | `crm_reports:read` | + `from, to` |
| `GET /crm/reports/attribution` | `crm_reports:read` | `from, to, pipelineId, currency` |
| `GET /crm/retention` | `crm:retention_manage` | Policy, last run, preview |
| `PUT /crm/retention` | `crm:retention_manage` | `{inactiveMonths, anonymizeAfterMonths}` (null = off) |
| `POST /crm/retention/run` | `crm:retention_manage` | Runs now; audited |

## Audit actions

`contact.create/update/merge/archive/anonymize`, `company.create/update/merge/archive`,
`deal.create/update/stage_change/won/lost/reopen/archive`, `crm.record_assign`,
`pipeline.create/update`, `task.create/update`, `meeting.create/update`,
`note.create/update/delete`, `lead.convert`, `crm.export`, `crm.retention_update`,
`crm.retention_run`. Metadata never includes names, emails, phones or note content.
