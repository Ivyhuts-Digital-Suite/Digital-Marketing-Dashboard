# Google Ads lead ingestion

Individual leads from **Google Ads lead form assets**. Ordinary Google Ads conversion
reporting never exposes individual people; those aggregate numbers stay in the performance
engine ([GOOGLE_ADS_REPORTING.md](GOOGLE_ADS_REPORTING.md)).

> **Verification status: pending.** Both mechanisms are implemented and tested against
> fixtures shaped like Google's documentation. They have **not** been run against a real
> Google Ads account: no Google Ads credentials or lead form are configured in this
> environment. See [Live verification checklist](#live-verification-checklist).

Code: `apps/api/src/modules/leads/sources/google-lead-forms.ts`.

## Supported mechanisms

| Mechanism | What it needs | Role |
|---|---|---|
| **Lead form webhook** ([docs](https://developers.google.com/google-ads/webhook/docs/implementation)) | A webhook URL + key entered on each lead form asset in Google Ads. No OAuth connection required. | Primary, near real time |
| **`lead_form_submission_data`** via the Google Ads API ([reference](https://developers.google.com/google-ads/api/reference/rpc/latest/LeadFormSubmissionData)) | An OAuth-connected Google Ads account (M2) selected on the source | Safety net for missed deliveries |

## Setup

1. **Leads → Sources & monitoring → Add source → Google Ads lead forms** (`lead_sources:manage`). Optionally select connected Google Ads accounts to poll.
2. The platform shows the **webhook URL** (`https://<API_URL>/api/v1/webhooks/google-ads/leads/<sourceKey>`) and a **key**. The key is shown **once**: only its SHA-256 hash and last four characters are stored. *Rotate key* issues a new one.
3. In Google Ads: lead form asset → *Lead delivery option* → *Webhook integration*: paste the URL and key, then **Send test data**. The test shows as "Test delivery received" on the source and creates no lead.
4. The API URL must be publicly reachable over **HTTPS** for Google to deliver.

One source can serve many forms and campaigns. The webhook URL identifies the source (and
so the organization); the key authenticates the delivery.

## Webhook processing

- The body is validated against the documented schema (`lead_id`, `user_column_data[]`, `form_id`, `campaign_id`, `adgroup_id`, `creative_id`, `gcl_id`, `is_test`, `lead_submit_time`, `google_key`). Unknown fields are ignored, as Google recommends.
- `google_key` is compared in constant time with the stored hash. A wrong key → 403 and nothing is stored. An unknown or disabled source → 404.
- The event is stored (dedupe key `GOOGLE_ADS:webhook:<lead_id>`) with the payload encrypted and **`google_key` removed**, then processed. The response is `200 {}`, as Google expects. Repeated deliveries are no-ops.
- `is_test: true` → recorded as a test delivery, no lead.

## Field mapping

| Google `column_id` | Lead field |
|---|---|
| `FULL_NAME`, `FIRST_NAME`, `LAST_NAME` | name |
| `EMAIL`, `WORK_EMAIL` | email |
| `PHONE_NUMBER`, `WORK_PHONE` | phone |
| `COMPANY_NAME`, `JOB_TITLE`, `CITY`, `COUNTRY`, `POSTAL_CODE` | company, job title, location |
| anything else (incl. custom questions) | custom field keyed by the column ID / question (snake case) |

Also kept: lead ID (`source.providerLeadId`), form ID, campaign / ad group / creative IDs
(attribution evidence, see [LEAD_ATTRIBUTION.md](LEAD_ATTRIBUTION.md)), GCLID, submission
time (`lead_submit_time`, else receipt time). Lead forms carry no marketing-consent signal,
so consent is recorded as **not recorded (`UNKNOWN`)**.

## API polling

For each selected account, `GoogleAdsService.Search` reads `lead_form_submission_data`
(`id`, `asset`, `campaign`, `ad_group`, `ad_group_ad`, `gclid`, `submission_date_time`,
`lead_form_submission_fields`, `custom_lead_form_submission_fields`) since the last poll
(with one hour of overlap; the first poll looks back 7 days). If the date filter is
rejected, the query is retried without it; ingestion stays idempotent either way.

- Event key `GOOGLE_ADS:api:<id>`; lead key `GOOGLE_ADS:<id>`, the same namespace as webhook lead IDs. If Google uses the same ID in both, a lead seen both ways is one record. If not, the email/phone match merges them.
- Uses the account's stored OAuth token (refreshed as needed); errors such as revoked access mark the source as failing with a safe message.
- Google retains this data for a limited period. Polling is a safety net, not an archive import.

## Live verification checklist

Requires a Google Ads account with a lead form asset, the API publicly reachable over
HTTPS, and, for polling, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`GOOGLE_DEVELOPER_TOKEN` and `GOOGLE_REDIRECT_URI` in `.env`.

1. Create the Google source; paste URL + key into the lead form; **Send test data** → the source shows a test delivery.
2. Submit the live form (Google's preview or a real ad click) → the lead appears with the campaign attributed.
3. Compare name, email, phone, custom answers, campaign ID and submission time with the lead in Google Ads (Leads tab / CSV download).
4. Re-send the same delivery (if possible) → still one lead.
5. With polling enabled, temporarily break the webhook (wrong key), submit again, run *Check for missed leads now* → the lead arrives through the API.

Until done with real credentials, describe Google lead ingestion as "implemented and
fixture-tested, not live-verified".
