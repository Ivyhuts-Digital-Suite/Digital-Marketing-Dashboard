import type { IntegrationProvider } from '@mp/shared';

/**
 * Normalized provider failure. The sync engine decides retry behaviour from `kind`:
 * - AUTH:        credentials revoked/expired → mark REAUTH_REQUIRED, do not retry.
 * - RATE_LIMIT:  delay the job by `retryAfterMs` without consuming an attempt.
 * - TRANSIENT:   network/5xx → retry with exponential backoff.
 * - PERMISSION:  missing access, insufficient API access level, disabled account → no retry.
 * - INVALID:     malformed request (a bug or an API change) → no retry.
 */
export type ProviderErrorKind = 'AUTH' | 'RATE_LIMIT' | 'TRANSIENT' | 'PERMISSION' | 'INVALID';

export class ProviderError extends Error {
  readonly provider: IntegrationProvider;
  readonly kind: ProviderErrorKind;
  readonly status: number | null;
  /** Provider's own error code (e.g. `invalid_grant`, `190`, `USER_PERMISSION_DENIED`). */
  readonly providerCode: string | null;
  readonly retryAfterMs: number | null;

  constructor(options: {
    provider: IntegrationProvider;
    kind: ProviderErrorKind;
    message: string;
    status?: number | null;
    providerCode?: string | null;
    retryAfterMs?: number | null;
  }) {
    super(options.message);
    this.name = 'ProviderError';
    this.provider = options.provider;
    this.kind = options.kind;
    this.status = options.status ?? null;
    this.providerCode = options.providerCode ?? null;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }

  get retryable(): boolean {
    return this.kind === 'TRANSIENT' || this.kind === 'RATE_LIMIT';
  }

  /** Short machine code for sync-state records. */
  get code(): string {
    return this.providerCode ? `${this.kind}:${this.providerCode}`.slice(0, 64) : this.kind;
  }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const REQUEST_TIMEOUT_MS = 30_000;

/**
 * fetch with a timeout; network failures become TRANSIENT ProviderErrors. Request URLs
 * and bodies are never included in error messages (they can carry codes or tokens).
 */
export async function providerFetch(
  fetchImpl: FetchLike,
  provider: IntegrationProvider,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  try {
    return await fetchImpl(url, { ...init, signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error) {
    const timedOut = (error as Error).name === 'TimeoutError' || (error as Error).name === 'AbortError';
    throw new ProviderError({
      provider,
      kind: 'TRANSIENT',
      message: timedOut ? 'Request to the provider timed out' : 'Could not reach the provider',
      providerCode: timedOut ? 'timeout' : 'network',
    });
  }
}

export async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Parses an HTTP Retry-After header (seconds or date) into milliseconds. */
export function retryAfterHeader(response: Response): number | null {
  const value = response.headers.get('retry-after');
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}
