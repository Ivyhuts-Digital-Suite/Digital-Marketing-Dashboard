# CRM architecture (M5)

The CRM sits on top of the M4 lead engine: leads stay the record of *what marketing delivered*;
contacts, companies and deals are the record of *what sales did with it*. Converting a lead
links the two worlds without changing the lead.

```
 Ad platforms ──► Campaigns (M2/M3)
                     ▲ evidence (click IDs / UTMs / manual)
 Forms, webhooks ──► Leads (M4) ──convert──► Contact ──► Deal ──► Won revenue
                                    │            │          ▲
                                    └─► Company ◄┘          └── stages, history, forecast
                         Tasks · Meetings · Notes · Activity timeline (on any record)
```

## Modules

| Path | Responsibility |
|---|---|
| `packages/shared/src/crm/` | Money (exact minor units), normalization (domains, company names), pipeline rules (`evaluateTransition`), periods, visibility helpers |
| `packages/validators/src/crm.ts` | Zod schemas for every CRM request |
| `packages/types/src/crm.ts` | DTOs shared by API and web |
| `apps/api/src/modules/crm/models/` | Contact, Company, Deal, Pipeline, Task, Meeting, Note, CrmActivity, CrmNotification, CrmIdentity, CrmSettings |
| `apps/api/src/modules/crm/access.ts`, `references.ts` | Record-level access filters, 404-on-invisible checks, batched name resolution |
| `apps/api/src/modules/crm/*.service.ts` | contacts, companies, deals, pipelines, work (tasks/meetings/notes/reminders), conversion, assignment, reports, retention, activity |
| `apps/api/src/modules/crm/crm.routes.ts` | REST routes (see [CRM_API.md](CRM_API.md)) |
| `apps/web/src/features/crm/` | All CRM screens |

## Design rules

- **Tenant isolation**: every model uses the tenant-guard plugin; every query filters by
  `organizationId`. Cross-tenant IDs answer 404.
- **Record-level access** is a filter combined into every query (`withAccess`), never a check
  after loading, so lists, counts, reports and lookups all agree. See
  [CRM_PERMISSIONS.md](CRM_PERMISSIONS.md).
- **Optimistic concurrency**: contacts, companies, deals, pipelines, tasks, meetings and notes
  carry `version`; updates match on it and answer 409 when someone else changed the record.
- **Transactions** wrap multi-document changes: conversion, merges, stage changes (deal +
  activity), stage archiving with deal migration, contact anonymization. Operations on one
  session run sequentially.
- **Append-only history**: `CrmActivity` uses the append-only plugin; deal `stageHistory` is only
  ever pushed to. Notes are the only editable timeline entries (author only).
- **No N+1**: list DTOs resolve users, contacts, companies and deals with one query per
  collection (`RefResolver`); reports use aggregations.
- **Audit**: every create/update/assign/merge/stage change/export/retention action writes an
  audit entry with IDs, field names and business values (amounts, stages) — never names, emails,
  phones or note text.
- **Money** is stored as integer minor units with an ISO currency; amounts in different
  currencies are never added. See [SALES_FORECASTING.md](SALES_FORECASTING.md).

## Background jobs

The worker scheduler (BullMQ, existing `scheduler` queue) adds two repeatable jobs:

| Job | Schedule | What it does |
|---|---|---|
| `crm-reminders` | every minute | Delivers due task reminders as in-app notifications (exactly once per task reminder time) |
| `crm-retention` | daily | Applies each organization's retention policy, if one is set |

Without Redis/worker (local development), reminders are delivered when a member opens the
notification bell, and retention can be run from **CRM settings → Run now**.

## Scope boundaries (not in M5)

No email sending or inbox sync, no calendar sync (meetings are CRM records only), no SMS or
WhatsApp, no AI scoring or recommendations, no external CRM sync, no probabilistic attribution,
and no campaign or budget changes.
