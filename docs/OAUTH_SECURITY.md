# OAuth and credential security

How advertising-platform authorization is protected, and how OAuth tokens are stored.

> Google Drive file storage uses the same token vault, state, browser-binding cookie and PKCE rules, with its own OAuth
> client settings and the `drive.file` scope only. See [GOOGLE_DRIVE.md](GOOGLE_DRIVE.md).

## Authorization flow

```
Browser (signed in)                     API                              Provider
  │ POST /integrations/{google|meta}/connect   (auth + X-Organization-Id + integrations:manage)
  │───────────────────────────────────────────▶│ create OAuthState {sha256(state), sha256(binding),
  │                                            │   org, user, session, PKCE verifier (encrypted)}
  │◀── { authorizationUrl } + Set-Cookie mp_oauth_{slug}=binding (HttpOnly, Lax, path=callback)
  │──────────────────────────── consent ──────────────────────────────────────▶│
  │◀──────────────── 303 → WEB_URL/api/v1/integrations/{slug}/callback?code&state
  │ GET callback (cookie attached) ───────────▶│ consume state, verify binding, re-check session +
  │                                            │ permission, exchange code (+PKCE), verify scopes,
  │                                            │ store encrypted tokens, discover accounts
  │◀── 303 → WEB_URL/workspace/integrations/{slug}?connected=… | ?error=…
```

| Threat | Control |
|---|---|
| Forged/guessed state | 256-bit random `state`; only its SHA-256 is stored; unknown → `invalid_state` |
| Replay of a callback URL | State is consumed atomically (`findOneAndUpdate … consumedAt: null`); single use; 10-minute TTL |
| CSRF / login-CSRF (attacker gets a victim to finish the attacker's flow, or vice versa) | State is bound to the initiating browser by the HttpOnly `mp_oauth_{slug}` cookie (SHA-256 compared in constant time) → `browser_mismatch` |
| Tenant confusion | The organization, user and session come **only** from the server-side state record. Callback query parameters (e.g. an injected `organizationId`) are ignored |
| Privilege changes during consent | At callback the session must still be live, the user `ACTIVE`, the organization `ACTIVE`, and the user must still hold `integrations:manage` → else `not_authorized` |
| Authorization-code interception | PKCE S256 (Google). The verifier is encrypted at rest |
| Partial consent | Required scopes are checked against what was **granted**; otherwise the grant is revoked and the flow fails with `missing_permissions` |
| Open redirect / reflected content | The callback always redirects to a fixed path under `WEB_URL`, with a short error code; provider error text is never reflected; `Referrer-Policy: no-referrer` |
| Token leakage through logs/URLs | Tokens are never placed in URLs (Meta: `Authorization` header + `appsecret_proof`); request URLs/bodies are never logged; see redaction below |

The redirect URI must be on the **web** origin (`WEB_URL`), because the binding cookie is
set through the web app's `/api` proxy. The API logs a warning at startup if a configured
redirect URI is on another origin.

## Token vault

Tokens live only in the `integrationcredentials` collection, written and read exclusively by
`IntegrationCredentialService` (`apps/api/src/modules/integrations/credentials`).

- **Algorithm:** AES-256-GCM (authenticated encryption), random 96-bit IV per value,
  128-bit tag. Stored shape: `{ v, kid, iv, tag, ct }`.
- **Context binding (AAD):** `mp-vault:v1:{organizationId}:{integrationId}:{field}`. A
  ciphertext copied to another tenant's document, another integration, or another field
  fails authentication. Tenant isolation therefore holds at the cryptographic level, not
  only in queries.
- **Tenant scoping:** every vault operation takes a tenant scope; lookups are by
  `(organizationId, integrationId)`, and the collection is covered by the tenant guard plugin.
  Sync jobs load credentials with the organization ID from the job.
- **Never exposed:** encrypted fields are `select: false` and stripped from `toJSON`; no API
  response contains them; DTOs carry only scopes and expiry.
- **In memory:** decrypted tokens are `SecretValue` objects. `String()`, `JSON.stringify`,
  `util.inspect` and pino logging all render `[REDACTED]`; only `.reveal()` returns the value,
  at the exact point of use (HTTP headers).
- **Deletion:** on disconnect the provider grant is revoked (best effort), the ciphertext is
  overwritten with a tombstone and the document deleted. Disconnecting still succeeds if the
  provider is unreachable.

### Key management

| Variable | Purpose |
|---|---|
| `TOKEN_ENCRYPTION_KEY` | Current 256-bit key (64 hex chars or base64). Encrypts all new values. Required once a provider is configured; there is no fallback key |
| `TOKEN_ENCRYPTION_PREVIOUS_KEYS` | Comma-separated old keys, accepted for decryption only |

Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
In production keep it in a secret manager, not a committed file.

**Rotation:**

1. Put the current key into `TOKEN_ENCRYPTION_PREVIOUS_KEYS`; set a new `TOKEN_ENCRYPTION_KEY`.
2. Deploy API and worker (old ciphertexts remain readable through the key ID).
3. `npm run vault:rotate -w @mp/api` re-encrypts every credential with the new key. It
   reports `scanned / reencrypted / failed` (undecryptable records are skipped, not fatal)
   and writes an `integration.credentials_rotated` audit entry.
4. Remove the old key once `failed` is 0 and nothing remains on the old key ID.

Losing all keys makes stored tokens unrecoverable: every connection must then be reconnected.

## Redaction

- Pino redacts `authorization`, `cookie`, `set-cookie` and `*.token / *.accessToken /
  *.refreshToken / *.secret / *.apiKey / *.password` paths.
- Audit metadata passes through `redactSensitive` (token/secret/key-like keys removed).
- Provider errors are normalized (`ProviderError`) with a code and a safe message; raw
  response bodies and request URLs are not logged or stored.
- OAuth states store hashes only; invitation-style raw values never reach the database.

Tests: `test/vault.test.ts` (encryption, AAD binding, tampering, rotation, redaction) and
`test/integration-oauth.test.ts` (state, replay, expiry, browser binding, session/permission
re-checks, scopes, encryption at rest, no tokens in API responses).
