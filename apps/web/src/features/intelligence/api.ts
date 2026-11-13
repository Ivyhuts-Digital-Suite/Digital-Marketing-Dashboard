'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Permission } from '@mp/shared';
import { apiRequest, type RequestOptions } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';

/** Intelligence, Command Center and video data share one cache namespace per organization. */
export const intelKey = (orgId: string, ...parts: unknown[]) => orgKey(orgId, 'intelligence', ...parts);

export function useApi<T>(path: string | null, options: { permission?: Permission | null; keepPrevious?: boolean; refetchInterval?: number | false | ((d: T | undefined) => number | false) } = {}) {
  const { organization, can } = useWorkspace();
  const permitted = options.permission === null || can(options.permission ?? 'intelligence:read');
  return useQuery({
    queryKey: intelKey(organization.id, path),
    queryFn: () => apiRequest<T>(path!, { organizationId: organization.id }),
    enabled: Boolean(path) && permitted,
    ...(options.keepPrevious && { placeholderData: keepPreviousData }),
    ...(options.refetchInterval !== undefined && {
      refetchInterval: typeof options.refetchInterval === 'function' ? (q: { state: { data: T | undefined } }) => (options.refetchInterval as (d: T | undefined) => number | false)(q.state.data) : options.refetchInterval,
    }),
  });
}

/** Mutation that refreshes intelligence, content and AI data on success (they inform each other). */
export function useApiMutation<TBody, TResult = unknown>(build: (body: TBody) => { path: string; method: RequestOptions['method']; body?: unknown }) {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: TBody) => {
      const req = build(body);
      return apiRequest<TResult>(req.path, { method: req.method, body: req.body, organizationId: organization.id });
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: intelKey(organization.id) }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'content-studio') }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'ai') }),
      ]);
    },
  });
}
