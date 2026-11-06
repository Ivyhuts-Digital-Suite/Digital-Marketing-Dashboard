# Lead ingestion architecture

How individual leads enter the platform, become one consistent record per person, and stay
safe under retries, concurrency and worker restarts. Related:
[LEAD_ATTRIBUTION.md](LEAD_ATTRIBUTION.md) ·
[GOOGLE_ADS_LEAD_INGESTION.md](GOOGLE_ADS_LEAD_INGESTION.md) ·
[META_LEAD_ADS_INGESTION.md](META_LEAD_ADS_INGESTION.md) ·
[WEBSITE_FORM_INTEGRATION.md](WEBSITE_FORM_INTEGRATION.md) ·
[LEAD_DATA_PRIVACY.md](LEAD_DATA_PRIVACY.md).

> **Verification status.** Website forms, manual entry and imports were verified end to end
> in a browser against a local server. Google Ads and Meta lead delivery are implemented
> and tested with fixtures shaped like the documented APIs, but **have not been verified
> against live accounts**: no Google or Meta credentials are configured in this environment.

## Sources

| Source | Delivery | Organization resolved from |
|---|---|---|
| Website form | `POST /api/v1/public/forms/{formKey}/submissions` | the form's `publicKey` |
| Google Ads lead form | webhook `POST /api/v1/webhooks/google-ads/leads/{sourceKey}` + optional API polling | the source's `publicKey`, authenticated by `google_key` |
| Meta lead ads | webhook `POST /api/v1/webhooks/meta/leadgen` + Page form polling | the Meta Page ID → the one active source that linked it |
| Manual entry | `POST /api/v1/leads` (authenticated) | the member's organization |
| API import | `POST /api/v1/leads/import` (authenticated) | the member's organization |

**External payloads never choose the organization.** Organization IDs in a payload or in
headers of public / webhook requests are ignored (unknown keys are dropped by validation).

## Pipeline

```
 webhook / form / poll / import                     manual entry
            │                                            │
            ▼                                            │
  verify (signature, key, origin, rate limit, spam)      │
            │                                            │
            ▼                                            │
  LeadIngestionEvent  ── stored BEFORE processing        │
  (dedupe key, encrypted raw payload)                    │
            │  dispatch: BullMQ `lead-ingestion` job      │
            │  (inline when Redis is absent)              │
            ▼                                            ▼
  source adapter → LeadInput ──────────────► LeadIngestionService
                                               normalize → idempotency → match
                                               → create | merge | flag
                                               → attribute → persist (transaction) → audit
```

Code: `apps/api/src/modules/leads/`

| Part | File |
|---|---|
| Lead model, identity keys, sources, events | `models/` |
| Normalized input + pipeline | `ingestion/types.ts`, `ingestion/normalization.ts`, `ingestion/lead-ingestion.service.ts` |
| Source adapters | `sources/website-forms.ts`, `sources/google-lead-forms.ts`, `sources/meta-lead-ads.ts` |
| Durable events, retry, recovery, retention | `events/lead-event.service.ts` |
| Polling safety net | `events/lead-polling.service.ts` |
| Attribution | `attribution/attribution.service.ts` (+ pure logic in `@mp/shared/leads`) |
| Dashboard operations, export, reconciliation | `lead.service.ts`, `lead-source.service.ts` |
| Routes (dashboard, public forms, webhooks) | `lead.routes.ts` |

Every source produces the same `LeadInput`; validation, normalization, de-duplication,
tenant scoping and attribution happen once. Adding a source (for example an external CRM)
means writing an adapter that produces `LeadInput` and an event payload kind.

## Data model

| Collection | Purpose | Key indexes |
|---|---|---|
| `leads` | One record per person: contact, source, UTMs, click IDs, touchpoints, attribution, consent, owner, status, custom fields, submissions (provenance), duplicate state, version | unique partial `(organizationId, providerLeadKeys)`; `(organizationId, receivedAt)`, `(…, status, receivedAt)`, `(…, ownerId, receivedAt)`, `(…, source.type, receivedAt)`, `(…, attribution.campaignId, submittedAt)`, `(…, contact.emailNormalized)`, `(…, contact.phoneKey)` |
| `leadidentities` | Hashed email / phone → owning lead, for concurrency-safe matching | unique `(organizationId, kind, valueHash)` |
| `leadsources` | Configured website forms, Google lead form sources, Meta Page links, health counters | unique `publicKey`; unique partial `meta.pages.pageId` among active Meta sources |
| `leadingestionevents` | Every delivery: status, attempts, lease, outcome, safe error, encrypted payload, non-personal summary | unique `(organizationId, dedupeKey)`; recovery `(status, receivedAt)`; TTL 365 days |

Leads reference the existing `campaigns`, `adgroups`, `ads` and `adaccounts`; nothing is
duplicated. The model has no contact/company/deal entities: M5 can attach those to leads.

Lead statuses: `NEW`, `CONTACTED`, `QUALIFIED`, `UNQUALIFIED`, `CONVERTED`, `ARCHIVED`.
Source types: `GOOGLE_ADS_LEAD_FORM`, `META_LEAD_AD`, `WEBSITE_FORM`, `MANUAL`, `API_IMPORT`.

## Normalization

- **Email**: trimmed, lower-cased, validated. Aliases (`+tag`, Gmail dots) are kept, because they can be different mailboxes elsewhere.
- **Phone**: `+44 20 7946 0958` and `0044 …` become `+442079460958`. Numbers without a country code are kept in national form (`n:02079460958`) and only match the identical national number. No country is guessed. Extensions are dropped.
- **Names**: whitespace-collapsed; full name derived from first/last (or split, best effort).
- **URLs**: UTMs and click IDs (`gclid`, `gbraid`, `wbraid`, `fbclid`, `msclkid`) are extracted, then the landing page and referrer are stored **without query strings** (queries often contain personal data).
- **Messages** keep line breaks; all fields are length-bounded.

## Duplicates and idempotency

Three layers:

1. **Event dedupe key** (`META_ADS:<leadgen id>`, `GOOGLE_ADS:webhook:<lead id>`, `WEBSITE_FORM:<source>:<submissionId>`, `API_IMPORT:<system>:<externalId>`): a repeated delivery returns the existing event and is not processed again.
2. **Provider lead keys** on the lead (unique per organization): even a second event for the same provider lead (webhook and poll) resolves to the existing lead (`duplicate_delivery`). Keys move with merges.
3. **Identity keys** (SHA-256 of normalized email / phone, unique per organization).

Matching, never across organizations and never on names:

| Situation | Result |
|---|---|
| same provider lead ID | no-op (`duplicate_delivery`) |
| same email | the submission joins the existing lead (`merged`); missing fields are filled, nothing is overwritten, every submission/touchpoint is kept |
| same phone, no conflicting email | joins the existing lead |
| same phone, **different** email | new lead marked **POSSIBLE** duplicate for review |
| manual entry matching anything | new lead marked POSSIBLE (manual entries are never merged automatically) |

Review: `POST /leads/:id/duplicate-resolution` with `merge` (folds the lead into the target,
moving submissions, touchpoints, provider keys and identity keys, keeping a `MERGED`
tombstone) or `not_duplicate`. Both are audited.

**Concurrency.** Creation and merges run in a MongoDB transaction. Two simultaneous
submissions for the same person collide on the unique identity index; the loser retries
and merges (tested with six parallel submissions → one lead, six submissions).

## Reliability

- **Store first.** Webhook and form handlers verify, store the event, enqueue, and respond. Provider calls (Meta lead retrieval) happen in the worker.
- **Queue.** BullMQ queue `lead-ingestion`: `process-event` jobs (job ID derived from the event, so re-dispatching is a no-op; 6 attempts, exponential backoff from 15 s) and `poll-source` jobs (deduplicated per source). Payloads in Redis are identifiers only.
- **Lease.** Processing takes a 5-minute lease on the event, so only one worker handles it.
- **Error classes.** Invalid payload, revoked access or missing permission → `FAILED` without retries (permanent); rate limits → the event returns to `RECEIVED` and the job is delayed without consuming an attempt; anything else → retried. Errors stored on events and sources are safe messages without personal data.
- **Recovery.** At worker start and every 5 minutes (`lead-maintenance` schedule), events left `RECEIVED` for more than 2 minutes or `PROCESSING` with an expired lease are dispatched again. A worker restart cannot lose a lead.
- **Manual retry.** `POST /lead-ingestion/events/:eventId/retry` (`leads:manage`) for `FAILED` events.
- **Polling safety net.** Every `LEAD_POLL_INTERVAL_MINUTES` (default 60) Google sources with selected accounts and Meta sources with Pages are polled; polled leads use the same dedupe keys as webhooks.
- **Without Redis** (development), events are processed in the API process. The ingestion screen says so.

Run the worker alongside the API in development: `npm run dev:worker`.

## Monitoring

`GET /lead-sources` returns every source with health (`healthy`, `never_received`,
`failing`, `disabled`), last received / succeeded / failed, the last safe error, leads in
the last 30 days and open failures, plus event counts per status and the webhook
configuration state. `GET /lead-ingestion/events` (`leads:manage`) lists deliveries with
outcome, attempts and errors. The UI is **Leads → Sources & monitoring**.

## External CRM interface

`POST /api/v1/leads/import` accepts up to 100 records `{ externalId, …contact, submittedAt?,
landingPageUrl?, referrer?, utm?, clickIds?, consent?, customFields? }` with a `system`
label. Each record becomes an event (`API_IMPORT:<system>:<externalId>`), so repeated
imports are idempotent, and goes through the same pipeline. A future CRM connector is an
adapter that pages through the external system and calls the same event + pipeline path.

## Endpoints

| Endpoint | Permission |
|---|---|
| `GET /leads` (search, filters, sort, pagination) | `leads:read` |
| `GET /leads/:leadId` | `leads:read` |
| `POST /leads` (manual) · `POST /leads/import` | `leads:create` |
| `PATCH /leads/:leadId` (contact, status, owner, notes, consent, preferences, custom fields; optimistic `version`) | `leads:update` |
| `POST /leads/:leadId/attribution` (`assign` / `clear_manual` / `recalculate`) | `leads:manage` |
| `POST /leads/:leadId/duplicate-resolution` | `leads:manage` |
| `GET /leads/:leadId/raw-payloads` (audited) | `leads:manage` |
| `DELETE /leads/:leadId` (erasure, audited) | `leads:delete` |
| `GET /leads/export` (CSV, audited) | `leads:export` |
| `GET /leads/reconciliation?from&to` | `leads:read` + `campaigns:read` |
| `GET` / `PUT /leads/attribution-settings` | `leads:read` / `leads:manage` |
| `GET /lead-sources` | `leads:read` |
| `POST /lead-sources` · `PATCH /lead-sources/:id` · `POST …/rotate-key` · `POST …/meta/subscribe` · `POST …/poll` · `GET /lead-sources/meta/pages` | `lead_sources:manage` |
| `GET /lead-ingestion/events` · `POST /lead-ingestion/events/:id/retry` | `leads:manage` |
| `GET /public/forms/:formKey` · `POST /public/forms/:formKey/submissions` | public |
| `GET` / `POST /webhooks/meta/leadgen` · `POST /webhooks/google-ads/leads/:sourceKey` | provider |
