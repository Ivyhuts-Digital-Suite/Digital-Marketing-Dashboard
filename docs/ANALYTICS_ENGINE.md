# Analytics engine

How stored performance rows become KPIs, trends, comparisons, budget figures, alerts and
exports. Storage is described in [PERFORMANCE_DATA_ARCHITECTURE.md](PERFORMANCE_DATA_ARCHITECTURE.md);
metric formulas in [METRIC_DEFINITIONS.md](METRIC_DEFINITIONS.md).

Code:

| Concern | Location |
|---|---|
| Pure calculations (derive, compare, date presets, buckets) | `packages/shared/src/analytics/` |
| Aggregation pipeline helpers | `apps/api/src/modules/performance/analytics/aggregation.ts` |
| Analytics queries and DTOs | `apps/api/src/modules/performance/analytics/analytics.service.ts` |
| CSV exports | `apps/api/src/modules/performance/analytics/export.service.ts` |
| Alerts | `apps/api/src/modules/performance/alerts/alert.service.ts` |
| Settings (conversion definitions, thresholds) | `apps/api/src/modules/performance/settings.service.ts` |
| Cache | `apps/api/src/lib/cache/analytics-cache.ts` |

The pure functions live in `@mp/shared`, so the API and the web app compute identical
results and are tested once (`packages/shared/test/analytics.test.ts`).

## Aggregation

1. **Match** (`AnalyticsService.match`): `organizationId` from the tenant context; only **selected, non-archived** ad accounts (optionally narrowed by `accountIds`); `provider ∈ providers`; `currency`; `date` within the range; `level: CAMPAIGN`; `breakdownType: null`.
2. **Group** by the requested key (provider, account, campaign, bucket…) **and always by currency**, summing base metrics with `totalsAccumulators`. Nullable metrics (reach, leads, link clicks, interactions, eligible impressions) also count their non-null rows, so a sum of "not reported" stays `null` instead of becoming `0`.
3. **Derive** with `deriveMetrics(totals)`: every ratio is recomputed from the sums.

The same three steps serve every granularity: day, ISO week (Monday start), month, campaign,
platform, account and organization.

## Date ranges and presets

Presets resolve against **"today" in the organization's time zone**:

| Preset | Range | Previous period |
|---|---|---|
| `today` / `yesterday` | that day | the day before |
| `last_7_days`, `last_14_days`, `last_30_days`, `last_90_days` | the N days **ending yesterday** (today is incomplete) | the N days before |
| `this_month` | 1st of the month → today | the same number of days of the previous month |
| `previous_month` | the whole previous month | the whole month before |
| `custom` | `from` → `to` (inclusive) | the same length immediately before |

`compare=false` skips the previous period. Rows are stored by the ad account's own calendar
day, so a range selects the same days the platforms report.

## Comparisons

For each KPI the API returns `current`, `previous`, `absoluteChange`, `percentChange`,
`direction` and `assessment` (`compareMetric`). A previous value of 0 or `null` gives no
percentage. Spend and frequency are **neutral**: they are never shown as better or worse.
The UI colours only improvements (green) and deteriorations (red), and always pairs colour
with an arrow and text.

## Endpoints

All under `/api/v1`, all requiring an organization context. Read endpoints require
`campaigns:read`.

| Endpoint | Returns |
|---|---|
| `GET /analytics/overview` | KPIs per currency with comparison, per-provider KPIs, data state. |
| `GET /analytics/trends?granularity=day\|week\|month` | Buckets × provider × currency totals and derived metrics. |
| `GET /analytics/platform-comparison` | One KPI set per provider × currency with comparison. |
| `GET /analytics/campaigns`, `GET /campaigns` | Campaign rows with totals, sorting, search, status filter, pagination (≤ 100 per page). Campaigns with spend but no synced metadata are still listed. |
| `GET /campaigns/:id` | Campaign info, KPIs, daily series, ad groups / ad sets, ads, breakdowns, sync history, Meta cost per result. |
| `GET /campaigns/:id/performance`, `/ad-groups`, `/advertisements` | Subsets of the detail. |
| `GET /analytics/google`, `GET /analytics/meta` | Platform pages: by campaign type / objective, breakdowns, top campaigns, keywords + search terms (Google) or ad sets + ads (Meta). |
| `GET /analytics/budget` | Budget monitoring (below). |
| `GET /analytics/metric-definitions` | The metric registry. |
| `GET /analytics/settings`, `PUT /analytics/settings` | Conversion definitions and alert thresholds (`PUT` needs `analytics:manage`). |
| `GET /performance/sync/status`, `POST /performance/sync` | Sync state per account; request a sync (`integrations:manage`). |
| `GET /performance/alerts`, `POST /performance/alerts/:id/acknowledge` | Alerts (acknowledge needs `analytics:manage`). |
| `GET /performance/export?type=…` | CSV (needs `campaigns:read` **and** `reports:read`; audited). |

Shared filters: `preset`, `from`, `to`, `compare`, `providers` (CSV), `accountIds` (CSV),
`currency`.

## Data state

Every page-level response includes `dataState` so the UI can explain an empty view instead
of showing zeros:

| UI state | Condition |
|---|---|
| No connected ad account | no connected or no selected ad accounts |
| Synchronization in progress | selected accounts exist, no data yet, and at least one first backfill is pending |
| Synchronization failed | no data yet and the latest sync failed for at least one account |
| No campaign data | synced, but the accounts reported no activity |
| No data for the selected dates | data exists, but none in the range for the current filters |

When data exists while some accounts are still syncing or failing, a banner says so above
the figures.

## Budget monitoring

Read-only. Budgets are never changed by this platform; budget changes are planned for a
later milestone with recommendations and approval controls.

For **active campaigns with a platform budget**:

| Field | Source |
|---|---|
| Budget, budget type, lifetime remaining | **Platform** (campaign metadata) |
| Spend month to date, spend yesterday | **Platform** (performance rows) |
| Monthly estimate (daily budget × days in month) | **Calculated** |
| Remaining this month (monthly estimate − spend to date) | **Calculated** |
| Average daily spend (last 7 complete days ÷ 7) | **Calculated** |
| Utilization: daily → spend to date ÷ (daily budget × days elapsed); lifetime → (budget − remaining) ÷ budget | **Calculated** |
| Flags: `HIGH_SPEND` > 110 %; `LOW_SPEND` < 50 % after ≥ 3 days (daily budgets) | **Calculated** |

The UI labels every value "Platform" or "Calculated".

## Alerts

Rules run per account after each successful sync, comparing **the last complete day**
(yesterday in the account time zone) with the **average day of the preceding baseline
window** (`baselineDays`, default 7), per campaign:

| Alert | Raised when (defaults) | Guard against noise |
|---|---|---|
| Sudden spend increase | spend ≥ 50 % above baseline and ≥ 20 more (account currency) | baseline spend > 0 |
| Significant impression drop | impressions ≥ 50 % below baseline | ≥ 1,000 baseline impressions |
| CTR deterioration | CTR ≥ 30 % below baseline | ≥ 50 baseline clicks, comparable volume |
| CPC increase | CPC ≥ 30 % above baseline | ≥ 50 baseline clicks |
| Unexpected conversion drop | conversions ≥ 50 % below baseline | ≥ 5 baseline conversions |
| CPL increase | CPL ≥ 30 % above baseline | ≥ 5 baseline leads |
| Spending without conversions | ≥ 50 spent over the last 7 days with no conversions or leads | — |
| Synchronization failure | a sync fails permanently or needs re-authorization | — |
| Stale performance data | no successful sync for 36 hours | checked by the scheduler |

Volume guards are totals over the baseline window. Severity is WARNING, or CRITICAL for
extreme cases (spend +200 %, impressions or conversions to zero, spending without
conversions, sync failure).

**Deduplication and cooldown**: an alert's key is account + campaign + type, with at most one
OPEN or ACKNOWLEDGED alert per key (unique partial index); a repeat refreshes
`lastObservedAt`. When a condition no longer holds, its alert is RESOLVED automatically. A
resolved alert is not raised again for `cooldownHours` (24). Acknowledging (with
`analytics:manage`) is audited.

All thresholds are editable per organization in **Settings → Analytics**. Alerts are rule
based. No AI analysis is involved (that belongs to a later milestone).

## Conversion definitions

`PUT /analytics/settings` with new conversion or lead definitions:

1. validates against the known Meta events and Google conversion categories,
2. recomputes `conversions`, `leads` and conversion value on the organization's stored rows from `actions` / `actionValuesMicros` (Meta) and `conversionCategories` (Google), without calling the providers,
3. invalidates the organization's analytics cache and writes an audit entry.

## Caching

`AnalyticsCache.remember(org, namespace, params, compute)`:

- Key: `analytics:v1:{organizationId}:{version}:{namespace}:{sha256(stable JSON of params)}`. Parameters are serialized with sorted keys, so equal filters share an entry.
- Invalidation: `analytics:ver:{organizationId}` is incremented after every successful sync and every settings change. (Alert lists are not cached.) Old entries become unreachable and expire with their TTL (`ANALYTICS_CACHE_TTL_SECONDS`, default 600).
- Keys always contain the organization ID, so one tenant can never read another tenant's cached results (covered by `test/analytics-cache.test.ts` against real Redis).
- Without Redis, or if Redis errors, results are computed directly.

## Exports

`GET /performance/export?type=accounts|campaigns|ad_groups|ads|daily|platforms` applies
the same filters and tenant scope as the dashboards (and `campaignId` for one campaign).
Money is written in major units using integer arithmetic, one currency column per row,
never converted. Text cells beginning with `=`, `+`, `-`, `@`, tab or carriage return are
prefixed with `'` to prevent formula injection (plain numbers, including negatives, are left
as numbers). Files are UTF-8 with a BOM. Each export is recorded in the audit log.

## Performance

- Every query is bounded by organization, level and date range and served by the indexes in [PERFORMANCE_DATA_ARCHITECTURE.md](PERFORMANCE_DATA_ARCHITECTURE.md#indexes).
- Responses are cached per organization and filter set; the web app keeps previous data while refetching (no flashing empty states) and polls only while a sync is pending.
- Independent aggregations run in parallel (`Promise.all`).
