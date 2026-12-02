'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Permission } from '@mp/shared';
import type { ContentCollectionDto, ContentItemDto, ContentOverviewDto, ContentSettingsDto, ContentSuggestionsDto } from '@mp/types';
import { apiRequest, type RequestOptions } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';

/** All Content Studio data shares one cache namespace per organization. */
export const csKey = (orgId: string, ...parts: unknown[]) => orgKey(orgId, 'content-studio', ...parts);
export const CS = '/content-studio';

export function useCs<T>(path: string | null, options: { permission?: Permission; keepPrevious?: boolean; refetchInterval?: number | false | ((data: T | undefined) => number | false) } = {}) {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: csKey(organization.id, path),
    queryFn: () => apiRequest<T>(`${CS}${path}`, { organizationId: organization.id }),
    enabled: Boolean(path) && can(options.permission ?? 'content:read'),
    ...(options.keepPrevious && { placeholderData: keepPreviousData }),
    ...(options.refetchInterval !== undefined && {
      refetchInterval: typeof options.refetchInterval === 'function' ? (q: { state: { data: T | undefined } }) => (options.refetchInterval as (d: T | undefined) => number | false)(q.state.data) : options.refetchInterval,
    }),
  });
}

/** Mutation that refreshes all Content Studio data on success. */
export function useCsMutation<TBody, TResult = unknown>(build: (body: TBody) => { path: string; method: RequestOptions['method']; body?: unknown }) {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: TBody) => {
      const req = build(body);
      return apiRequest<TResult>(`${CS}${req.path}`, { method: req.method, body: req.body, organizationId: organization.id });
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: csKey(organization.id) }),
        // Reopening, submitting or archiving here can change an objective's approval.
        ...['objectives', 'blogs', 'linkedin', 'remotion'].map((area) => queryClient.invalidateQueries({ queryKey: orgKey(organization.id, area) })),
      ]);
    },
  });
}

export const useOverview = () => useCs<ContentOverviewDto>('/overview');
export const useSuggestions = (enabled = true) => useCs<ContentSuggestionsDto>(enabled ? '/suggestions' : null);
export const useCollections = () => useCs<{ items: ContentCollectionDto[] }>('/collections');
export const useSettings = () => useCs<{ settings: ContentSettingsDto }>('/settings');

/** A content item, polled while a generation is running. */
export function useItem(id: string) {
  return useCs<{ item: ContentItemDto }>(`/items/${id}`, { refetchInterval: (d) => (d?.item.generation?.status === 'PENDING' ? 1500 : false) });
}

/** Stable client request id for one form submission (repeated clicks/retries replay instead of duplicating). */
export function newRequestId() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : '00000000-0000-4000-8000-000000000000'.replace(/0/g, () => Math.floor(Math.random() * 16).toString(16));
}
