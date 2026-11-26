'use client';

import { useEffect, useRef } from 'react';
import type { StrategiseEnsureResultDto, StrategiseOverviewDto, StrategicDirectionDto, StrategyContextDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { useApi, useApiMutation } from '@/features/intelligence/api';

export const STRATEGISE_BASE = '/intelligence/strategise';

/** The workspace read model. Open to anyone who can read AI documents; refreshes by itself while a strategy is being written. */
export const useStrategise = () =>
  useApi<StrategiseOverviewDto>(STRATEGISE_BASE, {
    permission: 'ai:read',
    refetchInterval: (d) => (d?.generation.state === 'GENERATING' ? 3_000 : false),
  });

export const useDirection = () => useApi<StrategicDirectionDto>(`${STRATEGISE_BASE}/direction`, { permission: 'ai:read' });
export const useStrategyContext = (id: string) => useApi<StrategyContextDto>(`${STRATEGISE_BASE}/strategies/${id}/context`, { permission: 'ai:read' });
export const useReassess = () => useApiMutation<undefined, StrategiseEnsureResultDto>(() => ({ path: `${STRATEGISE_BASE}/reassess`, method: 'POST', body: {} }));
const useEnsure = () => useApiMutation<undefined, StrategiseEnsureResultDto>(() => ({ path: `${STRATEGISE_BASE}/ensure`, method: 'POST', body: {} }));

/**
 * Asks the server once, when the stage opens, whether a strategy or revision is due. The server
 * decides (evidence, unchanged inputs, in-flight work, awaiting review, interval, limits), so opening
 * the page repeatedly never generates anything twice. The browser remembers the last request for 30 minutes.
 */
export function useEnsureStrategy(enabled: boolean) {
  const { organization } = useWorkspace();
  const ensure = useEnsure();
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const key = `strategise-ensure:${organization.id}`;
    if (asked.current === key) return;
    asked.current = key;
    try {
      const last = Number(window.sessionStorage.getItem(key) ?? 0);
      if (Date.now() - last < 30 * 60_000) return;
      window.sessionStorage.setItem(key, String(Date.now()));
    } catch {
      /* storage unavailable: the server still prevents repeated work */
    }
    ensure.mutate(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per organization
  }, [organization.id, enabled]);
}
