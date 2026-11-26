import { model, Schema, type Types } from 'mongoose';
import { SERVICE_KEYS, SERVICE_STATES, type ServiceKey, type ServiceState } from '@mp/shared';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';
import type { EncryptedSecret } from '../../lib/vault/token-vault';

/**
 * One document per organization and external service (M14). Non-secret fields live in `values`;
 * secrets are AES-256-GCM encrypted (AAD binds organization, service and field) in `secrets`, which
 * is never selected by default and never serialized. `masks` holds the display form shown in the
 * dashboard so saved secrets are never decrypted for display.
 */
export interface ServiceConfig {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  service: ServiceKey;
  values: Record<string, string>;
  secrets: Record<string, EncryptedSecret>;
  masks: Record<string, string>;
  state: ServiceState;
  lastTest: { at: Date; ok: boolean; message: string; category: string | null } | null;
  /** Newest successful test, kept when later tests fail. */
  lastSuccessAt?: Date | null;
  /** Newest failed test (a generic category and message, never provider payloads). */
  lastError?: { at: Date; category: string | null; message: string } | null;
  version: number;
  updatedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const schema = createSchema<ServiceConfig>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  service: { type: String, enum: SERVICE_KEYS, required: true },
  values: { type: Schema.Types.Mixed, default: {} },
  secrets: { type: Schema.Types.Mixed, default: {}, select: false },
  masks: { type: Schema.Types.Mixed, default: {} },
  state: { type: String, enum: SERVICE_STATES, default: 'CONFIGURED' },
  lastTest: { type: new Schema({ at: Date, ok: Boolean, message: String, category: { type: String, default: null } }, { _id: false }), default: null },
  lastSuccessAt: { type: Date, default: null },
  lastError: { type: Schema.Types.Mixed, default: null },
  version: { type: Number, default: 1 },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
}, { minimize: false });
schema.plugin(tenantGuardPlugin);
schema.index({ organizationId: 1, service: 1 }, { unique: true });

export const ServiceConfigModel = model<ServiceConfig>('ServiceConfig', schema);
