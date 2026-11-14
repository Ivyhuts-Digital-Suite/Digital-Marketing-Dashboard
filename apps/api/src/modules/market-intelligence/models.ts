import { model, Schema, type Types } from 'mongoose';
import { MARKET_FIELDS, WORKBOOK_STATUSES, type MarketField, type WorkbookStatus } from '@mp/shared';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';

/**
 * One uploaded version of the organization's Market Intelligence workbook. The original file is kept
 * unchanged in object storage; replacing it creates a new version and leaves the earlier ones (and
 * their records) in place for history and diffs. Only the latest READY version is "active".
 */
export interface MarketWorkbook {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  key: string;
  version: number;
  fileName: string;
  sha256: string;
  sizeBytes: number;
  storageKey: string;
  status: WorkbookStatus;
  active: boolean;
  sheets: Array<{
    name: string;
    hidden: boolean;
    skipped: boolean;
    reason: string | null;
    headerRow: number | null;
    brandFromSheet: boolean;
    columns: Array<{ index: number; header: string; field: MarketField | null; source: 'auto' | 'manual' | 'none'; samples: string[] }>;
    rowCount: number;
    imported: number;
    skippedRows: number;
    duplicates: number;
    errorRows: number;
    formulaCount: number;
    warnings: string[];
  }>;
  counts: { records: number; brands: number; duplicates: number; skippedRows: number; errors: number };
  errors: Array<{ sheet: string; row: number; message: string }>;
  diff: { added: number; removed: number; unchanged: number; previousVersion: number | null } | null;
  mappingOverrides: Record<string, unknown>;
  failure: string | null;
  uploadedBy: Types.ObjectId | null;
  processedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const sheetSchema = new Schema(
  {
    name: String,
    hidden: Boolean,
    skipped: Boolean,
    reason: { type: String, default: null },
    headerRow: { type: Number, default: null },
    brandFromSheet: Boolean,
    columns: [new Schema({ index: Number, header: String, field: { type: String, default: null }, source: String, samples: [String] }, { _id: false })],
    rowCount: Number,
    imported: Number,
    skippedRows: Number,
    duplicates: Number,
    errorRows: Number,
    formulaCount: Number,
    warnings: [String],
  },
  { _id: false },
);

const workbookSchema = createSchema<MarketWorkbook>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  key: { type: String, required: true },
  version: { type: Number, required: true },
  fileName: { type: String, required: true, maxlength: 200 },
  sha256: { type: String, required: true },
  sizeBytes: { type: Number, required: true },
  storageKey: { type: String, required: true },
  status: { type: String, enum: WORKBOOK_STATUSES, default: 'PROCESSING' },
  active: { type: Boolean, default: false },
  sheets: { type: [sheetSchema], default: [] },
  counts: { type: new Schema({ records: Number, brands: Number, duplicates: Number, skippedRows: Number, errors: Number }, { _id: false }), default: () => ({ records: 0, brands: 0, duplicates: 0, skippedRows: 0, errors: 0 }) },
  errors: { type: [new Schema({ sheet: String, row: Number, message: String }, { _id: false })], default: [] },
  diff: { type: new Schema({ added: Number, removed: Number, unchanged: Number, previousVersion: { type: Number, default: null } }, { _id: false }), default: null },
  mappingOverrides: { type: Schema.Types.Mixed, default: {} },
  failure: { type: String, default: null },
  uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  processedAt: { type: Date, default: null },
});
workbookSchema.plugin(tenantGuardPlugin);
workbookSchema.index({ organizationId: 1, key: 1, version: -1 }, { unique: true });
workbookSchema.index({ organizationId: 1, active: 1 });

export const MarketWorkbookModel = model<MarketWorkbook>('MarketWorkbook', workbookSchema);

/** One advertising/brand observation from a workbook row, with full provenance. */
export interface MarketRecord {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  workbookId: Types.ObjectId;
  workbookVersion: number;
  sheet: string;
  row: number;
  brand: string | null;
  brandKey: string;
  fields: Partial<Record<MarketField, string>>;
  startDate: string | null;
  endDate: string | null;
  observedAt: string | null;
  extra: Record<string, string>;
  inferred: MarketField[];
  fingerprint: string;
  alsoAt: Array<{ sheet: string; row: number }>;
  searchText: string;
  importedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const recordSchema = createSchema<MarketRecord>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    workbookId: { type: Schema.Types.ObjectId, ref: 'MarketWorkbook', required: true },
    workbookVersion: { type: Number, required: true },
    sheet: { type: String, required: true },
    row: { type: Number, required: true },
    brand: { type: String, default: null },
    brandKey: { type: String, required: true },
    fields: { type: Schema.Types.Mixed, default: {} },
    startDate: { type: String, default: null },
    endDate: { type: String, default: null },
    observedAt: { type: String, default: null },
    extra: { type: Schema.Types.Mixed, default: {} },
    inferred: { type: [{ type: String, enum: MARKET_FIELDS }], default: [] },
    fingerprint: { type: String, required: true },
    alsoAt: { type: [new Schema({ sheet: String, row: Number }, { _id: false })], default: [] },
    searchText: { type: String, default: '' },
    importedAt: { type: Date, required: true },
  },
  { minimize: false },
);
recordSchema.plugin(tenantGuardPlugin);
recordSchema.index({ organizationId: 1, workbookId: 1, fingerprint: 1 }, { unique: true });
recordSchema.index({ organizationId: 1, workbookId: 1, brandKey: 1 });
recordSchema.index({ organizationId: 1, workbookId: 1, sheet: 1, row: 1 });

export const MarketRecordModel = model<MarketRecord>('MarketRecord', recordSchema);
