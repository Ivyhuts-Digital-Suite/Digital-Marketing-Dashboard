'use client';

import { useEffect, useRef } from 'react';
import type { AnalyseEnsureResultDto, AnalyseOverviewDto, AnalyseSendResultDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { useApi, useApiMutation } from '@/features/intelligence/api';

export const ANALYSE_BASE = '/intelligence/analyse';
export const DAY_OPTIONS = [7, 14, 30, 60, 90] as const;
export type AnalyseDays = (typeof DAY_OPTIONS)[number];

/**
 * The whole Analyse stage in one request. It is open to every member (each section checks its
 * own permissions on the server) and refreshes by itself while data or analysis is in progress.
 */
export const useAnalyse = (days: number) =>
  useApi<AnalyseOverviewDto>(`${ANALYSE_BASE}?days=${days}`, {
    permission: null,
    keepPrevious: true,
    refetchInterval: (d) => (d && (d.state.lifecycle === 'ANALYZING' || d.state.lifecycle === 'COLLECTING_DATA') ? 3_000 : false),
  });

interface EnsureBody {
  days: number;
  data?: boolean;
  analysis?: boolean;
}
export const useEnsure = () => useApiMutation<EnsureBody, AnalyseEnsureResultDto>((b) => ({ path: `${ANALYSE_BASE}/ensure`, method: 'POST', body: b }));
export const useRefresh = () => useApiMutation<EnsureBody, AnalyseEnsureResultDto>((b) => ({ path: `${ANALYSE_BASE}/refresh`, method: 'POST', body: b }));
export const useSend = () => useApiMutation<{ keys: string[]; days: number }, AnalyseSendResultDto>((b) => ({ path: `${ANALYSE_BASE}/send-to-strategy`, method: 'POST', body: b }));

/**
 * Asks the server to bring data and analysis up to date once when the stage opens. The server
 * decides whether anything is needed (stale data, newer data than the stored analysis, a minimum
 * interval, a daily cap), so opening the page repeatedly never repeats work. The browser also
 * remembers the last request for half an hour to avoid even asking.
 */
export function useEnsureOnOpen(days: number, enabled: boolean) {
  const { organization } = useWorkspace();
  const ensure = useEnsure();
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const key = `analyse-ensure:${organization.id}:${days}`;
    if (asked.current === key) return;
    asked.current = key;
    try {
      const last = Number(window.sessionStorage.getItem(key) ?? 0);
      if (Date.now() - last < 30 * 60_000) return;
      window.sessionStorage.setItem(key, String(Date.now()));
    } catch {
      /* storage unavailable: the server still prevents repeated work */
    }
    ensure.mutate({ days });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per organization and period
  }, [organization.id, days, enabled]);
}
