'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PERMISSIONS } from '@mp/shared';
import type { InsightIntegrationDto, InsightMarketDto, InsightRunDto } from '@mp/types';
import { apiRequest } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';

/** The browser talks only to Pulse Grow. The server alone calls Ivyhuts Insight, and the secret is never read back. */

const BASE = '/ivyhuts-insight';

export function useInsightStatus() {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: orgKey(organization.id, 'insight', 'status'),
    queryFn: async () => (await apiRequest<{ integration: InsightIntegrationDto }>(`${BASE}/status`, { organizationId: organization.id })).integration,
    enabled: can(PERMISSIONS.INTELLIGENCE_READ),
    // Follow a running synchronization.
    refetchInterval: (q) => (q.state.data?.activeRun ? 3000 : false),
  });
}

export function useInsightRuns(enabled: boolean, marker: string) {
  const { organization } = useWorkspace();
  return useQuery({ queryKey: orgKey(organization.id, 'insight', 'runs', marker), queryFn: async () => (await apiRequest<{ runs: InsightRunDto[] }>(`${BASE}/runs?limit=8`, { organizationId: organization.id })).runs, enabled });
}

export function useInsightActions() {
  const { organization } = useWorkspace();
  const qc = useQueryClient();
  const call = <T,>(path: string, method: 'PUT' | 'POST' | 'DELETE', body?: unknown) => apiRequest<T>(`${BASE}${path}`, { method, body, organizationId: organization.id });
  const refresh = () => qc.invalidateQueries({ queryKey: orgKey(organization.id) });
  return {
    save: useMutation({ mutationFn: (body: Record<string, unknown>) => call('/config', 'PUT', body), onSuccess: refresh }),
    test: useMutation({ mutationFn: () => call<{ result: { ok: boolean; message: string } }>('/test', 'POST'), onSuccess: refresh }),
    sync: useMutation({ mutationFn: (dataset?: string) => (dataset ? call<{ queued: boolean }>(`/datasets/${dataset}/sync`, 'POST') : call<{ queued: boolean }>('/sync', 'POST', {})), onSuccess: refresh }),
    remove: useMutation({ mutationFn: () => call('/config', 'DELETE'), onSuccess: refresh }),
  };
}

export function useInsightMarket(country: string) {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: orgKey(organization.id, 'insight', 'market', country),
    queryFn: () => apiRequest<InsightMarketDto>(`${BASE}/market${country ? `?country=${encodeURIComponent(country)}` : ''}`, { organizationId: organization.id }),
    enabled: can(PERMISSIONS.INTELLIGENCE_READ),
  });
}

export const when = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : 'Never');
export const day = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso)) : 'not stated');
