# Audience intelligence (M8)

`/intelligence/audience` — aggregate segments of CRM leads and platform-reported audience
breakdowns. Permissions: `audiences:read` (+ `leads:read` for lead segments, `campaigns:read` for
platform audiences and campaign segments), `audiences:manage` for saved segments.

## Lead segments

Dimensions (the only fields segments can use): lead source type, attributed channel, ad platform,
attributed campaign (credited attribution only), UTM source / medium / campaign, country (as
submitted), lead status, marketing consent, form.

Per segment: size and share, qualified rate (Qualified/Converted or converted into a contact),
unqualified rate, conversion rate, consent-granted rate, possible-duplicate rate, median days to
conversion, won deals and won revenue (deals created from the segment's converted leads, per
currency). Each segment is compared with all other leads in scope:

- **High-performing / underperforming**: ≥ 20 leads, qualified-rate index ≥ 1.2 or ≤ 0.8, and a
  two-proportion z-test p < 0.05. The evidence text states both rates, sizes and p. Correlation is
  not causation.

Endpoints: `GET /api/v1/audiences/explore?dimension&from&to&consentedOnly`,
`GET /audiences/compare?refs=seg:<id>,dim:<field>:<value>` (≤ 4),
`GET|POST /audiences/segments`, `PATCH|DELETE /audiences/segments/:id`,
`GET /audiences/segments/:id/metrics`.

Saved segments are AND-combined rules `{field, op: in|not_in, values[]}` (≤ 5 rules, ≤ 20 string
values each, exact matches). There is no free-form query, regular expression or operator input;
unknown fields, operators and non-string values are rejected (400).

## Privacy

- Segments with fewer than **5** leads are suppressed (no metrics); small values are folded into
  "Other". No endpoint lists individual leads.
- Record-level access applies: members without org-wide CRM access see only their own and shared
  leads (`crmScope: OWN`).
- Erased (anonymized), test and merged leads are excluded. `consentedOnly=true` restricts analysis to
  leads with marketing consent.
- No sensitive characteristics are used or inferred. Segments are never created on or sent to ad
  platforms.
- Limitation: comparing the total with the visible segments can reveal the combined size of the
  suppressed "Other" bucket (still an aggregate of fewer than 5 leads).

## Platform audiences (`GET /api/v1/audiences/platform?from&to&provider`)

M3 breakdown rows (Google: device, network, country; Meta: age/gender, country, region, placement,
publisher platform, device platform) per platform, breakdown and currency: spend, share of spend,
share of results (leads where tracked, otherwise conversions), efficiency index (share of results ÷
share of spend), CTR, CPL. These are platform-reported delivery aggregates — not individuals and not
linked to CRM records.
