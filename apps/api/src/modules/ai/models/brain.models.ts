import { model, Schema, type Types } from 'mongoose';
import { AI_AGENT_IDS, AI_PROVIDERS, type AutopilotJob, BRAIN_ITEM_KINDS, CRM_SCOPES, FACT_ORIGINS, VERIFICATION_STATES, type AiAgentId, type AiProviderId, type BrainItemKind, type BrainProfileField, type CrmScope, type FactOrigin, type VerificationState } from '@mp/shared';
import { appendOnlyPlugin } from '../../../lib/mongoose/append-only.plugin';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/** Provenance carried by every Marketing Brain fact. */
export interface Provenance {
  origin: FactOrigin;
  verification: VerificationState;
  sourceLabel: string | null;
  sourceUrl: string | null;
  /** Research report / strategy / execution the fact came from. */
  sourceId: Types.ObjectId | null;
  updatedBy: Types.ObjectId | null;
  updatedAt: Date | null;
  verifiedBy: Types.ObjectId | null;
  verifiedAt: Date | null;
}

const provenanceFields = {
  origin: { type: String, enum: FACT_ORIGINS, required: true },
  verification: { type: String, enum: VERIFICATION_STATES, required: true },
  sourceLabel: { type: String, default: null, maxlength: 300 },
  sourceUrl: { type: String, default: null, maxlength: 2048 },
  sourceId: { type: Schema.Types.ObjectId, default: null },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  updatedAt: { type: Date, default: null },
  verifiedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  verifiedAt: { type: Date, default: null },
};

export interface BrainField extends Provenance {
  value: string | null;
}

/** One Marketing Brain per organization: scalar profile fields with provenance. */
export interface BrainProfile {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  fields: Partial<Record<BrainProfileField, BrainField>>;
  version: number;
  refresh: { status: 'NEVER' | 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'; taskId: Types.ObjectId | null; lastRefreshedAt: Date | null; lastError: string | null; lastAttemptAt: Date | null; sourceWatermark: string | null };
  createdAt: Date;
  updatedAt: Date;
}

const profileSchema = createSchema<BrainProfile>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  fields: { type: Schema.Types.Mixed, default: () => ({}) },
  version: { type: Number, default: 0 },
  refresh: {
    type: new Schema(
      {
        status: { type: String, enum: ['NEVER', 'QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED'], default: 'NEVER' },
        taskId: { type: Schema.Types.ObjectId, default: null },
        lastRefreshedAt: { type: Date, default: null },
        lastError: { type: String, default: null },
        lastAttemptAt: { type: Date, default: null },
        sourceWatermark: { type: String, default: null },
      },
      { _id: false },
    ),
    default: () => ({}),
  },
});
profileSchema.plugin(tenantGuardPlugin);
profileSchema.index({ organizationId: 1 }, { unique: true });
profileSchema.index({ 'refresh.lastRefreshedAt': 1 });
export const BrainProfileModel = model<BrainProfile>('BrainProfile', profileSchema);

/** List-type Marketing Brain facts (products, personas, competitors, objectives, …). */
export interface BrainItem extends Provenance {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  kind: BrainItemKind;
  title: string;
  description: string | null;
  attributes: Record<string, string>;
  createdBy: Types.ObjectId | null;
  version: number;
  archivedAt: Date | null;
  createdAt: Date;
}

const itemSchema = createSchema<BrainItem>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  kind: { type: String, enum: BRAIN_ITEM_KINDS, required: true },
  title: { type: String, required: true, maxlength: 200 },
  description: { type: String, default: null, maxlength: 2000 },
  attributes: { type: Schema.Types.Mixed, default: () => ({}) },
  ...provenanceFields,
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  version: { type: Number, default: 0 },
  archivedAt: { type: Date, default: null },
});
itemSchema.plugin(tenantGuardPlugin);
itemSchema.index({ organizationId: 1, kind: 1, archivedAt: 1, createdAt: 1 });
export const BrainItemModel = model<BrainItem>('BrainItem', itemSchema);

/**
 * Versioned, organization-wide derived context (aggregates only, no personal data). Members
 * without org-wide CRM access get a CRM section computed live for their own records instead.
 */
export interface ContextSnapshot {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  version: number;
  scope: CrmScope;
  range: { from: string; to: string };
  summary: Record<string, unknown>;
  sourceWatermark: string;
  durationMs: number;
  builtAt: Date;
  createdAt: Date;
}

const snapshotSchema = createSchema<ContextSnapshot>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  version: { type: Number, required: true },
  scope: { type: String, enum: CRM_SCOPES, required: true },
  range: { type: new Schema({ from: String, to: String }, { _id: false }), required: true },
  summary: { type: Schema.Types.Mixed, required: true },
  sourceWatermark: { type: String, required: true },
  durationMs: { type: Number, default: 0 },
  builtAt: { type: Date, required: true },
});
snapshotSchema.plugin(tenantGuardPlugin);
snapshotSchema.plugin(appendOnlyPlugin);
snapshotSchema.index({ organizationId: 1, version: -1 }, { unique: true });
export const ContextSnapshotModel = model<ContextSnapshot>('ContextSnapshot', snapshotSchema);

/** Per-organization AI settings: budgets, agent switches / model overrides, refresh. */
export interface AiSettings {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  budgets: { monthlyTokens: number | null; monthlyCostMicros: number | null; warnAtPercent: number };
  agents: Partial<Record<AiAgentId, { enabled: boolean; provider: AiProviderId | null; model: string | null; monthlyTokens: number | null }>>;
  brainAutoRefresh: boolean;
  /** Research, analysis, strategy drafts and optimization proposals are produced automatically for approval. */
  autopilot: boolean;
  /** Per-job repeat interval in hours; missing keys use the defaults. */
  autopilotCadenceHours: Partial<Record<AutopilotJob, number>>;
  /** False until an administrator saves settings; env defaults apply until then. */
  customized: boolean;
  version: number;
  updatedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const settingsSchema = createSchema<AiSettings>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  budgets: {
    type: new Schema({ monthlyTokens: { type: Number, default: null }, monthlyCostMicros: { type: Number, default: null }, warnAtPercent: { type: Number, default: 80 } }, { _id: false }),
    default: () => ({}),
  },
  agents: { type: Schema.Types.Mixed, default: () => ({}) },
  brainAutoRefresh: { type: Boolean, default: true },
  autopilot: { type: Boolean, default: true },
  autopilotCadenceHours: { type: Schema.Types.Mixed, default: () => ({}) },
  customized: { type: Boolean, default: false },
  version: { type: Number, default: 0 },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
});
settingsSchema.plugin(tenantGuardPlugin);
settingsSchema.index({ organizationId: 1 }, { unique: true });
export const AiSettingsModel = model<AiSettings>('AiSettings', settingsSchema);

export const AGENT_PROVIDER_ENUM = AI_PROVIDERS;
export const AGENT_ID_ENUM = AI_AGENT_IDS;
