'use client';

import type { CompetitorAdDto, CompetitorCompareDto, CompetitorIntelOverviewDto } from '@mp/types';
import { useApi } from '../api';

export const INTEL_BASE = '/intelligence/competitor-intel';

/** Overview of the Discover competitor workspace; refreshes quickly while a collection run is active. */
export const useIntelOverview = () => useApi<CompetitorIntelOverviewDto>(`${INTEL_BASE}/overview`, { refetchInterval: (d) => (d && d.activeRuns.length > 0 ? 3_000 : false) });

export interface AdsPage {
  items: CompetitorAdDto[];
  total: number;
  page: number;
  limit: number;
  facets: { platforms: string[]; competitors: Array<{ id: string; name: string }> };
}
export const useAds = (query: string) => useApi<AdsPage>(`${INTEL_BASE}/ads?${query}`, { keepPrevious: true });
export const useCompare = (ids: string[]) => useApi<CompetitorCompareDto>(ids.length >= 2 ? `${INTEL_BASE}/compare?ids=${ids.join(',')}` : null);

export const shortDate = (iso: string | null) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso)) : null);
