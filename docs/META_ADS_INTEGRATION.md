# Meta Ads integration

Read-only connection to Facebook/Instagram advertising through Facebook Login and the
Marketing API (Graph API). The platform lists the ad accounts a Meta user can access, lets
the organization select accounts, and synchronizes campaigns, ad sets and ads (metadata and
budgets). Insights/metrics are a later milestone.

API version: `META_GRAPH_API_VERSION` (default `v26.0`). Each version is supported for
about two years, and the Marketing API can retire versions earlier than the Graph API; watch
the [changelog](https://developers.facebook.com/docs/marketing-api/marketing-api-changelog).

## 1. Set up the Meta app

1. https://developers.facebook.com/apps → **Create app** → type **Business**, linked to
   your Business portfolio.
2. Add the **Facebook Login for Business** (or Facebook Login) and **Marketing API** products.
3. Login settings → **Valid OAuth Redirect URIs** — on the **web** origin:
   - local: `http://localhost:3000/api/v1/integrations/meta/callback`
   - production: `https://app.example.com/api/v1/integrations/meta/callback`
   Keep *Strict mode for redirect URIs* on.
4. **App settings → Basic**: copy the App ID and App Secret.
5. Recommended: **Advanced → Require App Secret** = on (the platform always sends
   `appsecret_proof`).

### Permissions and App Review

| Permission | Why | Access level needed for real customers |
|---|---|---|
| `ads_read` | Read ad accounts, campaigns, ad sets, ads | **Advanced Access** → requires **App Review** |
| `business_management` | Read the Business that owns an ad account | **Advanced Access** → requires **App Review** + Business Verification |

With **Standard Access** (no review), only people with a role on the app (admins,
developers, testers) can connect, and only ad accounts they can access. That is enough for
development and for a live test by the app's own team. Before onboarding customers:
complete **Business Verification**, then submit `ads_read` and `business_management` for
App Review with a screencast of the connect → account selection flow. `ads_management` is requested
only when `META_ADS_MANAGEMENT_ENABLED=true` (M7 approved execution of pause/resume and campaign
daily budget changes); it also needs Advanced Access and App Review, and existing connections must
reconnect. Without it, Meta actions are shown as not executable.

Marketing API access tiers (rate limits) start at *Development*; request *Standard* access
in the app dashboard when going to production.

### Environment

```
TOKEN_ENCRYPTION_KEY=<64 hex chars>
META_APP_ID=...
META_APP_SECRET=...
META_REDIRECT_URI=http://localhost:3000/api/v1/integrations/meta/callback
META_GRAPH_API_VERSION=v26.0
```

## 2. Connect (user procedure)

1. **Workspace → Integrations → Connect Meta Ads** (requires `integrations:manage`).
2. Approve the Facebook dialog. All requested permissions must be granted; unticking
   `ads_read` aborts the connection (`missing_permissions`) and the grant is revoked.
3. Select ad accounts and **Save selection**; campaigns → ad sets → ads synchronize in sequence.

## 3. Tokens

| Step | Call |
|---|---|
| Code → short-lived user token (~1–2 h) | `GET /{v}/oauth/access_token?code=…` |
| → long-lived user token (~60 days) | `GET /{v}/oauth/access_token?grant_type=fb_exchange_token` |
| Introspection (validity, expiry, granted scopes) | `GET /{v}/debug_token` with the app token |
| Identity | `GET /{v}/me?fields=id,name` |
| Revocation (disconnect) | `DELETE /{v}/me/permissions` |

Meta user tokens have **no refresh token**. The long-lived token is stored encrypted with
its real expiry (from `debug_token`); the UI shows "Access expires". When it expires (or the
user removes the app, changes their password, etc.) the connection becomes **Reauthorization
required**. Use **Renew access** before expiry to reset the 60 days. Meta also enforces a
90-day *data access* window, which renewing refreshes as well. For unattended server access,
a Business **system user** token is the long-term path (not implemented in this milestone).

Every Graph call sends the token in the `Authorization` header (never in the URL) plus
`appsecret_proof = HMAC-SHA256(token, app secret)`.

## 4. Synchronization

| Queue | Edge | Fields (abridged) |
|---|---|---|
| `meta-account-sync` | `/me/adaccounts` | id, name, currency, timezone, account_status, business |
| `meta-campaign-sync` | `/act_{id}/campaigns` | objective, status, effective_status, daily/lifetime budget, budget_remaining, buying type, bid strategy, start/stop |
| `meta-adset-sync` | `/act_{id}/adsets` | campaign, status, optimization goal, billing event, budgets, schedule |
| `meta-ad-sync` | `/act_{id}/ads` | campaign, ad set, status, creative id |

- **Pagination:** cursor paging (`paging.next`), 200 objects per page.
- **Incremental:** `filtering=[{field: updated_time, operator: GREATER_THAN, …}]` from the
  previous run (minus 5 minutes of overlap). Unchanged → nothing is written.
- **Archived objects** are included explicitly via an `effective_status` filter.
- **Deletions** cannot be seen through `updated_time`, so a full read runs at least once
  every 24 hours; objects no longer returned are marked `REMOVED`.
- **Budgets** arrive in the currency's minor units and are stored as micros using the
  currency exponent (USD cents ×10⁴, JPY ×10⁶).
- **Rate limits:** usage headers (`X-Business-Use-Case-Usage`, `X-Ad-Account-Usage`,
  `X-App-Usage`) are read after every page. Above 90% utilization the job pauses briefly
  or, for long waits, is handed back to the queue with Meta's
  `estimated_time_to_regain_access`. Throttling error codes (4, 17, 32, 613, 80000–80014) are
  treated the same way, without consuming retry attempts.

## 5. Common errors

| Shown as | Cause | Fix |
|---|---|---|
| Reauthorization required (`190`) | Token expired/revoked, password change, app removed | Reconnect / Renew access |
| `Meta denied access … (10 / 200)` | Permission missing or not approved for this user | Standard Access: add the user as an app tester; production: App Review |
| `missing_permissions` callback | User unticked `ads_read` | Reconnect and approve all permissions |
| Rate limited — retrying | Business-use-case / ad-account throttling | Automatic; persistent throttling needs a higher Marketing API tier |
| `Invalid redirect_uri` on the dialog | Redirect URI not registered exactly | Register the exact URI from `META_REDIRECT_URI` |

## 6. Manual live test

1. Configure the app and variables; make sure your Facebook user has a role on the app and
   access to at least one ad account.
2. `docker compose up -d`, `npm run dev`, `npm run dev:worker`.
3. Connect, select an ad account, and verify the account shows **Synced** with
   campaign/ad set/ad counts, and that `campaigns`, `adgroups` (`kind: AD_SET`) and `ads`
   contain rows for it.
4. Remove the app at Facebook → Settings → Business integrations, click **Sync now**, and
   verify the connection turns **Reauthorization required**.
