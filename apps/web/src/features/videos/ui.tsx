'use client';

import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { friendlyError } from '@/components/ui/states';
import { orgKey, useWorkspace } from '@/lib/session';
import { useToast } from '@/components/ui/toast';
import { useRemotionMutation, type RemotionRequest } from './api';

export { arr, day, Panel, rec, str, TEXTAREA, when } from '@/features/blogs/ui';

/** Runs one video-objective request, reporting success and failure the same way everywhere. */
export function useVideoRun() {
  const mutate = useRemotionMutation();
  const toast = useToast();
  const run = async <T = Record<string, unknown>,>(req: RemotionRequest, ok?: string): Promise<T | null> => {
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

/**
 * Background AI work finishes on the server; the lists that poll for it only see its status. When work that was
 * pending is no longer pending, reload everything that may have changed (script, scenes, objective).
 */
export function useRefreshWhenDone(pending: boolean) {
  const queryClient = useQueryClient();
  const { organization } = useWorkspace();
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !pending) {
      void queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'remotion') });
      void queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'objectives') });
    }
    was.current = pending;
  }, [pending, queryClient, organization.id]);
}
