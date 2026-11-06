# Sales forecasting, reports and revenue attribution

All sales figures come from **CRM deals**. They are never mixed with ad-platform conversion
values, and M3's platform-reported metrics are unchanged.

## Money

- Amounts are stored as **integer minor units** with an ISO 4217 currency (`amountMinor`,
  `currency`). The number of decimals comes from the currency (USD 2, JPY 0, KWD 3).
- Input is a decimal **string** parsed exactly (no floating point): `"1234.56"` USD → `123456`.
  Too many decimals for the currency, negative values or more than 9×10¹³ minor units are
  rejected with 400.
- **Weighted amount** = amount × probability ÷ 100, rounded half-up to a whole minor unit, per
  deal; totals are sums of per-deal weighted amounts.
- **Currencies are never added together.** Every total (board columns, overview, reports,
  exports) is grouped by currency. There is no conversion to a reporting currency in M5.
- Deals without an amount are counted (e.g. "3 open deals have no amount") but never valued.

## Pipeline report

Open, non-archived deals per currency: count, open value, weighted value, average open deal,
breakdown by pipeline and stage, and by expected-close month (plus the number without a date).

## Forecast

For a date range and `month`/`quarter` granularity, per currency and period:

| Column | Definition |
|---|---|
| Forecast | Sum of amounts of **open** deals whose **expected** close date falls in the period |
| Weighted | Sum of weighted amounts of those deals |
| Closed-won | Sum of amounts of **won** deals whose **actual** close date falls in the period |

Lost deals count toward neither. Open deals whose expected close date is before the range are
reported as "overdue" (a count), not silently moved.

## Rep performance

Over a date range, per owner (and total): deals created (by creation time in the organization's
time zone), won and lost (by actual close date), **win rate = won ÷ (won + lost)** (empty when no
deal closed), **average sales cycle** = mean days from creation to actual close of won deals,
shown only with at least 3 won deals; per currency: won revenue, average won deal, current open
pipeline and lost value.

## Revenue attribution

Won revenue is linked to marketing only through an **evidence chain**:

```
won deal → origin lead (deal.source.leadId, else first linked lead)
         → lead attribution stored by M4 (with a campaign and VERIFIED / INFERRED / MANUAL confidence)
         → campaign
```

- **Evidence buckets** for each won deal: `VERIFIED` (click ID matched to a synced campaign),
  `INFERRED` (UTM/form matched), `MANUAL` (assigned by a member), `PARTIAL` (platform known,
  campaign not), `UNKNOWN` (no origin lead or no evidence). Nothing is guessed or distributed
  probabilistically.
- **Models**: `ORIGINAL` (the organization's configured lead attribution model), `FIRST_TOUCH`
  and `LAST_TOUCH`. Since M5 the lead stores a compact summary for both touch models
  (`attributionByModel`), recalculated whenever M4 recalculates attribution; leads created before
  M5 get it on their next recalculation.
- **Deal source** (manual, referral, partner, …) is reported separately for deals without a lead.
- Revenue by campaign is per model and per currency; one won deal is credited to at most one
  campaign per model.

## Access

Members without `crm:access_all` get every report over the deals they own or that are shared
with them; the page states which scope applies.

## Known limitations

- No currency conversion or multi-currency totals.
- Forecast uses the current state of deals (no historical snapshots of the pipeline).
- The attribution report lists the 200 most recent won deals individually (aggregates cover all).
