'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ResearchKind } from '@mp/shared';
import type { IntegrationHealthDto, PaginationMeta, ResearchAvailabilityDto, ResearchListItemDto, ResearchSessionDto, ResearchSettingsDto } from '@mp/types';
import { apiRequest, apiRequestWithMeta, type RequestOptions } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';

const key = (orgId: string, ...parts: unknown[]) => orgKey(orgId, 'research', ...parts);

export function useResearchAvailability() {
  const { organization, can } = useWorkspace();
  return useQuery({ queryKey: key(organization.id, 'availability'), queryFn: () => apiRequest<ResearchAvailabilityDto>('/research/availability', { organizationId: organization.id }), enabled: can('intelligence:read'), staleTime: 30_000 });
}

export function useResearchSettings() {
  const { organization, can } = useWorkspace();
  return useQuery({ queryKey: key(organization.id, 'settings'), queryFn: async () => (await apiRequest<{ settings: ResearchSettingsDto }>('/research/settings', { organizationId: organization.id })).settings, enabled: can('intelligence:read') });
}

export interface ResearchListParams {
  type?: ResearchKind | '';
  q?: string;
  objectiveId?: string;
  stepId?: string;
  page?: number;
  limit?: number;
}

export function useResearchSessions(params: ResearchListParams = {}, enabled = true) {
  const { organization, can } = useWorkspace();
  const qs = new URLSearchParams(Object.entries({ ...params, limit: params.limit ?? 20, page: params.page ?? 1 }).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])).toString();
  return useQuery({
    queryKey: key(organization.id, 'list', qs),
    queryFn: async () => {
      const { data, meta } = await apiRequestWithMeta<{ items: ResearchListItemDto[] }>(`/research/sessions?${qs}`, { organizationId: organization.id });
      return { items: data.items, pagination: meta?.pagination as PaginationMeta | undefined };
    },
    enabled: enabled && can('intelligence:read'),
    placeholderData: keepPreviousData,
    // A running session changes by itself; the list refreshes while any is still working.
    refetchInterval: (q) => (q.state.data?.items.some((i) => i.status === 'RUNNING' || i.status === 'DRAFT') ? 2500 : false),
  });
}

/** One session. Polls while it is running, being refreshed, or waiting for an AI summary. */
export function useResearchSession(id: string | null) {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: key(organization.id, 'one', id),
    queryFn: async () => (await apiRequest<{ session: ResearchSessionDto }>(`/research/sessions/${id}`, { organizationId: organization.id })).session,
    enabled: Boolean(id) && can('intelligence:read'),
    refetchInterval: (q) => {
      const s = q.state.data;
      return s && (s.status === 'RUNNING' || s.status === 'DRAFT' || s.refresh.state === 'REQUESTED' || s.refresh.state === 'REFRESHING' || s.synthesis.status === 'PENDING') ? 2000 : false;
    },
  });
}

export interface ResearchRequest {
  path: string;
  method: NonNullable<RequestOptions['method']>;
  body?: unknown;
}

/** One mutation for every research operation. The server answers with the updated session, which replaces the cached copy. */
export function useResearchMutation() {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (req: ResearchRequest) => apiRequest<{ session?: ResearchSessionDto; settings?: ResearchSettingsDto }>(`/research${req.path}`, { method: req.method, body: req.body, organizationId: organization.id }),
    onSuccess: async (data) => {
      if (data?.session) queryClient.setQueryData(key(organization.id, 'one', data.session.id), data.session);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key(organization.id, 'list') }),
        queryClient.invalidateQueries({ queryKey: key(organization.id, 'availability') }),
        // Linking research changes the objective's evidence, so objective views refresh too.
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'objectives') }),
        ...(data?.settings ? [queryClient.invalidateQueries({ queryKey: key(organization.id, 'settings') })] : []),
      ]);
    },
  });
}

export function useIntegrationHealth(enabled = true) {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: orgKey(organization.id, 'integration-health'),
    queryFn: async () => (await apiRequest<{ items: IntegrationHealthDto[] }>('/integration-health', { organizationId: organization.id })).items,
    enabled: enabled && can('integrations:read'),
    staleTime: 15_000,
  });
}
