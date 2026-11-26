import { model, Schema, type Types } from 'mongoose';
import { ASSESSMENT_DECISIONS, ASSESSMENT_TRIGGERS, type AssessmentDecision, type AssessmentTrigger } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/**
 * One strategic assessment: the system looked at the organization's evidence and decided to
 * generate a strategy, propose a revision, or do nothing, with the reason. The fingerprint
 * identifies the inputs that mattered, so unchanged inputs are never assessed (or paid for) twice.
 */
export interface StrategyAssessment {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  trigger: AssessmentTrigger;
  decision: AssessmentDecision;
  reason: string;
  /** Hash of the meaningful inputs at the time of the assessment. */
  fingerprint: string;
  /** How many identical checks this row stands for (repeated no-change results update it instead of adding rows). */
  checks: number;
  taskId: Types.ObjectId | null;
  strategyId: Types.ObjectId | null;
  requestedBy: Types.ObjectId | null;
  /** Set only while a generation this assessment started is in flight; the unique index makes a second start impossible. */
  activeKey: string | null;
  inputs: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const schema = createSchema<StrategyAssessment>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  trigger: { type: String, enum: ASSESSMENT_TRIGGERS, required: true },
  decision: { type: String, enum: ASSESSMENT_DECISIONS, required: true },
  reason: { type: String, default: '', maxlength: 600 },
  fingerprint: { type: String, required: true, maxlength: 80 },
  checks: { type: Number, default: 1 },
  taskId: { type: Schema.Types.ObjectId, default: null },
  strategyId: { type: Schema.Types.ObjectId, default: null },
  requestedBy: { type: Schema.Types.ObjectId, default: null },
  activeKey: { type: String, default: null },
  inputs: { type: Schema.Types.Mixed, default: () => ({}) },
});
schema.plugin(tenantGuardPlugin);
schema.index({ organizationId: 1, createdAt: -1 });
// At most one in-flight generation per organization.
schema.index({ organizationId: 1, activeKey: 1 }, { unique: true, partialFilterExpression: { activeKey: { $type: 'string' } } });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 86_400 });
export const StrategyAssessmentModel = model<StrategyAssessment>('StrategyAssessment', schema);
