/**
 * Used ONLY by a throwaway review server: swaps Google Drive for the synthetic fake and runs waiting uploads in place
 * of the worker (the review stack has no Redis). One upload of the Word article fails once with "storage full", so the
 * retry can be reviewed. Never import this from application code.
 */
import type { AppContext } from '../apps/api/src/app-context';
import { createDriveServices } from '../apps/api/src/modules/drive/drive.routes';
import { DriveUploadModel, type DriveUpload } from '../apps/api/src/modules/drive/models';
import { driveFailure, FakeDrive, isStart } from '../apps/api/test/fakes/fake-drive';

export function installFakeDrive(ctx: AppContext): void {
  if (!ctx.config.database.uri.includes('ui_review')) throw new Error('The synthetic Drive is only for a throwaway ui_review database.');
  const drive = new FakeDrive();
  drive.fail((c) => isStart(c) && Boolean(c.body?.includes('article.docx')), () => driveFailure(403, 'storageQuotaExceeded'));
  ctx.driveFetch = drive.fetch;
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const { uploads } = createDriveServices(ctx);
      const waiting = await DriveUploadModel.find({ status: 'PENDING', updatedAt: { $lt: new Date(Date.now() - 1500) } }).setOptions({ skipTenantGuard: true }).limit(20).lean<DriveUpload[]>();
      for (const r of waiting) await uploads.process(String(r.organizationId), String(r._id), { isFinal: false }, r.dispatch).catch(() => undefined);
    } finally {
      busy = false;
    }
  }, 1000).unref();
}
