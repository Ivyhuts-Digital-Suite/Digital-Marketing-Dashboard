# Meta Ads reporting

How performance data is read from the Meta Marketing API Insights endpoint. Connection,
OAuth and ad account discovery are covered in [META_ADS_INTEGRATION.md](META_ADS_INTEGRATION.md).

> **Verification status.** The reporter is covered by tests against fake Insights responses
> shaped like the documented API. It has **not yet been run against a live Meta ad account**:
> no Meta app credentials are configured in this environment, and Insights access for
> accounts you do not own also requires the app's `ads_read` permission to pass App Review.
> Live reporting is pending (see [Live verification checklist](#live-verification-checklist)).

Code: `apps/api/src/modules/performance/reporting/meta-insights.reporter.ts`.

## API usage

- Endpoint: `GET /{META_GRAPH_API_VERSION}/act_{id}/insights`.
- Parameters: `level` (account / campaign / adset / ad), `time_range` (the chunk), `time_increment=1` (one row per day), `limit=500`, `use_unified_attribution_setting=true`, `breakdowns` where applicable, and the field list below.
- Pagination: cursor `paging.next` is followed until exhausted (`MetaGraphClient`).
- Read-only: no write calls to the Marketing API exist in the codebase.

Fields: `account_currency, campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name,
date_start, impressions, reach, spend, clicks, inline_link_clicks, actions, action_values,
outbound_clicks, video_thruplay_watched_actions, video_p25/p50/p75/p100_watched_actions,
attribution_setting`.

## Report parts

Fetched per date chunk of up to **7 days** (Insights responses grow quickly with breakdowns).

| Part key | Level | Breakdowns | Stored breakdown value |
|---|---|---|---|
| `meta:account` | ACCOUNT | — | — |
| `meta:campaign` | CAMPAIGN | — | **Source of all totals.** |
| `meta:ad_set` | AD_GROUP | — | — |
| `meta:ad` | AD | — | — |
| `meta:campaign:age_gender` | CAMPAIGN | `age,gender` | `25-34\|female` |
| `meta:campaign:country` | CAMPAIGN | `country` | `US` |
| `meta:campaign:region` | CAMPAIGN | `region` | `California` |
| `meta:campaign:placement` | CAMPAIGN | `publisher_platform,platform_position` | `instagram\|instagram_stories` |
| `meta:campaign:publisher_platform` | CAMPAIGN | `publisher_platform` | `facebook`, `instagram`, `audience_network`, `messenger` |
| `meta:campaign:device_platform` | CAMPAIGN | `device_platform` | `mobile_app`, `mobile_web`, `desktop` |

Breakdowns are requested one family at a time at campaign level, which keeps every request
within Meta's allowed breakdown combinations. The Facebook vs Instagram comparison on the
Meta Ads page is the `publisher_platform` breakdown.

## Attribution

`use_unified_attribution_setting=true` makes Insights report conversions with each ad
set's own attribution setting, matching Ads Manager. The setting returned
(`attribution_setting`, e.g. `7d_click_1d_view`) is stored per row in
`source.attributionSetting`. Late-attributed conversions are picked up because every
incremental sync re-fetches the last `PERFORMANCE_REFETCH_DAYS` days
([PERFORMANCE_SYNCHRONIZATION.md](PERFORMANCE_SYNCHRONIZATION.md)).

## Actions, conversions and leads

Meta returns outcomes as `actions` / `action_values` arrays of `{ action_type, value }`.
The same event often appears under several action types (for example a purchase as
`omni_purchase`, `purchase` and `offsite_conversion.fb_pixel_purchase`).

- The raw maps are stored on each row (`actions`, `actionValuesMicros`).
- `META_CONVERSION_EVENTS` lists, per event, **candidate groups in priority order**; the first group with any value is used, so an event is never counted twice.
- Conversions, leads and conversion value are the sums of the organization's configured events (Settings → Analytics). Defaults: conversions = purchase + lead + complete registration; leads = lead; value = purchase.
- Changing the definitions recomputes stored rows from the raw maps; no API calls are needed.

Other action-derived metrics: `landing_page_view`, `post_engagement`, `video_view`
(3-second views), purchases.

## Normalization

| Meta field | Stored as |
|---|---|
| `spend` (decimal string, account currency) | `spendMicros` via string arithmetic (`majorUnitsToMicros`) |
| `reach` | `reach` (per day; multi-day totals are labeled "sum of daily") |
| `clicks` | `clicks` (all clicks, including likes, comments, expands) |
| `inline_link_clicks` | `linkClicks` |
| `outbound_clicks[]` | `outboundClicks` |
| video `*_watched_actions` | `videoP25…P100`, `thruPlays` |
| no interactions / impression share | `null` |

## Errors and limits

| Condition | Effect |
|---|---|
| Rate-limit codes (4, 17, 32, 341, 613, 80000–80014) or HTTP 429 | `RATE_LIMIT`: job delayed (usage-header estimate, default 5 min); run marked `RATE_LIMITED`. |
| `X-Business-Use-Case-Usage` / `X-Ad-Account-Usage` / `X-App-Usage` near the limit | Pagination pauses before Meta starts rejecting calls. |
| "Please reduce the amount of data you're asking for" | The date range is split in half and both halves retried (down to single days). |
| Invalid / expired token (code 190) | Integration marked re-authorization required; `SYNC_FAILURE` alert. |
| A breakdown part rejected | Partial error recorded; other parts continue; existing data for that part kept. |

## Live verification checklist

When `META_APP_ID`, `META_APP_SECRET` and `META_REDIRECT_URI` are set in `.env` and the app
has `ads_read` (development mode works for ad accounts the app's own developers can access):

1. Connect, select an ad account, wait for the backfill (`GET /api/v1/performance/sync/status`).
2. Compare spend, impressions, reach, link clicks and results for "Last 7 days" with Ads Manager, using the same attribution setting and account time zone.
3. Compare the Facebook vs Instagram split with Ads Manager's "Platform" breakdown.
4. Change the lead events in Settings → Analytics and confirm leads and CPL change without a re-sync.

Until these steps are done with real credentials, Meta reporting must be described as
"implemented and fixture-tested, not live-verified".
