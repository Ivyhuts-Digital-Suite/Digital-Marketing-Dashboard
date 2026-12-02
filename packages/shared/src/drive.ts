import { INTEGRATION_PROVIDERS } from './integrations';

/** Google Drive as an external destination for finished files. MongoDB stays the source of truth. */

/** The only Drive permission requested: files and folders this app created. */
export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

/** Owners of encrypted OAuth tokens: the advertising providers and Google Drive (which is not an advertising integration). */
export const CREDENTIAL_PROVIDERS = [...INTEGRATION_PROVIDERS, 'GOOGLE_DRIVE'] as const;
export type CredentialProvider = (typeof CREDENTIAL_PROVIDERS)[number];

export const DRIVE_CONNECTION_STATUSES = ['ACTIVE', 'REAUTH_REQUIRED', 'DISCONNECTED'] as const;
export type DriveConnectionStatus = (typeof DRIVE_CONNECTION_STATUSES)[number];

export const DRIVE_UPLOAD_STATUSES = ['PENDING', 'UPLOADING', 'UPLOADED', 'FAILED', 'ACTION_REQUIRED', 'CANCELLED'] as const;
export type DriveUploadStatus = (typeof DRIVE_UPLOAD_STATUSES)[number];
export const DRIVE_UPLOAD_STATUS_LABELS: Record<DriveUploadStatus, string> = {
  PENDING: 'Pending',
  UPLOADING: 'Uploading',
  UPLOADED: 'Uploaded',
  FAILED: 'Failed',
  ACTION_REQUIRED: 'Retry required',
  CANCELLED: 'Cancelled',
};

/** Why an upload did not finish, as shown to a person. */
export const DRIVE_ERROR_MESSAGES = {
  AUTH: 'Google Drive access expired or was revoked. Reconnect Google Drive, then retry.',
  PERMISSION: 'Google Drive refused permission. Check that the connected account can still use the destination folder.',
  QUOTA: 'The Google Drive account is out of storage space. Free some space, then retry.',
  RATE_LIMIT: 'Google Drive asked us to slow down. The upload continues automatically.',
  TRANSIENT: 'Google Drive could not be reached. The upload is retried automatically.',
  FOLDER_MISSING: 'The destination folder was deleted or is no longer accessible. Choose or create a folder, then retry.',
  FILE_DELETED: 'The file was removed from Google Drive. Retry to upload it again.',
  SOURCE_MISSING: 'The original file is no longer in storage, so it cannot be uploaded. Create it again.',
  RENDER_UNAVAILABLE: 'The file could not be produced on this server. Check the page renderer, then retry.',
  NO_FOLDER: 'No destination folder is selected. Choose one in Google Drive settings, then retry.',
  DISCONNECTED: 'Google Drive was disconnected before this file was uploaded.',
  SUPERSEDED: 'This version is no longer the approved one, so it was not uploaded.',
  CANCELLED: 'The upload was cancelled.',
  UNKNOWN: 'The upload failed. Retry it; if it fails again, check the server logs.',
} as const;
export type DriveErrorCode = keyof typeof DRIVE_ERROR_MESSAGES;

export interface DrivePreferences {
  /** Upload finished, approved content without being asked. */
  autoUpload: boolean;
  /** Also upload working files such as Markdown, post copy, scripts and ad copy sheets. */
  sourceFiles: boolean;
  /** Also upload generated images. */
  images: boolean;
  /** Group blog folders by year. */
  organizeByYear: boolean;
}
export const DEFAULT_DRIVE_PREFERENCES: DrivePreferences = { autoUpload: true, sourceFiles: true, images: true, organizeByYear: true };

export const DRIVE_ROOT_FOLDER_NAME = 'Pulse Grow';
export const DRIVE_LIMITS = { folderName: 100, fileName: 120, maxAttempts: 6, maxRateLimitDelays: 30, chunkBytes: 8 * 1024 * 1024 } as const;
