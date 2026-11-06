'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { API_PREFIX, ORGANIZATION_HEADER, type Permission } from '@mp/shared';
import type { CrmNotificationDto, PipelineDto } from '@mp/types';
import { ApiError, apiRequest, type RequestOptions } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';

/** All CRM data shares one cache namespace, so any change refreshes every CRM view. */
export const crmKey = (orgId: string, ...parts: unknown[]) => orgKey(orgId, 'crm', ...parts);

/** GET a CRM resource, scoped to the active organization. */
export function useCrm<T>(path: string | null, permission: Permission | Permission[], options: { keepPrevious?: boolean; refetchInterval?: number } = {}) {
  const { organization, can } = useWorkspace();
  const permissions = Array.isArray(permission) ? permission : [permission];
  return useQuery({
    queryKey: crmKey(organization.id, path),
    queryFn: () => apiRequest<T>(path!, { organizationId: organization.id }),
    enabled: Boolean(path) && permissions.every((p) => can(p)),
    ...(options.keepPrevious && { placeholderData: keepPreviousData }),
    ...(options.refetchInterval && { refetchInterval: options.refetchInterval }),
  });
}

/** Mutation helper: sends to the API and refreshes all CRM (and lead) queries on success. */
export function useCrmMutation<TBody, TResult = unknown>(build: (body: TBody) => { path: string; method: RequestOptions['method']; body?: unknown }) {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: TBody) => {
      const req = build(body);
      return apiRequest<TResult>(req.path, { method: req.method, body: req.body, organizationId: organization.id });
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: crmKey(organization.id) }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'leads'), predicate: (q) => !q.queryKey.includes('raw-payloads') }),
      ]);
    },
  });
}

export function usePipelines() {
  return useCrm<{ pipelines: PipelineDto[] }>('/pipelines', 'deals:read');
}

export function useNotifications() {
  return useCrm<{ items: CrmNotificationDto[]; unread: number }>('/crm/notifications?limit=15', 'tasks:read', { refetchInterval: 60_000 });
}

/** URL-backed filters (shareable, survive reloads). Only the given keys are forwarded. */
export function useUrlFilters(keys: readonly string[]) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const key = params.toString();
  const query = useMemo(() => {
    const q = new URLSearchParams();
    for (const k of keys) {
      const v = params.get(k);
      if (v) q.set(k, v);
    }
    return q.toString();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` captures params
  }, [key]);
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
  const clear = useCallback(() => set(Object.fromEntries(keys.map((k) => [k, undefined]))), [keys, set]);
  return { params, query, set, clear };
}

/** Downloads a CSV export (the browser receives the file; nothing is kept in memory). */
export async function downloadCsv(organizationId: string, path: string, fallbackName: string) {
  const res = await fetch(`${API_PREFIX}${path}`, { headers: { [ORGANIZATION_HEADER]: organizationId, Accept: 'text/csv' }, credentials: 'same-origin' });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { code: ApiError['code']; message: string; requestId?: string } } | null;
    throw new ApiError(res.status, body?.error?.code ?? 'INTERNAL_ERROR', body?.error?.message ?? 'Export failed.', [], body?.error?.requestId);
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
