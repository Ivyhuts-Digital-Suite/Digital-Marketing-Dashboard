# Command Center (M13)

`/command-center` — the home of the journey **Understand → Research → Analyse → Plan → Create →
Measure → Ask**. It aggregates existing services; it does not run AI and does not compute anything
that is not shown elsewhere with its source.

## Sections

| Section | Source | Needs |
|---|---|---|
| Needs your attention | Incomplete business profile, critical campaign findings, campaign data older than two days, missing/outdated strategy, recommendations awaiting review, content and videos awaiting review, outdated briefs | per item |
| Business | Marketing Brain objectives, products, profile completeness | AI Intelligence access |
| Campaign intelligence | `CampaignIntelligenceService` — platform-reported leads and CRM leads shown separately | campaign + insights access |
| Competitors · Market trends | Tracked competitors with recent snapshots; current trends | `intelligence:read` |
| Strategy | Active accepted strategy (with outdated flag), recommendations pending/accepted | AI Intelligence access |
| Content | Items awaiting review, upcoming schedule, videos by status | `content:read` |
| Measurement | Publications recorded, CRM leads/qualified/won for the period, strategy-effectiveness hint. **Organic content performance is stated as not connected.** | `content:read` |
| Recent changes | Latest intelligence events | `intelligence:read` |

Each section checks its own permissions; a section the member cannot see shows *why* ("Requires
Content Studio access") instead of disappearing silently. `GET /api/v1/intelligence/command-center`.

## "Why am I seeing this?"

Insights with an explanation show a button that opens a dialog with: what happened, why it matters,
the evidence (type, source, date), what to do next and limitations/uncertainty.

## Navigation

`apps/web/src/lib/navigation.ts` holds a single module catalog and the journey grouping
(Home · Understand · Research · Analyse · Plan · Create · Measure · Ask · Workspace). Items are
filtered by permission; the breadcrumb shows the journey stage.
