import { DRIVE_UPLOAD_STATUS_LABELS, type DriveUploadStatus } from '@mp/shared';
import type { DriveStatusDto, DriveUploadDto } from '@mp/types';
import type { BadgeTone } from '@/components/ui/primitives';

/** Display rules for Google Drive screens, kept apart from React so they can be tested. */

export type DriveView = 'unavailable' | 'disconnected' | 'reauthorize' | 'needs-folder' | 'ready';

export function driveView(status: DriveStatusDto): DriveView {
  if (!status.available) return 'unavailable';
  if (!status.connection || status.connection.status === 'DISCONNECTED') return 'disconnected';
  if (status.connection.status === 'REAUTH_REQUIRED') return 'reauthorize';
  return status.connection.rootFolder ? 'ready' : 'needs-folder';
}

export const DRIVE_VIEW_BADGES: Record<DriveView, { label: string; tone: BadgeTone }> = {
  unavailable: { label: 'Not configured', tone: 'neutral' },
  disconnected: { label: 'Not connected', tone: 'neutral' },
  reauthorize: { label: 'Reconnect required', tone: 'danger' },
  'needs-folder': { label: 'Choose a folder', tone: 'warning' },
  ready: { label: 'Connected', tone: 'success' },
};

const TONES: Record<DriveUploadStatus, BadgeTone> = { PENDING: 'neutral', UPLOADING: 'primary', UPLOADED: 'success', FAILED: 'danger', ACTION_REQUIRED: 'warning', CANCELLED: 'neutral' };

export function uploadBadge(upload: Pick<DriveUploadDto, 'status' | 'error'>): { label: string; tone: BadgeTone } {
  if (upload.status === 'CANCELLED' && upload.error?.code === 'FILE_DELETED') return { label: 'Removed from Drive', tone: 'neutral' };
  if (upload.status === 'CANCELLED' && upload.error?.code === 'SUPERSEDED') return { label: 'Replaced', tone: 'neutral' };
  // Waiting to try again after a problem.
  if (upload.status === 'PENDING' && upload.error) return { label: 'Pending retry', tone: 'warning' };
  return { label: DRIVE_UPLOAD_STATUS_LABELS[upload.status], tone: TONES[upload.status] };
}

export function uploadActions(upload: Pick<DriveUploadDto, 'status' | 'openUrl'>, canManage: boolean) {
  return {
    open: upload.status === 'UPLOADED' && Boolean(upload.openUrl?.startsWith('https://')),
    retry: canManage && ['FAILED', 'ACTION_REQUIRED', 'CANCELLED'].includes(upload.status),
    cancel: canManage && ['PENDING', 'UPLOADING'].includes(upload.status),
    check: canManage && upload.status === 'UPLOADED',
    remove: canManage && upload.status === 'UPLOADED',
  };
}

export function progressPercent(upload: Pick<DriveUploadDto, 'status' | 'bytesSent' | 'bytesTotal'>): number | null {
  if (upload.status !== 'UPLOADING' || !upload.bytesTotal) return null;
  return Math.max(0, Math.min(100, Math.floor((upload.bytesSent / upload.bytesTotal) * 100)));
}

/** Poll while something can still change on its own. */
export const isMoving = (uploads: Array<Pick<DriveUploadDto, 'status'>> | undefined) => Boolean(uploads?.some((u) => u.status === 'PENDING' || u.status === 'UPLOADING'));

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[i]}`;
}

export function syncMessage(result: { queued: number; unchanged: number; reason: string | null }): { tone: 'success' | 'info' | 'warning'; text: string } {
  if (result.queued) return { tone: 'success', text: `${result.queued} ${result.queued === 1 ? 'file' : 'files'} queued for Google Drive.` };
  if (result.reason) return { tone: 'warning', text: result.reason };
  return { tone: 'info', text: 'Everything finished is already in Google Drive or waiting to be uploaded.' };
}

export const DRIVE_CALLBACK_ERRORS: Record<string, string> = {
  invalid_state: 'The authorization link expired or was already used. Start the connection again.',
  browser_mismatch: 'Authorization must be completed in the same browser that started it.',
  not_authorized: 'Your session or permissions changed during authorization. Sign in again and retry.',
  access_denied: 'Authorization was cancelled or declined at Google.',
  missing_permissions: 'Permission to manage the files Pulse Grow creates was not granted. Connect again and allow it.',
  exchange_failed: 'Google rejected the authorization. Please try again.',
  provider_unavailable: 'Google Drive is not configured on the server.',
};
