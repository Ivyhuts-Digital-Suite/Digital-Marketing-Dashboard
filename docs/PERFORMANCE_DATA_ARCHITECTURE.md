# Performance data architecture

How advertising performance data is stored, keyed and read. Related documents:
[METRIC_DEFINITIONS.md](METRIC_DEFINITIONS.md) ·
[PERFORMANCE_SYNCHRONIZATION.md](PERFORMANCE_SYNCHRONIZATION.md) ·
[ANALYTICS_ENGINE.md](ANALYTICS_ENGINE.md) ·
[GOOGLE_ADS_REPORTING.md](GOOGLE_ADS_REPORTING.md) ·
[META_ADS_REPORTING.md](META_ADS_REPORTING.md).

## Overview

```
Google Ads (GAQL) ─┐                                  ┌─ /analytics/*  (KPIs, trends, platforms, budget)
                   ├─ reporter ─ normalize ─ upsert ─▶ performancemetrics ─┼─ /campaigns/*  (list, detail)
Meta Insights ─────┘   (per part, per chunk)          └─ /performance/export (CSV)
                                │                                  ▲
                                └─ performancesyncruns             └─ Redis cache (org-scoped)
                                └─ adaccounts.performanceSync (coverage, lease)
                                └─ performancealerts (rules run after each sync)
```

Entity metadata (campaigns, ad groups / ad sets, ads) still comes from the M2 entity sync
(`campaigns`, `adgroups`, `ads`). Performance collections reference those entities and add
metrics; nothing is duplicated.

## Collections

| Collection | Purpose |
|---|---|
| `performancemetrics` | Daily fact table: one entity × one day × optional breakdown value. |
| `performancesyncruns` | One document per sync run: mode, trigger, requested/completed range, per-chunk progress, records, errors. TTL 180 days. |
| `performancealerts` | Rule-based alerts with status OPEN → ACKNOWLEDGED → RESOLVED and a dedupe key. |
| `analyticssettings` | Per-organization conversion/lead definitions and alert thresholds. |
| `adaccounts.performanceSync` | Embedded state per ad account: status, coverage (`coveredFrom`/`coveredTo`), backfill completion, last run, last error, lease. |

Every document carries `organizationId`, and every query goes through the tenant guard
([MULTI_TENANCY.md](MULTI_TENANCY.md)).

## The fact table

### Grain and key

Unique index `unique_fact`:

```
(organizationId, adAccountId, level, entityExternalId, date, breakdownType, breakdownValue)
```

- `level`: `ACCOUNT`, `CAMPAIGN`, `AD_GROUP` (Google ad group / Meta ad set), `AD`, `KEYWORD`, `SEARCH_TERM`.
- `date`: calendar day `YYYY-MM-DD` **in the ad account's time zone**, exactly as the provider reports it. Never converted.
- `breakdownType` / `breakdownValue`: `null` for entity totals. Breakdown rows (device, network, country, age & gender, region, placement, publisher platform, device platform) split the same totals by one dimension.
- `entityExternalId`: the row's own entity. Keywords use the criterion ID; search terms a hash of the term (the text is in `entityName`).

Parent IDs (`campaignExternalId`, `adGroupExternalId`, `adExternalId`, plus resolved
`campaignId` / `adGroupId` / `adId` where the entity is known) let any level be grouped by
campaign or ad group.

### Values

`metrics` holds normalized values ([METRIC_DEFINITIONS.md](METRIC_DEFINITIONS.md)):

- **Money is integer micros** of the row's `currency` (`spendMicros`, `conversionValueMicros`). Google reports micros natively; Meta's decimal strings are converted with string arithmetic (`majorUnitsToMicros`), never floating-point multiplication.
- Counts are integers; `conversions` and `leads` may be fractional (Google data-driven attribution).
- **`null` means "not reported"**, distinct from a reported `0`. For example, `reach` is null on Google rows, `leads` is null where no lead definition applies, and `conversionValueMicros` is null where no value is tracked.

To re-derive values without calling the provider again, rows also keep:

- `actions` / `actionValuesMicros` (Meta raw action maps),
- `conversionCategories` (Google conversions per `conversion_action_category`),
- `providerMetrics` (a compact copy of the original provider fields) and `source` (`apiVersion`, `attributionSetting`, `syncRunId`, `fetchedAt`),
- `firstSyncedAt` and `revision` (incremented every time the row is re-fetched).

Changing conversion or lead definitions in settings recomputes `metrics.conversions`,
`leads` and value fields from these stored inputs ([ANALYTICS_ENGINE.md](ANALYTICS_ENGINE.md#conversion-definitions)).

### Rules that keep totals correct

1. **Totals come from `CAMPAIGN` rows with `breakdownType: null`.** It is the one level both providers report completely. Account rows are stored for reconciliation; ad group, ad, keyword and search-term rows are used only for their own tables. Breakdown rows are never added to totals.
2. **Currencies are never summed together.** Every aggregation groups by `currency`; the API returns one KPI set per currency.
3. **Reach is not additive.** Meta reach is de-duplicated per day only. Multi-day totals report the sum of daily reach, labeled as such in the UI ("Reach (sum of daily)"), and frequency is derived from that sum.
4. **Ratios are recomputed from sums**, never averaged (see [ANALYTICS_ENGINE.md](ANALYTICS_ENGINE.md)).

### Indexes

| Index | Serves |
|---|---|
| `unique_fact` (above) | Idempotent upserts; per-account partition replacement. |
| `{ organizationId, level, breakdownType, date, provider }` | Organization dashboards over a date range, optionally per platform. |
| `{ organizationId, campaignId, level, date }` | Campaign detail (daily, ad groups, ads, breakdowns). |
| `{ organizationId, adAccountId, level, breakdownType, date }` | Account filters, coverage checks, partition replacement. |
| `performancesyncruns { organizationId, adAccountId, startedAt: -1 }`, `{ organizationId, status, startedAt: -1 }` | Sync history and status. |
| `performancealerts` unique partial on `{ organizationId, dedupeKey }` while OPEN or ACKNOWLEDGED; `{ organizationId, status, detectedAt: -1 }` | One live alert per account + campaign + type; alert lists. |

### Volume

Rough size per account per day: campaign rows + ad group rows + ad rows + keyword/search-term
rows (Google) + breakdown rows (≈ 10–60 per campaign per day). A 90-day backfill of a
50-campaign account is typically 100k–500k rows. Documents are small (no free text except
names), and every dashboard query is bounded by `organizationId` + date range + level.

## Reading data

All reads go through `AnalyticsService` (`apps/api/src/modules/performance/analytics`),
which builds a tenant-scoped `$match` (organization, selected ad accounts, providers,
currency, date range, level, `breakdownType: null`) and aggregates with shared accumulators
(`aggregation.ts`). Results are cached in Redis per organization and filter set
([ANALYTICS_ENGINE.md](ANALYTICS_ENGINE.md#caching)).

## Retention

Fact rows are kept indefinitely (history is the product). Sync runs expire after 180 days.
Disconnecting an integration archives its accounts; their performance rows remain for
historical reporting but are excluded from dashboards because only selected, non-archived
accounts are queried.
