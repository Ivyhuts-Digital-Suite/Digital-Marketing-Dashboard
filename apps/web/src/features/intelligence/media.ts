'use client';

import { useEffect, useState } from 'react';
import { API_PREFIX, ORGANIZATION_HEADER } from '@mp/shared';
import { useWorkspace } from '@/lib/session';

/**
 * Object URL for an organization-scoped media file (images, rendered videos). Media elements cannot
 * send the organization header, so the file is fetched with it and shown from memory.
 */
export function useMediaUrl(path: string | null) {
  const { organization } = useWorkspace();
  const [state, setState] = useState<{ path: string | null; url: string | null; error: boolean }>({ path: null, url: null, error: false });
  useEffect(() => {
    if (!path) return;
    let url: string | null = null;
    let cancelled = false;
    fetch(`${API_PREFIX}${path}`, { headers: { [ORGANIZATION_HEADER]: organization.id }, credentials: 'same-origin' })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        url = URL.createObjectURL(await res.blob());
        if (!cancelled) setState({ path, url, error: false });
      })
      .catch(() => {
        if (!cancelled) setState({ path, url: null, error: true });
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, organization.id]);
  return state.path === path ? state : { path, url: null, error: false };
}
