# Meta Lead Ads ingestion

Individual leads from Meta instant forms on Facebook and Instagram.

> **Verification status: pending.** Webhook verification, signature checks, retrieval,
> polling and Page subscription are implemented and tested against fixtures shaped like the
> Graph API. They have **not** been run against a real Page: no Meta app credentials are
> configured here, and retrieving leads for Pages outside the app's own roles requires
> **App Review** for the permissions below. See [Live verification checklist](#live-verification-checklist).

Code: `apps/api/src/modules/leads/sources/meta-lead-ads.ts`, webhook routes in
`apps/api/src/modules/leads/lead.routes.ts`.

## How it works

1. A member links Facebook Pages to a **Meta lead ads** source (Leads → Sources & monitoring), choosing from the Pages the connected Meta user manages (`GET /me/accounts`). The platform subscribes the app to each Page's `leadgen` field (`POST /{page-id}/subscribed_apps`) using a Page access token.
2. When someone submits an instant form, Meta sends a `leadgen` webhook. It contains identifiers only: `leadgen_id`, `page_id`, `form_id`, `ad_id`, `adgroup_id`, `created_time`.
3. The API verifies the signature, maps the **Page ID** to the one active source that linked it (and so to the organization), stores the event (`META_ADS:<leadgen_id>`) and acknowledges.
4. The worker requests a Page access token for the Page (with the stored user token; the Page token is **never stored**) and retrieves `GET /{leadgen_id}` with `created_time, field_data, ad_id, adset_id, campaign_id, form_id, is_organic, platform, custom_disclaimer_responses`.
5. The lead goes through the shared pipeline; the retrieved lead replaces the webhook body as the (encrypted) raw payload.
6. **Polling safety net**: every `LEAD_POLL_INTERVAL_MINUTES`, each linked Page's forms (`/{page}/leadgen_forms`) are read for leads created since the last poll (`/{form}/leads` filtered on `time_created`). The dedupe key equals the webhook's, so a lead seen both ways is processed once.

A Page can feed only **one active source on the platform** (Meta delivers each lead once
per app). Linking a Page already linked elsewhere returns 409.

## Security

- **Verification handshake** (`GET /api/v1/webhooks/meta/leadgen`): answers `hub.challenge` only when `hub.mode=subscribe` and `hub.verify_token` equals `META_WEBHOOK_VERIFY_TOKEN` (constant-time compare); otherwise 403.
- **Signatures** (`POST`): `X-Hub-Signature-256: sha256=<HMAC-SHA256(META_APP_SECRET, raw body)>` is verified over the exact bytes received before anything is parsed or stored. Missing or wrong → 401.
- Graph calls send the token in the `Authorization` header with `appsecret_proof`, never in URLs.
- Pages without an active source are ignored (counted, not stored).

## Mapping

| Meta `field_data` name | Lead field |
|---|---|
| `full_name`, `first_name`, `last_name` | name |
| `email`, `work_email` | email |
| `phone_number`, `work_phone_number` | phone |
| `company_name`, `job_title`, `city`, `country`, `zip_code` / `post_code` | company, job title, location |
| other questions | custom fields |
| `custom_disclaimer_responses` | `disclaimer_<key>` custom fields (true/false) |

`platform` `fb` / `ig` → Facebook / Instagram; `is_organic` → organic Page forms are kept
and attributed as organic social. Campaign / ad set / ad IDs become verified attribution
evidence when the campaign is synced ([LEAD_ATTRIBUTION.md](LEAD_ATTRIBUTION.md)).
Disclaimer checkboxes are form-specific, so they are **not** interpreted as marketing
consent; consent stays `UNKNOWN` unless recorded otherwise.

## Errors

| Condition | Handling |
|---|---|
| Rate limit (codes 4, 17, 32, 613, 80000–80014, HTTP 429, usage headers) | event returned to the queue and delayed; no attempt consumed |
| Missing permission / no Page token / revoked token | event `FAILED` (no automatic retry), safe message on the source; retry from the ingestion log after fixing access |
| Transient errors | retried with exponential backoff |

## Configuration and permissions

`.env`:

| Variable | Purpose |
|---|---|
| `META_APP_ID`, `META_APP_SECRET`, `META_REDIRECT_URI` | Meta connection (M2); the app secret also verifies webhook signatures |
| `META_WEBHOOK_VERIFY_TOKEN` | Random string entered as the *Verify token* in the Meta app dashboard |
| `META_LEAD_ADS_ENABLED=true` | Requests the Lead Ads permissions during Meta OAuth |

Permissions requested when enabled: `leads_retrieval`, `pages_show_list`,
`pages_read_engagement`, `pages_manage_metadata`, `pages_manage_ads`. The connecting person
must be able to perform the **Advertise** task on the Page. In Development mode these work
for people with a role on the app; for anyone else they require **App Review (Advanced
Access)**. Leave `META_LEAD_ADS_ENABLED` off until the app has them; Meta rejects OAuth
requests for permissions the app does not have.

Meta app dashboard → Webhooks → **Page** object: callback URL
`https://<API_URL>/api/v1/webhooks/meta/leadgen` (shown on the Sources page), the verify
token, subscribe to the `leadgen` field. The API must be reachable over HTTPS.

## Live verification checklist

1. Configure the variables above and the webhook in the Meta app dashboard (the verification handshake must succeed).
2. Reconnect Meta under Integrations so the Lead Ads permissions are granted.
3. Create a Meta lead ads source, select a Page → it shows "Webhook subscribed".
4. Submit a test lead with Meta's **Lead Ads Testing Tool** → the lead appears; compare the fields, form, ad/ad set/campaign IDs and created time with Ads Manager / Meta Business Suite leads.
5. Re-send from the testing tool → still one lead.
6. Revoke `leads_retrieval`, submit again → the event fails with a permission message; restore it and **Retry**.

Until done with real credentials, describe Meta lead ingestion as "implemented and
fixture-tested, not live-verified".
