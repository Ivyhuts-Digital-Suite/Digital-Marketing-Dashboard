import type { Types } from 'mongoose';
import { VIDEO_OBJECTIVE_LIMITS } from '@mp/shared';
import { Errors } from '../../lib/errors';
import { VideoProjectModel, type ScriptSection, type VideoProject, type VideoScript } from '../video/models';

/**
 * Saves the script of a video project as a new version. The previous sections are kept in the history
 * (newest last, bounded), so any revision can be compared or restored. `expectVersion` makes the write
 * conditional: a stale editor gets a conflict instead of silently overwriting someone else's change.
 */
export async function saveScript(
  org: Types.ObjectId,
  projectId: Types.ObjectId,
  input: { sections: ScriptSection[]; caption?: string; source: VideoScript['source']; reason: string; by: Types.ObjectId | null; expectVersion?: number },
): Promise<VideoScript> {
  const p = await VideoProjectModel.findOne({ _id: projectId, organizationId: org }).lean<VideoProject>();
  if (!p) throw Errors.notFound('Video project');
  const current = p.script;
  if (input.expectVersion !== undefined && (current?.version ?? 0) !== input.expectVersion) throw Errors.conflict('The script changed. Reload and try again.');
  const next: VideoScript = {
    version: (current?.version ?? 0) + 1,
    sections: input.sections,
    caption: input.caption ?? current?.caption ?? '',
    source: input.source,
    updatedAt: new Date(),
    updatedBy: input.by,
    versions: [...(current?.versions ?? []), { number: (current?.version ?? 0) + 1, at: new Date(), by: input.by, reason: input.reason, sections: input.sections }].slice(-VIDEO_OBJECTIVE_LIMITS.scriptVersionsKept),
  };
  const written = await VideoProjectModel.findOneAndUpdate({ _id: projectId, organizationId: org, 'script.version': current?.version ?? { $exists: false } }, { $set: { script: next }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<VideoProject>();
  if (!written) throw Errors.conflict('The script changed. Reload and try again.');
  return next;
}
