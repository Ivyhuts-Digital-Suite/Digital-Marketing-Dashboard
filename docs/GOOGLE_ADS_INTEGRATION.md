# Google Ads integration

Read-only connection to Google Ads through OAuth 2.0 and the Google Ads API (REST). The
platform discovers the accounts a Google login can reach (including manager hierarchies),
lets the organization choose which to synchronize, and keeps campaign, budget and ad-group
metadata up to date. Performance metrics are a later milestone.

API version: `GOOGLE_ADS_API_VERSION` (default `v26`). Google ships a new major version
every few months and sunsets old ones roughly a year later; check the
[release notes](https://developers.google.com/google-ads/api/docs/release-notes) and bump the
variable. No code changes are needed unless a queried field changes.

## 1. Set up Google credentials

You need a Google Cloud OAuth client, Google Ads API access on that client's Cloud project, and a Google account with
access to the Ads accounts. **No developer token is used**: Google sunset them on 9 September 2026
([developer token](https://developers.google.com/google-ads/api/docs/api-policy/developer-token),
[access levels](https://developers.google.com/google-ads/api/docs/api-policy/access-levels)).

### OAuth client (Google Cloud Console)

1. Create (or pick) a project at https://console.cloud.google.com.
2. **APIs & Services → Library**: enable **Google Ads API**.
3. **APIs & Services → OAuth consent screen**: user type *External* (or *Internal* for a
   Workspace org). Add the scope `https://www.googleapis.com/auth/adwords` plus `openid`,
   `email` and `profile`. While the app is in **Testing**, add every Google account that
   will connect as a *test user*.
4. **Credentials → Create credentials → OAuth client ID → Web application**.
   Authorized redirect URI — must be on the **web** origin, because the web app proxies `/api`:
   - local: `http://localhost:3000/api/v1/integrations/google/callback` (the API also answers on the path of
     `GOOGLE_REDIRECT_URI` when it is another `/api/v1/integrations/<name>/callback`, such as `google-ads`)
   - production: `https://app.example.com/api/v1/integrations/google/callback`
5. Copy the client ID and secret.

### API access level (Google Cloud project)

Enabling the API gives the project **Test access** (test accounts only). For live accounts, open
https://console.cloud.google.com/google/ads-apis/overview, expand **Upgrade access level** and **Apply for access**.

| Level | Accounts | Daily operations | How it is granted |
|---|---|---|---|
| Test | test only | 15,000 | enabling the API |
| Explorer | test and live | 2,880 live, 15,000 test | automatic in most cases |
| Basic | test and live | 15,000 | requires brand verification |
| Standard | test and live | unlimited (per-feature limits) | manual review |

Explorer access excludes some services (account creation, user management, keyword planning, billing).

### Environment

```
TOKEN_ENCRYPTION_KEY=<64 hex chars>          # required once any provider is configured
GOOGLE_CLIENT_ID=...apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=...
GOOGLE_REDIRECT_URI=http://localhost:3000/api/v1/integrations/google/callback
GOOGLE_ADS_API_VERSION=v26
```

The three credential variables are required together. Restart the API and the worker; the
Integrations page then shows Google Ads as available.

## 2. Connect an account (user procedure)

1. **Workspace → Integrations → Connect Google Ads** (requires `integrations:manage`).
2. Approve the consent screen with a Google account that has access to Google Ads.
3. You return to **Integrations → Google Ads** with the discovered accounts listed:
   - managers are shown with their client tree; they cannot be selected (no campaigns);
   - cancelled/suspended accounts cannot be selected;
   - each account notes the `login-customer-id` path it is reached through.
4. Tick the accounts to synchronize and **Save selection**. An initial sync is queued
   immediately (requires Redis); afterwards every `INTEGRATION_SYNC_INTERVAL_MINUTES`.

Several Google logins can be connected to one organization ("Connect another login").
Re-running the connection with the same Google user re-authorizes the existing connection.

## 3. What is called

| Purpose | Request |
|---|---|
| Consent | `accounts.google.com/o/oauth2/v2/auth` — `access_type=offline`, `prompt=consent`, PKCE S256, `state` |
| Token exchange / refresh | `POST oauth2.googleapis.com/token` |
| Revocation (disconnect) | `POST oauth2.googleapis.com/revoke` (revokes the refresh token) |
| Accessible customers | `GET /{version}/customers:listAccessibleCustomers` |
| Everything else | `POST /{version}/customers/{id}/googleAds:search` (GAQL, `pageToken` pagination) |

Every Ads request is authorized by the OAuth access token; requests for an account reached through a
manager also send `login-customer-id: <root manager id>`.

### Account discovery

1. `listAccessibleCustomers` → the customers the user can access directly.
2. For each: `SELECT customer.* FROM customer` (with `login-customer-id` = itself).
3. For managers: breadth-first, `SELECT customer_client.* FROM customer_client WHERE
   customer_client.level = 1` per manager (with `login-customer-id` = the root), building
   the hierarchy path and parent of every client.

### Synchronization (per selected account)

One job (`google-ads-campaign-sync`) stores:

- **Campaigns** — id, name, status, serving/primary status, channel type & sub-type,
  bidding strategy type.
- **Budgets** — amount in micros, period (daily or custom total), delivery method, shared flag.
- **Ad groups** — id, name, status, type, parent campaign.

Incremental strategy: after the first full read, each run queries `change_status` for
`CAMPAIGN`, `CAMPAIGN_BUDGET` and `AD_GROUP` changes since the stored cursor (account time
zone). No changes → nothing else is downloaded. Changes → only the changed campaigns/ad
groups are re-read by ID (any budget change re-reads campaigns). Cursors older than 29 days,
or ≥ 10,000 changes, fall back to a full read; a full read marks campaigns/ad groups that are
no longer returned as `REMOVED`.

Not yet synchronized: campaign start/end dates, ads, assets, keywords, metrics.

## 4. Common errors

| Shown as | Cause | Fix |
|---|---|---|
| `CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION` (v24 and earlier: `ACTION_NOT_PERMITTED`) | The Cloud project has Test access only | Use test accounts, or apply for a higher access level |
| `SERVICE_DISABLED` / `PROJECT_DISABLED` | Google Ads API not enabled, or project disabled | Enable it in the Cloud project |
| `MISSING_TOS` | API terms not accepted | Accept them on the Google Ads API overview page |
| `USER_PERMISSION_DENIED` | The Google user cannot reach the account through that manager | Grant access in Google Ads, then **Refresh accounts** |
| `NOT_ADS_USER` | The Google login has no Google Ads access | Connect a login that does |
| `CUSTOMER_NOT_ENABLED` | Account cancelled, suspended or not set up | Nothing to sync; deselect it |
| Reauthorization required (`invalid_grant`) | Refresh token revoked, password changed, or **expired after 7 days because the OAuth app is in Testing** | Reconnect; publish the consent screen to stop 7-day expiry |
| `RESOURCE_EXHAUSTED` | API quota | Jobs back off automatically (provider delay or 60 s) |
| Callback error `missing_permissions` | The adwords scope was unticked | Reconnect and approve all permissions |
| Callback error `browser_mismatch` | Flow finished in another browser/profile | Start and finish in the same browser |

## 5. Manual live test

1. Configure the variables above (Test access works with a
   [test manager account](https://developers.google.com/google-ads/api/docs/best-practices/test-accounts)).
2. `docker compose up -d`, then `npm run dev` and `npm run dev:worker`.
3. Connect, select a client account, then confirm in the UI that its status becomes **Synced**
   with campaign/ad-group counts, and in MongoDB that `campaigns` / `adgroups` contain rows
   with the account's `adAccountId`.
4. Revoke the app at https://myaccount.google.com/permissions and click **Sync now**: the
   connection turns **Reauthorization required**.
5. **Disconnect**: the credentials document disappears from `integrationcredentials`.

## Connection health (Google Ads and Meta)

Each connection reports `health`: an issue (access expired, permission refused, rate limited, provider unavailable, sync
error), when performance data was last complete (`dataAsOf`), and whether it is stale (older than the organization's
staleness limit, 36 hours by default). It is derived from stored sync states; no provider call is made. A performance run in
which the provider refuses every report part is a failed run; one with some parts refused is partial and keeps what arrived.
Meta account discovery works without `business_management`: the accounts are listed without their business, and any stored
business is kept.
