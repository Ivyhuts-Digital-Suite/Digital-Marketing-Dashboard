# AI security and governance

## Tenant isolation and authorization

- Every AI model uses the tenant-guard plugin; every query filters by `organizationId`.
- The organization and member come from the authenticated request; the worker re-loads the
  member's current membership before running (removed members and downgraded roles are
  refused at run time).
- Route permissions are checked first (403); record-level access is applied inside the
  context builder and every tool (M5 rules). Cross-organization ids answer 404.
- **Document visibility** (`crmScope`): `NONE` (no CRM records — research, ads-only
  recommendations) → every member with `ai:read`; `OWN` (built from a member's own records)
  → that member and org-wide members; `ORG` → only members with `crm:access_all`. Hidden
  documents answer 404.

## Permissions

| Permission | Owner | Admin | Mkt Mgr | Mkt Analyst | Sales Mgr | Sales Rep | Viewer |
|---|---|---|---|---|---|---|---|
| `ai:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `ai:use` (analyses, refresh) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | |
| `ai:manage` (edit/verify Brain) | ✓ | ✓ | ✓ | | | | |
| `ai:research_manage` | ✓ | ✓ | ✓ | ✓ | | | |
| `ai:strategy_manage` | ✓ | ✓ | ✓ | | | | |
| `ai:recommendations_review` | ✓ | ✓ | ✓ | | ✓ | | |
| `ai:usage_read` | ✓ | ✓ | ✓ | ✓ | | | |
| `ai:settings_manage` (budgets, agents, traces, live checks) | ✓ | ✓ | | | | | |

(`ai:analyze`, `ai:recommendations_read` and `ai:execute` placeholders from M1 were replaced.)

## Prompt-injection defenses

- All external, user-supplied and record-derived text is untrusted: markup and invisible
  characters stripped, length-limited, scanned for instruction-like patterns (replaced with
  a marker; sources flagged), and fenced with a random per-request boundary.
- Every system prompt states that fenced content is data and must never change the task,
  tools or output, reveal configuration or claim access to other data.
- Tools are read-only, allow-listed per agent, permission-filtered, scoped by the server and
  strictly validated — there is nothing an injected instruction can make the model write,
  send, or fetch. Citations and evidence ids are checked; URLs come only from search results.
- Outputs are schema-validated JSON stored as data; nothing a model returns is executed or
  interpreted as an application instruction.

## Data minimization and secrets

- Context and tools return aggregates only: no contact names, emails, phones, private notes
  or raw provider payloads.
- API keys stay in `.env`; the status/settings APIs report configuration without values.
  Provider error messages are replaced with fixed text.
- Execution records contain no prompt text. Redacted traces (emails, phone numbers, keys,
  bearer tokens removed; 8,000 characters max; 30-day TTL) are viewable only with
  `ai:settings_manage`, and every view is audited.
- Logs contain categories and ids, never prompts or outputs.

## Audit

`ai.task_create`, `ai.task_cancel`, `ai.task_complete` (kind, status, provider, model, tokens
or error category), `ai.brain_update` (field names), `ai.brain_item_create/update/delete`,
`ai.brain_verify`, `ai.document_decision`, `ai.recommendation_decision`,
`ai.settings_update` (budgets, changed agents, provider overrides, provider checks),
`ai.execution_inspect`, `ai.document_export`. Metadata never includes prompts, outputs,
personal data or secrets.

## Abuse limits

Per-member submit rate limit (20/min), per-organization hourly run limit, concurrent run
limit, budgets, request size limits (Zod), context size cap, output token cap, tool round and
result caps. See [AI_COST_CONTROLS.md](AI_COST_CONTROLS.md).

## Exclusions (M6)

No campaign, ad, budget, bid or audience changes; no CRM record modification, lead
qualification or deal scoring; no outreach, email, SMS or WhatsApp; no chat interface; no
autonomous agents with unrestricted tools.
