# Google Ads reporting

How performance data is read from the Google Ads API. Connection, OAuth and account
discovery are covered in [GOOGLE_ADS_INTEGRATION.md](GOOGLE_ADS_INTEGRATION.md).

> **Verification status.** The reporter is covered by tests against recorded-shape fake API
> responses. It has **not yet been run against a live Google Ads account**: no Google Ads
> developer token, OAuth client or test account credentials are configured in this
> environment. Live reporting is pending until those credentials exist (see
> [Live verification checklist](#live-verification-checklist)).

Code: `apps/api/src/modules/performance/reporting/google-ads.reporter.ts`.

## API usage

- Endpoint: `GoogleAdsService.Search` (`POST /{GOOGLE_ADS_API_VERSION}/customers/{id}/googleAds:search`), with `login-customer-id` set for accounts reached through a manager (MCC).
- Pagination: `nextPageToken` is followed until exhausted (`GoogleAdsClient.search`).
- Daily grain: every query selects `segments.date` and filters `segments.date BETWEEN 'from' AND 'to'`. Dates are in the account time zone.
- Read-only: only `search` is used. No mutate operations exist in the codebase.

## Report parts

Each part is one GAQL query (or two merged). Parts are fetched per date chunk of up to
**31 days**.

| Part key | Level | Resource | Notes |
|---|---|---|---|
| `google:account` | ACCOUNT | `customer` | Base + impression-share metrics; merged with a category query. |
| `google:campaign` | CAMPAIGN | `campaign` | Base + impression-share metrics; merged with a category query. **Source of all totals.** |
| `google:ad_group` | AD_GROUP | `ad_group` | Base metrics. |
| `google:ad` | AD | `ad_group_ad` | Ad name and type kept for display. |
| `google:keyword` | KEYWORD | `keyword_view` | Keyword text and match type in `entityName`. Search campaigns only. |
| `google:search_term` | SEARCH_TERM | `search_term_view` | The term is hashed for the key; text in `entityName`. |
| `google:campaign:device` | CAMPAIGN + `device` | `campaign` + `segments.device` | |
| `google:campaign:network` | CAMPAIGN + `network` | `campaign` + `segments.ad_network_type` | |
| `google:campaign:country` | CAMPAIGN + `country` | `geographic_view` filtered to `LOCATION_OF_PRESENCE` | Country names resolved via `geo_target_constant`. |

Base metrics: `metrics.impressions`, `clicks`, `interactions`, `cost_micros`, `conversions`,
`all_conversions`, `conversions_value`, `view_through_conversions`.
Impression-share metrics (customer and campaign only): `search_impression_share`,
`search_budget_lost_impression_share`, `search_rank_lost_impression_share`.

### Compatibility rules

- **Impression share** is only meaningful for Search and Shopping. Other campaign types return no value and the field is stored as `null`, not `0`.
- **`segments.conversion_action_category`** can only be combined with conversion metrics. It therefore runs as a second query (`metrics.conversions`, `metrics.conversions_value` by category) whose results are stored in `conversionCategories` and merged into the account/campaign rows. Campaigns without category rows get `leads: 0` (lead tracking applies, none recorded).
- **Geography**: `geographic_view` reports both "location of presence" and "location of interest". Only presence rows are read, so the same click is not counted twice.
- **Conversion value 0** is stored as `null` (no value tracked) so ROAS is not reported as 0× for campaigns that never send values.

## Normalization

| Google field | Stored as |
|---|---|
| `cost_micros` | `spendMicros` (already micros; kept as an integer) |
| `conversions_value` | `conversionValueMicros` (major units → micros) or `null` |
| `conversions` | `conversions` (may be fractional) |
| category conversions in lead categories | `leads` |
| impression shares (fractions 0–1) | stored as reported; aggregated by eligible impressions |
| no reach | `reach: null`, `linkClicks: null` |

Campaign types (`advertising_channel_type`: `SEARCH`, `DISPLAY`, `VIDEO`, `PERFORMANCE_MAX`,
`SHOPPING`, `DEMAND_GEN`, …) come from the campaign metadata sync and drive the
"Campaign types" table on the Google Ads page.

## Errors and limits

`classifyGoogleAdsError` maps responses to provider error kinds:

| Condition | Kind | Effect |
|---|---|---|
| HTTP 429, `RESOURCE_EXHAUSTED`, `RESOURCE_TEMPORARILY_EXHAUSTED` | `RATE_LIMIT` | Job delayed by the provider's `retryDelay` / `Retry-After` (default 60 s); run marked `RATE_LIMITED`. |
| Invalid / revoked token | `AUTH` | Integration marked re-authorization required; `SYNC_FAILURE` alert. |
| Query not valid for this account (e.g. an unavailable view) | part failure | Recorded as a partial error; other parts continue; existing data for that part is kept. |
| 5xx, network | transient | BullMQ retries with exponential backoff (6 attempts, 30 s base). |

## Live verification checklist

When credentials are available (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`GOOGLE_DEVELOPER_TOKEN`, `GOOGLE_REDIRECT_URI` in `.env`):

1. Connect a Google Ads test or production account; select one client account.
2. Confirm the backfill run completes (`GET /api/v1/performance/sync/status`).
3. Compare the Marketing Analytics spend, clicks, impressions and conversions for "Last 7 days" with Google Ads UI for the same account and dates (same time zone).
4. Check a Search campaign's impression share and a Performance Max campaign (no impression share, no keywords).
5. Run `type=campaigns` and `type=daily` exports and spot-check rows.

Until these steps are done with real credentials, Google Ads reporting must be described as
"implemented and fixture-tested, not live-verified".
