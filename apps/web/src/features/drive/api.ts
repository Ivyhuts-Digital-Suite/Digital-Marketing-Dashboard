'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DriveUploadStatus } from '@mp/shared';
import type { ConnectStartDto, DriveFolderDto, DriveStatusDto, DriveUploadDto } from '@mp/types';
import { apiRequest, apiRequestWithMeta, type RequestOptions } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';
import { isMoving } from './logic';

export interface DriveTarget {
  objectiveId?: string;
  contentId?: string;
  videoProjectId?: string;
}

export function useDriveStatus() {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: orgKey(organization.id, 'drive', 'status'),
    queryFn: () => apiRequest<DriveStatusDto>('/drive/status', { organizationId: organization.id }),
    enabled: can('integrations:read'),
    refetchInterval: (query) => (query.state.data && query.state.data.counts.PENDING + query.state.data.counts.UPLOADING > 0 ? 5_000 : false),
  });
}

export function useDriveUploads(filter: DriveTarget & { status?: DriveUploadStatus | undefined; page?: number }, enabled = true) {
  const { organization, can } = useWorkspace();
  const params = new URLSearchParams(Object.entries(filter).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]])));
  return useQuery({
    queryKey: orgKey(organization.id, 'drive', 'uploads', params.toString()),
    queryFn: () => apiRequestWithMeta<{ items: DriveUploadDto[] }>(`/drive/uploads?${params}`, { organizationId: organization.id }),
    select: (r) => ({ items: r.data.items, pagination: r.meta?.pagination ?? null }),
    enabled: enabled && can('integrations:read'),
    // The query cache holds the response before `select`.
    refetchInterval: (query) => (isMoving(query.state.data?.data.items) ? 4_000 : false),
  });
}

export function useDriveFolders(enabled: boolean) {
  const { organization } = useWorkspace();
  return useQuery({
    queryKey: orgKey(organization.id, 'drive', 'folders'),
    queryFn: () => apiRequest<{ folders: DriveFolderDto[] }>('/drive/folders', { organizationId: organization.id }),
    select: (d) => d.folders,
    enabled,
  });
}

/** Any Drive change refreshes every Drive view of this organization. */
export function useDriveMutation<TBody, TResult = unknown>(build: (body: TBody) => { path: string; method: RequestOptions['method']; body?: unknown }) {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: TBody) => {
      const req = build(body);
      return apiRequest<TResult>(`/drive${req.path}`, { method: req.method, body: req.body, organizationId: organization.id });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'drive') }),
  });
}

/** Starts OAuth: the API returns Google's consent URL and the browser goes there. */
export function useDriveConnect() {
  const { organization } = useWorkspace();
  return useMutation({
    mutationFn: () => apiRequest<ConnectStartDto>('/drive/connect', { method: 'POST', body: {}, organizationId: organization.id }),
    onSuccess: ({ authorizationUrl }) => {
      window.location.assign(authorizationUrl);
    },
  });
}
