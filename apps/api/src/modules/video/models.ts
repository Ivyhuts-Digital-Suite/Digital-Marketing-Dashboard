import { model, Schema, type Types } from 'mongoose';
import { VIDEO_PROJECT_STATUSES, type VideoAssetSource, type VideoCameraMove, type VideoClaimStatus, type VideoProjectStatus, type VideoSceneKind, type VideoShotType, type VideoSopPolicy } from '@mp/shared';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';
import { sourceSchema, type StoredSource } from '../content-studio/models';

/** An organization's video production SOP. Rules are data; nothing is applied globally. */
export interface VideoSop {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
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
  /** Enforceable policy (tagline, palette, claim rules, workflow, QA checklist). Null = the basic SOP fields only. */
  policy: VideoSopPolicy | null;
  /** The SOP's source document (for example the PDF), stored unchanged with its checksum. */
  document: { fileName: string; sha256: string; sizeBytes: number; storageKey: string; uploadedAt: Date; uploadedBy: Types.ObjectId | null; contentCheck: 'MATCHED' | 'NOT_CONFIRMED'; contentCheckNote: string } | null;
  createdBy: Types.ObjectId;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const sopSchema = createSchema<VideoSop>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    name: { type: String, required: true, maxlength: 120 },
    isDefault: { type: Boolean, default: false },
    format: { type: new Schema({ width: Number, height: Number, fps: Number }, { _id: false }), required: true },
    durationRange: { type: new Schema({ min: Number, max: Number }, { _id: false }), required: true },
    structure: { type: [String], default: [] },
    rules: { type: [String], default: [] },
    bannedElements: { type: [String], default: [] },
    captionMaxCharsPerLine: { type: Number, default: 32 },
    safeArea: { type: new Schema({ top: Number, bottom: Number, sides: Number }, { _id: false }), required: true },
    brand: { type: new Schema({ name: String, primary: String, secondary: String, text: String, background: String, fontFamily: String }, { _id: false }), required: true },
    sourceNote: { type: String, default: null },
    policy: { type: Schema.Types.Mixed, default: null },
    document: { type: Schema.Types.Mixed, default: null },
    createdBy: { type: Schema.Types.ObjectId, required: true },
    version: { type: Number, default: 0 },
  },
  { minimize: false },
);
sopSchema.plugin(tenantGuardPlugin);
sopSchema.index({ organizationId: 1, name: 1 }, { unique: true });
export const VideoSopModel = model<VideoSop>('VideoSop', sopSchema);

export interface PlanScene {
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
  /** Context ids (C1…) supporting facts or figures in this scene. */
  sourceIds: string[];
  source: string | null;
  /** Shot planning fields (SOP storyboard phase). */
  framing: VideoShotType;
  camera: VideoCameraMove;
  background: string;
  grade: string;
  graphic: string;
  sound: string;
  transition: string;
  /** The claim this shot makes, if any (kept next to its source for review). */
  claim: string;
}

export interface VideoPlan {
  concept: string;
  productConnection: string;
  researchLog: Array<{
    fact: string;
    sourceIds: string[];
    source: string | null;
    url: string | null;
    publisher: string | null;
    publishedAt: string | null;
    accessedAt: string;
    status: VideoClaimStatus;
    qualification: string;
    plannedUse: string;
  }>;
  scenes: PlanScene[];
  assetInventory: Array<{ need: string; type: string; source: VideoAssetSource; status: 'NEEDED' | 'AVAILABLE'; license: string }>;
  narrationScript: string;
  renderInstructions: string[];
}

export interface QaCheck {
  rule: string;
  passed: boolean;
  severity: 'BLOCKER' | 'WARNING';
  detail: string;
}

export interface VideoRender {
  status: 'RENDERING' | 'SUCCEEDED' | 'FAILED';
  startedAt: Date;
  finishedAt: Date | null;
  storageKey: string | null;
  meta: { durationInSeconds: number; width: number | null; height: number | null; fps: number | null; codec: string | null; sizeBytes: number } | null;
  problems: string[];
  error: string | null;
  requestedBy: Types.ObjectId;
}

export interface VideoProject {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  title: string;
  topic: string;
  objective: string;
  audience: string | null;
  sopId: Types.ObjectId;
  /** SOP as it was when the plan was made (later SOP edits do not rewrite history). */
  sopSnapshot: Omit<VideoSop, '_id' | 'organizationId' | 'createdBy' | 'createdAt' | 'updatedAt' | 'isDefault'> | null;
  briefId: Types.ObjectId | null;
  strategyId: Types.ObjectId | null;
  status: VideoProjectStatus;
  plan: VideoPlan | null;
  evidence: StoredSource[];
  qa: QaCheck[];
  generation: { taskId: Types.ObjectId | null; provider: string | null; model: string | null; generatedAt: Date | null; error: string | null } | null;
  renders: VideoRender[];
  review: Array<{ action: string; note: string | null; by: Types.ObjectId | null; at: Date; checklist: string[] }>;
  ownerId: Types.ObjectId;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const projectSchema = createSchema<VideoProject>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    title: { type: String, required: true, maxlength: 200 },
    topic: { type: String, required: true, maxlength: 500 },
    objective: { type: String, required: true, maxlength: 500 },
    audience: { type: String, default: null, maxlength: 500 },
    sopId: { type: Schema.Types.ObjectId, required: true },
    sopSnapshot: { type: Schema.Types.Mixed, default: null },
    briefId: { type: Schema.Types.ObjectId, default: null },
    strategyId: { type: Schema.Types.ObjectId, default: null },
    status: { type: String, enum: VIDEO_PROJECT_STATUSES, default: 'DRAFT' },
    plan: { type: Schema.Types.Mixed, default: null },
    evidence: { type: [sourceSchema], default: [] },
    qa: { type: Schema.Types.Mixed, default: () => [] },
    generation: { type: Schema.Types.Mixed, default: null },
    renders: { type: Schema.Types.Mixed, default: () => [] },
    review: { type: Schema.Types.Mixed, default: () => [] },
    ownerId: { type: Schema.Types.ObjectId, required: true },
    version: { type: Number, default: 0 },
  },
  { minimize: false },
);
projectSchema.plugin(tenantGuardPlugin);
projectSchema.index({ organizationId: 1, updatedAt: -1 });
projectSchema.index({ organizationId: 1, status: 1 });
export const VideoProjectModel = model<VideoProject>('VideoProject', projectSchema);
