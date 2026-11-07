# Advanced analytics (M8)

`/intelligence/advanced` — connects advertising spend with CRM outcomes where attribution
evidence exists. Built on M3 (`AnalyticsService.allCampaignRows`, `trends`), M4 lead attribution
and M5 deals. Permission: `insights:read` (plus `campaigns:read` for ad data and `leads:read` /
`deals:read` for CRM data).

## Funnel (`GET /api/v1/insights/funnel?from&to&compare&providers`)

Per currency, provider and campaign:

| Column | Source |
|---|---|
| Spend, clicks | M3 (campaign-level rows, never breakdown rows) |
| Platform conversions / leads | Reported by Google / Meta; leads are `null` (unavailable) when not tracked |
| CRM leads, qualified, converted | Leads received in the range whose stored attribution credits the campaign (verified, inferred or manual; not partial) |
| Won deals, won revenue | Won deals closed in the range, credited through their origin lead; revenue per deal currency |
| Cost per CRM lead / won deal | Spend ÷ CRM outcome — **only with organization-wide CRM data** |
| Revenue per spend | Only when all won revenue is in the ad account's currency |
| CRM ÷ platform leads | Shows tracking differences |

Safeguards: each lead and deal is counted once; merged duplicates and test leads are excluded;
CRM outcomes without campaign evidence (and deals without an origin lead) are reported separately
under "Without campaign evidence" and never spread across campaigns; currencies are never added;
leads are counted by received date and deals by close date (activity in the range, not a cohort).
Sales representatives see their own records only (`crmScope: OWN`) and no cost-per-CRM metrics.

`byChannel` groups CRM leads and won deals by the attribution channel.

## Trends and anomalies (`GET /api/v1/insights/trends?from&to&metric`)

Metrics: spend, clicks, conversions, leads, cpl, ctr, cpc (per currency, from M3 daily rows) and
`crm_leads`. Days without ad data are `null`, never zero. Anomalies use a robust z-score: each day is
compared with the median of up to 14 previous days with data, scaled by the median absolute
deviation; |z| ≥ 3.5 is flagged.

Period comparison: `compare=true` returns the previous period of equal length for every currency.
