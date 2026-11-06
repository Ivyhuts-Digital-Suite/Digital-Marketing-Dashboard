import { model, Schema, type Types } from 'mongoose';
import { DEAL_SOURCE_TYPES, DEAL_STATUSES, type DealSourceType, type DealStatus } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/**
 * A potential or active commercial transaction. Amounts are integer minor units of the
 * deal's single currency. Stage changes go through the transition service only, which
 * appends to `stageHistory`; status follows the stage category (OPEN / WON / LOST).
 */
export interface StageChange {
  fromPipelineId: Types.ObjectId | null;
  fromStageId: Types.ObjectId | null;
  fromStageName: string | null;
  toPipelineId: Types.ObjectId;
  toStageId: Types.ObjectId;
  toStageName: string;
  fromStatus: DealStatus | null;
  toStatus: DealStatus;
  kind: 'CREATE' | 'MOVE' | 'WIN' | 'LOSE' | 'REOPEN' | 'STAGE_ARCHIVED';
  changedBy: Types.ObjectId | null;
  changedAt: Date;
  note: string | null;
  /** Amount at the time of the change, for history (minor units). */
  amountMinor: number | null;
}

export interface Deal {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  title: string;
  searchTitle: string;
  description: string | null;
  companyId: Types.ObjectId | null;
  primaryContactId: Types.ObjectId | null;
  contactIds: Types.ObjectId[];
  pipelineId: Types.ObjectId;
  stageId: Types.ObjectId;
  status: DealStatus;
  ownerId: Types.ObjectId | null;
  sharedWith: Types.ObjectId[];
  amountMinor: number | null;
  currency: string;
  expectedCloseDate: string | null;
  actualCloseDate: string | null;
  probability: number;
  probabilityOverridden: boolean;
  source: { type: DealSourceType; leadId: Types.ObjectId | null; note: string | null };
  /** Originating / associated M4 leads (attribution evidence comes from them). */
  leadIds: Types.ObjectId[];
  lostReason: string | null;
  competitor: string | null;
  tags: string[];
  customFields: Record<string, string | number | boolean | null>;
  stageHistory: StageChange[];
  stageEnteredAt: Date;
  closedAt: Date | null;
  reopenCount: number;
  archivedAt: Date | null;
  createdBy: Types.ObjectId | null;
  updatedBy: Types.ObjectId | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const str = { type: String, default: null };
const objectId = (ref: string) => ({ type: Schema.Types.ObjectId, ref, default: null });

const dealSchema = createSchema<Deal>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    title: { type: String, required: true, maxlength: 200 },
    searchTitle: { type: String, required: true },
    description: str,
    companyId: objectId('Company'),
    primaryContactId: objectId('Contact'),
    contactIds: { type: [Schema.Types.ObjectId], ref: 'Contact', default: [] },
    pipelineId: { type: Schema.Types.ObjectId, ref: 'Pipeline', required: true },
    stageId: { type: Schema.Types.ObjectId, required: true },
    status: { type: String, enum: DEAL_STATUSES, default: 'OPEN' },
    ownerId: objectId('User'),
    sharedWith: { type: [Schema.Types.ObjectId], ref: 'User', default: [] },
    amountMinor: { type: Number, default: null, validate: (v: number | null) => v === null || (Number.isSafeInteger(v) && v >= 0) },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    expectedCloseDate: { type: String, default: null, match: /^\d{4}-\d{2}-\d{2}$/ },
    actualCloseDate: { type: String, default: null, match: /^\d{4}-\d{2}-\d{2}$/ },
    probability: { type: Number, required: true, min: 0, max: 100 },
    probabilityOverridden: { type: Boolean, default: false },
    source: {
      type: new Schema({ type: { type: String, enum: DEAL_SOURCE_TYPES, default: 'MANUAL' }, leadId: objectId('Lead'), note: str }, { _id: false }),
      default: () => ({}),
    },
    leadIds: { type: [Schema.Types.ObjectId], ref: 'Lead', default: [] },
    lostReason: str,
    competitor: str,
    tags: { type: [String], default: [] },
    customFields: { type: Schema.Types.Mixed, default: () => ({}) },
    stageHistory: {
      type: [
        new Schema<StageChange>(
          {
            fromPipelineId: objectId('Pipeline'),
            fromStageId: { type: Schema.Types.ObjectId, default: null },
            fromStageName: str,
            toPipelineId: { type: Schema.Types.ObjectId, ref: 'Pipeline', required: true },
            toStageId: { type: Schema.Types.ObjectId, required: true },
            toStageName: { type: String, required: true },
            fromStatus: { type: String, enum: [...DEAL_STATUSES, null], default: null },
            toStatus: { type: String, enum: DEAL_STATUSES, required: true },
            kind: { type: String, enum: ['CREATE', 'MOVE', 'WIN', 'LOSE', 'REOPEN', 'STAGE_ARCHIVED'], required: true },
            changedBy: objectId('User'),
            changedAt: { type: Date, required: true },
            note: str,
            amountMinor: { type: Number, default: null },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    stageEnteredAt: { type: Date, default: () => new Date() },
    closedAt: { type: Date, default: null },
    reopenCount: { type: Number, default: 0 },
    archivedAt: { type: Date, default: null },
    createdBy: objectId('User'),
    updatedBy: objectId('User'),
    version: { type: Number, default: 0 },
  },
  { minimize: false },
);

dealSchema.plugin(tenantGuardPlugin);
dealSchema.index({ organizationId: 1, pipelineId: 1, stageId: 1, status: 1 });
dealSchema.index({ organizationId: 1, status: 1, expectedCloseDate: 1 });
dealSchema.index({ organizationId: 1, status: 1, actualCloseDate: 1 });
dealSchema.index({ organizationId: 1, ownerId: 1, status: 1 });
dealSchema.index({ organizationId: 1, sharedWith: 1 });
dealSchema.index({ organizationId: 1, companyId: 1 });
dealSchema.index({ organizationId: 1, contactIds: 1 });
dealSchema.index({ organizationId: 1, primaryContactId: 1 });
dealSchema.index({ organizationId: 1, leadIds: 1 });
dealSchema.index({ organizationId: 1, createdAt: -1 });
dealSchema.index({ organizationId: 1, updatedAt: -1 });

export const DealModel = model<Deal>('Deal', dealSchema);
