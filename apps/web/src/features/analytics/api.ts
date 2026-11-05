'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useMemo } from 'react';
import { API_PREFIX, ORGANIZATION_HEADER, DATE_PRESETS, type DatePreset, type IntegrationProvider } from '@mp/shared';
import type {
  AlertDto,
  AnalyticsOverviewDto,
  AnalyticsSettingsDto,
  BudgetDto,
  CampaignDetailDto,
  CampaignListDto,
  PerformanceSyncStatusDto,
  PlatformAnalyticsDto,
  PlatformComparisonDto,
  TrendsDto,
} from '@mp/types';
import { ApiError, apiRequest, apiRequestWithMeta } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';

// ── Filters (kept in the URL so views are shareable and survive reloads) ────────

export interface AnalyticsFilters {
  preset: DatePreset;
  from?: string | undefined;
  to?: string | undefined;
  compare: boolean;
  providers: IntegrationProvider[];
  accountIds: string[];
  currency?: string | undefined;
}

const PROVIDERS: IntegrationProvider[] = ['GOOGLE_ADS', 'META_ADS'];

function parseFilters(params: URLSearchParams, defaults: Partial<AnalyticsFilters>): AnalyticsFilters {
  const preset = params.get('preset');
  const list = (key: string) => (params.get(key) ?? '').split(',').filter(Boolean);
  const filters: AnalyticsFilters = {
    preset: preset && (DATE_PRESETS as readonly string[]).includes(preset) ? (preset as DatePreset) : (defaults.preset ?? 'last_30_days'),
    compare: params.get('compare') !== 'false',
    providers: params.has('providers') ? (list('providers').filter((p) => PROVIDERS.includes(p as IntegrationProvider)) as IntegrationProvider[]) : (defaults.providers ?? []),
    accountIds: list('accountIds'),
  };
  if (filters.preset === 'custom') {
    const from = params.get('from');
    const to = params.get('to');
    if (from && to) Object.assign(filters, { from, to });
    else filters.preset = 'last_30_days';
  }
  const currency = params.get('currency');
  if (currency && /^[A-Z]{3}$/.test(currency)) filters.currency = currency;
  return filters;
}

/** API query string for the filters (only non-default values). */
export function filtersToQuery(filters: AnalyticsFilters, extra: Record<string, string | number | undefined> = {}) {
  const q = new URLSearchParams();
  q.set('preset', filters.preset);
  if (filters.preset === 'custom' && filters.from && filters.to) {
    q.set('from', filters.from);
    q.set('to', filters.to);
  }
  if (!filters.compare) q.set('compare', 'false');
  if (filters.providers.length) q.set('providers', filters.providers.join(','));
  if (filters.accountIds.length) q.set('accountIds', filters.accountIds.join(','));
  if (filters.currency) q.set('currency', filters.currency);
  for (const [key, value] of Object.entries(extra)) if (value !== undefined && value !== '') q.set(key, String(value));
  return q.toString();
}

export function useAnalyticsFilters(defaults: Partial<AnalyticsFilters> = {}) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const key = params.toString();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- defaults are static per page
  const filters = useMemo(() => parseFilters(new URLSearchParams(key), defaults), [key]);

  const setFilters = useCallback(
    (patch: Partial<AnalyticsFilters>, extra: Record<string, string | undefined> = {}) => {
      const next = { ...filters, ...patch };
      const q = new URLSearchParams(key);
      for (const k of ['preset', 'from', 'to', 'compare', 'providers', 'accountIds', 'currency']) q.delete(k);
      const merged = new URLSearchParams(filtersToQuery(next));
      // Keep an explicit empty provider selection distinguishable from the page default.
      if (!next.providers.length && defaults.providers?.length) merged.delete('providers');
      for (const [k, v] of merged) q.set(k, v);
      for (const [k, v] of Object.entries(extra)) {
        if (v === undefined || v === '') q.delete(k);
        else q.set(k, v);
      }
      if ('page' in patch === false && !('page' in extra)) q.delete('page');
      router.replace(`${pathname}?${q.toString()}`, { scroll: false });
    },
    [filters, key, pathname, router, defaults.providers],
  );

  /** Page-specific URL parameters (search, sort, page…). */
  const setParam = useCallback(
    (values: Record<string, string | undefined>) => {
      const q = new URLSearchParams(key);
      for (const [k, v] of Object.entries(values)) {
        if (v === undefined || v === '') q.delete(k);
        else q.set(k, v);
      }
      router.replace(`${pathname}?${q.toString()}`, { scroll: false });
    },
    [key, pathname, router],
  );

  return { filters, setFilters, params, setParam };
}

// ── Queries ──────────────────────────────────────────────────────────────────

function useAnalyticsQuery<T>(name: string, path: string, query: string, options: { enabled?: boolean; poll?: (data: T | undefined) => boolean } = {}) {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: orgKey(organization.id, 'analytics', name, path, query),
    queryFn: () => apiRequest<T>(`${path}${query ? `?${query}` : ''}`, { organizationId: organization.id }),
    enabled: (options.enabled ?? true) && can('campaigns:read'),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (options.poll?.(q.state.data as T | undefined) ? 10_000 : false),
  });
}

const syncPending = (data: { dataState: { pendingAccounts: number } } | undefined) => (data?.dataState.pendingAccounts ?? 0) > 0;

export const useOverview = (filters: AnalyticsFilters) =>
  useAnalyticsQuery<AnalyticsOverviewDto>('overview', '/analytics/overview', filtersToQuery(filters), { poll: syncPending });

export const useTrends = (filters: AnalyticsFilters, granularity: 'day' | 'week' | 'month' = 'day') =>
  useAnalyticsQuery<TrendsDto>('trends', '/analytics/trends', filtersToQuery({ ...filters, compare: false }, { granularity }));

export const usePlatformComparison = (filters: AnalyticsFilters) =>
  useAnalyticsQuery<PlatformComparisonDto>('platforms', '/analytics/platform-comparison', filtersToQuery(filters));

export const useCampaignList = (filters: AnalyticsFilters, extra: Record<string, string | number | undefined>) =>
  useAnalyticsQuery<CampaignListDto>('campaigns', '/campaigns', filtersToQuery({ ...filters, compare: false }, extra), { poll: syncPending });

export const useCampaignDetail = (campaignId: string, filters: AnalyticsFilters) =>
  useAnalyticsQuery<CampaignDetailDto>('campaign', `/campaigns/${campaignId}`, filtersToQuery(filters));

export const usePlatformAnalytics = (provider: IntegrationProvider, filters: AnalyticsFilters) =>
  useAnalyticsQuery<PlatformAnalyticsDto>('platform', provider === 'GOOGLE_ADS' ? '/analytics/google' : '/analytics/meta', filtersToQuery({ ...filters, providers: [] }), {
    poll: syncPending,
  });

export const useBudget = (filters: Pick<AnalyticsFilters, 'providers' | 'accountIds' | 'currency'>) =>
  useAnalyticsQuery<BudgetDto>(
    'budget',
    '/analytics/budget',
    filtersToQuery({ preset: 'this_month', compare: false, ...filters }),
  );

export function usePerformanceSyncStatus(options: { enabled?: boolean } = {}) {
  return useAnalyticsQuery<PerformanceSyncStatusDto>('sync-status', '/performance/sync/status', '', {
    ...options,
    poll: (data) => data?.accounts.some((a) => a.status === 'RUNNING' || a.status === 'QUEUED') ?? false,
  });
}

export function useAlerts(query: { status?: string | undefined; page?: number; limit?: number }, enabled = true) {
  const { organization, can } = useWorkspace();
  const q = new URLSearchParams();
  if (query.status) q.set('status', query.status);
  q.set('page', String(query.page ?? 1));
  q.set('limit', String(query.limit ?? 25));
  return useQuery({
    queryKey: orgKey(organization.id, 'analytics', 'alerts', q.toString()),
    queryFn: () => apiRequestWithMeta<{ alerts: AlertDto[] }>(`/performance/alerts?${q.toString()}`, { organizationId: organization.id }),
    enabled: enabled && can('campaigns:read'),
    placeholderData: keepPreviousData,
    refetchInterval: 120_000,
  });
}

function useInvalidateAnalytics() {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'org' && q.queryKey[1] === organization.id && q.queryKey[2] === 'analytics' });
}

export function useAcknowledgeAlert() {
  const { organization } = useWorkspace();
  const invalidate = useInvalidateAnalytics();
  return useMutation({
    mutationFn: (alertId: string) => apiRequest<{ alert: AlertDto }>(`/performance/alerts/${alertId}/acknowledge`, { method: 'POST', organizationId: organization.id }),
    onSuccess: invalidate,
  });
}

export function useRequestPerformanceSync() {
  const { organization } = useWorkspace();
  const invalidate = useInvalidateAnalytics();
  return useMutation({
    mutationFn: (body: { accountIds?: string[]; mode?: 'incremental' | 'backfill' }) =>
      apiRequest<{ accounts: number; queued: number; alreadyQueued: number }>('/performance/sync', { method: 'POST', body, organizationId: organization.id }),
    onSuccess: invalidate,
  });
}

export function useAnalyticsSettings() {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: orgKey(organization.id, 'analytics-settings'),
    queryFn: () => apiRequest<{ settings: AnalyticsSettingsDto }>('/analytics/settings', { organizationId: organization.id }),
    select: (data) => data.settings,
    enabled: can('campaigns:read'),
  });
}

export function useUpdateAnalyticsSettings() {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Partial<Pick<AnalyticsSettingsDto, 'conversions' | 'alertThresholds'>>) =>
      apiRequest<{ settings: AnalyticsSettingsDto }>('/analytics/settings', { method: 'PUT', body, organizationId: organization.id }),
    onSuccess: () =>
      queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] === 'org' && q.queryKey[1] === organization.id && (q.queryKey[2] === 'analytics' || q.queryKey[2] === 'analytics-settings'),
      }),
  });
}

/**
 * Downloads a CSV export. Uses fetch (not a plain link) so the organization header is sent;
 * the response is saved through a temporary object URL.
 */
export async function downloadExport(organizationId: string, type: string, filters: AnalyticsFilters, extra: Record<string, string | undefined> = {}) {
  const query = filtersToQuery({ ...filters, compare: false }, { type, ...extra });
  const res = await fetch(`${API_PREFIX}/performance/export?${query}`, {
    headers: { [ORGANIZATION_HEADER]: organizationId, Accept: 'text/csv' },
    credentials: 'same-origin',
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { code: ApiError['code']; message: string; requestId?: string } } | null;
    throw new ApiError(res.status, body?.error?.code ?? 'INTERNAL_ERROR', body?.error?.message ?? 'Export failed.', [], body?.error?.requestId);
  }
  const blob = await res.blob();
  const filename = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? `${type}.csv`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
