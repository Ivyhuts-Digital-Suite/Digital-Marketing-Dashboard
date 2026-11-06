# Lead attribution

How a lead is connected to a channel, campaign, ad group / ad set and ad, and how that
differs from the platform-reported lead counts in Marketing Analytics.

Code: pure selection and classification in `packages/shared/src/leads/`
(`normalize.ts`, `attribution.ts`); database resolution in
`apps/api/src/modules/leads/attribution/attribution.service.ts`.

## Principles

- **Evidence or nothing.** Every attribution records its model, the credited touchpoint and a list of human-readable evidence. Without evidence a lead is `UNATTRIBUTED`. Nothing is guessed.
- **Original evidence is kept.** Each submission adds a touchpoint (channel, provider IDs, UTMs, click IDs, landing page and referrer without query strings). Attribution is recalculated from touchpoints, never from previous results.
- **Manual is labeled manual.** A member's assignment is stored separately (`manualAttribution`), shown as "Manual", and never presented as verified.
- **Only synced entities.** Campaign, ad group and ad references point to the organization's existing synced hierarchy (`campaigns`, `adgroups`, `ads`), resolved within the tenant.

## Touchpoints and channels

| Touch | Channel | Provider |
|---|---|---|
| Google Ads lead form | from the campaign's type once resolved (Search/Shopping → paid search, others → paid other) | Google Ads |
| Meta lead form | paid social; organic social when Meta reports `is_organic` | Meta Ads |
| Website visit with `gclid` / `gbraid` / `wbraid` | paid search | Google Ads |
| `utm_medium` paid (`cpc`, `ppc`, `paid_social`, `cpm`, `display`, …) | paid search / paid social / paid other by `utm_source` | Google / Meta / none |
| `fbclid` without paid UTMs | organic social: Meta adds `fbclid` to organic links too | Meta (origin only) |
| `utm_medium=email` | email | — |
| external referrer | organic search, organic social or referral | — |
| none of the above | direct | — |
| manual entry without evidence | unknown | — |

## Models and window

Organization setting (Leads → Reconciliation → *Lead attribution settings*, `leads:manage`):

- **LAST_TOUCH** (default): the most recent touch in the window that is not direct. A direct visit does not erase a known campaign; if all touches are direct, the latest one.
- **FIRST_TOUCH**: the earliest touch in the window.
- **Window** (`lookbackDays`, 1–90, default 30): the window ends at the lead's most recent submission. Touches older than the window are kept but not credited.

Changing the settings recalculates every lead from its stored touchpoints (audited, with
the number of leads recalculated). Manual attributions are kept.

## Resolving the campaign

For the credited touch:

1. **Provider IDs** (lead forms, imports carrying IDs): the provider's campaign ID is looked up in the synced campaigns (narrowed to the ad account when its ID is known); ad group / ad set and ad likewise. Found → `ATTRIBUTED`, confidence `VERIFIED`. Not synced (account not connected or not yet synced) → `PARTIAL`, `VERIFIED`, with the IDs kept.
2. **Tracking parameters** (website / imports): `utm_id` or `utm_campaign` equal to a campaign ID (as tracking templates such as `{campaignid}` produce), else an exact, **unique**, case-insensitive campaign-name match; `utm_content` equal to an ad ID adds ad-level attribution. Match → `ATTRIBUTED`, `INFERRED`. No match → `PARTIAL`.
3. A Google click ID without a campaign match proves a Google Ads click → `PARTIAL`, `VERIFIED`. Resolving a GCLID to its campaign (Google Ads `click_view`) is not implemented yet.
4. Organic / referral / direct touches → `ORGANIC`, `REFERRAL`, `DIRECT`.

| Status | Meaning |
|---|---|
| `ATTRIBUTED` | campaign identified from evidence |
| `PARTIAL` | platform or channel known, campaign not |
| `ORGANIC` / `REFERRAL` / `DIRECT` | non-paid origins |
| `MANUAL` | assigned by a member |
| `UNATTRIBUTED` | no evidence |

Confidence: `VERIFIED` (provider data), `INFERRED` (tracking parameters), `MANUAL`, `NONE`.

## Timestamps

Provider submission times are parsed with their offsets (Google `yyyy-mm-dd hh:mm:ss±hh:mm`,
Meta ISO 8601) and stored as instants. List filters and reconciliation use calendar days
in the **organization's time zone**; platform metrics use each ad account's reporting days.

## CRM leads versus platform-reported leads

| Measurement | Source |
|---|---|
| Platform-reported leads / conversions | M3 performance data, using the definitions in Settings → Analytics |
| CRM leads | individual records received here |
| Attributed / partial / unattributed CRM leads | attribution status above |
| Qualified CRM leads | status `QUALIFIED` or `CONVERTED` |

They are **never added together and never substituted for each other.**
`GET /leads/reconciliation?from&to` (Leads → Reconciliation) shows them side by side per
platform and per campaign, with the difference. Differences are expected because of
attribution windows and view-through credit, conversions the platform models or attributes
later, people who do not share data, leads the APIs do not expose, test leads, and
duplicates removed here.

## Future multi-touch attribution

Touchpoints already hold the full ordered evidence per lead, so position-based or
data-driven models can be added as new `AttributionModel` values without changing stored
data. They are out of scope for this milestone.
