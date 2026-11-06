import { createHash } from 'node:crypto';
import { model, Schema, type Types } from 'mongoose';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/**
 * Concurrency-safe de-duplication keys. One document per (organization, kind, value) maps a
 * normalized email or phone to the lead that owns it. The unique index makes two concurrent
 * submissions for the same person collide in the database instead of both creating a lead.
 *
 * Values are stored as SHA-256 hashes: the identity table never holds readable personal data.
 * Keys are per organization; nothing is ever matched across organizations.
 */
export interface LeadIdentity {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  kind: 'email' | 'phone';
  valueHash: string;
  leadId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export function identityHash(kind: 'email' | 'phone', value: string): string {
  return createHash('sha256').update(`${kind}:${value}`).digest('hex');
}

const identitySchema = createSchema<LeadIdentity>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  kind: { type: String, enum: ['email', 'phone'], required: true },
  valueHash: { type: String, required: true },
  leadId: { type: Schema.Types.ObjectId, ref: 'Lead', required: true },
});

identitySchema.plugin(tenantGuardPlugin);
identitySchema.index({ organizationId: 1, kind: 1, valueHash: 1 }, { unique: true });
identitySchema.index({ organizationId: 1, leadId: 1 });

export const LeadIdentityModel = model<LeadIdentity>('LeadIdentity', identitySchema);
