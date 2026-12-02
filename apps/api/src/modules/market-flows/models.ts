import { model, Schema, type Types } from 'mongoose';
import { createSchema } from '../../lib/mongoose/base-schema';

/**
 * Cached public figures, the same for every organization, so they carry no organization id and no tenant data:
 * where a destination's international students come from (UNESCO) and national income per person (World Bank).
 */
export interface PublicStudentFlow {
  _id: Types.ObjectId;
  /** ISO 3166-1 alpha-3 of the destination. */
  destination: string;
  year: number | null;
  origins: Array<{ code: string; name: string; students: number }>;
  /** How origin names were matched to countries. */
  matching: number;
  fetchedAt: Date;
}
const flowSchema = createSchema<PublicStudentFlow>({
  destination: { type: String, required: true },
  year: { type: Number, default: null },
  origins: { type: Schema.Types.Mixed, default: [] },
  matching: { type: Number, default: 1 },
  fetchedAt: { type: Date, required: true },
}, { minimize: false });
flowSchema.index({ destination: 1 }, { unique: true });
export const PublicStudentFlowModel = model<PublicStudentFlow>('PublicStudentFlow', flowSchema);

export interface PublicIncome {
  _id: Types.ObjectId;
  key: string;
  rows: Array<{ code: string; short: string; name: string; value: number; year: number }>;
  fetchedAt: Date;
}
const incomeSchema = createSchema<PublicIncome>({
  key: { type: String, required: true },
  rows: { type: Schema.Types.Mixed, default: [] },
  fetchedAt: { type: Date, required: true },
}, { minimize: false });
incomeSchema.index({ key: 1 }, { unique: true });
export const PublicIncomeModel = model<PublicIncome>('PublicIncome', incomeSchema);
