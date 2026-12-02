import type { DriveConnectionStatus, DriveErrorCode, DrivePreferences, DriveUploadStatus, ObjectiveType } from '@mp/shared';
import type { IsoDate } from './domain';

export interface DriveFolderDto {
  id: string;
  name: string;
  openUrl: string;
}

export interface DriveConnectionDto {
  status: DriveConnectionStatus;
  account: { email: string | null; name: string | null };
  scopes: string[];
  rootFolder: DriveFolderDto | null;
  preferences: DrivePreferences;
  connectedAt: IsoDate;
  connectedBy: string | null;
  lastUploadAt: IsoDate | null;
  lastError: { code: DriveErrorCode; message: string; at: IsoDate } | null;
}

export interface DriveStatusDto {
  /** The server has Google Drive credentials configured. */
  available: boolean;
  unavailableReason: string | null;
  /** False without Redis: uploads are recorded but no worker can run them. */
  backgroundUploadsAvailable: boolean;
  connection: DriveConnectionDto | null;
  counts: Record<DriveUploadStatus, number>;
}

export interface DriveUploadDto {
  id: string;
  fileName: string;
  mimeType: string;
  /** What the file is, for example "Final video" or "Article (HTML)". */
  label: string;
  title: string;
  storageProvider: 'google_drive';
  status: DriveUploadStatus;
  folderPath: string[];
  bytesTotal: number | null;
  bytesSent: number;
  attempts: number;
  checksum: string | null;
  externalFileId: string | null;
  externalFolderId: string | null;
  openUrl: string | null;
  error: { code: DriveErrorCode; message: string; at: IsoDate } | null;
  objective: { id: string; type: ObjectiveType } | null;
  contentId: string | null;
  videoProjectId: string | null;
  revision: number;
  createdAt: IsoDate;
  uploadedAt: IsoDate | null;
}
