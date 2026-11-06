'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Permission } from '@mp/shared';
import type { AiStatusDto, AiTaskDto } from '@mp/types';
import { apiRequest, type RequestOptions } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';

/** All AI data shares one cache namespace per organization. */
export const aiKey = (orgId: string, ...parts: unknown[]) => orgKey(orgId, 'ai', ...parts);

export function useAi<T>(path: string | null, permission: Permission | Permission[], options: { keepPrevious?: boolean; refetchInterval?: number | false } = {}) {
  const { organization, can } = useWorkspace();
  const permissions = Array.isArray(permission) ? permission : [permission];
  return useQuery({
    queryKey: aiKey(organization.id, path),
    queryFn: () => apiRequest<T>(path!, { organizationId: organization.id }),
    enabled: Boolean(path) && permissions.every((p) => can(p)),
    ...(options.keepPrevious && { placeholderData: keepPreviousData }),
    ...(options.refetchInterval !== undefined && { refetchInterval: options.refetchInterval }),
  });
}

export function useAiMutation<TBody, TResult = unknown>(build: (body: TBody) => { path: string; method: RequestOptions['method']; body?: unknown }) {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: TBody) => {
      const req = build(body);
      return apiRequest<TResult>(req.path, { method: req.method, body: req.body, organizationId: organization.id });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: aiKey(organization.id), predicate: (q) => !String(q.queryKey[3] ?? '').includes('/trace') });
    },
  });
}

export function useAiStatus() {
  return useAi<AiStatusDto>('/ai/status', 'ai:read');
}

/** Polls a task while it is queued or running; refreshes AI data when it finishes. */
export function useTask(taskId: string | null) {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: aiKey(organization.id, 'task', taskId),
    queryFn: async () => {
      const { task } = await apiRequest<{ task: AiTaskDto }>(`/ai/tasks/${taskId}`, { organizationId: organization.id });
      if (!['QUEUED', 'RUNNING'].includes(task.status)) await queryClient.invalidateQueries({ queryKey: aiKey(organization.id), predicate: (q) => q.queryKey[3] !== 'task' });
      return task;
    },
    enabled: Boolean(taskId),
    refetchInterval: (q) => (q.state.data && !['QUEUED', 'RUNNING'].includes(q.state.data.status) ? false : 1500),
  });
}

export async function downloadText(organizationId: string, path: string, fallbackName: string) {
  const { API_PREFIX, ORGANIZATION_HEADER } = await import('@mp/shared');
  const res = await fetch(`${API_PREFIX}${path}`, { headers: { [ORGANIZATION_HEADER]: organizationId }, credentials: 'same-origin' });
  if (!res.ok) throw new Error('Export failed');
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
