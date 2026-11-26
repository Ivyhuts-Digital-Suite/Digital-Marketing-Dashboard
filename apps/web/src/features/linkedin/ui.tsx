'use client';

import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { friendlyError } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { orgKey, useWorkspace } from '@/lib/session';
import { useLiMutation, type CheckDto, type LiRequest } from './api';

export { arr, day, Panel, rec, str, TEXTAREA, when } from '@/features/blogs/ui';

/** Runs one LinkedIn request, reporting success and failure the same way everywhere. */
export function useLiRun() {
  const mutate = useLiMutation();
  const toast = useToast();
  const run = async <T = Record<string, unknown>,>(req: LiRequest, ok?: string): Promise<T | null> => {
    try {
      const r = await mutate.mutateAsync(req);
      if (ok) toast.show(ok);
      return r as T;
    } catch (e) {
      toast.show(friendlyError(e).message, 'danger');
      return null;
    }
  };
  return { run, busy: mutate.isPending, toast };
}

/** Background AI work finishes on the server; refetch the objective and the post once it is done. */
export function useRefreshWhenDone(pending: boolean) {
  const queryClient = useQueryClient();
  const { organization } = useWorkspace();
  useEffect(() => {
    if (pending) return;
    void queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'content-studio') });
  }, [pending, queryClient, organization.id]);
}

/** A list of platform checks: what passed, what blocks, what is only a warning. */
export function CheckList({ checks }: { checks: CheckDto[] }) {
  return (
    <ul className="space-y-1.5">
      {checks.map((c) => (
        <li key={c.id} className="flex items-start gap-2 text-sm">
          {c.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /> : <CircleAlert className={`mt-0.5 size-4 shrink-0 ${c.severity === 'BLOCKER' ? 'text-danger' : 'text-warning'}`} aria-hidden />}
          <span>
            <span className="font-medium">{c.label}</span>
            {!c.ok && <span className={`ml-1.5 text-xs font-medium ${c.severity === 'BLOCKER' ? 'text-danger' : 'text-warning'}`}>{c.severity === 'BLOCKER' ? 'Blocks approval' : 'Check this'}</span>}{' '}
            <span className="text-xs text-muted">{c.detail}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Downloads a file from the API, reporting the server's own reason when it refuses (for example, rendering is unavailable). */
export async function downloadFile(organizationId: string, path: string, fallbackName: string) {
  const { API_PREFIX, ORGANIZATION_HEADER } = await import('@mp/shared');
  const res = await fetch(`${API_PREFIX}${path}`, { headers: { [ORGANIZATION_HEADER]: organizationId }, credentials: 'same-origin' });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(body?.error?.message ?? 'The export failed.');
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
