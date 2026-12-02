import { Types } from 'mongoose';
import { ContentStudioService } from '../content-studio/content.service';
import { ContentCalendarEntryModel, ContentItemModel, ContentReviewModel, type ContentItem } from '../content-studio/models';
import type { Artifact, ArtifactApprovals } from './artifact-approval';

/** Shared by the objectives whose artifact is a Content Studio item (Blog, LinkedIn). */

const APPROVED: ReadonlyArray<ContentItem['status']> = ['APPROVED', 'SCHEDULED', 'PUBLISHED'];

export const objectiveItem = (org: Types.ObjectId, objectiveId: string) =>
  ContentItemModel.findOne({ organizationId: org, 'objectiveLink.objectiveId': new Types.ObjectId(objectiveId), archivedAt: null }).lean<ContentItem>();

export async function contentArtifact(org: Types.ObjectId, objectiveId: string): Promise<Artifact | null> {
  const item = await objectiveItem(org, objectiveId);
  if (!item) return null;
  const submitted = await ContentReviewModel.findOne({ organizationId: org, contentId: item._id, event: 'SUBMITTED' }).sort({ at: -1, _id: -1 }).lean<{ at: Date }>();
  return { refId: String(item._id), approved: APPROVED.includes(item.status), pending: item.status === 'PENDING_REVIEW', submittedAt: submitted?.at ?? null, published: Boolean(item.publication) };
}

/**
 * What a decision does to the item: nothing ('ignore'), only the objective's record ('record', the item is already
 * approved), or a status change. Sending back approved content makes it need changes; withdrawing never undoes approval.
 */
export function decisionEffect(status: ContentItem['status'], outcome: 'approved' | 'rejected' | 'withdrawn'): ContentItem['status'] | 'record' | 'ignore' {
  if (status === 'PENDING_REVIEW') return outcome === 'approved' ? 'APPROVED' : outcome === 'rejected' ? 'CHANGES_REQUESTED' : 'DRAFT';
  if (outcome === 'approved' && APPROVED.includes(status)) return 'record';
  if (outcome === 'rejected' && (status === 'APPROVED' || status === 'SCHEDULED')) return 'CHANGES_REQUESTED';
  return 'ignore';
}

export const approvalDetail = (status: string, approved: boolean) =>
  `Status: ${status.toLowerCase().replace('_', ' ')}.${!approved && ['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(status) ? ' The objective’s approval no longer covers it: ask for a review again.' : ''}`;

/** Content that is no longer approved leaves the internal calendar. */
export async function leaveCalendar(item: Pick<ContentItem, '_id' | 'organizationId' | 'status'>) {
  if (item.status !== 'SCHEDULED') return;
  await ContentCalendarEntryModel.deleteOne({ organizationId: item.organizationId, contentId: item._id });
  await ContentItemModel.updateOne({ _id: item._id, organizationId: item.organizationId }, { $set: { schedule: null } });
}

let following = false;
/** Reopening, resubmitting or archiving an item in Content Studio updates the objective at once (once per process). */
export function followContentStatus(approvals: ArtifactApprovals) {
  if (following) return;
  following = true;
  ContentStudioService.statusListeners.push(async (actor, item) => {
    if (!item.objectiveLink || !actor.userId) return;
    await approvals.reconcile({ tenant: actor.tenant, userId: actor.userId }, String(item.objectiveLink.objectiveId));
  });
}
