# Contacts and companies

## Contacts

A contact is a person the team does business with. Fields: first/last name (display name is
derived), emails (several, one primary), phones (several), job title, company, owner,
`sharedWith`, status, tags, custom fields, communication preferences, current marketing consent
plus full consent history, linked leads, source (`LEAD` or `MANUAL`), last activity.

**Statuses**: `ACTIVE`, `INACTIVE`, `ARCHIVED` (hidden from default lists, reversible), `MERGED`
(placeholder pointing at the surviving contact), `ANONYMIZED` (personal data removed).

### Duplicate prevention

- **Emails are unique per organization.** Each normalized (lower-cased) email is claimed in
  `CrmIdentity` as a SHA-256 hash under a unique index, inside the same transaction as the
  contact write. A second contact with the same email answers **409** and, when the member can
  see it, returns the existing contact's ID so the UI can link to it.
- Phones and names only produce **possible-duplicate hints** on the contact page (same phone
  key, same display name); nothing is merged automatically.

### Merging

`POST /contacts/:id/merge {sourceId, version}` (merge permission: `contacts:update` + `crm:assign`)
moves the source's emails (identities repointed), phones, leads, consent history, deals
(primary contact and contact lists), tasks, meetings and notes onto the target, inside one
transaction. The source becomes a `MERGED` placeholder with `mergedIntoId`, so old links still
resolve. Merging cannot be undone.

## Companies

Name, domain, website, industry, size, revenue range, address, description, owner, sharing,
tags, custom fields, status (`ACTIVE`, `ARCHIVED`, `MERGED`).

- **Domains are unique per organization** (unique partial index). The domain is normalized
  (lower case, no `www.`, no scheme/path) and derived from the website when not given.
- **No external enrichment.** Company data is only what members enter or what a lead supplied;
  nothing is looked up or generated.
- Free email providers (gmail.com, outlook.com, …) never become company domains during lead
  conversion.
- Possible duplicates: companies with the same normalized name (legal suffixes such as
  "Inc", "GmbH", "Ltd" ignored).
- Merging works like contacts: contacts, deals, tasks, meetings and notes move to the target;
  the source's domain is kept as `mergedDomain` on the placeholder.

## Lists and exports

- Search (name/email for contacts, name/domain for companies), owner and status filters,
  pagination, sorting. Archived/merged records are hidden by default.
- CSV export (`crm:export`) respects record-level access, neutralizes spreadsheet formulas and
  is audited (`crm.export`, row count and filter names only).

## Timeline

Every contact and company page shows the unified timeline (activity + notes). See
[CRM_ARCHITECTURE.md](CRM_ARCHITECTURE.md) and [CRM_PERMISSIONS.md](CRM_PERMISSIONS.md) for
what each member sees.
