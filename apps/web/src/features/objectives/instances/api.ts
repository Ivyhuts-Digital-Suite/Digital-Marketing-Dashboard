'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ObjectiveType } from '@mp/shared';
import type { ObjectiveActivityDto, ObjectiveDto, ObjectiveListItemDto, ObjectiveSummaryDto, PaginationMeta } from '@mp/types';
import { apiRequest, apiRequestWithMeta, type RequestOptions } from '@/lib/api-client';
import { OBJECTIVE_TYPE_DEFS } from '@mp/shared';
import { orgKey, useWorkspace } from '@/lib/session';

const key = (orgId: string, ...parts: unknown[]) => orgKey(orgId, 'objectives', ...parts);

/** Members who cannot read any objective type must not trigger requests that can only fail. */
function useCanReadAny() {
  const { can } = useWorkspace();
  return Object.values(OBJECTIVE_TYPE_DEFS).some((d) => can(d.permissions.read));
}

export function useObjectiveSummary() {
  const { organization } = useWorkspace();
  const enabled = useCanReadAny();
  return useQuery({ queryKey: key(organization.id, 'summary'), queryFn: () => apiRequest<ObjectiveSummaryDto>('/objectives/summary', { organizationId: organization.id }), enabled, refetchInterval: 60_000 });
}

export type ObjectiveLane = 'active' | 'done' | 'archived';

export function useObjectiveList(type: ObjectiveType, lane: ObjectiveLane, page = 1) {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: key(organization.id, 'list', type, lane, page),
    queryFn: async () => {
      const { data, meta } = await apiRequestWithMeta<{ items: ObjectiveListItemDto[] }>(`/objectives?type=${type}&lane=${lane}&page=${page}&limit=12`, { organizationId: organization.id });
      return { items: data.items, pagination: meta?.pagination as PaginationMeta | undefined };
    },
    enabled: can(OBJECTIVE_TYPE_DEFS[type].permissions.read),
    placeholderData: keepPreviousData,
  });
}

export function useObjective(id: string) {
  const { organization } = useWorkspace();
  // Content can change from other screens, and opening the objective re-checks its approvals: always ask again on arrival.
  return useQuery({ queryKey: key(organization.id, 'one', id), queryFn: async () => (await apiRequest<{ objective: ObjectiveDto }>(`/objectives/${id}`, { organizationId: organization.id })).objective, refetchOnMount: 'always' });
}

export function useObjectiveActivity(id: string, enabled: boolean) {
  const { organization } = useWorkspace();
  return useQuery({
    queryKey: key(organization.id, 'activity', id),
    queryFn: () => apiRequest<{ items: ObjectiveActivityDto[]; nextBefore: string | null }>(`/objectives/${id}/activity?limit=40`, { organizationId: organization.id }),
    enabled,
  });
}

export interface ObjectiveRequest {
  path: string;
  method: NonNullable<RequestOptions['method']>;
  body?: unknown;
}

/**
 * One mutation for every objective operation. The server returns the whole updated objective, so
 * it replaces the cached copy directly (no refetch race) and the lists and summary refresh.
 */
export function useObjectiveMutation(objectiveId?: string) {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (req: ObjectiveRequest) => apiRequest<{ objective: ObjectiveDto }>(`/objectives${req.path}`, { method: req.method, body: req.body, organizationId: organization.id }),
    onSuccess: async (data) => {
      if (data?.objective) queryClient.setQueryData(key(organization.id, 'one', data.objective.id), data.objective);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key(organization.id, 'list') }),
        queryClient.invalidateQueries({ queryKey: key(organization.id, 'summary') }),
        queryClient.invalidateQueries({ queryKey: key(organization.id, 'activity', data?.objective?.id ?? objectiveId ?? '') }),
        // A review decision also changes the article, post or video it was about.
        ...['blogs', 'linkedin', 'remotion', 'content-studio'].map((area) => queryClient.invalidateQueries({ queryKey: orgKey(organization.id, area) })),
      ]);
    },
    onError: async () => {
      // A conflict means someone else changed it: show the latest rather than a stale screen.
      if (objectiveId) await queryClient.invalidateQueries({ queryKey: key(organization.id, 'one', objectiveId) });
    },
  });
}
