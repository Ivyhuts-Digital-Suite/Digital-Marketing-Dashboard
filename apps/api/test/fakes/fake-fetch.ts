/**
 * Programmable stand-in for `fetch` used to simulate Google and Meta. Every call is
 * recorded so tests can assert on what was sent (and what was NOT sent, e.g. tokens in
 * URLs). Unmatched requests fail loudly instead of reaching the network.
 */
export interface RecordedRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: string | null;
}

type Matcher = (request: RecordedRequest) => boolean;
type Handler = (request: RecordedRequest) => Response | Promise<Response>;

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

export class FakeFetch {
  readonly calls: RecordedRequest[] = [];
  private readonly routes: Array<{ matcher: Matcher; handler: Handler; remaining: number }> = [];

  /** Registers a handler. Later registrations take precedence; `times` limits how often it applies. */
  on(matcher: Matcher, handler: Handler, times = Number.POSITIVE_INFINITY): this {
    this.routes.unshift({ matcher, handler, remaining: times });
    return this;
  }

  readonly fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const request: RecordedRequest = {
      method: (init.method ?? 'GET').toUpperCase(),
      url: new URL(input),
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? init.body : null,
    };
    this.calls.push(request);
    const route = this.routes.find((r) => r.remaining > 0 && r.matcher(request));
    if (!route) throw new Error(`FakeFetch: no route for ${request.method} ${request.url.origin}${request.url.pathname}`);
    route.remaining -= 1;
    return route.handler(request);
  };

  callsTo(predicate: (request: RecordedRequest) => boolean): RecordedRequest[] {
    return this.calls.filter(predicate);
  }
}

export const form = (request: RecordedRequest) => new URLSearchParams(request.body ?? '');
