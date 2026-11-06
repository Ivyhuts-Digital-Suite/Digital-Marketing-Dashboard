import { AI_LIMITS, domainOf, toPlainText, type SearchProviderId } from '@mp/shared';
import { AiProviderError } from '../providers/types';

export interface SearchResult {
  title: string;
  url: string;
  domain: string;
  /** Snippet/extract returned by the search provider (untrusted text). */
  content: string;
  publishedAt: string | null;
}

export interface SearchProvider {
  readonly id: SearchProviderId | 'test';
  search(query: string, options: { maxResults: number; signal?: AbortSignal; timeoutMs: number }): Promise<SearchResult[]>;
}

type Fetch = typeof fetch;

function category(status: number) {
  return status === 401 || status === 403 ? 'AUTH' : status === 429 ? 'RATE_LIMIT' : status >= 500 ? 'UNAVAILABLE' : 'INVALID_REQUEST';
}

/** Keeps only http(s) results with a parseable URL; trims and de-duplicates by URL. */
export function normalizeResults(raw: Array<{ title?: unknown; url?: unknown; content?: unknown; publishedAt?: unknown }>): SearchResult[] {
  const seen = new Set<string>();
  const out: SearchResult[] = [];
  for (const r of raw) {
    const url = typeof r.url === 'string' ? r.url.trim() : '';
    const domain = domainOf(url);
    if (!domain || seen.has(url)) continue;
    seen.add(url);
    out.push({
      title: toPlainText(String(r.title ?? domain)).slice(0, 300) || domain,
      url: url.slice(0, 2048),
      domain,
      content: toPlainText(String(r.content ?? '')).slice(0, AI_LIMITS.maxSourceChars),
      publishedAt: typeof r.publishedAt === 'string' && r.publishedAt ? r.publishedAt.slice(0, 40) : null,
    });
  }
  return out;
}

/** Tavily Search API (POST /search). */
export class TavilySearch implements SearchProvider {
  readonly id = 'tavily' as const;
  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  async search(query: string, options: { maxResults: number; signal?: AbortSignal; timeoutMs: number }) {
    const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]) : AbortSignal.timeout(options.timeoutMs);
    const res = await this.fetchImpl('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({ query, max_results: options.maxResults, search_depth: 'basic', include_answer: false, include_raw_content: false }),
      signal,
    });
    if (!res.ok) throw new AiProviderError(category(res.status), 'The research search provider rejected the request', null, res.status);
    const body = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string; published_date?: string }> };
    return normalizeResults((body.results ?? []).map((r) => ({ title: r.title, url: r.url, content: r.content, publishedAt: r.published_date })));
  }
}

/** Brave Search API (GET /res/v1/web/search). */
export class BraveSearch implements SearchProvider {
  readonly id = 'brave' as const;
  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  async search(query: string, options: { maxResults: number; signal?: AbortSignal; timeoutMs: number }) {
    const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]) : AbortSignal.timeout(options.timeoutMs);
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${options.maxResults}`;
    const res = await this.fetchImpl(url, { headers: { Accept: 'application/json', 'X-Subscription-Token': this.apiKey }, signal });
    if (!res.ok) throw new AiProviderError(category(res.status), 'The research search provider rejected the request', null, res.status);
    const body = (await res.json()) as { web?: { results?: Array<{ title?: string; url?: string; description?: string; page_age?: string }> } };
    return normalizeResults((body.web?.results ?? []).map((r) => ({ title: r.title, url: r.url, content: r.description, publishedAt: r.page_age })));
  }
}

export function createSearchProvider(config: { provider: SearchProviderId; apiKey: string } | null, fetchImpl?: Fetch): SearchProvider | null {
  if (!config) return null;
  return config.provider === 'tavily' ? new TavilySearch(config.apiKey, fetchImpl) : new BraveSearch(config.apiKey, fetchImpl);
}
