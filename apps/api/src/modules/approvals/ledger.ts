import { model, Schema, type Types } from 'mongoose';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';

export type ApprovalScope = 'CAMPAIGN' | 'BUDGET';

/**
 * The ledger of approval decisions on a paid campaign draft and on its budget, shared by every advertising objective. The
 * decision itself is a Phase 2 review; this records exactly what was decided: the content fingerprint, the version, a
 * snapshot, who decided and when. Only the server writes it, so approval can never be claimed through step data. An
 * approval counts only while its fingerprint matches the content.
 */
export interface CampaignApproval {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  objectiveId: Types.ObjectId;
  scope: ApprovalScope;
  deliverableId: string;
  hash: string;
  version: number;
  snapshot: Record<string, unknown>;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';
  requestedBy: Types.ObjectId;
  requestedAt: Date;
  approver: Types.ObjectId | null;
  approverName: string | null;
  decidedAt: Date | null;
  comment: string | null;
  acknowledgements: Array<{ by: Types.ObjectId; at: Date }>;
  createdAt: Date;
  updatedAt: Date;
}

const M = Schema.Types.Mixed;
const approvalSchema = createSchema<CampaignApproval>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    objectiveId: { type: Schema.Types.ObjectId, required: true },
    scope: { type: String, enum: ['CAMPAIGN', 'BUDGET'], required: true },
    deliverableId: { type: String, required: true },
    hash: { type: String, required: true },
    version: { type: Number, required: true },
    snapshot: { type: M, required: true },
    status: { type: String, enum: ['REQUESTED', 'APPROVED', 'REJECTED', 'WITHDRAWN'], default: 'REQUESTED' },
    requestedBy: { type: Schema.Types.ObjectId, required: true },
    requestedAt: { type: Date, required: true },
    approver: { type: Schema.Types.ObjectId, default: null },
    approverName: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    comment: { type: String, default: null },
    acknowledgements: { type: M, default: [] },
  },
  { minimize: false },
);
approvalSchema.plugin(tenantGuardPlugin);
approvalSchema.index({ organizationId: 1, objectiveId: 1, scope: 1, createdAt: -1 });

/** The collection keeps its Phase 8 name, so decisions recorded before the ledger was shared stay valid. */
export const CampaignApprovalModel = model<CampaignApproval>('CampaignApproval', approvalSchema, 'metaapprovals');
