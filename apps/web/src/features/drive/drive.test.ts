import { describe, expect, it } from 'vitest';
import { DRIVE_UPLOAD_STATUSES } from '@mp/shared';
import type { DriveConnectionDto, DriveStatusDto } from '@mp/types';
import { DRIVE_CALLBACK_ERRORS, DRIVE_VIEW_BADGES, driveView, formatBytes, isMoving, progressPercent, syncMessage, uploadActions, uploadBadge } from './logic';

const connection: DriveConnectionDto = { status: 'ACTIVE', account: { email: 'synthetic@example.test', name: null }, scopes: [], rootFolder: null, preferences: { autoUpload: true, sourceFiles: true, images: true, organizeByYear: true }, connectedAt: '2026-11-27T00:00:00Z', connectedBy: null, lastUploadAt: null, lastError: null };
const status = (over: Partial<DriveStatusDto> = {}): DriveStatusDto => ({ available: true, unavailableReason: null, backgroundUploadsAvailable: true, connection, counts: Object.fromEntries(DRIVE_UPLOAD_STATUSES.map((s) => [s, 0])) as DriveStatusDto['counts'], ...over });

describe('connection settings', () => {
  it('tells apart unconfigured, disconnected, reconnect, folder needed and ready', () => {
    expect(driveView(status({ available: false }))).toBe('unavailable');
    expect(driveView(status({ connection: null }))).toBe('disconnected');
    expect(driveView(status({ connection: { ...connection, status: 'REAUTH_REQUIRED' } }))).toBe('reauthorize');
    expect(driveView(status())).toBe('needs-folder');
    expect(driveView(status({ connection: { ...connection, rootFolder: { id: 'f', name: 'Pulse Grow', openUrl: 'https://drive.google.com/drive/folders/f' } } }))).toBe('ready');
    expect(Object.values(DRIVE_VIEW_BADGES).every((b) => b.label.length > 0)).toBe(true);
  });

  it('explains every way the authorization can end', () => {
    for (const reason of ['invalid_state', 'browser_mismatch', 'not_authorized', 'access_denied', 'missing_permissions', 'exchange_failed', 'provider_unavailable']) expect(DRIVE_CALLBACK_ERRORS[reason]).toBeTruthy();
  });
});

describe('upload status', () => {
  it('labels each status in words', () => {
    expect(DRIVE_UPLOAD_STATUSES.map((s) => uploadBadge({ status: s, error: null }).label)).toEqual(['Pending', 'Uploading', 'Uploaded', 'Failed', 'Retry required', 'Cancelled']);
    expect(uploadBadge({ status: 'PENDING', error: { code: 'RATE_LIMIT', message: 'x', at: '' } }).label).toBe('Pending retry');
    expect(uploadBadge({ status: 'CANCELLED', error: { code: 'FILE_DELETED', message: 'x', at: '' } }).label).toBe('Removed from Drive');
  });

  it('offers retry, cancel and open only where they apply, and nothing destructive to readers', () => {
    const open = 'https://drive.google.com/file/d/x/view';
    expect(uploadActions({ status: 'UPLOADED', openUrl: open }, true)).toEqual({ open: true, retry: false, cancel: false, check: true, remove: true });
    expect(uploadActions({ status: 'ACTION_REQUIRED', openUrl: null }, true)).toMatchObject({ open: false, retry: true, cancel: false });
    expect(uploadActions({ status: 'PENDING', openUrl: null }, true)).toMatchObject({ retry: false, cancel: true });
    expect(uploadActions({ status: 'UPLOADED', openUrl: open }, false)).toEqual({ open: true, retry: false, cancel: false, check: false, remove: false });
    expect(uploadActions({ status: 'UPLOADED', openUrl: 'javascript:alert(1)' }, true).open).toBe(false);
  });

  it('shows progress only while uploading and polls only while something can change', () => {
    expect(progressPercent({ status: 'UPLOADING', bytesSent: 5, bytesTotal: 20 })).toBe(25);
    expect(progressPercent({ status: 'UPLOADED', bytesSent: 20, bytesTotal: 20 })).toBeNull();
    expect(progressPercent({ status: 'UPLOADING', bytesSent: 0, bytesTotal: null })).toBeNull();
    expect(isMoving([{ status: 'UPLOADED' }, { status: 'PENDING' }])).toBe(true);
    expect(isMoving([{ status: 'FAILED' }, { status: 'ACTION_REQUIRED' }])).toBe(false);
    expect([formatBytes(null), formatBytes(10), formatBytes(2048), formatBytes(5 * 1024 * 1024)]).toEqual(['—', '10 B', '2.0 KB', '5.0 MB']);
  });

  it('says what “Send to Drive” did', () => {
    expect(syncMessage({ queued: 2, unchanged: 0, reason: null })).toEqual({ tone: 'success', text: '2 files queued for Google Drive.' });
    expect(syncMessage({ queued: 0, unchanged: 0, reason: 'The content is not approved yet.' }).tone).toBe('warning');
    expect(syncMessage({ queued: 0, unchanged: 3, reason: null }).tone).toBe('info');
  });
});
