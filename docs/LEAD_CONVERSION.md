# Lead conversion

Converting a lead creates (or links) CRM records for the person behind it. The lead itself is
**preserved**: its contact data, submissions, touchpoints, attribution, consent and ingestion
history are not modified. Only `status` becomes `CONVERTED` and a `conversion` pointer is set.

## Preview

`GET /leads/:id/conversion-preview` (`leads:read` + `contacts:read`) returns:

- **Contact matches**: contacts holding the lead's email (via the hashed email identity) or the
  same phone key. Matches the member cannot see are reported without name or email.
- **Company matches**: active companies with the domain of the lead's email (free email
  providers ignored) or the same normalized company name.
- **Suggested company**: the lead's company name and email domain.
- The default pipeline's open stages (for an optional first deal).
- The existing conversion, if the lead was already converted.

## Convert

`POST /leads/:id/convert` (`leads:update` + `contacts:create`; `companies:create` / `deals:create`
when creating those):

```json
{
  "contact": { "mode": "new" } | { "mode": "existing", "contactId": "…" },
  "company": { "mode": "none" } | { "mode": "new", "name": "…", "domain": "…" } | { "mode": "existing", "companyId": "…" },
  "deal": { "title": "…", "amount": "25000.00", "currency": "USD", "pipelineId": "…", "stageId": "…", "expectedCloseDate": "…" },
  "ownerId": "…"
}
```

Everything runs in **one transaction**:

1. **Company** — new (domain must not exist: 409 with the existing company's ID) or existing.
2. **Contact** — *new*: name, email, phone, job title and communication preferences come from the
   lead; the lead's consent becomes the contact's consent and first consent-history entry
   (marked as from the lead); a duplicate email answers 409 with the existing contact so the
   member can link instead. *Existing*: **non-destructive** — only adds the lead's email and
   phone if new, fills an empty job title/company, appends the lead's consent statement to the
   history (the current consent changes only if the lead's statement is newer and not
   `UNKNOWN`), and links the lead. Existing values are never overwritten.
3. **Deal** (optional) — source `LEAD`, linked to the lead, contact and company.
4. **Lead** — `status: CONVERTED`, `conversion: {contactId, companyId, dealId, convertedBy, convertedAt}`;
   the update matches `conversion: null`, so two simultaneous conversions cannot both succeed.
5. Timeline activity `LEAD_CONVERTED`; audit `lead.convert` (IDs and modes only).

**Idempotent**: converting an already-converted lead returns the existing result with
`alreadyConverted: true` and changes nothing. Erased and merged leads cannot be converted.

## Ownership

New records are owned by `ownerId` if given (requires `crm:assign` unless it is the member), else
the lead's owner, else the member. Sales Representatives can convert only leads they can see.

## Attribution continuity

The deal's attribution is read from its origin lead at report time (configured model plus
first- and last-touch summaries stored on the lead since M5). See
[SALES_FORECASTING.md](SALES_FORECASTING.md#revenue-attribution).
