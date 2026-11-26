'use client';

import { useCallback, useSyncExternalStore } from 'react';

const EVENT = 'mp:persisted';

/**
 * A small per-browser UI preference (sidebar collapsed, which nav groups are closed). Storage may be
 * unavailable (private mode), so reads and writes are guarded and the default applies.
 */
export function usePersisted(key: string, fallback: string): [string, (value: string) => void] {
  const value = useSyncExternalStore(
    (notify) => {
      window.addEventListener(EVENT, notify);
      window.addEventListener('storage', notify);
      return () => {
        window.removeEventListener(EVENT, notify);
        window.removeEventListener('storage', notify);
      };
    },
    () => {
      try {
        return window.localStorage.getItem(key) ?? fallback;
      } catch {
        return fallback;
      }
    },
    () => fallback,
  );
  const set = useCallback(
    (next: string) => {
      try {
        window.localStorage.setItem(key, next);
      } catch {
        // Applies to this tab only.
      }
      window.dispatchEvent(new Event(EVENT));
    },
    [key],
  );
  return [value, set];
}
