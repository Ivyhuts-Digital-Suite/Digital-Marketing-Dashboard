import { SecretValue } from '../../../../lib/vault/secret';
import { providerFetch, ProviderError, readJson, type FetchLike } from '../provider-error';

export const GOOGLE_OAUTH_ENDPOINTS = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
} as const;

export const GOOGLE_ADS_SCOPE = 'https://www.googleapis.com/auth/adwords';
/** `adwords` grants Google Ads API access; `openid email profile` identify the Google user. */
export const GOOGLE_SCOPES = [GOOGLE_ADS_SCOPE, 'openid', 'email', 'profile'] as const;

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  scope?: string;
  token_type?: string;
  id_token?: string;
  error?: string;
  error_description?: string;
}

export interface GoogleTokenGrant {
  accessToken: SecretValue;
  accessTokenExpiresAt: Date | null;
  refreshToken: SecretValue | null;
  refreshTokenExpiresAt: Date | null;
  scopes: string[];
  idTokenClaims: { sub?: string; email?: string; name?: string } | null;
}

function expiresAt(seconds: number | undefined): Date | null {
  return typeof seconds === 'number' ? new Date(Date.now() + seconds * 1000) : null;
}

/**
 * Decodes the ID token's claims. Signature verification is not required here: the token
 * comes directly from Google's token endpoint over TLS in exchange for our client secret
 * (OpenID Connect Core §3.1.3.7), and it is only used for display identity.
 */
function decodeIdToken(idToken: string | undefined): GoogleTokenGrant['idTokenClaims'] {
  const payload = idToken?.split('.')[1];
  if (!payload) return null;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as GoogleTokenGrant['idTokenClaims'];
  } catch {
    return null;
  }
}

export class GoogleOAuthClient {
  constructor(
    private readonly config: GoogleOAuthConfig,
    private readonly fetchImpl: FetchLike,
  ) {}

  buildAuthorizationUrl(state: string, codeChallenge: string, options: { scopes?: readonly string[]; includeGrantedScopes?: boolean } = {}): string {
    const url = new URL(GOOGLE_OAUTH_ENDPOINTS.authorize);
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: 'code',
      scope: (options.scopes ?? GOOGLE_SCOPES).join(' '),
      // Offline access + forced consent guarantee a refresh token, also on re-authorization.
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: String(options.includeGrantedScopes ?? true),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    }).toString();
    return url.toString();
  }

  async exchangeCode(code: string, codeVerifier: string): Promise<GoogleTokenGrant> {
    const body = await this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.config.redirectUri,
      code_verifier: codeVerifier,
    });
    if (!body.access_token) {
      throw new ProviderError({ provider: 'GOOGLE_ADS', kind: 'INVALID', message: 'Google returned no access token' });
    }
    return {
      accessToken: new SecretValue(body.access_token),
      accessTokenExpiresAt: expiresAt(body.expires_in),
      refreshToken: body.refresh_token ? new SecretValue(body.refresh_token) : null,
      refreshTokenExpiresAt: expiresAt(body.refresh_token_expires_in),
      scopes: (body.scope ?? '').split(' ').filter(Boolean),
      idTokenClaims: decodeIdToken(body.id_token),
    };
  }

  async refresh(refreshToken: SecretValue): Promise<{ accessToken: SecretValue; accessTokenExpiresAt: Date | null }> {
    const body = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken.reveal() });
    if (!body.access_token) {
      throw new ProviderError({ provider: 'GOOGLE_ADS', kind: 'INVALID', message: 'Google returned no access token' });
    }
    return { accessToken: new SecretValue(body.access_token), accessTokenExpiresAt: expiresAt(body.expires_in) };
  }

  /** Revokes the grant (revoking a refresh token also invalidates its access tokens). */
  async revoke(token: SecretValue): Promise<void> {
    const response = await providerFetch(this.fetchImpl, 'GOOGLE_ADS', GOOGLE_OAUTH_ENDPOINTS.revoke, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: token.reveal() }).toString(),
    });
    // 400 invalid_token means it is already revoked/expired — the desired end state.
    if (!response.ok && response.status !== 400) {
      throw new ProviderError({
        provider: 'GOOGLE_ADS',
        kind: response.status >= 500 ? 'TRANSIENT' : 'INVALID',
        status: response.status,
        message: 'Google token revocation failed',
      });
    }
  }

  private async tokenRequest(params: Record<string, string>): Promise<GoogleTokenResponse> {
    const response = await providerFetch(this.fetchImpl, 'GOOGLE_ADS', GOOGLE_OAUTH_ENDPOINTS.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        ...params,
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
      }).toString(),
    });
    const body = ((await readJson(response)) ?? {}) as GoogleTokenResponse;
    if (response.ok) return body;

    const code = body.error ?? `http_${response.status}`;
    if (code === 'invalid_grant') {
      throw new ProviderError({
        provider: 'GOOGLE_ADS',
        kind: 'AUTH',
        status: response.status,
        providerCode: code,
        message: 'Google authorization has expired or was revoked. Reconnect the account.',
      });
    }
    throw new ProviderError({
      provider: 'GOOGLE_ADS',
      kind: response.status >= 500 ? 'TRANSIENT' : code === 'invalid_client' ? 'PERMISSION' : 'INVALID',
      status: response.status,
      providerCode: code,
      message:
        code === 'invalid_client'
          ? 'Google rejected the OAuth client credentials (check GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)'
          : `Google token request failed (${code})`,
    });
  }
}
