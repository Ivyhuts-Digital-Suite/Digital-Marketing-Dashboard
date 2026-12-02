import { Types } from 'mongoose';
import { latestWorkflow } from '@mp/shared';
import { ContentAssetModel, ContentItemModel, ContentReviewModel } from '../../src/modules/content-studio/models';
import * as engine from '../../src/modules/objectives/engine';
import { ObjectiveInstanceModel, ObjectiveReviewModel } from '../../src/modules/objectives/models';

/**
 * A Content-Studio-approved article that belongs to a blog objective, with two generated images. It is stored directly:
 * the real review flow behind the same records is covered by the blog approval tests. Titles say they are synthetic.
 */
export async function sourceArticle(organizationId: string, title = 'SYNTHETIC objective article') {
  const org = new Types.ObjectId(organizationId);
  const user = new Types.ObjectId();
  const def = latestWorkflow('BLOG');
  const itemId = new Types.ObjectId();
  const deliverableId = 'srcdeliver01';
  const submittedAt = new Date(Date.now() - 60_000);
  await ContentItemModel.collection.insertOne({ _id: itemId, organizationId: org, type: 'BLOG', platform: 'BLOG', format: 'BLOG_ARTICLE', purpose: 'EDUCATIONAL', title, status: 'APPROVED', body: {}, tags: [], searchText: title.toLowerCase(), language: 'en', wordCount: 120, version: 1, archivedAt: null, publication: null, createdBy: user, ownerId: user, createdAt: new Date(), updatedAt: new Date() });
  const objective = await ObjectiveInstanceModel.create({
    organizationId: org, type: 'BLOG', title: `Objective: ${title}`, workflow: { key: def.key, version: def.version, label: def.label }, status: 'IN_PROGRESS', steps: engine.initialSteps(def), currentStepId: 'review', evidence: [],
    deliverables: [{ id: deliverableId, kind: 'BLOG_ARTICLE', title, stepId: 'creation', ref: { model: 'ContentItem', refId: itemId, url: null }, approval: 'NONE', createdBy: user, createdAt: new Date() }],
    progress: { completedSteps: 0, totalSteps: def.steps.length, requiredCompleted: 0, requiredTotal: 0, percent: 0, needsReview: 0 }, pendingReviews: 0, createdBy: user,
  });
  await ContentItemModel.updateOne({ _id: itemId, organizationId: org }, { $set: { objectiveLink: { objectiveId: objective._id, stepId: 'creation' } } });
  await ContentReviewModel.create({ organizationId: org, contentId: itemId, event: 'SUBMITTED', fromStatus: 'DRAFT', toStatus: 'PENDING_REVIEW', actorId: user, at: submittedAt });
  await ContentAssetModel.collection.insertMany([1, 2].map((n) => ({ _id: new Types.ObjectId(), organizationId: org, contentId: itemId, kind: 'IMAGE', status: 'GENERATED', placeholder: false, archivedAt: null, prompt: `synthetic ${n}`, createdBy: user, createdAt: new Date() })));

  const filter = { _id: objective._id, organizationId: org };
  return {
    itemId: String(itemId),
    objectiveId: String(objective._id),
    /** Records the objective's own approval of the article. */
    async approve() {
      await ObjectiveReviewModel.create({ organizationId: org, objectiveId: objective._id, subject: { kind: 'DELIVERABLE', stepId: null, deliverableId, label: title }, status: 'APPROVED', revision: 1, requestedBy: user, requestedAt: new Date(), reviewer: user, reviewedAt: new Date() });
      await ObjectiveInstanceModel.updateOne(filter, { $set: { 'deliverables.0.approval': 'APPROVED' } });
    },
    async withdraw() {
      await ObjectiveInstanceModel.updateOne(filter, { $set: { 'deliverables.0.approval': 'NONE' } });
    },
  };
}
