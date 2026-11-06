# CRM retention and privacy

> This describes what the software does. It is not legal advice, and using these features does
> not by itself make an organization compliant with GDPR, CCPA or any other law. Each
> organization decides its own retention periods and legal bases.

## Personal data in the CRM

Contacts hold names, emails, phones, job title, tags, custom fields, communication preferences,
consent statements and notes. Companies hold business data. Deals hold business data and links
to contacts. Leads (M4) keep the original enquiry — see [LEAD_DATA_PRIVACY.md](LEAD_DATA_PRIVACY.md).

Audit logs never contain personal data or note text: they store IDs, field names, modes and
business values (stages, amounts, currencies).

## Three different operations

| Operation | What happens | Reversible | Who |
|---|---|---|---|
| **Archive** | Contact/company hidden from default lists and pipelines; data unchanged | Yes (Restore) | `contacts:update` / `companies:update`, or the retention policy |
| **Anonymize** | Contact's names, emails (and email identities), phones, job title, tags, custom fields and communication preferences removed; notes linked **only** to that contact deleted; record kept as "Anonymized contact" | **No** | `contacts:delete`, or the retention policy |
| **Delete** | Not offered for contacts with history. Deals are **never** deleted (only archived; won deals not even that) | — | — |

What anonymization keeps: the contact record (so deals, revenue and timelines stay consistent),
consent statements (marketing state, wording, method, date — as evidence of what was agreed,
without who agreed), activity history, and deals. Note: timeline activity for tasks and meetings stores their **titles**; if members put a person's name in a task or meeting title, that text is not removed by anonymization (task and meeting records themselves are kept too). Keep personal details out of titles, or edit them before anonymizing.

Contacts on an **open deal** cannot be anonymized (close the deal or remove the contact from it
first); the retention policy skips them.

### Erasure requests

`POST /contacts/:id/anonymize {confirm: "ANONYMIZE", eraseLeads?: true}` anonymizes immediately.
With `eraseLeads` (requires `leads:delete`), every linked lead is also erased with the M4 lead
erasure (personal data, raw payloads and identities removed; source, status and attribution
kept so counts stay correct). Audited as critical (`contact.anonymize`, counts only).

## Retention policy

Per organization (`crm:retention_manage`, **CRM settings → Contact retention**):

- `inactiveMonths` — archive `ACTIVE`/`INACTIVE` contacts whose last activity is older than this
  (empty = never). Activity = any timeline event linked to the contact.
- `anonymizeAfterMonths` — anonymize contacts that have been archived for longer than this
  (empty = never).

Months are 30-day periods. The policy runs **daily** in the worker (`crm-retention` job),
processes contacts in batches of 500, is idempotent, skips contacts on open deals, records the
last run time and result, and writes an audit entry (`crm.retention_run`, counts only). The
settings page shows a preview (upper bounds) and a "Run now" action with confirmation.

## Recommendations

- Keep `anonymizeAfterMonths` set only if your legal basis requires deletion of inactive
  contacts; anonymization cannot be undone.
- Use private notes for sensitive remarks; they are visible only to their author.
- Restrict `crm:export` to roles that need it — exports leave the platform's access controls.
