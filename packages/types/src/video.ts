import type { VideoAssetSource, VideoCameraMove, VideoClaimStatus, VideoProjectStatus, VideoSceneKind, VideoShotType, VideoSopPolicy } from '@mp/shared';
import type { ContextSourceDto } from './content';
import type { IsoDate } from './domain';

export interface VideoSopDto {
  id: string;
  name: string;
  isDefault: boolean;
  format: { width: number; height: number; fps: number };
  durationRange: { min: number; max: number };
  structure: string[];
  rules: string[];
  bannedElements: string[];
  captionMaxCharsPerLine: number;
  safeArea: { top: number; bottom: number; sides: number };
  brand: { name: string; primary: string; secondary: string; text: string; background: string; fontFamily: string };
  sourceNote: string | null;
  policy: VideoSopPolicy | null;
  document: { fileName: string; sha256: string; sizeBytes: number; uploadedAt: IsoDate; contentCheck: 'MATCHED' | 'NOT_CONFIRMED'; contentCheckNote: string } | null;
  version: number;
}

export interface VideoSceneDto {
  id: string;
  section: string;
  kind: VideoSceneKind;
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
  framing: VideoShotType;
  camera: VideoCameraMove;
  background: string;
  grade: string;
  graphic: string;
  sound: string;
  transition: string;
  claim: string;
}

export interface VideoQaCheckDto {
  rule: string;
  passed: boolean;
  severity: 'BLOCKER' | 'WARNING';
  detail: string;
}

export interface VideoRenderDto {
  index: number;
  status: 'RENDERING' | 'SUCCEEDED' | 'FAILED';
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  fileUrl: string | null;
  meta: { durationInSeconds: number; width: number | null; height: number | null; fps: number | null; codec: string | null; sizeBytes: number } | null;
  problems: string[];
  error: string | null;
}

export interface VideoProjectDto {
  id: string;
  title: string;
  topic: string;
  objective: string;
  audience: string | null;
  status: VideoProjectStatus;
  sop: { id: string; name: string } | null;
  brief: { id: string; title: string } | null;
  strategyId: string | null;
  plan: {
    concept: string;
    productConnection: string;
    researchLog: Array<{ fact: string; sourceIds: string[]; source: string | null; url: string | null; publisher: string | null; publishedAt: string | null; accessedAt: string; status: VideoClaimStatus; qualification: string; plannedUse: string }>;
    scenes: VideoSceneDto[];
    assetInventory: Array<{ need: string; type: string; source: VideoAssetSource; status: 'NEEDED' | 'AVAILABLE'; license: string }>;
    narrationScript: string;
    renderInstructions: string[];
    totalSeconds: number;
  } | null;
  evidence: ContextSourceDto[];
  qa: VideoQaCheckDto[];
  /** SOP production phases with their state (the SOP's workflow). Null when the SOP defines none. */
  workflow: VideoWorkflowStepDto[] | null;
  /** The SOP's QA checklist the reviewer must confirm before approval (null = the generic three-point confirmation). */
  qaChecklist: Array<{ group: string; items: string[] }> | null;
  generation: { taskId: string | null; provider: string | null; model: string | null; generatedAt: IsoDate | null; error: string | null } | null;
  renders: VideoRenderDto[];
  review: Array<{ action: string; note: string | null; by: { id: string; name: string } | null; at: IsoDate; checklist: string[] }>;
  owner: { id: string; name: string } | null;
  version: number;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  allowed: { plan: boolean; edit: boolean; render: boolean; submit: boolean; review: boolean };
  capabilities: { planning: { available: boolean; reason: string | null }; rendering: { available: boolean; reason: string | null } };
}

export interface VideoWorkflowStepDto {
  id: string;
  label: string;
  description: string;
  automated: boolean;
  status: 'DONE' | 'PENDING' | 'ATTENTION' | 'BLOCKED' | 'RUNNING' | 'MANUAL';
  note: string | null;
}

export interface VideoProjectListItemDto {
  id: string;
  title: string;
  status: VideoProjectStatus;
  sopName: string | null;
  totalSeconds: number | null;
  blockers: number;
  hasVideo: boolean;
  updatedAt: IsoDate;
}
