# CRM permissions and record-level access

Two layers, both enforced on the server:

1. **Permissions** (role-based, [RBAC.md](RBAC.md)) decide *what kind of action* a member may
   take. Missing permission → **403**.
2. **Record-level access** decides *which records* the action applies to. A record outside the
   member's scope → **404**, indistinguishable from a record that does not exist.

The UI hides buttons a member cannot use, but nothing relies on that.

## Who sees what

| Record | Members with `crm:access_all` | Everyone else |
|---|---|---|
| Leads, contacts, companies, deals | All in the organization | Owned by them, or shared with them (`sharedWith`) |
| Tasks | All | Assigned to them, or created by them |
| Meetings | All | Organized by them, or attended by them |
| Notes | `RECORD` notes on records they can see; their own `PRIVATE` notes | Same |
| Reports, overview counts | All deals | Only deals in their scope |

`crm:access_all` is held by Owner, Admin and Sales Manager (read/write) and by Marketing Manager,
Marketing Analyst and Viewer (read-only — they have no create/update permissions).
Sales Representatives do not have it.

## Rules that prevent leaks

- Lists, counts, board columns, CSV exports and reports apply the same access filter as detail
  pages; a hidden record never contributes to a number shown to the member.
- **Linking** a record (contact → company, deal → contact, task → deal, note → record) requires
  that the member can see it; otherwise the request fails as if it did not exist.
- **Linked records on a visible record**: hidden contacts and deals appear as "Restricted" with
  no name; company names are shown (a business name, not personal data). A company page lists
  only visible contacts/deals plus a count of hidden ones.
- **Timeline**: activity whose primary record is hidden is left out (e.g. a manager's deal on a
  contact shared with a rep does not appear in the rep's view of that contact).
- **Conversion preview**: a matching contact the member cannot see is reported as
  "A contact you can't access" without name or email, so the member knows to ask a manager
  rather than create a duplicate.
- **Updating a deal's contacts**: hidden contacts already linked are preserved; members can only
  add or remove contacts they can see.

## Ownership and sharing

- Creating a record without `crm:assign`: the creator becomes the owner; choosing another owner
  answers 403.
- `PUT /…/:id/assignment` (owner and/or `sharedWith`) requires `crm:assign` plus the record's
  update permission, and is audited (`crm.record_assign`, member IDs only).
- Tasks: members without `crm:assign` can only assign tasks to themselves.
- Lead conversion uses the lead's owner as the owner of new records unless an assigner picks
  another member.

## Permission → action map

| Action | Permission(s) |
|---|---|
| View contacts / companies / deals / pipelines | `contacts:read` / `companies:read` / `deals:read` |
| Create / edit | `*:create` / `*:update` |
| Change stage, win, lose, reopen | `deals:update` |
| Override deal probability | `deals:set_probability` |
| Archive a deal (not won deals) | `deals:delete` |
| Merge contacts / companies | `contacts:update` / `companies:update` + `crm:assign` |
| Anonymize a contact | `contacts:delete` (+ `leads:delete` to also erase linked leads) |
| Owner & sharing | record update permission + `crm:assign` |
| Pipelines and stages | `pipelines:manage` |
| Tasks / meetings | `tasks:*` / `meetings:*` |
| Add, edit (author only), delete (author only) notes | `notes:create` |
| Timeline of a record | read permission for that record type |
| Convert a lead | `leads:update` + `contacts:create` (+ `companies:create`, `deals:create` when creating them) |
| Sales reports | `crm_reports:read` |
| CSV exports | `crm:export` + read permission |
| Retention policy, run, preview | `crm:retention_manage` |

## Tests

`apps/api/test/crm.test.ts` covers rep isolation (list, detail, update, linking hidden records),
sharing, viewer/analyst read-only behaviour, cross-tenant 404/403, hidden deals in timelines and
contact details, and the permission gates above. `apps/api/test/leads.test.ts` covers lead
ownership for reps.
