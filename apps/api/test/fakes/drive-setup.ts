import type { Express } from 'express';
import { Types } from 'mongoose';
import { ORGANIZATION_HEADER } from '@mp/shared';
import { createAppContext, type AppContext } from '../../src/app-context';
import { createLogger } from '../../src/lib/logger';
import { createMailer } from '../../src/lib/mailer';
import { createDriveServices, driveIdle } from '../../src/modules/drive/drive.routes';
import { DriveUploadModel, type DriveUpload } from '../../src/modules/drive/models';
import { buildApp, createOrganization, registerUser, TEST_TOKEN_KEY, testConfig, type TestUser } from '../helpers';
import type { FakeDrive } from './fake-drive';

/** Placeholder values for a configured Google Drive. They are not credentials: every request goes to the fake. */
export const DRIVE_TEST_ENV: Record<string, string> = {
  TOKEN_ENCRYPTION_KEY: TEST_TOKEN_KEY,
  GOOGLE_DRIVE_ENABLED: 'true',
  GOOGLE_DRIVE_CLIENT_ID: 'synthetic-drive-client.apps.googleusercontent.com',
  GOOGLE_DRIVE_CLIENT_SECRET: 'synthetic-drive-client-secret',
  GOOGLE_DRIVE_REDIRECT_URI: 'http://localhost:3000/api/v1/drive/callback',
};

export function driveContext(drive: FakeDrive, env: Record<string, string> = {}, extra: Partial<Parameters<typeof createAppContext>[0]> = {}): AppContext {
  const config = testConfig({ ...DRIVE_TEST_ENV, ...env });
  const logger = createLogger({ level: 'silent' });
  return createAppContext({ config, logger, mailer: createMailer(config, logger, undefined, null), driveFetch: drive.fetch, ...extra });
}

export interface DriveOrg {
  user: TestUser;
  orgId: string;
  org: Types.ObjectId;
}

/** Connects an organization's Drive through the real routes: consent URL, state, browser cookie and callback. */
export async function connectDrive(who: DriveOrg, account: string): Promise<URL> {
  const started = await who.user.agent.post('/api/v1/drive/connect').set(ORGANIZATION_HEADER, who.orgId);
  if (started.status !== 200) throw new Error(`connect failed: ${started.status} ${JSON.stringify(started.body)}`);
  const state = new URL(started.body.data.authorizationUrl as string).searchParams.get('state');
  const callback = await who.user.agent.get('/api/v1/drive/callback').query({ state, code: `code-${account}` });
  return new URL(callback.headers.location as string);
}

export async function driveOrg(app: Express, name = 'Drive Org'): Promise<DriveOrg> {
  const user = await registerUser(app, name);
  const organization = await createOrganization(user, name);
  return { user, orgId: organization.id, org: new Types.ObjectId(organization.id) };
}

export const createRoot = (who: DriveOrg) => who.user.agent.put('/api/v1/drive/root').set(ORGANIZATION_HEADER, who.orgId).send({ action: 'create' });

export function driveHarness(drive: FakeDrive, ctx: AppContext = driveContext(drive)) {
  const app = buildApp(ctx);
  const services = createDriveServices(ctx);
  /** Runs every waiting upload of an organization the way the worker would, one at a time. */
  const work = async (org: Types.ObjectId): Promise<DriveUpload[]> => {
    await driveIdle();
    const waiting = await DriveUploadModel.find({ organizationId: org, status: 'PENDING' }).sort({ createdAt: 1, _id: 1 }).lean<DriveUpload[]>();
    for (const r of waiting) await services.uploads.process(String(org), String(r._id), { isFinal: false }, r.dispatch).catch(() => undefined);
    return DriveUploadModel.find({ organizationId: org }).sort({ createdAt: 1, _id: 1 }).lean<DriveUpload[]>();
  };
  return { ctx, app, services, work };
}
