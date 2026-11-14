# Dashboard-managed credentials and the active AI provider (M14)

Administrators configure external services in **Workspace → Integration & AI settings**
(`/workspace/service-settings`, permission `settings:services_manage`: owners and administrators).
Nothing in this page needs a server restart or a `.env` edit.

## What is managed here — and what is not

| Managed in the dashboard (per organization) | Stays in the server environment / secret manager |
|---|---|
| AI providers: Anthropic, OpenAI, Gemini — API key and model; the **active** provider | `MONGODB_URI`, `REDIS_URL` |
| Web search (Tavily / Brave), Meta Ad Library token | `JWT_*` signing secrets, cookie settings |
| Image generation (OpenAI), S3-compatible storage (bucket, region, endpoint, keys) | `TOKEN_ENCRYPTION_KEY` (the encryption master key) and previous keys |
| Google Ads application (OAuth client ID/secret, developer token) | SMTP credentials, deployment credentials |
| Meta application (App ID, App secret) | `META_WEBHOOK_VERIFY_TOKEN`, OAuth redirect URLs, `STORAGE_LOCAL_DIR` |

Infrastructure secrets are never accepted by the dashboard, never stored in the browser (no localStorage
or cookies hold credentials) and never put in a frontend bundle.

## Storage and protection

- One `ServiceConfig` document per organization and service. Non-secret fields are plain; secrets are
  **AES-256-GCM** encrypted with the existing token vault (`TOKEN_ENCRYPTION_KEY`, key rotation supported).
  The authenticated-data string binds each ciphertext to organization, service and field, so a value copied
  into another organization or field fails authentication.
- Responses contain only a mask (`••••••••` + the last four characters, nothing for short values) and
  whether a value is set. Secrets are never selected by default, never serialized and never logged.
- The server refuses to store secrets when `TOKEN_ENCRYPTION_KEY` is not configured (503), and the page says so.
- Audit: `settings.service_update`, `settings.service_disconnect`, `settings.service_test` and
  `settings.ai_provider_set` record the service and **field names** only — never values.
- Only organization administrators can read or change settings; every query is scoped by organization
  (tenant guard), so one organization can never read another's credentials. Responses are `no-store`.
- Organization-supplied endpoints (S3 `endpoint`) are checked against server-side request forgery: in
  production only `https` endpoints that resolve to public addresses are accepted; cloud metadata addresses
  are refused everywhere. The check is made when saving and testing; it cannot stop DNS rebinding afterwards,
  so also block private networks at the network layer.

## Status is earned, not assumed

| State | Meaning |
|---|---|
| Not configured | Nothing saved, or required fields missing |
| Saved, not verified | Complete, but no successful test since the last change |
| Verified | The last **Test connection** made a real request that succeeded with the saved values |
| Error | The last test failed (generic category: auth, rate limit, unavailable, …) |

Any edit resets the state. What a test proves is shown on each card (for example: one small real request to
the model; the OAuth client is accepted by Google — the developer token is only proven by a first account
sync; image keys are checked without generating or billing an image). Test messages never include provider
error text or keys. Tests are rate limited (6/min per member).

## One active AI provider

See [AI_PROVIDER_CONFIGURATION.md](AI_PROVIDER_CONFIGURATION.md). Summary: `Use this provider` sets the one
provider every agent and worker uses; nothing is routed to another provider on failure; switching keeps all
history; the active provider must be completely configured.

## Runtime resolution (workers included)

Code never reads a provider key from startup configuration. At execution time it calls
`ctx.services.resolve(organization, service)` (or the helpers in `modules/settings/runtime.ts`):

1. If the organization **has saved configuration** for the service, only that is used. If it is incomplete the
   service is *unavailable with a reason* — it never silently uses the server default.
2. Otherwise the server's environment values act as a deployment default (also carries test doubles in tests).

Google Ads / Meta applications are resolved per organization too: OAuth start and callback, token refresh,
account and performance sync, lead polling and campaign writes use the organization's application. A Meta lead
webhook is verified with the app secret of the organization that owns the Page named in each change; nothing is
recorded for a change whose signature does not verify. Redirect URIs and the webhook URL to register are shown
on the page (they are deployment values, not secrets).

Storage: writes go to the organization's S3 storage when configured; reads fall back to the server default store,
so files created before a switch stay reachable.

## Migrating existing `.env` credentials

```
npm run settings:migrate-env -w @mp/api -- <organizationId>            # dry run: lists what would be copied
npm run settings:migrate-env -w @mp/api -- <organizationId> --apply    # copies, encrypted and audited
```

- Dry run is the default; secret values are never printed. Existing organization configuration is never
  overwritten. The environment's default provider becomes the organization's selected provider.
- After checking each service with **Test connection**, the migrated variables may be removed from `.env`
  (keep infrastructure secrets there). Organizations without saved configuration keep using the environment.
- **Rollback:** *Disconnect* the service on the page (or delete its `serviceconfigs` document). The organization
  immediately falls back to the server default again. Existing integrations, connected accounts and OAuth tokens
  are not touched by any of this and keep working.

## API (`/api/v1/settings/services`, administrators)

`GET /` · `PUT /:service {values, secrets}` · `DELETE /:service` · `POST /:service/test` ·
`POST /ai/active-provider {provider}` · `GET /ai/health` · `GET /ai/:provider/models`.
`:service` is one of `ai`, `ai.anthropic`, `ai.openai`, `ai.gemini`, `search`, `adLibrary`, `image`,
`storage`, `googleAds`, `meta`.

## Verification status

Automated tests use mocked provider adapters and a fake `fetch` (encryption, masking, isolation, routing for each
of the three providers, no fallback, switching, per-organization workers). A browser review exercised the screens
with a labeled test provider and obviously fake keys. **No live provider, search service, Ad Library, image, storage,
Google or Meta credential was verified.**
