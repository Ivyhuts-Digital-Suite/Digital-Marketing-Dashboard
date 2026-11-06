import { model, Schema, type Types } from 'mongoose';
import { STAGE_CATEGORIES, type StageCategory, type StageRequirements } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/**
 * A sales pipeline with ordered stages. Stages are never deleted (deals and history refer
 * to them); unused stages are archived, and open deals are migrated first.
 */
export interface PipelineStage {
  _id: Types.ObjectId;
  name: string;
  category: StageCategory;
  probability: number;
  order: number;
  archived: boolean;
  requirements: StageRequirements;
}

export interface Pipeline {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  name: string;
  description: string | null;
  isActive: boolean;
  /** At most one default pipeline per organization (unique partial index). */
  isDefault: boolean;
  stages: PipelineStage[];
  createdBy: Types.ObjectId | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const pipelineSchema = createSchema<Pipeline>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  name: { type: String, required: true, maxlength: 80 },
  description: { type: String, default: null },
  isActive: { type: Boolean, default: true },
  isDefault: { type: Boolean, default: false },
  stages: {
    type: [
      new Schema<PipelineStage>({
        name: { type: String, required: true, maxlength: 60 },
        category: { type: String, enum: STAGE_CATEGORIES, required: true },
        probability: { type: Number, required: true, min: 0, max: 100 },
        order: { type: Number, required: true },
        archived: { type: Boolean, default: false },
        requirements: { type: Schema.Types.Mixed, default: () => ({}) },
      }),
    ],
    default: [],
  },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  version: { type: Number, default: 0 },
});

pipelineSchema.plugin(tenantGuardPlugin);
pipelineSchema.index({ organizationId: 1, isDefault: 1 }, { unique: true, name: 'one_default_pipeline', partialFilterExpression: { isDefault: true } });
pipelineSchema.index({ organizationId: 1, isActive: 1, name: 1 });

export const PipelineModel = model<Pipeline>('Pipeline', pipelineSchema);
