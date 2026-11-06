# Marketing Brain

The organization context every agent uses: business facts with provenance plus intelligence
derived from the organization's own records.

## Facts and provenance

**Profile fields:** business name, website, industry, description, business model, revenue
model, stage, positioning, value proposition, brand voice, purchase journey, constraints.

**List items:** products & services, geographic markets, objectives, customer segments,
personas, pain points, buying motivations, audience exclusions, differentiators, channels,
current priorities, competitors, brand guidelines.

Every fact carries: origin, verification state, source label / URL / id, updated by/at,
verified by/at.

| Origin | Created by | Initial state |
|---|---|---|
| `USER` | A member entering or editing a fact | Verified |
| `IMPORTED` | Connected platforms (organization name, connected ad channels) | Name unverified; connected channels verified |
| `DERIVED` | Context snapshots (aggregates) | — |
| `AI_HYPOTHESIS` | Marketing Brain “Suggest from data” | **Unverified** |
| `RESEARCH` | “Add to Marketing Brain” from a research finding | **Unverified**, with source URL |

An AI hypothesis or research finding never becomes a business fact on its own: a member
verifies or rejects it, and editing it turns it into a member-provided fact (the label keeps
what it was corrected from). Agents see each fact labeled verified/unverified with its origin.
Edits are versioned (409 on conflicts) and audited with field names only.

Suggestions use only advertising and lead-source aggregates (never deal or revenue figures),
must cite evidence ids, and are dropped if they cite none.

## Performance intelligence (context)

Built by `AiContextService` from existing services for the last 90 days:

- **Advertising** (requires `campaigns:read`): M3 `AnalyticsService.overview` per currency —
  spend, impressions, clicks, CTR, CPC, CPM, platform conversions, platform leads, CPL, ROAS —
  plus top campaigns and data freshness. Uses M3 metric definitions (no reimplementation).
- **Leads** (requires `leads:read`): CRM leads received, by source, attribution rate,
  qualified, converted — within the member's record access.
- **Sales** (requires `deals:read` + `crm_reports:read`): open pipeline and weighted value,
  won/lost, win rate, closed-won revenue and revenue with campaign evidence per currency
  (M5 reports), lead-to-deal rate — within record access.

Rules: currencies are never combined; platform-reported conversions are kept apart from CRM
leads; missing data is “unavailable”, never zero; aggregates only — no names, emails, phones,
notes or raw payloads.

## Refresh

- **Manual:** “Refresh” (`ai:use`) queues a `BRAIN_REFRESH` task. It needs no AI provider.
- **Scheduled:** hourly check; organizations with auto-refresh on and context older than
  `AI_BRAIN_REFRESH_HOURS` are refreshed by the system actor.
- **Incremental / versioned:** a fingerprint of the newest metric, lead and deal updates is
  stored; if nothing changed on the same day, no new snapshot version is written. Snapshots are
  append-only (`contextsnapshots`). Status, last refresh time, last error and staleness are
  shown on the page.

The org-wide snapshot is used only for members who may see all of it (org-wide CRM access and
all read permissions). Everyone else gets a live summary scoped to what they may see (e.g. a
Sales Representative's context contains only their own leads and deals and no advertising).
