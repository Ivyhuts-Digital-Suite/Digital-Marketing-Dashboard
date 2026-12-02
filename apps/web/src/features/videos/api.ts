'use client';

import { createContext, useContext } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Confidence, VideoScriptAction } from '@mp/shared';
import type { ObjectiveDto, PaginationMeta } from '@mp/types';
import { apiRequest, apiRequestWithMeta, type RequestOptions } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';
import type { RunLocation } from '@mp/shared';

/** Response shapes of /api/v1/remotion (kept next to the hooks that use them). */
export interface VideoTarget {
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
export interface VideoOpportunityDto {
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
  intake: { name: string; kindLabel: string; window: string; estimated?: boolean; sourceUrl?: string | null } | null;
  format: string;
  hook: string;
  angle: string;
  cta: string;
  rationale: string;
  ivyhutsRelevance: { available: boolean; note: string; metrics?: Array<{ label: string; value: string }> } | null;
  competitorObservations: { status: 'OBSERVED' | 'NONE_FOUND' | 'UNKNOWN'; note: string; ads: Array<{ competitor: string; headline: string | null; cta: string | null; format: string | null; destination: string | null }> };
  evidence: OpportunityEvidence[];
  creatorType?: string | null;
  message?: string | null;
  libraryOverlap: Array<{ kind: 'CONTENT' | 'VIDEO'; id: string; title: string; status: string }>;
  researchSessionIds: string[];
  support: Confidence;
  supportScore: number;
  unavailable: string[];
  generatedAt: string;
  status: 'NEW' | 'SAVED' | 'DISMISSED';
  objectiveId: string | null;
  batchId: string;
  target: VideoTarget;
}
export interface VideoOpportunityList {
  items: VideoOpportunityDto[];
  batchId: string | null;
  batches: Array<{ id: string; generatedAt: string; count: number; target: VideoTarget }>;
}
export interface ScriptSection {
  id: string;
  section: string;
  voiceover: string;
  onScreenText: string;
  durationSec: number;
  sourceIds: string[];
  note: string;
}
export interface ScriptFlag {
  code: string;
  severity: 'BLOCKER' | 'WARNING';
  message: string;
}
export interface ScriptDto {
  script: { version: number; sections: ScriptSection[]; caption: string; source: 'ai' | 'manual' | 'ai-edited'; updatedAt: string } | null;
  analysis: {
    sections: Array<{ id: string; words: number; estimateSec: number; flags: ScriptFlag[] }>;
    totalSec: number;
    estimatedVoiceoverSec: number;
    flags: ScriptFlag[];
    structure: { missing: string[]; outOfOrder: boolean };
    sop: { min: number; max: number; within: boolean };
    note: string;
  } | null;
  evidence: Array<{ id: string; kind: 'source' | 'finding'; label: string; url: string | null; findingKind: string | null }>;
  versions: Array<{ number: number; at: string; reason: string; sections: ScriptSection[] }>;
  editable: boolean;
}
export interface SuggestionDto {
  id: string;
  action: VideoScriptAction | 'scene' | 'brief' | 'brief_section';
  target: string;
  instruction: string | null;
  tone: string | null;
  selection: string | null;
  original: string;
  basedOnVersion: number;
  status: 'PENDING' | 'READY' | 'FAILED' | 'APPLIED' | 'REJECTED';
  result: {
    text: string | null;
    onScreenText: string | null;
    alternatives: string[];
    sections: Array<{ section: string; voiceover: string; onScreenText: string; durationSec: number; sourceIds: string[]; note: string }> | null;
    caption: string | null;
    scene: Record<string, string> | null;
    notes: string[];
    warnings: string[];
  } | null;
  error: string | null;
  createdAt: string;
}
export interface PlanScene {
  id: string;
  section: string;
  kind: string;
  durationSec: number;
  heading: string;
  body: string;
  items: string[];
  data: Array<{ label: string; value: number }>;
  caption: string;
  visual: string;
  narration: string;
  sourceIds: string[];
  source: string | null;
  framing: string;
  camera: string;
  background: string;
  grade: string;
  graphic: string;
  sound: string;
  transition: string;
  claim: string;
  typography?: string;
  motion?: string;
  cta?: string;
  imageAssetId?: string | null;
}
export interface RenderDto {
  index: number;
  status: 'RENDERING' | 'SUCCEEDED' | 'FAILED';
  startedAt: string;
  finishedAt: string | null;
  fileUrl: string | null;
  meta: { durationInSeconds: number; width: number | null; height: number | null; fps: number | null; codec: string | null; sizeBytes: number } | null;
  problems: string[];
  error: string | null;
}
export interface VideoProjectView {
  id: string;
  title: string;
  status: string;
  version: number;
  scriptVersion: number;
  qaConfirmed?: string[];
  objectiveId: string;
  libraryItemId: string | null;
  compositionId: string;
  editable: boolean;
  plan: { concept: string; productConnection: string; scenes: PlanScene[]; totalSeconds: number; researchLog: Array<{ fact: string; sourceIds: string[]; status: string; url: string | null }>; assetInventory: Array<{ need: string; type: string; source: string; status: string; license: string }> } | null;
  qa: Array<{ rule: string; passed: boolean; severity: 'BLOCKER' | 'WARNING'; detail: string }>;
  qaChecklist: Array<{ group: string; items: string[] }> | null;
  renders: RenderDto[];
  review: Array<{ action: string; note: string | null; by: { name: string } | null; at: string; checklist: string[] }>;
  assets: Array<{ id: string; fileName: string; contentType: string; sizeBytes: number; source: string; license: string; fileUrl: string }>;
  timing: { totalSec: number; targetSec: number | null; deltaPct: number | null; sop: { min: number; max: number; within: boolean }; tight: Array<{ id: string; narrationSec: number; durationSec: number }>; reconciled: boolean } | null;
  format: { width: number; height: number; fps: number; aspect: string; brand: { name: string; primary: string; secondary: string; text: string; background: string; fontFamily: string }; safeArea: { top: number; bottom: number; sides: number } } | null;
  allowed: { plan: boolean; edit: boolean; render: boolean; submit: boolean; review: boolean };
  capabilities: { planning: { available: boolean; reason: string | null }; rendering: { available: boolean; reason: string | null } };
  generation: { error: string | null } | null;
}
export interface ProductionDto {
  composition: { id: string; label: string; aspect: string; description: string; sceneKinds: string[] };
  compositions: Array<{ id: string; label: string; aspect: string }>;
  format: { width: number; height: number; fps: number; source: string } | null;
  checks: Array<{ id: string; label: string; ok: boolean; severity: 'BLOCKER' | 'WARNING'; detail: string }>;
  canRender: boolean;
  capability: { available: boolean; reason: string | null };
  renders: RenderDto[];
  status: string | null;
  monthlyLimit: number;
  notApplied?: string[];
}
export interface PublishingDto {
  projectId: string;
  status: string;
  allowed: Record<string, boolean>;
  prep: { destination: string; caption: string; description: string; cta: string; hashtags: string[]; thumbnailAssetId: string | null; scheduledDate: string | null; renderIndex: number | null; updatedAt: string | null };
  destinations: Record<string, { label: string; captionMax: number; hashtagsMax: number }>;
  checks: Array<{ id: string; label: string; ok: boolean; detail: string }>;
  integration: { available: boolean; reason: string; setupPath: string | null };
  renders: RenderDto[];
  assets: Array<{ id: string; fileName: string; fileUrl: string }>;
  publications: Array<{ destination: string; url: string | null; publishedAt: string | null; note: string | null; recordedAt: string; by: string | null }>;
  history: Array<{ event: string; at: string; note: string | null }>;
}
export interface MeasurementDto {
  publication: { destination: string; url: string | null; publishedAt: string | null } | null;
  analytics: { available: boolean; reason: string; requires: string[]; setupPath: string };
  entries: Array<{ id: string; at: string; observedOn: string | null; by: string | null; note: string; metrics: Record<string, number> | null; source: string }>;
}

const vkey = (orgId: string, ...parts: unknown[]) => orgKey(orgId, 'remotion', ...parts);

/** Which objective API the shared surfaces talk to: the organic Remotion one (default), UGC, or LinkedIn, Meta and Google campaigns (research only). */
export const ApiBaseContext = createContext<'/remotion' | '/ugc' | '/linkedin' | '/meta-campaigns' | '/google-campaigns'>('/remotion');
export const useApiBase = () => useContext(ApiBaseContext);

export function useRemotionQuery<T>(path: string | null, options: { refetchInterval?: number | false | ((data: T | undefined) => number | false) } = {}) {
  const { organization } = useWorkspace();
  const base = useApiBase();
  return useQuery({
    queryKey: vkey(organization.id, base, path),
    queryFn: () => apiRequest<T>(`${base}${path}`, { organizationId: organization.id }),
    enabled: Boolean(path),
    refetchInterval: options.refetchInterval ? (q) => (typeof options.refetchInterval === 'function' ? options.refetchInterval(q.state.data as T | undefined) : options.refetchInterval || false) : false,
  });
}

export function useVideoOpportunities(qs: string, enabled: boolean) {
  const { organization } = useWorkspace();
  const base = useApiBase();
  return useQuery({
    queryKey: vkey(organization.id, base, 'opportunities', qs),
    queryFn: async () => {
      const { data, meta } = await apiRequestWithMeta<VideoOpportunityList>(`${base}/opportunities?${qs}`, { organizationId: organization.id });
      return { ...data, pagination: meta?.pagination as PaginationMeta | undefined };
    },
    enabled,
    placeholderData: keepPreviousData,
  });
}

export interface RemotionRequest {
  path: string;
  method: NonNullable<RequestOptions['method']>;
  body?: unknown;
  file?: RequestOptions['file'];
}

/**
 * One mutation for every video-objective operation. These actions change the objective, the video project,
 * research and the library entry, so those views refresh afterwards; a returned objective replaces its cached copy.
 */
export function useRemotionMutation() {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  const base = useApiBase();
  return useMutation({
    mutationFn: (req: RemotionRequest) => apiRequest<Record<string, unknown> & { objective?: ObjectiveDto }>(`${base}${req.path}`, { method: req.method, body: req.body, file: req.file, organizationId: organization.id }),
    onSuccess: async (data) => {
      if (data?.objective) queryClient.setQueryData(orgKey(organization.id, 'objectives', 'one', data.objective.id), data.objective);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: vkey(organization.id) }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'objectives') }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'research') }),
        queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'content-studio') }),
      ]);
    },
  });
}
