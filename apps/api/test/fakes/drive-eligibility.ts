import { Types } from 'mongoose';
import type { AppContext } from '../../src/app-context';
import { TokenVault } from '../../src/lib/vault/token-vault';
import { SecretValue } from '../../src/lib/vault/secret';
import { CampaignApprovalModel } from '../../src/modules/approvals/ledger';
import { ContentItemModel, ContentReviewModel } from '../../src/modules/content-studio/models';
import { createDriveModule, createDriveServices, driveIdle } from '../../src/modules/drive/drive.routes';
import { DriveConnectionModel, DriveUploadModel, type DriveUpload } from '../../src/modules/drive/models';
import { IntegrationCredentialService } from '../../src/modules/integrations/credentials/credential.service';
import { ObjectiveInstanceModel, ObjectiveReviewModel } from '../../src/modules/objectives/models';
import { VideoProjectModel } from '../../src/modules/video/models';
import { TEST_TOKEN_KEY } from '../helpers';
import { DRIVE_TEST_ENV } from './drive-setup';
import { DRIVE_SCOPE, driveFailure, FakeDrive, isStart } from './fake-drive';

/** Everything an approval or publication depends on, so a test can show uploading changed none of it. */
async function approvalState(org: Types.ObjectId): Promise<string> {
  const where = { organizationId: org };
  const rows = await Promise.all([ObjectiveInstanceModel.find(where).lean(), ObjectiveReviewModel.find(where).lean(), CampaignApprovalModel.find(where).lean(), ContentItemModel.find(where).lean(), ContentReviewModel.find(where).lean(), VideoProjectModel.find(where).lean()]);
  return JSON.stringify(rows);
}

/**
 * Runs `approve` with a connected Drive and returns what the approval queued by itself. The application's own listeners
 * do the queueing; nothing is uploaded here.
 */
export async function queuedByApproval(ctx: AppContext, organizationId: string, approve: () => Promise<unknown>) {
  const org = new Types.ObjectId(organizationId);
  await DriveConnectionModel.deleteMany({ organizationId: org });
  await DriveUploadModel.deleteMany({ organizationId: org });
  await DriveConnectionModel.create({ organizationId: org, status: 'ACTIVE', account: { id: 'workflow' }, scopes: [DRIVE_SCOPE], rootFolder: { id: 'synthetic-root', name: 'Pulse Grow' }, connectedBy: new Types.ObjectId(), connectedAt: new Date() });
  const { googleDrive } = ctx.config;
  const { vault } = ctx.integrations;
  ctx.config.googleDrive = { configured: true, clientId: DRIVE_TEST_ENV.GOOGLE_DRIVE_CLIENT_ID!, clientSecret: DRIVE_TEST_ENV.GOOGLE_DRIVE_CLIENT_SECRET!, redirectUri: DRIVE_TEST_ENV.GOOGLE_DRIVE_REDIRECT_URI! };
  ctx.integrations.vault = new TokenVault([Buffer.from(TEST_TOKEN_KEY, 'hex')]);
  // Approval listeners follow the most recently built application; some suites build a second one.
  createDriveModule(ctx);
  try {
    await approve();
    await driveIdle();
    const records = await DriveUploadModel.find({ organizationId: org }).lean<DriveUpload[]>();
    return { files: records.map((r) => r.fileName).sort(), statuses: [...new Set(records.map((r) => r.status))] };
  } finally {
    ctx.config.googleDrive = googleDrive;
    ctx.integrations.vault = vault;
    await DriveConnectionModel.deleteMany({ organizationId: org });
    await DriveUploadModel.deleteMany({ organizationId: org });
  }
}

/**
 * Sends an objective's finished files to a synthetic Drive through the real upload service, with one upload failing
 * first and being retried. The connection is stored directly: the OAuth flow behind it is covered by the Drive tests.
 */
export async function sendToDrive(base: AppContext, organizationId: string, objectiveId: string) {
  const org = new Types.ObjectId(organizationId);
  const drive = new FakeDrive();
  const vault = new TokenVault([Buffer.from(TEST_TOKEN_KEY, 'hex')]);
  const ctx: AppContext = {
    ...base,
    queues: undefined,
    driveFetch: drive.fetch,
    config: { ...base.config, googleDrive: { configured: true, clientId: DRIVE_TEST_ENV.GOOGLE_DRIVE_CLIENT_ID!, clientSecret: DRIVE_TEST_ENV.GOOGLE_DRIVE_CLIENT_SECRET!, redirectUri: DRIVE_TEST_ENV.GOOGLE_DRIVE_REDIRECT_URI! } },
    integrations: { ...base.integrations, vault, credentials: new IntegrationCredentialService(vault) },
  };
  await DriveConnectionModel.deleteMany({ organizationId: org });
  await DriveUploadModel.deleteMany({ organizationId: org });
  const root = drive.addFolder('workflow', 'Pulse Grow');
  const created = await DriveConnectionModel.create({ organizationId: org, status: 'ACTIVE', account: { id: 'workflow' }, scopes: [DRIVE_SCOPE], rootFolder: { id: root, name: 'Pulse Grow' }, connectedBy: new Types.ObjectId(), connectedAt: new Date() });
  await ctx.integrations.credentials.save({ organizationId: org }, created._id, 'GOOGLE_DRIVE', { accessToken: new SecretValue('expired'), refreshToken: new SecretValue('synthetic-refresh-workflow'), accessTokenExpiresAt: new Date(0), refreshTokenExpiresAt: null, scopes: [DRIVE_SCOPE] });

  const before = await approvalState(org);
  const { uploads } = createDriveServices(ctx);
  const result = await uploads.planAndQueue(created.toObject(), { objectiveId }, { trigger: 'manual', requestedBy: null });
  const all = () => DriveUploadModel.find({ organizationId: org }).sort({ createdAt: 1, _id: 1 }).lean<DriveUpload[]>();
  if (result.queued) drive.fail(isStart, () => driveFailure(403, 'storageQuotaExceeded'));
  const work = async () => {
    for (const r of await all()) if (r.status === 'PENDING') await uploads.process(organizationId, String(r._id), { isFinal: false }, r.dispatch).catch(() => undefined);
  };
  await work();
  const failed = (await all()).filter((r) => r.status === 'ACTION_REQUIRED');
  const unchangedAfterFailure = (await approvalState(org)) === before;
  if (failed.length) await uploads.planAndQueue(created.toObject(), { objectiveId }, { trigger: 'manual', requestedBy: null });
  await work();
  const records = await all();
  return {
    queued: result.queued,
    reason: result.reason,
    failedFirst: failed.length,
    statuses: [...new Set(records.map((r) => r.status))],
    paths: drive.documents().map((f) => drive.pathOf(f.id).replace(/\/\d{4}\//, '/<year>/')).sort(),
    contents: (name: string) => drive.documents().find((f) => f.name === name)?.content ?? null,
    approvalsUnchanged: unchangedAfterFailure && (await approvalState(org)) === before,
  };
}
