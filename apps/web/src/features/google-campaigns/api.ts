'use client';

import type { CampaignCreatedMark } from '@mp/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Confidence, GoogleAd, GoogleAudience, GoogleBudget, GoogleCheck, GoogleConfiguration, GoogleForecastLine, GoogleGrouping, GoogleHistory, GoogleKeyword, GoogleLandingPage, GooglePageCheck, GoogleStrategy, KeywordConflict } from '@mp/shared';
import type { EntityPerformanceRowDto, KpiSet, ObjectiveDto, PaginationMeta } from '@mp/types';
import type { ApprovalDto, LaunchDto as MetaLaunchDto, StatusDto } from '@/features/meta-campaigns/api';
import { apiRequest, apiRequestWithMeta, type RequestOptions } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';
import type { RunLocation } from '@mp/shared';

export type { ApprovalDto, StatusDto };

/** Response shapes of /api/v1/google-campaigns (kept next to the hooks that use them). */
export interface OpportunityDto {
  runIn?: RunLocation[];
  allListings?: boolean;
  id: string;
  title: string;
  topic: string;
  campaignType: 'SEARCH';
  goal: string;
  intent: string;
  funnel: string;
  country: string | null;
  city: string | null;
  university: string | null;
  audience: string;
  segment: string;
  intake: { name: string; kindLabel: string; window: string } | null;
  suggestion: string;
  rationale: string;
  evidence: Array<{ label: string; kind: string; note: string; url: string | null }>;
  related: Array<{ label: string; kind: string; url: string | null }>;
  hasPerformanceEvidence: boolean;
  missing: string[];
  limitations: string[];
  support: Confidence;
  status: 'NEW' | 'SAVED' | 'DISMISSED';
  objectiveId: string | null;
  generatedAt: string;
}
export interface OpportunityList {
  items: OpportunityDto[];
  batchId: string | null;
  batches: Array<{ id: string; generatedAt: string; count: number }>;
}
export interface Part<T> {
  version: number;
  value: T;
  updatedAt: string;
  versions: Array<{ number: number; at: string; reason: string }>;
}
export type PartName = 'strategy' | 'keywords' | 'grouping' | 'audience' | 'budget' | 'landing' | 'ads' | 'configuration';
export interface WorkspaceDto {
  editable: boolean;
  locked: boolean;
  canApproveBudget: boolean;
  canUseAi: boolean;
  userId: string;
  strategy: (Part<GoogleStrategy> & { source: string; evidence: Array<{ kind: string; label: string; url: string | null; sessionId: string }> }) | null;
  strategyMeta: { status?: string; error?: string } | null;
  keywords: Part<GoogleKeyword[]> | null;
  grouping: Part<GoogleGrouping> | null;
  audience: Part<GoogleAudience> | null;
  budget: Part<GoogleBudget> | null;
  landing: Part<GoogleLandingPage[]> | null;
  ads: Part<GoogleAd[]> | null;
  configuration: Part<GoogleConfiguration> | null;
  pageChecks: Array<Omit<GooglePageCheck, 'excerpt'>>;
  conflicts: KeywordConflict[];
  keywordMetricsNote: string;
  budgetSummary: { totalMinor: number | null; days: number | null; allocations: Array<{ key: string; name: string; sharePct: number; amountMinor: number }>; scenarios: Array<{ name: string; totalMinor: number }> } | null;
  history: GoogleHistory | null;
  forecast: GoogleForecastLine[] | null;
  scenarioForecasts: Array<{ name: string; lines: GoogleForecastLine[] }>;
  checks: GoogleCheck[];
  summary: { blockers: number; warnings: number };
  contentProblems: string[];
  accounts: Array<{ id: string; name: string; currency: string | null }>;
  approvals: { campaign: ApprovalDto; budget: ApprovalDto };
  research: Array<{ id: string; title: string; status: string }>;
}
export interface Proposal {
  id: string;
  kind: 'keywords' | 'negatives' | 'ad';
  source: string;
  status: 'PENDING' | 'READY' | 'APPLIED' | 'REJECTED' | 'FAILED';
  items: Array<Record<string, string>>;
  notes: string[];
  error: string | null;
  createdAt: string;
}
export interface TermDto {
  text: string;
  matchType: string | null;
  currency: string;
  spendMicros: number;
  impressions: number;
  clicks: number;
  conversions: number;
  from: string;
  to: string;
}
export interface AccountTermsDto { keywords: TermDto[]; searchTerms: TermDto[]; note: string; source: string }
export interface ContentDto {
  content: Array<{ id: string; title: string; platform: string; format: string; publishedUrl: string | null }>;
  videos: Array<{ id: string; title: string; kind: 'UGC' | 'REMOTION' }>;
  /** Studio-approved records an objective does not currently approve, with the reason. */
  blocked: Array<{ id: string; reason: string }>;
  websiteUrl: string | null;
}
export type LaunchDto = Omit<MetaLaunchDto, 'versions'> & { versions: { configuration: number; budget: number; keywords: number; ads: number }; available: Record<'configuration' | 'brief' | 'keywords' | 'research' | 'negatives' | 'ads' | 'budget' | 'landing', boolean> };
export interface MeasurementDto {
  /** Results are shown only once a person marked the campaign as created. */
  created: CampaignCreatedMark | null;
  /** Synchronized campaigns found by the name. */
  matched: string[];
  available: Array<{ id: string; name: string; channelType: string | null; status: string; lastSyncedAt: string | null }>;
  linked: string[];
  results: Array<{ campaignId: string; name: string; status: string; accountName: string; currency: string; current: KpiSet; previous: KpiSet | null; range: { from: string; to: string }; previousRange: { from: string; to: string } | null; adGroups: EntityPerformanceRowDto[]; keywords: TermDto[]; searchTerms: TermDto[]; lastSyncedAt: string | null; metricsSyncedAt: string | null }>;
  notes: Array<{ id: string; at: string; observedOn: string | null; by: string | null; note: string; metrics: Record<string, number> | null }>;
  source: string;
  editable: boolean;
}

export const googleKey = (orgId: string, ...parts: unknown[]) => orgKey(orgId, 'google-campaigns', ...parts);

export function useGoogleQuery<T>(path: string | null, options: { refetchInterval?: (data: T | undefined) => number | false } = {}) {
  const { organization } = useWorkspace();
  return useQuery({
    queryKey: googleKey(organization.id, path),
    queryFn: () => apiRequest<T>(`/google-campaigns${path}`, { organizationId: organization.id }),
    enabled: Boolean(path),
    refetchInterval: options.refetchInterval ? (q) => options.refetchInterval!(q.state.data as T | undefined) : false,
  });
}

export const useWorkspacePlan = (objectiveId: string) => useGoogleQuery<WorkspaceDto>(`/${objectiveId}/plan`, { refetchInterval: (d) => (d?.strategyMeta?.status === 'PENDING' ? 2000 : false) });

export function useGoogleOpportunities(qs: string, enabled: boolean) {
  const { organization } = useWorkspace();
  return useQuery({
    queryKey: googleKey(organization.id, 'opportunities', qs),
    queryFn: async () => {
      const { data, meta } = await apiRequestWithMeta<OpportunityList>(`/google-campaigns/opportunities?${qs}`, { organizationId: organization.id });
      return { ...data, pagination: meta?.pagination as PaginationMeta | undefined };
    },
    enabled,
    placeholderData: keepPreviousData,
  });
}

export interface GoogleRequest {
  path: string;
  method: NonNullable<RequestOptions['method']>;
  body?: unknown;
}

export function useGoogleMutation() {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (req: GoogleRequest) => apiRequest<Record<string, unknown> & { objective?: ObjectiveDto }>(`/google-campaigns${req.path}`, { method: req.method, body: req.body, organizationId: organization.id }),
    onSuccess: async (data) => {
      if (data?.objective) queryClient.setQueryData(orgKey(organization.id, 'objectives', 'one', data.objective.id), data.objective);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: googleKey(organization.id) }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'objectives') }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'research') }),
      ]);
    },
  });
}
