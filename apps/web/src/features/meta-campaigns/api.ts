'use client';

import type { CampaignCreatedMark } from '@mp/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Confidence, CreativeReadiness, MetaAudience, MetaBudget, MetaCheck, MetaConfiguration, MetaCreative, MetaForecastLine, MetaHistory, MetaRunLocation, MetaStrategy } from '@mp/shared';
import type { EntityPerformanceRowDto, KpiSet, ObjectiveDto, PaginationMeta } from '@mp/types';
import { apiRequest, apiRequestWithMeta, type RequestOptions } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';

/** Response shapes of /api/v1/meta-campaigns (kept next to the hooks that use them). */
export interface OpportunityDto {
  id: string;
  title: string;
  topic: string;
  campaignType: string;
  objective: string;
  funnel: string;
  country: string | null;
  city: string | null;
  university: string | null;
  runIn?: MetaRunLocation[];
  allListings?: boolean;
  audience: string;
  segment: string;
  intake: { name: string; kindLabel: string; window: string } | null;
  suggestion: string;
  rationale: string;
  evidence: Array<{ label: string; kind: string; note: string; url: string | null }>;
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
export type ApprovalStatus = 'NONE' | 'REQUESTED' | 'APPROVED' | 'STALE' | 'REJECTED';
export interface ApprovalDto {
  status: ApprovalStatus;
  record: { version: number; requestedAt: string; requestedBy: string; decidedAt: string | null; approverName: string | null; comment: string | null; snapshot: Record<string, unknown>; acknowledgedBy: string[] } | null;
}
export interface WorkspaceDto {
  editable: boolean;
  locked: boolean;
  canApproveBudget: boolean;
  userId: string;
  strategy: (Part<MetaStrategy> & { source: string; evidence: Array<{ kind: string; label: string; url: string | null; sessionId: string }> }) | null;
  strategyMeta: { status?: string; error?: string; section?: string | null } | null;
  audiences: Part<MetaAudience[]> | null;
  budget: Part<MetaBudget> | null;
  creatives: Part<MetaCreative[]> | null;
  configuration: Part<MetaConfiguration> | null;
  budgetSummary: { totalMinor: number | null; days: number | null; allocations: Array<{ key: string; name: string; sharePct: number; amountMinor: number }>; scenarios: Array<{ name: string; budgetType: string; amount: number; days: number; totalMinor: number }>; checks: MetaCheck[] } | null;
  history: MetaHistory | null;
  forecast: MetaForecastLine[] | null;
  scenarioForecasts: Array<{ name: string; lines: MetaForecastLine[] }>;
  checks: MetaCheck[];
  summary: { blockers: number; warnings: number };
  readiness: CreativeReadiness[];
  accounts: Array<{ id: string; name: string; currency: string | null; testAccount: boolean; lastPerformanceSyncAt: string | null }>;
  approvals: { campaign: ApprovalDto; budget: ApprovalDto };
  research: Array<{ id: string; title: string; status: string }>;
}
export interface AssetsDto {
  content: Array<{ id: string; title: string; status: string; platform: string; format: string; images: number }>;
  videos: Array<{ id: string; title: string; kind: 'UGC' | 'REMOTION' }>;
  /** Studio-approved records an objective does not currently approve, with the reason. */
  blocked: Array<{ id: string; reason: string }>;
}
export interface LaunchDto {
  ready: boolean;
  items: MetaCheck[];
  preparation: { at: string; byName: string | null; note: string | null; configurationVersion: number; budgetVersion: number; current: boolean } | null;
  history: Array<{ at: string; byName: string | null; configurationVersion: number; budgetVersion: number }>;
  approvals: { campaign: ApprovalDto; budget: ApprovalDto };
  versions: { configuration: number; budget: number };
  canRecord: boolean;
  created: CampaignCreatedMark | null;
  campaignName: string;
  notice: string;
}
export interface MeasurementDto {
  /** Results are shown only once a person marked the campaign as created. */
  created: CampaignCreatedMark | null;
  /** Synchronized campaigns found by the name. */
  matched: string[];
  available: Array<{ id: string; name: string; objective: string | null; status: string; lastSyncedAt: string | null }>;
  linked: string[];
  results: Array<{ campaignId: string; name: string; status: string; objective: string | null; accountName: string; currency: string; current: KpiSet; previous: KpiSet | null; range: { from: string; to: string }; previousRange: { from: string; to: string } | null; adSets: EntityPerformanceRowDto[]; ads: EntityPerformanceRowDto[]; lastSyncedAt: string | null; metricsSyncedAt: string | null }>;
  notes: Array<{ id: string; at: string; observedOn: string | null; by: string | null; note: string; metrics: Record<string, number> | null }>;
  source: string;
  editable: boolean;
}

export interface StatusDto {
  items: Array<{ objectiveId: string; campaign: ApprovalStatus; budget: ApprovalStatus; launch: 'NOT_READY' | 'READY' | 'PREPARED' }>;
}

const mkey = (orgId: string, ...parts: unknown[]) => orgKey(orgId, 'meta-campaigns', ...parts);

export function useMetaQuery<T>(path: string | null, options: { refetchInterval?: number | false | ((data: T | undefined) => number | false) } = {}) {
  const { organization } = useWorkspace();
  return useQuery({
    queryKey: mkey(organization.id, path),
    queryFn: () => apiRequest<T>(`/meta-campaigns${path}`, { organizationId: organization.id }),
    enabled: Boolean(path),
    refetchInterval: options.refetchInterval ? (q) => (typeof options.refetchInterval === 'function' ? options.refetchInterval(q.state.data as T | undefined) : options.refetchInterval || false) : false,
  });
}

export const useWorkspacePlan = (objectiveId: string) => useMetaQuery<WorkspaceDto>(`/${objectiveId}/plan`, { refetchInterval: (d) => (d?.strategyMeta?.status === 'PENDING' ? 2000 : false) });

export function useMetaOpportunities(qs: string, enabled: boolean) {
  const { organization } = useWorkspace();
  return useQuery({
    queryKey: mkey(organization.id, 'opportunities', qs),
    queryFn: async () => {
      const { data, meta } = await apiRequestWithMeta<OpportunityList>(`/meta-campaigns/opportunities?${qs}`, { organizationId: organization.id });
      return { ...data, pagination: meta?.pagination as PaginationMeta | undefined };
    },
    enabled,
    placeholderData: keepPreviousData,
  });
}

export interface MetaRequest {
  path: string;
  method: NonNullable<RequestOptions['method']>;
  body?: unknown;
}

export function useMetaMutation() {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (req: MetaRequest) => apiRequest<Record<string, unknown> & { objective?: ObjectiveDto }>(`/meta-campaigns${req.path}`, { method: req.method, body: req.body, organizationId: organization.id }),
    onSuccess: async (data) => {
      if (data?.objective) queryClient.setQueryData(orgKey(organization.id, 'objectives', 'one', data.objective.id), data.objective);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: mkey(organization.id) }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'objectives') }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'research') }),
      ]);
    },
  });
}
