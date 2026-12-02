'use client';

import type { MetaRecommendations } from '@mp/shared';
import { useMetaQuery } from './api';

export { PlanCard, Summary, type SummaryRows } from '@/features/objectives/recommended';

export const useRecommendations = (objectiveId: string) => useMetaQuery<MetaRecommendations>(`/${objectiveId}/recommendations`);
