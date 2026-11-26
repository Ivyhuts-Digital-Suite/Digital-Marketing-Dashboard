'use client';

import { useMemo } from 'react';
import type { CommandCenterDto } from '@mp/types';
import { deriveStages, lifecycleProgress, nextStep, pendingDecisions } from '@/lib/workflow';
import { useApi } from '@/features/intelligence/api';

/** The same request the Command Center makes (30 days), so every workflow surface shares one cache entry. */
export const WORKFLOW_PATH = '/intelligence/command-center?days=30';

/**
 * The live state of the marketing lifecycle for the active organization. Everything is derived
 * from the existing Command Center payload: no second source of truth.
 */
export function useWorkflow() {
  const query = useApi<CommandCenterDto>(WORKFLOW_PATH, { permission: null, keepPrevious: true, refetchInterval: 120_000 });
  const data = query.data;
  const derived = useMemo(() => {
    if (!data) return null;
    const stages = deriveStages(data);
    return { stages, progress: lifecycleProgress(stages), next: nextStep(data), pending: pendingDecisions(data) };
  }, [data]);
  return { ...query, data, derived };
}
