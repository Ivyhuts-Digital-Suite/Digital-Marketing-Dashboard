import type { Types } from 'mongoose';
import { UGC_LIMITS } from '@mp/shared';
import type { UgcBriefInput } from '@mp/validators';
import { Errors } from '../../lib/errors';
import { VideoProjectModel, type UgcBriefRecord, type UgcData, type UgcSceneRecord, type VideoProject } from '../video/models';

const empty = (): UgcData => ({ brief: null, clips: [], clipsUpdatedAt: null, composition: null });

/**
 * Saves the creator brief of a UGC video as a new version. Earlier versions stay in the history (bounded). `expectVersion`
 * makes the write conditional so a stale editor gets a conflict instead of overwriting someone else's change.
 */
export async function saveBrief(org: Types.ObjectId, projectId: Types.ObjectId, input: { brief: UgcBriefInput; source: UgcBriefRecord['source']; reason: string; by: Types.ObjectId | null; expectVersion?: number }): Promise<UgcBriefRecord> {
  const p = await VideoProjectModel.findOne({ _id: projectId, organizationId: org }).lean<VideoProject>();
  if (!p) throw Errors.notFound('Video project');
  const ugc = p.ugc ?? empty();
  const cur = ugc.brief;
  if (input.expectVersion !== undefined && (cur?.version ?? 0) !== input.expectVersion) throw Errors.conflict('The brief changed. Reload and try again.');
  const next: UgcBriefRecord = {
    version: (cur?.version ?? 0) + 1,
    brief: input.brief as unknown as Record<string, unknown>,
    source: input.source,
    updatedAt: new Date(),
    updatedBy: input.by,
    versions: [...(cur?.versions ?? []), { number: (cur?.version ?? 0) + 1, at: new Date(), by: input.by, reason: input.reason, brief: input.brief as unknown as Record<string, unknown> }].slice(-UGC_LIMITS.briefVersionsKept),
  };
  const filter = p.ugc ? { _id: projectId, organizationId: org, 'ugc.brief.version': cur?.version ?? { $exists: false } } : { _id: projectId, organizationId: org, ugc: null };
  const update = p.ugc ? { $set: { 'ugc.brief': next }, $inc: { version: 1 } } : { $set: { ugc: { ...ugc, brief: next } }, $inc: { version: 1 } };
  const written = await VideoProjectModel.findOneAndUpdate(filter, update, { returnDocument: 'after' }).lean<VideoProject>();
  if (!written) throw Errors.conflict('The brief changed. Reload and try again.');
  return next;
}

/** Saves the composition (scenes) as a new version, with bounded history. Uses the project version as the concurrency check. */
export async function saveComposition(org: Types.ObjectId, p: VideoProject, input: { scenes: UgcSceneRecord[]; reason: string; by: Types.ObjectId | null; qa: VideoProject['qa'] }): Promise<VideoProject> {
  const ugc = p.ugc ?? empty();
  const cur = ugc.composition;
  const number = (cur?.version ?? 0) + 1;
  const composition = {
    version: number,
    scenes: input.scenes,
    updatedAt: new Date(),
    updatedBy: input.by,
    versions: [...(cur?.versions ?? []), { number, at: new Date(), by: input.by, reason: input.reason, scenes: input.scenes }].slice(-UGC_LIMITS.compositionVersionsKept),
  };
  const set = p.ugc ? { 'ugc.composition': composition, qa: input.qa, status: 'PLANNED' } : { ugc: { ...ugc, composition }, qa: input.qa, status: 'PLANNED' };
  const r = await VideoProjectModel.findOneAndUpdate({ _id: p._id, organizationId: org, version: p.version }, { $set: set, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<VideoProject>();
  if (!r) throw Errors.conflict('The video changed. Reload and try again.');
  return r;
}
