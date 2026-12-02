'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Confidence, LinkedInAiAction, LinkedInPostFormat, LinkedInSlideLayout, LinkedInSlideTheme } from '@mp/shared';
import type { ObjectiveDto, PaginationMeta } from '@mp/types';
import { apiRequest, apiRequestWithMeta, type RequestOptions } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';
import type { RunLocation } from '@mp/shared';

/** Response shapes of /api/v1/linkedin (kept next to the hooks that use them). */
export interface LinkedInTarget {
  runLocations: string[];
  aboutLocations: string[];
  intake?: string;
  context?: string;
  repurpose?: boolean;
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
  source: { kind: 'THEME' | 'BLOG' | 'VIDEO' | 'CONTENT'; contentId: string | null; title: string | null; status: string | null };
  format: LinkedInPostFormat;
  purpose: string;
  country: string | null;
  city: string | null;
  university: string | null;
  audience: string;
  segment: string;
  intake: { name: string; kindLabel: string; window: string; estimated?: boolean; sourceUrl?: string | null } | null;
  angle: string;
  rationale: string;
  competitorGap: { status: 'GAP' | 'COVERED' | 'UNKNOWN'; note: string; competitors: string[] };
  ivyhutsRelevance: { available: boolean; note: string; metrics?: Array<{ label: string; value: string }> } | null;
  evidence: OpportunityEvidence[];
  libraryOverlap: Array<{ contentId: string; title: string; status: string }>;
  previousObjectives: Array<{ id: string; title: string; status: string }>;
  researchSessionIds: string[];
  support: Confidence;
  supportScore: number;
  unavailable: string[];
  generatedAt: string;
  status: 'NEW' | 'SAVED' | 'DISMISSED';
  objectiveId: string | null;
  batchId: string;
  target: LinkedInTarget;
}
export interface OpportunityList {
  items: OpportunityDto[];
  batchId: string | null;
  batches: Array<{ id: string; generatedAt: string; count: number; target: LinkedInTarget }>;
}
export interface StrategyFields {
  marketingObjective: string;
  targetMarket: string;
  audience: string;
  segment: string;
  topic: string;
  angle: string;
  keyMessage: string;
  audienceAction: string;
  format: LinkedInPostFormat;
  tone: string;
  positioning: string;
  cta: string;
  intake?: string | null;
  assumptions: string[];
  missingInformation: string[];
}
export interface StrategyDto {
  strategy: (StrategyFields & { version: number; source: string; evidence: Array<{ kind: string; label: string; url: string | null; sessionId: string; refId: string }>; generatedAt?: string | null }) | null;
  versions: Array<{ number: number; at: string; reason: string; source: string }>;
  meta: { status?: string; error?: string; provider?: string; section?: string | null } | null;
  editable: boolean;
  hasOpportunity: boolean;
  research: Array<{ id: string; title: string; status: string }>;
}
export interface CheckDto {
  id: string;
  label: string;
  ok: boolean;
  severity: 'BLOCKER' | 'WARNING';
  detail: string;
}
export interface LinkedInContentDto {
  contentId: string | null;
  status: string | null;
  version?: number;
  title?: string;
  format?: LinkedInPostFormat;
  formatLabel?: string;
  wordCount?: number;
  allowed?: Record<string, boolean>;
  generation?: string | null;
  checks?: CheckDto[];
  blockers?: number;
  warnings?: number;
  repurposedFrom?: { contentId: string; kind: string; title: string } | null;
  text?: string;
  slides?: Array<{ title: string; text: string; visual: string }>;
}
export interface SuggestionDto {
  id: string;
  action: LinkedInAiAction;
  target: string;
  instruction: string | null;
  tone: string | null;
  selection: string | null;
  original: string;
  status: 'PENDING' | 'READY' | 'FAILED' | 'APPLIED' | 'REJECTED';
  result: { text: string | null; alternatives: string[]; notes: string[]; warnings: string[] } | null;
  error: string | null;
  createdAt: string;
}
export interface DesignDto {
  contentId: string | null;
  format: LinkedInPostFormat | null;
  contentVersion: number | null;
  editable: boolean;
  size: number;
  slides: Array<{ index: number; title: string; text: string; layout: LinkedInSlideLayout; theme: LinkedInSlideTheme }>;
  design: { version: number; saved: boolean };
  versions: Array<{ number: number; at: string; reason: string }>;
  brand: { name: string; primary: string; secondary: string; text: string; background: string; fontFamily: string };
  brandSource: 'SOP' | 'DEFAULT';
  capability: { available: boolean; reason: string | null };
  image: { available: boolean; provider: string | null; reason: string | null } | null;
  exports: Array<{ at: string; format: string; pages: number; bytes: number; contentVersion: number; designVersion: number; by: string | null }>;
}
export interface PublishingDto {
  contentId: string;
  status: string;
  version: number;
  format: LinkedInPostFormat;
  allowed: Record<string, boolean>;
  checks: CheckDto[];
  text: string;
  slides: number;
  pages: Array<{ title: string }>;
  integration: { available: boolean; reason: string; setupPath: string | null };
  schedule: { date: string; time?: string | null; timezone?: string } | null;
  publication: { publishedAt: string | null; url: string | null; recordedAt: string | null; method: string } | null;
  history: Array<{ event: string; at: string; by: string | null; note: string | null }>;
}
export interface MeasurementDto {
  publication: { publishedAt: string | null; url: string | null } | null;
  analytics: { available: boolean; reason: string; requires: string[]; setupPath: string };
  entries: Array<{ id: string; at: string; observedOn: string | null; publishedOn: string | null; postUrl: string | null; by: string | null; note: string; metrics: Record<string, number> | null; source: string }>;
}

const lkey = (orgId: string, ...parts: unknown[]) => orgKey(orgId, 'linkedin', ...parts);

export function useLiQuery<T>(path: string | null, options: { refetchInterval?: number | false | ((data: T | undefined) => number | false) } = {}) {
  const { organization } = useWorkspace();
  return useQuery({
    queryKey: lkey(organization.id, path),
    queryFn: () => apiRequest<T>(`/linkedin${path}`, { organizationId: organization.id }),
    enabled: Boolean(path),
    refetchInterval: options.refetchInterval ? (q) => (typeof options.refetchInterval === 'function' ? options.refetchInterval(q.state.data as T | undefined) : options.refetchInterval || false) : false,
  });
}

export function useLiOpportunities(qs: string, enabled: boolean) {
  const { organization } = useWorkspace();
  return useQuery({
    queryKey: lkey(organization.id, 'opportunities', qs),
    queryFn: async () => {
      const { data, meta } = await apiRequestWithMeta<OpportunityList>(`/linkedin/opportunities?${qs}`, { organizationId: organization.id });
      return { ...data, pagination: meta?.pagination as PaginationMeta | undefined };
    },
    enabled,
    placeholderData: keepPreviousData,
  });
}

export interface LiRequest {
  path: string;
  method: NonNullable<RequestOptions['method']>;
  body?: unknown;
}

/**
 * One mutation for every LinkedIn operation. Actions change the objective, the post and research, so those views
 * are refreshed afterwards; an objective returned by the server replaces the cached copy.
 */
export function useLiMutation() {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (req: LiRequest) => apiRequest<Record<string, unknown> & { objective?: ObjectiveDto }>(`/linkedin${req.path}`, { method: req.method, body: req.body, organizationId: organization.id }),
    onSuccess: async (data) => {
      if (data?.objective) queryClient.setQueryData(orgKey(organization.id, 'objectives', 'one', data.objective.id), data.objective);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: lkey(organization.id) }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'objectives') }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'research') }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'content-studio') }),
      ]);
    },
  });
}
