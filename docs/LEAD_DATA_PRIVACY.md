# Lead data privacy

Leads contain personal data. This document lists what is stored, who can see it, how it
is protected, and how long it is kept. It describes technical measures; it is not legal
advice, and each organization remains responsible for its lawful basis and notices.

## Personal data held

| Where | Fields |
|---|---|
| `leads` | name, email, phone, company, job title, location, message(s), notes, custom answers, consent wording, click identifiers |
| `leadingestionevents.payload` | the raw delivery (encrypted) |
| `leadidentities` | **SHA-256 hashes** of normalized email / phone (no readable values) |

Not stored: landing-page or referrer **query strings** (they often carry personal data;
UTMs and click IDs are extracted first), Meta Page access tokens, Google webhook keys
(hash only), and Google's `google_key` inside payloads (removed before storage).

## Access

| Data | Permission |
|---|---|
| Lead list and detail | `leads:read` (all roles; role-based) |
| Edit contact, status, owner, consent | `leads:update` |
| Raw provider payloads | `leads:manage`; every view is audited, and the UI loads them only on request |
| CSV export | `leads:export`; every export is audited with row count and filters (search terms redacted) |
| Erasure | `leads:delete` (Owner, Admin); audited as critical |

Everything is scoped to the organization; there is no cross-organization lookup or
matching. Tenant isolation is covered by automated tests.

## Protection

- **No personal data in logs.** Request logs contain method, path and status only; services log identifiers and error codes. An automated test captures all log output during ingestion and asserts that names, emails, phones and messages never appear.
- **No personal data in audit entries.** Lead audit metadata lists field names, IDs, sources and outcomes, never values (tested).
- **Safe errors.** Ingestion errors shown to administrators are generic or provider messages without lead content; unexpected exceptions are stored as "internal error".
- **Encryption at rest** of raw payloads: AES-256-GCM with `TOKEN_ENCRYPTION_KEY`, bound (AAD) to organization + event, so a ciphertext cannot be moved to another tenant. Without the key (development only) payloads are stored as plain JSON.
- **Queues** carry identifiers only; no lead data is written to Redis.
- **Exports** neutralize spreadsheet formulas (cells starting with `=`, `+`, `-`, `@` are prefixed).

## Consent

Consent is never assumed. Each lead stores `marketing` = `GRANTED` / `DENIED` / `UNKNOWN`,
the wording shown, version, method (`website_checkbox`, `provider_form`, `manual`,
`imported`) and capture time, plus per-channel preferences (email / phone / SMS:
yes / no / unknown). Provider lead forms carry no marketing-consent signal, so their leads are
`UNKNOWN`. Meta disclaimer checkboxes are stored verbatim as custom answers. A later explicit
decision replaces an earlier one; `UNKNOWN` never overrides a decision.

## Retention

| Data | Retention |
|---|---|
| Raw payloads | `LEAD_RAW_PAYLOAD_RETENTION_DAYS` (default 90), purged by the maintenance job every 5 minutes |
| Ingestion events (without payloads) | 365 days (TTL) |
| Leads | until erased or the organization's data is deleted; there is no automatic expiry |

## Erasure (data-subject requests)

`DELETE /api/v1/leads/:leadId` (Lead page → *Erase personal data*): removes name, contact
details, messages, notes, custom answers, landing pages, referrers and click identifiers
(also inside touchpoints and submissions), deletes the identity hashes and the raw payloads
of the lead's events, and keeps a tombstone (source, status, attribution, timestamps) so
aggregate counts remain correct. A later enquiry from the same person creates a new lead;
nothing links back to erased data.

## Assumptions to review per deployment

- Who in each organization should hold `leads:export` and `leads:manage`.
- Whether 90 days of raw payloads is appropriate.
- Whether leads need an automatic retention limit (not implemented).
- Region and backup policies of the MongoDB deployment (Atlas configuration is outside this codebase).
