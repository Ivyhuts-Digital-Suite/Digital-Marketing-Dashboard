import { AppError } from '../../lib/errors';
import type { ObservedAd } from './models';

type Fetch = typeof fetch;

const FIELDS = ['id', 'page_name', 'ad_creative_bodies', 'ad_creative_link_titles', 'ad_creative_link_descriptions', 'ad_delivery_start_time', 'ad_delivery_stop_time', 'publisher_platforms', 'ad_snapshot_url'].join(',');

interface ArchiveRow {
  id: string;
  page_name?: string;
  ad_creative_bodies?: string[];
  ad_creative_link_titles?: string[];
  ad_creative_link_descriptions?: string[];
  ad_delivery_start_time?: string;
  ad_delivery_stop_time?: string;
  publisher_platforms?: string[];
  ad_snapshot_url?: string;
}

/**
 * Meta Ad Library API (Graph `ads_archive`). Returns the public ads of the given Facebook pages in
 * the given countries. Coverage is decided by Meta: outside the EU/UK the archive mainly contains
 * ads about social issues, elections or politics, so an empty result does not mean a competitor is
 * not advertising. Only public creative text and links are read; no performance data exists here.
 */
export class MetaAdLibraryClient {
  constructor(
    private readonly config: { accessToken: string; graphApiVersion: string },
    private readonly fetchImpl: Fetch = (...args) => fetch(...args),
  ) {}

  async ads(input: { pageIds: string[]; countries: string[]; limit?: number }, signal?: AbortSignal): Promise<ObservedAd[]> {
    if (!input.pageIds.length) return [];
    const params = new URLSearchParams({
      search_page_ids: input.pageIds.slice(0, 10).join(','),
      ad_reached_countries: JSON.stringify(input.countries.length ? input.countries.slice(0, 10) : ['ALL']),
      ad_active_status: 'ALL',
      ad_type: 'ALL',
      fields: FIELDS,
      limit: String(Math.min(input.limit ?? 50, 100)),
      access_token: this.config.accessToken,
    });
    const url = `https://graph.facebook.com/${this.config.graphApiVersion}/ads_archive?${params.toString()}`;
    const res = await this.fetchImpl(url, { signal: signal ?? AbortSignal.timeout(20_000) });
    const body = (await res.json().catch(() => ({}))) as { data?: ArchiveRow[]; error?: { message?: string; code?: number } };
    if (!res.ok || body.error) {
      // Never echo the token or the raw URL; Meta's message is safe to show.
      const message = body.error?.message ? `Meta Ad Library: ${body.error.message.slice(0, 200)}` : `Meta Ad Library request failed (${res.status})`;
      throw new AppError(res.status === 400 || res.status === 403 ? 409 : 503, res.status === 400 || res.status === 403 ? 'CONFLICT' : 'SERVICE_UNAVAILABLE', message);
    }
    return (body.data ?? []).map((r) => ({
      externalId: r.id,
      pageName: r.page_name ?? null,
      bodies: (r.ad_creative_bodies ?? []).map((b) => b.slice(0, 2000)).slice(0, 5),
      titles: (r.ad_creative_link_titles ?? []).slice(0, 5),
      descriptions: (r.ad_creative_link_descriptions ?? []).slice(0, 5),
      platforms: r.publisher_platforms ?? [],
      startedAt: r.ad_delivery_start_time ?? null,
      stoppedAt: r.ad_delivery_stop_time ?? null,
      snapshotUrl: r.ad_snapshot_url ?? null,
    }));
  }
}
