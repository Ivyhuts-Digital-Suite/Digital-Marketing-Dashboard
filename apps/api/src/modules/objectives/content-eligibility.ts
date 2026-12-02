import { Types } from 'mongoose';
import { OBJECTIVE_APPROVAL_REQUIREMENTS, REQUIREMENTS_FROM_VERSION, type ObjectiveType } from '@mp/shared';
import { ContentStudioService } from '../content-studio/content.service';
import { videoArtifact } from '../remotion/artifact';
import { VideoProjectModel, type VideoProject } from '../video/models';
import { artifactApprovalState, type Artifact } from './artifact-approval';
import { contentArtifact } from './content-artifact';
import { ObjectiveInstanceModel, type ObjectiveInstance } from './models';

/**
 * The boundary between the two content approvals.
 *
 * - Studio approval (Content Studio, Video production) approves a record in its studio.
 * - Objective approval approves that record for the objective that made it.
 *
 * Content made inside a content objective may be published, scheduled or used by a campaign only while BOTH hold. Content
 * made in a studio on its own has no objective, so its studio approval is the approval. Using approved content elsewhere
 * never copies an approval: a campaign has its own campaign and budget approvals, and neither approves the content.
 */
export interface SourceAuthorization {
  /** The objective the content belongs to. */
  objective: { id: string; type: ObjectiveType; title: string } | null;
  eligible: boolean;
  /** Why it cannot be used, in words a person can act on. */
  reason: string | null;
}

export interface Linked {
  _id: Types.ObjectId;
  title: string;
  objectiveLink?: { objectiveId: Types.ObjectId } | null;
}

const CONTENT_TYPES: readonly ObjectiveType[] = ['BLOG', 'LINKEDIN_CONTENT'];
const VIDEO_TYPES: readonly ObjectiveType[] = ['REMOTION_VIDEO', 'UGC_VIDEO'];

const WHY: Record<string, string> = {
  NOT_APPROVED: 'has not been approved in that objective',
  PENDING: 'is waiting for review in that objective',
  REJECTED: 'was sent back in that objective’s review',
  OUTDATED: 'no longer has a current approval in that objective',
};

/**
 * For each record that belongs to a content objective, whether the objective's approval covers it right now. Records with
 * no entry need nothing beyond their studio approval.
 */
export async function sourceAuthorizations(org: Types.ObjectId, records: Linked[]): Promise<Map<string, SourceAuthorization>> {
  const out = new Map<string, SourceAuthorization>();
  const linked = records.filter((r) => r.objectiveLink?.objectiveId);
  if (!linked.length) return out;
  const ids = [...new Set(linked.map((r) => String(r.objectiveLink!.objectiveId)))].map((x) => new Types.ObjectId(x));
  const objectives = await ObjectiveInstanceModel.find({ organizationId: org, _id: { $in: ids } }, { type: 1, title: 1, status: 1, workflow: 1, deliverables: 1 }).lean<ObjectiveInstance[]>();
  const checked = new Map<string, { state: string; artifact: Artifact | null; libraryItemId: string | null }>();
  for (const record of linked) {
    const objectiveId = String(record.objectiveLink!.objectiveId);
    const o = objectives.find((x) => String(x._id) === objectiveId);
    if (!o) {
      out.set(String(record._id), { objective: null, eligible: false, reason: `“${record.title}” belongs to an objective that cannot be found, so its approval cannot be confirmed.` });
      continue;
    }
    const video = VIDEO_TYPES.includes(o.type);
    // Older workflows and objectives that are not about content never held an approval of this record.
    if ((!video && !CONTENT_TYPES.includes(o.type)) || o.workflow.version < REQUIREMENTS_FROM_VERSION) continue;
    const objective = { id: objectiveId, type: o.type, title: o.title };
    const refuse = (why: string) => out.set(String(record._id), { objective, eligible: false, reason: `“${record.title}” belongs to the objective “${o.title}” and ${why}.` });
    if (o.status === 'CANCELLED') {
      refuse('that objective was cancelled');
      continue;
    }
    let entry = checked.get(objectiveId);
    if (!entry) {
      const project = video ? await VideoProjectModel.findOne({ organizationId: org, 'objectiveLink.objectiveId': o._id }).lean<VideoProject>() : null;
      const artifact = video ? videoArtifact(project) : await contentArtifact(org, objectiveId);
      const kind = OBJECTIVE_APPROVAL_REQUIREMENTS[o.type][0]!.kind!;
      const deliverables = o.deliverables.map((d) => ({ id: d.id, kind: d.kind, approval: d.approval, ref: d.ref }));
      entry = { state: await artifactApprovalState(org, objectiveId, deliverables, kind, artifact), artifact, libraryItemId: project?.libraryItemId ? String(project.libraryItemId) : null };
      checked.set(objectiveId, entry);
    }
    // The record asked about must be the one approved (for a video, its project or its one library entry).
    const isArtifact = entry.artifact?.refId === String(record._id) || entry.libraryItemId === String(record._id);
    if (!isArtifact) refuse('is not the deliverable that objective approves');
    else if (entry.state !== 'APPROVED') refuse(WHY[entry.state] ?? WHY.NOT_APPROVED!);
    else out.set(String(record._id), { objective, eligible: true, reason: null });
  }
  return out;
}

/** Content Studio keeps its own approval, but cannot schedule or record publication of objective content without the objective's. */
export function enforceSourceApprovalInStudio() {
  ContentStudioService.sourceAuthorization = async (org, item) => (await sourceAuthorizations(org, [item])).get(String(item._id)) ?? null;
}
