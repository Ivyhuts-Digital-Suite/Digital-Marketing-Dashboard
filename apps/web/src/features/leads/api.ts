'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { API_PREFIX, ORGANIZATION_HEADER } from '@mp/shared';
import type {
  IngestionEventDto,
  LeadAttributionSettingsDto,
  LeadDetailDto,
  LeadIngestionStatusDto,
  LeadListDto,
  LeadRawPayloadDto,
  LeadReconciliationDto,
  LeadSourceDto,
  LeadSourceSecretDto,
  MetaPageOptionDto,
} from '@mp/types';
import { ApiError, apiRequest, apiRequestWithMeta } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';

/** List filters live in the URL (shareable, survive reloads). Only known keys are forwarded. */
export const LEAD_FILTER_KEYS = ['search', 'sourceTypes', 'providers', 'campaignIds', 'attributionStatuses', 'statuses', 'owners', 'duplicate', 'from', 'to', 'sort', 'order', 'page'] as const;

export function useLeadFilters() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const key = params.toString();
  const query = useMemo(() => {
    const q = new URLSearchParams();
    for (const k of LEAD_FILTER_KEYS) {
      const v = params.get(k);
      if (v) q.set(k, v);
    }
    return q.toString();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` captures params
  }, [key]);

  // router.replace commits asynchronously. Changes made before it lands (e.g. "Clear" then a
  // new filter) build on the latest requested query, not on the not-yet-updated URL.
  const pending = useRef<string | null>(null);
  useEffect(() => {
    pending.current = null;
  }, [key]);

  const set = useCallback(
    (values: Record<string, string | undefined>, resetPage = true) => {
      const q = new URLSearchParams(pending.current ?? key);
      for (const [k, v] of Object.entries(values)) {
        if (v === undefined || v === '') q.delete(k);
        else q.set(k, v);
      }
      if (resetPage && !('page' in values)) q.delete('page');
      pending.current = q.toString();
      router.replace(`${pathname}?${q.toString()}`, { scroll: false });
    },
    [key, pathname, router],
  );

  const clear = useCallback(() => set(Object.fromEntries(LEAD_FILTER_KEYS.map((k) => [k, undefined]))), [set]);
  return { params, query, set, clear };
}

const leadsKey = (orgId: string, ...parts: unknown[]) => orgKey(orgId, 'leads', ...parts);

export function useLeads(query: string) {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: leadsKey(organization.id, 'list', query),
    queryFn: () => apiRequest<LeadListDto>(`/leads${query ? `?${query}` : ''}`, { organizationId: organization.id }),
    enabled: can('leads:read'),
    placeholderData: keepPreviousData,
  });
}

export function useLead(leadId: string) {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: leadsKey(organization.id, 'detail', leadId),
    queryFn: () => apiRequest<{ lead: LeadDetailDto }>(`/leads/${leadId}`, { organizationId: organization.id }),
    select: (d) => d.lead,
    enabled: can('leads:read'),
  });
}

function useInvalidateLeads() {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  // Raw payloads are excluded: every fetch is audited, so they load only when explicitly shown.
  return () =>
    queryClient.invalidateQueries({
      predicate: (q) => q.queryKey[0] === 'org' && q.queryKey[1] === organization.id && (q.queryKey[2] === 'leads' || q.queryKey[2] === 'lead-sources') && q.queryKey[3] !== 'raw',
    });
}

function useLeadMutation<TBody, TResult>(build: (body: TBody) => { path: string; method: 'POST' | 'PATCH' | 'PUT' | 'DELETE'; body?: unknown }) {
  const { organization } = useWorkspace();
  const invalidate = useInvalidateLeads();
  return useMutation({
    mutationFn: (body: TBody) => {
      const req = build(body);
      return apiRequest<TResult>(req.path, { method: req.method, body: req.body, organizationId: organization.id });
    },
    onSuccess: invalidate,
  });
}

export const useCreateLead = () => useLeadMutation<Record<string, unknown>, { leadId: string; possibleDuplicate: boolean }>((body) => ({ path: '/leads', method: 'POST', body }));
export const useUpdateLead = (leadId: string) => useLeadMutation<Record<string, unknown>, { lead: LeadDetailDto }>((body) => ({ path: `/leads/${leadId}`, method: 'PATCH', body }));
export const useLeadAttribution = (leadId: string) => useLeadMutation<Record<string, unknown>, { lead: LeadDetailDto }>((body) => ({ path: `/leads/${leadId}/attribution`, method: 'POST', body }));
export const useResolveDuplicate = (leadId: string) => useLeadMutation<Record<string, unknown>, { lead: LeadDetailDto }>((body) => ({ path: `/leads/${leadId}/duplicate-resolution`, method: 'POST', body }));
export const useEraseLead = (leadId: string) => useLeadMutation<void, { erased: boolean }>(() => ({ path: `/leads/${leadId}`, method: 'DELETE' }));

/** Raw payloads are fetched only on request (each view is audited). */
export function useRawPayloads(leadId: string, enabled: boolean) {
  const { organization } = useWorkspace();
  return useQuery({
    queryKey: leadsKey(organization.id, 'raw', leadId),
    queryFn: () => apiRequest<{ payloads: LeadRawPayloadDto[] }>(`/leads/${leadId}/raw-payloads`, { organizationId: organization.id }),
    select: (d) => d.payloads,
    enabled,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}

export function useReconciliation(from: string, to: string) {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: leadsKey(organization.id, 'reconciliation', from, to),
    queryFn: () => apiRequest<LeadReconciliationDto>(`/leads/reconciliation?from=${from}&to=${to}`, { organizationId: organization.id }),
    enabled: can('leads:read') && can('campaigns:read'),
    placeholderData: keepPreviousData,
  });
}

export function useAttributionSettings() {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: leadsKey(organization.id, 'attribution-settings'),
    queryFn: () => apiRequest<{ settings: LeadAttributionSettingsDto }>('/leads/attribution-settings', { organizationId: organization.id }),
    select: (d) => d.settings,
    enabled: can('leads:read'),
  });
}

export const useUpdateAttributionSettings = () =>
  useLeadMutation<LeadAttributionSettingsDto, { settings: LeadAttributionSettingsDto; recalculated: number }>((body) => ({ path: '/leads/attribution-settings', method: 'PUT', body }));

// ── Sources & monitoring ───────────────────────────────────────────────────

export function useLeadSources() {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: orgKey(organization.id, 'lead-sources'),
    queryFn: () => apiRequest<LeadIngestionStatusDto>('/lead-sources', { organizationId: organization.id }),
    enabled: can('leads:read'),
    refetchInterval: 60_000,
  });
}

export const useCreateLeadSource = () => useLeadMutation<Record<string, unknown>, LeadSourceSecretDto>((body) => ({ path: '/lead-sources', method: 'POST', body }));
export const useUpdateLeadSource = (sourceId: string) => useLeadMutation<Record<string, unknown>, { source: LeadSourceDto }>((body) => ({ path: `/lead-sources/${sourceId}`, method: 'PATCH', body }));
export const useRotateKey = (sourceId: string) => useLeadMutation<void, LeadSourceSecretDto>(() => ({ path: `/lead-sources/${sourceId}/rotate-key`, method: 'POST' }));
export const useResubscribe = (sourceId: string) => useLeadMutation<void, { source: LeadSourceDto }>(() => ({ path: `/lead-sources/${sourceId}/meta/subscribe`, method: 'POST' }));
export const usePollSource = (sourceId: string) => useLeadMutation<void, { queued?: boolean; summary?: { received: number; newEvents: number } }>(() => ({ path: `/lead-sources/${sourceId}/poll`, method: 'POST' }));
export const useRetryEvent = () => useLeadMutation<string, { retried: boolean }>((eventId) => ({ path: `/lead-ingestion/events/${eventId}/retry`, method: 'POST' }));

export function useMetaPages(integrationId: string | null) {
  const { organization } = useWorkspace();
  return useQuery({
    queryKey: orgKey(organization.id, 'lead-sources', 'meta-pages', integrationId),
    queryFn: () => apiRequest<{ pages: MetaPageOptionDto[] }>(`/lead-sources/meta/pages?integrationId=${integrationId}`, { organizationId: organization.id }),
    select: (d) => d.pages,
    enabled: Boolean(integrationId),
    retry: false,
  });
}

export function useIngestionEvents(query: { statuses?: string; sourceId?: string; page: number }) {
  const { organization, can } = useWorkspace();
  const q = new URLSearchParams({ page: String(query.page), limit: '20' });
  if (query.statuses) q.set('statuses', query.statuses);
  if (query.sourceId) q.set('sourceId', query.sourceId);
  return useQuery({
    queryKey: orgKey(organization.id, 'lead-sources', 'events', q.toString()),
    queryFn: () => apiRequestWithMeta<{ events: IngestionEventDto[] }>(`/lead-ingestion/events?${q.toString()}`, { organizationId: organization.id }),
    enabled: can('leads:manage'),
    placeholderData: keepPreviousData,
  });
}

/** CSV export through fetch so the organization header is sent; saved via an object URL. */
export async function downloadLeadsCsv(organizationId: string, query: string) {
  const q = new URLSearchParams(query);
  for (const k of ['page', 'sort', 'order']) q.delete(k);
  const res = await fetch(`${API_PREFIX}/leads/export?${q.toString()}`, { headers: { [ORGANIZATION_HEADER]: organizationId, Accept: 'text/csv' }, credentials: 'same-origin' });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { code: ApiError['code']; message: string; requestId?: string } } | null;
    throw new ApiError(res.status, body?.error?.code ?? 'INTERNAL_ERROR', body?.error?.message ?? 'Export failed.', [], body?.error?.requestId);
  }
  const blob = await res.blob();
  const filename = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'leads.csv';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
