# Metric definitions

The metric registry in `packages/shared/src/analytics/metrics.ts` (`METRIC_DEFINITIONS`) is
the single source of truth for every metric: label, unit, formula, which providers supply
it, the provider field it is read from, polarity and additivity. The API serves it at
`GET /api/v1/analytics/metric-definitions` and the web app uses it for labels, tooltips,
formatting and change colouring. The table below is generated from that registry.

## Conventions

- **Money** is stored and computed as **integer micros** (1 unit = 1,000,000 micros) in the ad account's own currency and formatted only for display. Amounts in different currencies are never added, averaged or compared.
- **Percent** metrics are returned already multiplied by 100 (CTR `2.5` = 2.5%). Google impression-share inputs are stored as fractions 0–1 and converted on output.
- **Ratios** (ROAS) are plain multiples (`2.66` = 2.66×).
- **`null` means "not available"**: not reported by the platform, not tracked for this campaign, or undefined because the denominator is zero. The UI shows "—" with an explanation, never `0`.
- **Derived metrics are recomputed from summed base metrics** for every aggregation (day, week, month, campaign, platform, account, organization). Averages of daily ratios are never used.
- **Polarity** drives comparison colouring only: *higher* = an increase is an improvement, *lower* = a decrease is an improvement, *neutral* = never judged. **Spend is neutral**: more spend is not "bad" and less spend is not "good".
- **Additive** metrics can be summed across days; non-additive ones cannot (reach, impression share).

## Division by zero

`safeRatio(numerator, denominator)` returns `null` when either side is null or the
denominator is 0. So CTR with 0 impressions, CPC with 0 clicks and CPA with 0 conversions are
all `null`, never `Infinity` or `0`.

## Denominators that need care

| Metric | Formula actually used | Why |
|---|---|---|
| CPL | `spend on rows where leads are tracked ÷ leads` (`leadSpendMicros / leads`) | Spend of campaigns without any lead definition would otherwise inflate CPL. |
| ROAS | `conversion value ÷ spend on rows that report value` (`conversionValueMicros / valueSpendMicros`), only when some value is reported | Campaigns without value tracking would otherwise drag ROAS towards 0. |
| Search impression share | `Σ impressions ÷ Σ (impressions ÷ share)` over rows with a share | Weighted by estimated eligible impressions. Google reports values below 10% as 0.0999. |
| Lost IS (budget / rank) | weighted by the same eligible-impression estimate | Same reason. |
| Frequency | `impressions ÷ sum of daily reach` (Meta rows only) | Unique reach across days is not available from daily rows. |

## Conversions, leads and value

- **Google conversions** are `metrics.conversions`, which follow the account's *primary* conversion actions. `all_conversions` is stored separately.
- **Google leads** are conversions whose `segments.conversion_action_category` is in the organization's lead categories (default: Submit lead form, Imported lead, Qualified lead, Converted lead, Phone call lead, Request quote, Book appointment, Contact).
- **Meta conversions, leads and value** are sums of the organization's configured events (defaults: conversions = purchase + lead + complete registration; leads = lead; value = purchase). Each event resolves Meta's duplicate action types (`omni_purchase` / `purchase` / `offsite_conversion.fb_pixel_purchase`) by taking the **first non-empty candidate group**, so nothing is double counted.
- **Nothing is a lead unless configured as one.** Leads are never inferred from generic conversions.
- **Meta cost per result** on the campaign page is calculated from the campaign objective (`META_OBJECTIVE_RESULT`) and labeled as calculated; Meta's own result definition can differ by optimization goal.

Definitions are edited under **Settings → Analytics** (`analytics:manage`); see
[ANALYTICS_ENGINE.md](ANALYTICS_ENGINE.md#conversion-definitions).

## Comparisons

`compareMetric(key, current, previous)` returns `absoluteChange`, `percentChange`
(`null` when the previous value is 0 or missing — a change from zero has no percentage;
the UI shows "new"), `direction` (up / down / flat / unavailable) and `assessment`
(improved / worsened / neutral / unavailable, from polarity).

## Registry

| Key | Label | Unit | Kind | Providers | Source / formula | Better | Additive | Description |
|---|---|---|---|---|---|---|---|---|
| `spend` | Spend | currency | base | Google, Meta | Google: `metrics.cost_micros`<br>Meta: `spend (major units → micros)` | neutral | yes | Amount spent, in the ad account currency. Stored as integer micros. Never summed across currencies. More spend is neither good nor bad by itself. |
| `impressions` | Impressions | count | base | Google, Meta | Google: `metrics.impressions`<br>Meta: `impressions` | higher | yes | Times ads were shown. |
| `reach` | Reach | count | base | Meta | Meta: `reach` | higher | no | Unique people who saw ads (Meta only; Google Ads reports no comparable reach). Reach is de-duplicated per day. For multi-day ranges the platform shows the sum of daily reach, which counts a person once per day they were reached — an upper bound, not unique reach. |
| `frequency` | Frequency | decimal | derived | Meta | `impressions (Meta) / reach (sum of daily reach)` | neutral | no | Average impressions per person reached. For multi-day ranges this is an average daily frequency. |
| `clicks` | Clicks (all) | count | base | Google, Meta | Google: `metrics.clicks`<br>Meta: `clicks` | higher | yes | All clicks. Meta "clicks" include likes, comments, profile and expand clicks; Google clicks are ad clicks. |
| `linkClicks` | Link clicks | count | base | Meta | Meta: `inline_link_clicks` | higher | yes | Clicks on links that lead to destinations (Meta). Distinct from all clicks. |
| `interactions` | Interactions | count | base | Google | Google: `metrics.interactions` | higher | yes | Main user actions for the ad format (clicks, video views, calls…). |
| `ctr` | CTR | percent | derived | Google, Meta | `clicks / impressions × 100` | higher | no | Click-through rate. |
| `linkCtr` | Link CTR | percent | derived | Meta | `link clicks / impressions × 100` | higher | no | Link click-through rate (Meta). |
| `interactionRate` | Interaction rate | percent | derived | Google | `interactions / impressions × 100` | higher | no | Interactions per impression (Google). |
| `cpc` | Avg. CPC | currency | derived | Google, Meta | `spend / clicks` | lower | no | Average cost per click (all clicks). |
| `cpm` | Avg. CPM | currency | derived | Google, Meta | `spend / impressions × 1000` | lower | no | Cost per thousand impressions. |
| `conversions` | Conversions | decimal | base | Google, Meta | Google: `metrics.conversions`<br>Meta: `actions (configured conversion events)` | higher | yes | Conversions as defined per platform: Google "conversions" (primary conversion actions); Meta the sum of the organization’s configured conversion events. Google may report fractional conversions under data-driven attribution. |
| `allConversions` | All conversions | decimal | base | Google | Google: `metrics.all_conversions` | higher | yes | All conversion actions including secondary ones (Google). |
| `viewThroughConversions` | View-through conversions | count | base | Google | Google: `metrics.view_through_conversions` | higher | yes | Conversions after an impression without a click (Google). |
| `conversionValue` | Conversion value | currency | base | Google, Meta | Google: `metrics.conversions_value`<br>Meta: `action_values (configured value events)` | higher | yes | Value attributed to conversions, in account currency (micros). |
| `conversionRate` | Conversion rate | percent | derived | Google, Meta | `conversions / clicks × 100` | higher | no | Conversions per click. |
| `costPerConversion` | Cost / conversion (CPA) | currency | derived | Google, Meta | `spend / conversions` | lower | no | Cost per acquisition. |
| `leads` | Leads | decimal | base | Google, Meta | Google: `metrics.conversions by segments.conversion_action_category`<br>Meta: `actions (configured lead events)` | higher | yes | Conversions explicitly classified as leads: Google conversion actions in lead categories; Meta the configured lead events. Never inferred from other conversions. |
| `cpl` | Cost / lead (CPL) | currency | derived | Google, Meta | `spend / leads` | lower | no | Cost per lead. Only defined where leads are tracked. |
| `roas` | ROAS | ratio | derived | Google, Meta | `conversion value / spend` | higher | no | Return on ad spend. Only shown when conversion value is reported. |
| `purchases` | Purchases | count | base | Meta | Meta: `actions: omni_purchase | purchase | offsite_conversion.fb_pixel_purchase` | higher | yes | Purchase events (Meta, de-duplicated across pixel/omni action types). |
| `landingPageViews` | Landing page views | count | base | Meta | Meta: `actions: landing_page_view` | higher | yes | Loads of the destination page after a link click (Meta). |
| `outboundClicks` | Outbound clicks | count | base | Meta | Meta: `outbound_clicks` | higher | yes | Clicks that take people off Meta technologies (Meta). |
| `postEngagement` | Post engagement | count | base | Meta | Meta: `actions: post_engagement` | higher | yes | Reactions, comments, shares, saves, link and media clicks on the ad (Meta). |
| `videoViews` | Video views (3s) | count | base | Meta | Meta: `actions: video_view` | higher | yes | Video plays of at least 3 seconds (Meta). |
| `thruPlays` | ThruPlays | count | base | Meta | Meta: `video_thruplay_watched_actions` | higher | yes | Videos played to completion or for at least 15 seconds (Meta). |
| `videoP25` | Video 25% watched | count | base | Meta | Meta: `video_p25_watched_actions` | higher | yes | Plays reaching 25% of the video (Meta). |
| `videoP50` | Video 50% watched | count | base | Meta | Meta: `video_p50_watched_actions` | higher | yes | Plays reaching 50% of the video (Meta). |
| `videoP75` | Video 75% watched | count | base | Meta | Meta: `video_p75_watched_actions` | higher | yes | Plays reaching 75% of the video (Meta). |
| `videoP100` | Video completed | count | base | Meta | Meta: `video_p100_watched_actions` | higher | yes | Plays reaching 100% of the video (Meta). |
| `searchImpressionShare` | Search impression share | percent | base | Google | Google: `metrics.search_impression_share` | higher | no | Impressions received / impressions eligible on the Search Network (Google; Search & Shopping only). Aggregated across days/campaigns weighted by estimated eligible impressions (impressions / share). Google reports values below 10% as 9.99%. |
| `searchBudgetLostImpressionShare` | Search lost IS (budget) | percent | base | Google | Google: `metrics.search_budget_lost_impression_share` | lower | no | Share of eligible Search impressions lost to insufficient budget (Google). |
| `searchRankLostImpressionShare` | Search lost IS (rank) | percent | base | Google | Google: `metrics.search_rank_lost_impression_share` | lower | no | Share of eligible Search impressions lost to Ad Rank (Google). |
