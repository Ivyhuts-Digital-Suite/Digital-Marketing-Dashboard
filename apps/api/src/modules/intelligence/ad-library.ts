import type { AdSource } from '@mp/shared';
import { AppError } from '../../lib/errors';
import type { ObservedAd } from './models';

type Fetch = typeof fetch;

/**
 * Ad source providers. Collection depends only on this interface, so another permitted source
 * (for example Meta's Content Library or an approved vendor) can be added without touching the
 * collection pipeline. Unofficial scraping is deliberately not a provider.
 */
export interface AdLibraryPage {
  ads: ObservedAd[];
  /** Cursor for the next page, or null at the end of the result set. */
  nextCursor: string | null;
}
export interface PageCandidate {
  pageId: string;
  pageName: string;
  adsSeen: number;
}
export interface AdLibraryProvider {
  readonly id: AdSource;
  fetchPage(input: { pageIds: string[]; countries: string[]; cursor: string | null; limit: number }, signal?: AbortSignal): Promise<AdLibraryPage>;
  /** Finds Facebook pages that run ads matching a name, so members can confirm the right page id. */
  searchPages(input: { term: string; countries: string[] }, signal?: AbortSignal): Promise<PageCandidate[]>;
}

export type AdLibraryErrorKind = 'RATE_LIMIT' | 'TRANSIENT' | 'AUTH' | 'PERMISSION' | 'INVALID';
/** Failure with a classification the collection pipeline uses to retry, pause or give up. */
export class AdLibraryError extends AppError {
  constructor(
    readonly kind: AdLibraryErrorKind,
    message: string,
  ) {
    super(kind === 'RATE_LIMIT' ? 429 : kind === 'TRANSIENT' ? 503 : 409, kind === 'RATE_LIMIT' ? 'RATE_LIMITED' : kind === 'TRANSIENT' ? 'SERVICE_UNAVAILABLE' : 'CONFLICT', message);
  }
  get retryable() {
    return this.kind === 'RATE_LIMIT' || this.kind === 'TRANSIENT';
  }
}

const FIELDS = [
  'id',
  'page_id',
  'page_name',
  'ad_creation_time',
  'ad_creative_bodies',
  'ad_creative_link_titles',
  'ad_creative_link_descriptions',
  'ad_creative_link_captions',
  'ad_delivery_start_time',
  'ad_delivery_stop_time',
  'publisher_platforms',
  'languages',
  'bylines',
  'ad_snapshot_url',
].join(',');

interface ArchiveRow {
  id: string;
  page_id?: string;
  page_name?: string;
  ad_creative_bodies?: string[];
  ad_creative_link_titles?: string[];
  ad_creative_link_descriptions?: string[];
  ad_creative_link_captions?: string[];
  ad_delivery_start_time?: string;
  ad_delivery_stop_time?: string;
  publisher_platforms?: string[];
  languages?: string[];
  bylines?: string;
  ad_snapshot_url?: string;
}
interface ArchiveBody {
  data?: ArchiveRow[];
  paging?: { cursors?: { after?: string }; next?: string };
  error?: { message?: string; code?: number; error_subcode?: number; type?: string };
}

/**
 * Meta's `ad_snapshot_url` can carry the caller's access token as a query parameter. The token is a
 * secret and must never be stored or sent to the browser, so every credential-like parameter is
 * removed; a URL that cannot be parsed is dropped rather than kept as-is.
 */
export function cleanSnapshotUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return null;
    for (const key of [...u.searchParams.keys()]) if (/token|secret|key|sig/i.test(key)) u.searchParams.delete(key);
    return u.toString();
  } catch {
    return null;
  }
}

/** Meta error codes: https://developers.facebook.com/docs/graph-api/guides/error-handling */
export function classifyMetaError(status: number, error: ArchiveBody['error']): AdLibraryError {
  const code = error?.code;
  const detail = error?.message ? `Meta Ad Library: ${error.message.slice(0, 200)}` : `Meta Ad Library request failed (${status})`;
  if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80004 || status === 429) return new AdLibraryError('RATE_LIMIT', detail);
  if (code === 190 || status === 401) return new AdLibraryError('AUTH', `${detail}. The access token is invalid or expired; replace it in Settings → Integrations.`);
  if (code === 10 || code === 200 || status === 403) return new AdLibraryError('PERMISSION', `${detail}. The Meta app or account may not have Ad Library API access (identity verification is required).`);
  if (code === 1 || code === 2 || status >= 500) return new AdLibraryError('TRANSIENT', detail);
  return new AdLibraryError('INVALID', detail);
}

/**
 * Meta Ad Library API (Graph `ads_archive`). Returns public ads of the given Facebook pages.
 * Coverage is decided by Meta: ads that did not reach the EU/UK are returned only when they are
 * about social issues, elections or politics, so an empty result does not mean a competitor is not
 * advertising. Creative media, call-to-action, format and landing URL are not exposed by this API;
 * only public text, dates, platforms and a Meta-hosted snapshot link are read.
 */
export class MetaAdLibraryClient implements AdLibraryProvider {
  readonly id = 'META_AD_LIBRARY' as const;
  constructor(
    private readonly config: { accessToken: string; graphApiVersion: string },
    private readonly fetchImpl: Fetch = (...args) => fetch(...args),
  ) {}

  private async get(params: URLSearchParams, signal?: AbortSignal): Promise<ArchiveBody> {
    params.set('access_token', this.config.accessToken);
    const url = `https://graph.facebook.com/${this.config.graphApiVersion}/ads_archive?${params.toString()}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, { signal: signal ?? AbortSignal.timeout(25_000) });
    } catch {
      // Never echo the URL (it carries the token).
      throw new AdLibraryError('TRANSIENT', 'Meta Ad Library could not be reached.');
    }
    const body = (await res.json().catch(() => ({}))) as ArchiveBody;
    if (!res.ok || body.error) throw classifyMetaError(res.status, body.error);
    return body;
  }

  private countries(countries: string[]) {
    return JSON.stringify(countries.length ? countries.slice(0, 10) : ['ALL']);
  }

  async fetchPage(input: { pageIds: string[]; countries: string[]; cursor: string | null; limit: number }, signal?: AbortSignal): Promise<AdLibraryPage> {
    if (!input.pageIds.length) return { ads: [], nextCursor: null };
    const params = new URLSearchParams({
      search_page_ids: input.pageIds.slice(0, 10).join(','),
      ad_reached_countries: this.countries(input.countries),
      ad_active_status: 'ALL',
      ad_type: 'ALL',
      fields: FIELDS,
      limit: String(Math.min(input.limit, 100)),
    });
    if (input.cursor) params.set('after', input.cursor);
    const body = await this.get(params, signal);
    const ads = (body.data ?? []).map((r): ObservedAd => ({
      externalId: String(r.id),
      pageId: r.page_id ?? null,
      pageName: r.page_name ?? null,
      bodies: (r.ad_creative_bodies ?? []).map((b) => b.slice(0, 2000)).slice(0, 5),
      titles: (r.ad_creative_link_titles ?? []).map((t) => t.slice(0, 300)).slice(0, 5),
      descriptions: (r.ad_creative_link_descriptions ?? []).map((t) => t.slice(0, 500)).slice(0, 5),
      captions: (r.ad_creative_link_captions ?? []).map((t) => t.slice(0, 200)).slice(0, 5),
      languages: r.languages ?? [],
      bylines: r.bylines?.slice(0, 500) ?? null,
      platforms: r.publisher_platforms ?? [],
      startedAt: r.ad_delivery_start_time ?? null,
      stoppedAt: r.ad_delivery_stop_time ?? null,
      snapshotUrl: cleanSnapshotUrl(r.ad_snapshot_url),
    }));
    const nextCursor = body.paging?.next && body.paging.cursors?.after ? body.paging.cursors.after : null;
    return { ads, nextCursor: ads.length ? nextCursor : null };
  }

  async searchPages(input: { term: string; countries: string[] }, signal?: AbortSignal): Promise<PageCandidate[]> {
    const params = new URLSearchParams({
      search_terms: input.term.slice(0, 100),
      ad_reached_countries: this.countries(input.countries),
      ad_active_status: 'ALL',
      ad_type: 'ALL',
      fields: 'id,page_id,page_name',
      limit: '50',
    });
    const body = await this.get(params, signal);
    const pages = new Map<string, PageCandidate>();
    for (const r of body.data ?? []) {
      if (!r.page_id || !r.page_name) continue;
      const existing = pages.get(r.page_id);
      if (existing) existing.adsSeen += 1;
      else pages.set(r.page_id, { pageId: r.page_id, pageName: r.page_name, adsSeen: 1 });
    }
    return [...pages.values()].sort((a, b) => b.adsSeen - a.adsSeen).slice(0, 10);
  }
}
