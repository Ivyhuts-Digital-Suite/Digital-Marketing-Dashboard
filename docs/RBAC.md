# Role-based access control

Authorization is **permission-based**. Code checks permissions (`requirePermission(PERMISSIONS.MEMBERS_INVITE)`)
and never compares role names. Roles are bundles of permissions defined in one place:
`packages/shared/src/rbac/role-permissions.ts`. The same module powers UI decisions on the
web, but the API enforces every check independently.

## Roles

| Role | Scope | Rank | Summary |
|---|---|---|---|
| `SUPER_ADMIN` | Platform (`User.platformRole`) | – | Support access to any organization (audited). Not assignable via the API. |
| `ORGANIZATION_OWNER` | Organization | 100 | Everything, including archiving the organization and appointing co-owners |
| `ADMIN` | Organization | 80 | Everything except archiving the organization |
| `MARKETING_MANAGER` | Organization | 60 | Integrations, campaign edits/budgets/pause, AI incl. execution, reports |
| `SALES_MANAGER` | Organization | 60 | Leads + full CRM (all records, assignment, pipelines, export), AI analysis, reports |
| `MARKETING_ANALYST` | Organization | 40 | Read campaigns/leads, AI analysis, reports |
| `SALES_REPRESENTATIVE` | Organization | 40 | Leads + CRM work on records they own or that are shared with them, read reports |
| `VIEWER` | Organization | 10 | Read-only |

## Permission matrix

O = Owner, A = Admin, MM = Marketing Manager, MA = Marketing Analyst, SM = Sales Manager,
SR = Sales Representative, V = Viewer.

| Permission | O | A | MM | MA | SM | SR | V |
|---|---|---|---|---|---|---|---|
| `organization:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `organization:update` | ✓ | ✓ | | | | | |
| `organization:archive` | ✓ | | | | | | |
| `members:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `members:invite` | ✓ | ✓ | | | | | |
| `members:update_role` | ✓ | ✓ | | | | | |
| `members:remove` | ✓ | ✓ | | | | | |
| `integrations:read` | ✓ | ✓ | ✓ | ✓ | | | ✓ |
| `integrations:manage` | ✓ | ✓ | ✓ | | | | |
| `campaigns:read` | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ |
| `campaigns:update` | ✓ | ✓ | ✓ | | | | |
| `campaigns:budget_update` | ✓ | ✓ | ✓ | | | | |
| `campaigns:pause_resume` | ✓ | ✓ | ✓ | | | | |
| `campaigns:create` | *reserved — granted to no role* | | | | | | |
| `leads:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `leads:create` | ✓ | ✓ | ✓ | | ✓ | ✓ | |
| `leads:update` | ✓ | ✓ | ✓ | | ✓ | ✓ | |
| `leads:manage` | ✓ | ✓ | ✓ | | ✓ | | |
| `leads:export` | ✓ | ✓ | ✓ | ✓ | ✓ | | |
| `leads:delete` | ✓ | ✓ | | | | | |
| `lead_sources:manage` | ✓ | ✓ | ✓ | | | | |
| `contacts:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `contacts:create` | ✓ | ✓ | | | ✓ | ✓ | |
| `contacts:update` | ✓ | ✓ | | | ✓ | ✓ | |
| `contacts:delete` (anonymize) | ✓ | ✓ | | | | | |
| `companies:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `companies:create` | ✓ | ✓ | | | ✓ | ✓ | |
| `companies:update` | ✓ | ✓ | | | ✓ | ✓ | |
| `companies:delete` | ✓ | ✓ | | | ✓ | | |
| `deals:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `deals:create` | ✓ | ✓ | | | ✓ | ✓ | |
| `deals:update` | ✓ | ✓ | | | ✓ | ✓ | |
| `deals:delete` (archive) | ✓ | ✓ | | | ✓ | | |
| `deals:set_probability` | ✓ | ✓ | | | ✓ | | |
| `pipelines:manage` | ✓ | ✓ | | | ✓ | | |
| `tasks:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `tasks:create` | ✓ | ✓ | | | ✓ | ✓ | |
| `tasks:update` | ✓ | ✓ | | | ✓ | ✓ | |
| `meetings:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `meetings:create` | ✓ | ✓ | | | ✓ | ✓ | |
| `meetings:update` | ✓ | ✓ | | | ✓ | ✓ | |
| `notes:create` | ✓ | ✓ | | | ✓ | ✓ | |
| `crm_reports:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `crm:export` | ✓ | ✓ | | | ✓ | | |
| `crm:access_all` | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ |
| `crm:assign` | ✓ | ✓ | | | ✓ | | |
| `crm:retention_manage` | ✓ | ✓ | | | | | |
| `ai:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `ai:use` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | |
| `ai:manage` | ✓ | ✓ | ✓ | | | | |
| `ai:research_manage` | ✓ | ✓ | ✓ | ✓ | | | |
| `ai:strategy_manage` | ✓ | ✓ | ✓ | | | | |
| `ai:recommendations_review` | ✓ | ✓ | ✓ | | ✓ | | |
| `ai:usage_read` | ✓ | ✓ | ✓ | ✓ | | | |
| `ai:settings_manage` | ✓ | ✓ | | | | | |
| `optimization:read` | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ |
| `optimization:propose` | ✓ | ✓ | ✓ | ✓ | | | |
| `optimization:approve` | ✓ | ✓ | ✓ | | | | |
| `optimization:settings_manage` | ✓ | ✓ | | | | | |
| `insights:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `audiences:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `audiences:manage` | ✓ | ✓ | ✓ | ✓ | | | |
| `analytics:manage` | ✓ | ✓ | ✓ | | | | |
| `reports:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `reports:manage` | ✓ | ✓ | ✓ | ✓ | ✓ | | |
| `audit:read` | ✓ | ✓ | | | | | |

Reports (M9): `reports:read` previews, exports, run history and downloads; `reports:manage` saved reports and schedules. Each report section additionally needs the permissions of its data (see [REPORTING.md](REPORTING.md)). Marketing Chat needs `ai:read` + `ai:use`.

Content Studio (M11/M12): `content:read`, `content:create`, `content:update`, `content:delete`, `content:approve`, `content:schedule` (also recording publication), `content:manage`, `content:generate` (plus `ai:use`), `content:assets_manage`, `content:settings_manage`, `content:performance_read`. See the role matrix in [CONTENT_STUDIO.md](CONTENT_STUDIO.md).

Dashboard-managed services (M14): `settings:services_manage` — AI provider selection, credentials of research/media/advertising services, replacing the Market workbook and its column mapping, downloading the original workbook. Owners and administrators only.

Intelligence and media (M13): `intelligence:read` (competitors, trends, campaign intelligence, change events), `intelligence:manage` (add/edit competitors and trends, run scans — scans also need `ai:use`), `media:generate` (image generation, video plans and renders). Marketing Manager and Marketing Analyst have all three; Sales Manager and Viewer have `intelligence:read`. The Command Center needs no single permission: each section checks its own and explains what is missing.

Approving an optimization action also requires the campaign permission for that action (`campaigns:budget_update` or `campaigns:pause_resume`); see [OPTIMIZATION_AND_EXECUTION.md](OPTIMIZATION_AND_EXECUTION.md).

AI permissions (M6) and AI document visibility are described in [AI_SECURITY_AND_GOVERNANCE.md](AI_SECURITY_AND_GOVERNANCE.md).

`campaigns:create` exists in the catalog so future campaign creation slots in without a schema
change. It is listed in `RESERVED_PERMISSIONS`, excluded from every role and from super-admin
grants, and no endpoint uses it. Campaign creation is not implemented.

## Role-management rules (enforced in `MemberService`)

- **Assign:** an actor may grant a role only if it ranks strictly below their own; owners may
  grant any role, including co-owner (`canAssignRole`).
- **Manage:** an actor may change or remove a member only if that member ranks strictly below
  them; owners may manage anyone (`canManageMember`).
- **No self-modification:** members cannot change their own role or remove themselves.
- **Last owner:** the last active owner cannot be demoted or removed (`409`).
- Inviting follows the same assignment rule as role changes.

## Adding a permission

1. Add it to `PERMISSIONS` in `packages/shared/src/rbac/permissions.ts`.
2. Grant it to roles in `role-permissions.ts`.
3. Guard routes with `requirePermission(...)`; gate UI with `useWorkspace().can(...)`.
4. Update this matrix and `packages/shared/test/rbac.test.ts`.

## Analytics permissions

| Action | Permission | Roles |
|---|---|---|
| View analytics, campaigns, budgets, alerts, sync status, settings | `campaigns:read` | Owner, Admin, Marketing Manager, Marketing Analyst, Sales Manager, Viewer |
| Export CSV | `campaigns:read` **and** `reports:read` | as above |
| Change conversion definitions and alert thresholds; acknowledge alerts | `analytics:manage` | Owner, Admin, Marketing Manager |
| Request a performance sync | `integrations:manage` | Owner, Admin, Marketing Manager |

The web app hides controls a member cannot use (sync, acknowledge, settings save, export);
the API enforces the same permissions.

## Lead permissions (M4)

| Action | Permission |
|---|---|
| View leads, lead detail, sources and health, reconciliation (+ `campaigns:read`) | `leads:read` |
| Manual entry, API import | `leads:create` |
| Edit contact details, status, owner, notes, consent | `leads:update` |
| Duplicate resolution, attribution overrides and recalculation, attribution settings, raw provider payloads, ingestion log and retries | `leads:manage` |
| CSV export (audited) | `leads:export` |
| Erase a lead's personal data (audited) | `leads:delete` |
| Create / change lead sources, rotate webhook keys, link Meta Pages, poll | `lead_sources:manage` |

Least privilege: Sales Representatives create and work leads but cannot export, resolve
duplicates or see raw payloads (`leads:manage` was removed from them in M4, since it now
covers raw payload access). Marketing Analysts read and export. Only Owners and Admins
erase.

## CRM permissions and record-level access (M5)

The CRM permissions above are checked first (403 when missing). Record-level access is applied
afterwards, inside every CRM query:

- Members with `crm:access_all` (Owner, Admin, Sales Manager, and read-only for Marketing
  Manager, Marketing Analyst and Viewer) see every lead, contact, company and deal.
- Everyone else (Sales Representatives) sees only records they **own** or that are **shared**
  with them; tasks they are assigned to or created; meetings they organize or attend. This also
  applies to leads (M5 change: reps no longer see every lead).
- A record outside a member's scope answers **404**, exactly like a record that does not exist —
  for reads, updates, links and IDs guessed in URLs.
- Linked records do not leak: a visible contact's detail lists only visible deals; a hidden
  contact or deal referenced from a visible record shows as "Restricted" without its name.
- Owners/sharing change only with `crm:assign`. Without it, members create records they own.

See [CRM_PERMISSIONS.md](CRM_PERMISSIONS.md) for the full behaviour.

## Integration permissions

| Action | Permission | Roles |
|---|---|---|
| View connections, accounts, sync status, failed jobs | `integrations:read` | Owner, Admin, Marketing Manager, Marketing Analyst, Viewer |
| Connect / re-authorize, select accounts, trigger sync, disconnect | `integrations:manage` | Owner, Admin, Marketing Manager |

The OAuth callback re-checks `integrations:manage` for the user who started the flow, so a
permission removed during consent stops the connection. Provider access is read-only; the
existing campaign permissions (`campaigns:update`, `campaigns:budget_update`,
`campaigns:pause_resume`, reserved `campaigns:create`) will guard future write operations,
which will additionally require approval controls.
