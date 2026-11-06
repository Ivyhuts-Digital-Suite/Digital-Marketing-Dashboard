# Analytics Intelligence

Interprets actual M3/M4/M5 data for a date range (≤ 366 days), compared with the previous
period of equal length.

## Facts are computed, not generated

`computeCandidates` (deterministic) produces findings with numbers:

| Kind | Rule | Source |
|---|---|---|
| Performance change | Spend, CTR, CPC, CPM, conversions, leads, CPL or ROAS changed ≥ 15% per currency | M3 `overview` comparisons (M3 definitions, polarity and previous-period rules) |
| Underperformer | ≥ 10% of a currency's spend and CPL ≥ 1.5× the currency average, or no platform conversions/leads | M3 campaign rows |
| Promising | ≥ 3 platform leads and CPL ≤ 0.6× average | M3 campaign rows |
| Anomaly | Campaign spend changed by ≥ +100% or ≤ −60% (≥ 5% share) | M3 campaign rows, both periods |
| Funnel | CRM leads changed ≥ 20%; win rate moved ≥ 10 points | Leads (M4), sales performance (M5) |
| Data quality | Attribution rate < 50% of ≥ 10 leads; spend without lead tracking; accounts pending/failing sync | M3/M4 |
| Revenue | Closed-won revenue per currency and the part with campaign evidence | M5 revenue attribution |

At most 12 findings, ordered by magnitude. No metric is recalculated outside M3's aggregation
rules; currencies are never combined; incompatible metrics are not compared.

## What the model adds

For each finding index: explanation, possible causes (**hypotheses — not established**),
recommended investigation / next step and confidence; plus up to 5 recommendations referencing
finding indexes. Unknown indexes are dropped. When no findings exist, no model call is made.

Each stored finding therefore has: title, factual observation, explanation, date range,
comparison range, supporting metrics (current / previous / change), evidence references,
confidence, hypotheses and next step. The UI shows facts and AI text in separate columns.

## Recommendations

Created as `DRAFT`, linked to the analysis. Their evidence is the computed metrics of the
referenced findings (`F<index>.<n>`), never model text; review date 30 days. See
[AI_API.md](AI_API.md) for the review flow (`submit → accept/reject/archive`).

## Scope

Members without org-wide CRM access get CRM findings for their own records only and no
advertising findings without `campaigns:read`; such analyses are stored with `crmScope: OWN`
and visible only to their creator (and org-wide members).
