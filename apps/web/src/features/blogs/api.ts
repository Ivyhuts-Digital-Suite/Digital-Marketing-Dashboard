'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BlogAiAction, Confidence } from '@mp/shared';
import type { ObjectiveDto, PaginationMeta } from '@mp/types';
import { apiRequest, apiRequestWithMeta, type RequestOptions } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';
import type { RunLocation } from '@mp/shared';

/** Response shapes of /api/v1/blogs (kept next to the hooks that use them). */
export interface BlogTarget {
  runLocations: string[];
  aboutLocations: string[];
  intake?: string;
  context?: string;
}
export interface OpportunityEvidence {
  label: string;
  kind: string;
  note: string;
  refModel: string | null;
  refId: string | null;
  url: string | null;
}
export interface OpportunityDto {
  runIn?: RunLocation[];
  allListings?: boolean;
  id: string;
  title: string;
  topic: string;
  themeId: string;
  country: string | null;
  city: string | null;
  university: string | null;
  audience: string;
  segment: string;
  intake: { name: string; kindLabel: string; window: string; official: boolean; estimated?: boolean; sourceUrl?: string | null } | null;
  searchIntent: string;
  angle: string;
  rationale: string;
  competitorGap: { status: 'GAP' | 'COVERED' | 'UNKNOWN'; note: string; competitors: string[] };
  ivyhutsRelevance: { available: boolean; note: string; metrics?: Array<{ label: string; value: string }> } | null;
  keywords: Array<{ term: string; basis?: string }>;
  keywordMetrics: { available: boolean; reason?: string };
  evidence: OpportunityEvidence[];
  libraryOverlap: Array<{ contentId: string; title: string; status: string }>;
  researchSessionIds: string[];
  support: Confidence;
  supportScore: number;
  unavailable: string[];
  generatedAt: string;
  status: 'NEW' | 'SAVED' | 'DISMISSED';
  objectiveId: string | null;
  batchId: string;
  target: BlogTarget;
}
export interface OpportunityList {
  items: OpportunityDto[];
  batchId: string | null;
  batches: Array<{ id: string; generatedAt: string; count: number; target: BlogTarget }>;
}
export interface SeoCheck {
  id: string;
  group: string;
  label: string;
  status: 'pass' | 'warn' | 'fail' | 'info';
  detail: string;
  action: string | null;
  target?: string;
  fix?: { label: string; patch: Record<string, unknown> } | null;
}
export interface SeoDto {
  analysis: { checks: SeoCheck[]; summary: { pass: number; warn: number; fail: number; info: number; open: number }; words: number; keyword: Record<string, unknown> | null; readability: { avgSentenceWords: number | null; fleschEstimate: number | null; note: string } };
  internalLinkCandidates: Array<{ anchor: string; target: string; basis: string }>;
  externalSourceCandidates: Array<{ title: string; url: string; publisher: string | null; tier: string; sessionId: string }>;
  keywordMetrics: { available: boolean; reason: string };
  contentVersion: number;
}
export interface SuggestionDto {
  id: string;
  action: BlogAiAction;
  target: string;
  instruction: string | null;
  tone: string | null;
  selection: string | null;
  status: 'PENDING' | 'READY' | 'FAILED' | 'APPLIED' | 'REJECTED';
  result: { text: string | null; heading: string | null; alternatives: string[]; faqs: Array<{ question: string; answer: string }>; seo: { seoTitle: string; metaDescription: string } | null; notes: string[]; warnings: string[] } | null;
  error: string | null;
  createdAt: string;
}
export interface PublishingDto {
  contentId: string;
  status: string;
  allowed: Record<string, boolean>;
  checks: Array<{ id: string; label: string; ok: boolean; detail: string }>;
  integration: { available: boolean; reason: string; setupPath: string | null };
  schedule: { date: string; time?: string | null } | null;
  publication: { publishedAt: string | null; url: string | null; recordedAt: string | null; method: string } | null;
  history: Array<{ event: string; at: string; by: string | null; note: string | null }>;
}
export interface MeasurementDto {
  publication: { publishedAt: string | null; url: string | null } | null;
  analytics: { available: boolean; reason: string; requires: string[]; setupPath: string };
  entries: Array<{ id: string; at: string; observedOn: string | null; by: string | null; note: string; metrics: Record<string, number> | null; source: string }>;
}
export interface BlogContentDto {
  contentId: string | null;
  status: string | null;
  version?: number;
  title?: string;
  wordCount?: number;
  allowed?: Record<string, boolean>;
  generation?: string | null;
}

const bkey = (orgId: string, ...parts: unknown[]) => orgKey(orgId, 'blogs', ...parts);

export function useBlogQuery<T>(path: string | null, options: { refetchInterval?: number | false | ((data: T | undefined) => number | false) } = {}) {
  const { organization } = useWorkspace();
  return useQuery({
    queryKey: bkey(organization.id, path),
    queryFn: () => apiRequest<T>(`/blogs${path}`, { organizationId: organization.id }),
    enabled: Boolean(path),
    refetchInterval: options.refetchInterval ? (q) => (typeof options.refetchInterval === 'function' ? options.refetchInterval(q.state.data as T | undefined) : options.refetchInterval || false) : false,
  });
}

export function useOpportunities(qs: string, enabled: boolean) {
  const { organization } = useWorkspace();
  return useQuery({
    queryKey: bkey(organization.id, 'opportunities', qs),
    queryFn: async () => {
      const { data, meta } = await apiRequestWithMeta<OpportunityList>(`/blogs/opportunities?${qs}`, { organizationId: organization.id });
      return { ...data, pagination: meta?.pagination as PaginationMeta | undefined };
    },
    enabled,
    placeholderData: keepPreviousData,
  });
}

export interface BlogRequest {
  path: string;
  method: NonNullable<RequestOptions['method']>;
  body?: unknown;
}

/**
 * One mutation for every blog operation. Blog actions change the objective, the article and research,
 * so those views are refreshed afterwards; an objective returned by the server replaces the cached copy.
 */
export function useBlogMutation() {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (req: BlogRequest) => apiRequest<Record<string, unknown> & { objective?: ObjectiveDto }>(`/blogs${req.path}`, { method: req.method, body: req.body, organizationId: organization.id }),
    onSuccess: async (data) => {
      if (data?.objective) queryClient.setQueryData(orgKey(organization.id, 'objectives', 'one', data.objective.id), data.objective);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: bkey(organization.id) }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'objectives') }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'research') }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'content-studio') }),
      ]);
    },
  });
}
