import { model, Schema, type Types } from 'mongoose';
import {
  DEFAULT_DRIVE_PREFERENCES,
  DRIVE_CONNECTION_STATUSES,
  DRIVE_UPLOAD_STATUSES,
  OBJECTIVE_TYPES,
  type DriveConnectionStatus,
  type DriveErrorCode,
  type DrivePreferences,
  type DriveUploadStatus,
  type ObjectiveType,
} from '@mp/shared';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';
import type { EncryptedSecret } from '../../lib/vault/token-vault';

export interface DriveFailure {
  code: DriveErrorCode;
  at: Date;
}
const failureSchema = new Schema<DriveFailure>({ code: { type: String, required: true }, at: { type: Date, required: true } }, { _id: false });

/**
 * An organization's Google Drive authorization (at most one). Tokens are not here: they live encrypted in the
 * integration credential vault, keyed by this document's ID.
 */
export interface DriveConnection {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  status: DriveConnectionStatus;
  account: { id: string; email: string | null; name: string | null };
  scopes: string[];
  rootFolder: { id: string; name: string } | null;
  preferences: DrivePreferences;
  connectedBy: Types.ObjectId;
  connectedAt: Date;
  disconnectedAt: Date | null;
  lastUploadAt: Date | null;
  lastError: DriveFailure | null;
  createdAt: Date;
  updatedAt: Date;
}

const connectionSchema = createSchema<DriveConnection>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  status: { type: String, enum: DRIVE_CONNECTION_STATUSES, required: true },
  account: { type: new Schema({ id: { type: String, required: true }, email: { type: String, default: null }, name: { type: String, default: null } }, { _id: false }), required: true },
  scopes: { type: [String], default: [] },
  rootFolder: { type: new Schema({ id: { type: String, required: true }, name: { type: String, required: true } }, { _id: false }), default: null },
  preferences: {
    type: new Schema<DrivePreferences>({ autoUpload: Boolean, sourceFiles: Boolean, images: Boolean, organizeByYear: Boolean }, { _id: false }),
    default: () => ({ ...DEFAULT_DRIVE_PREFERENCES }),
  },
  connectedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  connectedAt: { type: Date, required: true },
  disconnectedAt: { type: Date, default: null },
  lastUploadAt: { type: Date, default: null },
  lastError: { type: failureSchema, default: null },
});
connectionSchema.plugin(tenantGuardPlugin);
connectionSchema.index({ organizationId: 1 }, { unique: true });
export const DriveConnectionModel = model<DriveConnection>('DriveConnection', connectionSchema);

/** The Drive folder made for one place in the folder tree, so it is created once and reused. */
export interface DriveFolder {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  accountId: string;
  rootId: string;
  /** The path of stable keys under the root (a record's folder is keyed by the record, not by its title). */
  chainKey: string;
  parentId: string;
  name: string;
  /** Null while one worker is creating it. */
  folderId: string | null;
  leaseUntil: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
const folderSchema = createSchema<DriveFolder>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  accountId: { type: String, required: true },
  rootId: { type: String, required: true },
  chainKey: { type: String, required: true, maxlength: 400 },
  parentId: { type: String, required: true },
  name: { type: String, required: true },
  folderId: { type: String, default: null },
  leaseUntil: { type: Date, default: null },
});
folderSchema.plugin(tenantGuardPlugin);
folderSchema.index({ organizationId: 1, accountId: 1, rootId: 1, chainKey: 1 }, { unique: true });
export const DriveFolderModel = model<DriveFolder>('DriveFolder', folderSchema);

/**
 * One revision of one finished file and its copy in Drive: the external storage reference of a Content Library asset.
 * The content, its approval and the local file stay where they are; this record only points at them.
 */
export interface DriveUpload {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  connectionId: Types.ObjectId;
  accountId: string;
  /** Organization, account, record, slot and revision: the same file is never uploaded twice. */
  key: string;
  /** The record the file comes from, for example `content:<id>`, and which of its files this is. */
  recordKey: string;
  slot: string;
  revisionKey: string;
  revision: number;
  objective: { id: Types.ObjectId; type: ObjectiveType } | null;
  contentId: Types.ObjectId | null;
  videoProjectId: Types.ObjectId | null;
  assetId: Types.ObjectId | null;
  /** Which permission family is needed to see this record's files. */
  access: ObjectiveType | null;
  label: string;
  title: string;
  folderPath: string[];
  fileName: string;
  mimeType: string;
  status: DriveUploadStatus;
  trigger: 'auto' | 'manual';
  attempts: number;
  waits: number;
  /** Increments whenever the upload is queued again. */
  dispatch: number;
  leaseUntil: Date | null;
  cancelRequested: boolean;
  bytesTotal: number | null;
  bytesSent: number;
  /** SHA-256 of the uploaded bytes. */
  checksum: string | null;
  externalFileId: string | null;
  externalFolderId: string | null;
  webUrl: string | null;
  /** Encrypted resumable-upload session of an interrupted attempt. */
  session: EncryptedSecret | null;
  error: DriveFailure | null;
  requestedBy: Types.ObjectId | null;
  uploadedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const uploadSchema = createSchema<DriveUpload>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    connectionId: { type: Schema.Types.ObjectId, required: true },
    accountId: { type: String, required: true },
    key: { type: String, required: true },
    recordKey: { type: String, required: true },
    slot: { type: String, required: true },
    revisionKey: { type: String, required: true },
    revision: { type: Number, required: true },
    objective: { type: new Schema({ id: { type: Schema.Types.ObjectId, required: true }, type: { type: String, enum: OBJECTIVE_TYPES, required: true } }, { _id: false }), default: null },
    contentId: { type: Schema.Types.ObjectId, default: null },
    videoProjectId: { type: Schema.Types.ObjectId, default: null },
    assetId: { type: Schema.Types.ObjectId, default: null },
    access: { type: String, enum: [...OBJECTIVE_TYPES, null], default: null },
    label: { type: String, required: true },
    title: { type: String, required: true },
    folderPath: { type: [String], default: [] },
    fileName: { type: String, required: true },
    mimeType: { type: String, required: true },
    status: { type: String, enum: DRIVE_UPLOAD_STATUSES, default: 'PENDING' },
    trigger: { type: String, enum: ['auto', 'manual'], required: true },
    attempts: { type: Number, default: 0 },
    waits: { type: Number, default: 0 },
    dispatch: { type: Number, default: 0 },
    leaseUntil: { type: Date, default: null },
    cancelRequested: { type: Boolean, default: false },
    bytesTotal: { type: Number, default: null },
    bytesSent: { type: Number, default: 0 },
    checksum: { type: String, default: null },
    externalFileId: { type: String, default: null },
    externalFolderId: { type: String, default: null },
    webUrl: { type: String, default: null },
    session: { type: Schema.Types.Mixed, default: null, select: false },
    error: { type: failureSchema, default: null },
    requestedBy: { type: Schema.Types.ObjectId, default: null },
    uploadedAt: { type: Date, default: null },
  },
);
uploadSchema.plugin(tenantGuardPlugin);
uploadSchema.index({ organizationId: 1, key: 1 }, { unique: true });
uploadSchema.index({ organizationId: 1, recordKey: 1, slot: 1 });
uploadSchema.index({ organizationId: 1, createdAt: -1 });
uploadSchema.index({ organizationId: 1, status: 1, updatedAt: -1 });
uploadSchema.index({ organizationId: 1, 'objective.id': 1 });
uploadSchema.index({ organizationId: 1, contentId: 1 });
uploadSchema.index({ organizationId: 1, videoProjectId: 1 });
uploadSchema.index({ status: 1, updatedAt: 1 });
export const DriveUploadModel = model<DriveUpload>('DriveUpload', uploadSchema);
