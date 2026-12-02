import { createHash, randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadServerConfig } from '@mp/config/server-env';
import { DRIVE_LIMITS, ORGANIZATION_HEADER, type DriveErrorCode } from '@mp/shared';
import { IntegrationCredentialModel } from '../src/modules/integrations/models/integration-credential.model';
import { OAuthStateModel } from '../src/modules/integrations/models/oauth-state.model';
import { SyncPermanentError, SyncRateLimitedError } from '../src/modules/integrations/sync/sync-engine';
import { ContentAssetModel, ContentItemModel, ContentReviewModel } from '../src/modules/content-studio/models';
import { articleBlocks, buildDocx, buildTextPdf } from '../src/modules/blogs/documents';
import { driveIdle } from '../src/modules/drive/drive.routes';
import { DriveConnectionModel, DriveFolderModel, DriveUploadModel, type DriveUpload } from '../src/modules/drive/models';
import { fileName, safeName } from '../src/modules/drive/names';
import { ObjectiveInstanceModel, ObjectiveReviewModel } from '../src/modules/objectives/models';
import { VideoProjectModel } from '../src/modules/video/models';
import { addMember, BASE_TEST_ENV, buildApp, registerUser, setCookieHeader, useTestDatabase } from './helpers';
import { connectDrive, createRoot, driveContext, DRIVE_TEST_ENV, driveHarness, driveOrg, type DriveOrg } from './fakes/drive-setup';
import { DRIVE_SCOPE, driveFailure, FakeDrive, isChunk, isStart } from './fakes/fake-drive';
import { sourceArticle } from './fakes/source-objective';

useTestDatabase();

const drive = new FakeDrive();
let h: ReturnType<typeof driveHarness>;
beforeAll(() => {
  h = driveHarness(drive);
});
beforeEach(() => {
  drive.clearFailures();
  drive.grantedScope = DRIVE_SCOPE;
});

const as = (who: DriveOrg) => ({
  get: (path: string) => who.user.agent.get(`/api/v1/drive${path}`).set(ORGANIZATION_HEADER, who.orgId),
  post: (path: string, body?: object) => who.user.agent.post(`/api/v1/drive${path}`).set(ORGANIZATION_HEADER, who.orgId).send(body ?? {}),
  put: (path: string, body: object) => who.user.agent.put(`/api/v1/drive${path}`).set(ORGANIZATION_HEADER, who.orgId).send(body),
  delete: (path: string, body?: object) => who.user.agent.delete(`/api/v1/drive${path}`).set(ORGANIZATION_HEADER, who.orgId).send(body ?? {}),
});

let accounts = 0;
/** A new organization connected to its own synthetic Google account, with a destination folder. */
async function connected(options: { root?: boolean; account?: string; harness?: ReturnType<typeof driveHarness> } = {}) {
  const who = await driveOrg((options.harness ?? h).app, 'SYNTHETIC Drive org');
  accounts += 1;
  const account = options.account ?? `account${accounts}`;
  await connectDrive(who, account);
  if (options.root !== false) expect((await createRoot(who)).status).toBe(200);
  return { ...who, account };
}

/** An approved video made in the studio on its own, whose rendered file is in local storage. */
async function studioVideo(org: Types.ObjectId, data: Buffer, title = 'SYNTHETIC studio video') {
  const _id = new Types.ObjectId();
  const storageKey = `${org}/videos/${_id}.mp4`;
  await h.ctx.media.storage.put(storageKey, data, 'video/mp4');
  await VideoProjectModel.collection.insertOne({ _id, organizationId: org, title, status: 'APPROVED', objectiveLink: null, ugc: null, script: null, plan: null, assets: [], publicationPrep: null, publications: [], renders: [{ status: 'SUCCEEDED', startedAt: new Date(), finishedAt: new Date(), storageKey }], createdAt: new Date(), updatedAt: new Date() });
  return { id: String(_id), storageKey };
}

const record = (id: unknown) => DriveUploadModel.findOne({ _id: id as Types.ObjectId }).setOptions({ skipTenantGuard: true }).select('+session').lean<DriveUpload>() as Promise<DriveUpload>;
const run = (r: DriveUpload, isFinal = false) => h.services.uploads.process(String(r.organizationId), String(r._id), { isFinal }, r.dispatch);

/** Connects, queues one studio video and returns its upload record. */
async function queuedVideo(bytes = 1024) {
  const who = await connected();
  const data = randomBytes(bytes);
  const video = await studioVideo(who.org, data);
  expect((await as(who).post('/sync', { videoProjectId: video.id })).body.data.queued).toBe(1);
  const upload = (await DriveUploadModel.findOne({ organizationId: who.org }).lean<DriveUpload>())!;
  return { who, data, video, upload };
}

const expectFailure = async (r: DriveUpload, code: DriveErrorCode, status: DriveUpload['status']) => {
  const after = await record(r._id);
  expect({ code: after.error?.code, status: after.status }).toEqual({ code, status });
  return after;
};

describe('configuration', () => {
  const base = { ...BASE_TEST_ENV, MONGODB_URI: 'mongodb://127.0.0.1:27017/synthetic' };
  it('is off by default and starts with blank placeholders', () => {
    expect(loadServerConfig(base).googleDrive).toEqual({ configured: false });
    expect(loadServerConfig({ ...base, GOOGLE_DRIVE_ENABLED: 'false', GOOGLE_DRIVE_CLIENT_ID: '', GOOGLE_DRIVE_CLIENT_SECRET: '', GOOGLE_DRIVE_REDIRECT_URI: '' }).googleDrive).toEqual({ configured: false });
  });
  it('refuses to be enabled without every value and the encryption key', () => {
    expect(() => loadServerConfig({ ...base, GOOGLE_DRIVE_ENABLED: 'true' })).toThrow(/GOOGLE_DRIVE_CLIENT_ID[\s\S]*TOKEN_ENCRYPTION_KEY/);
    expect(loadServerConfig({ ...base, ...DRIVE_TEST_ENV }).googleDrive.configured).toBe(true);
  });
  it('never takes the Google Ads client as its own', () => {
    const ads = { GOOGLE_CLIENT_ID: 'ads', GOOGLE_CLIENT_SECRET: 'ads', GOOGLE_REDIRECT_URI: 'http://localhost:3000/x', TOKEN_ENCRYPTION_KEY: DRIVE_TEST_ENV.TOKEN_ENCRYPTION_KEY! };
    expect(loadServerConfig({ ...base, ...ads }).googleDrive.configured).toBe(false);
  });
  it('reports itself unavailable when not configured', async () => {
    const off = driveHarness(drive, driveContext(drive, { GOOGLE_DRIVE_ENABLED: 'false' }));
    const who = await driveOrg(off.app);
    const status = await as(who).get('/status');
    expect(status.body.data).toMatchObject({ available: false, connection: null });
    expect((await as(who).post('/connect')).status).toBe(503);
    // Approval listeners follow the most recently built application: hand them back to the shared one.
    buildApp(h.ctx);
  });
});

describe('authorization', () => {
  it('asks Google for the drive.file permission only, with state and PKCE', async () => {
    const who = await driveOrg(h.app);
    const started = await as(who).post('/connect');
    const url = new URL(started.body.data.authorizationUrl);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe(DRIVE_SCOPE);
    expect(url.searchParams.get('include_granted_scopes')).toBe('false');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('redirect_uri')).toBe(DRIVE_TEST_ENV.GOOGLE_DRIVE_REDIRECT_URI);
    expect(url.toString()).not.toContain('client-secret');
    expect(setCookieHeader(started, 'mp_oauth_google_drive')).toMatch(/HttpOnly/i);
    const stored = await OAuthStateModel.findOne({ organizationId: who.org }).select('+codeVerifier').lean();
    expect(stored!.stateHash).not.toBe(url.searchParams.get('state'));
    expect(stored!.codeVerifier).toHaveProperty('ct');
  });

  it('stores tokens only encrypted and never returns them', async () => {
    const who = await driveOrg(h.app);
    const landed = await connectDrive(who, 'secretive');
    expect(landed.pathname).toBe('/workspace/integrations/google-drive');
    expect(landed.searchParams.get('connected')).toBe('new');
    const raw = JSON.stringify(await IntegrationCredentialModel.collection.find({ organizationId: who.org }).toArray());
    expect(raw).toContain('GOOGLE_DRIVE');
    expect(raw).not.toContain('synthetic-access');
    expect(raw).not.toContain('synthetic-refresh');
    const status = await as(who).get('/status');
    expect(status.body.data.connection).toMatchObject({ status: 'ACTIVE', account: { email: 'secretive@example.test' }, scopes: [DRIVE_SCOPE], rootFolder: null });
    expect(JSON.stringify(status.body)).not.toMatch(/synthetic-(access|refresh)|client-secret/);
  });

  it('rejects a forged, replayed or foreign-browser callback', async () => {
    const who = await driveOrg(h.app);
    const forged = await who.user.agent.get('/api/v1/drive/callback').query({ state: 'x'.repeat(43), code: 'code-a' });
    expect(forged.headers.location).toContain('error=invalid_state');
    const started = await as(who).post('/connect');
    const state = new URL(started.body.data.authorizationUrl).searchParams.get('state')!;
    const elsewhere = await request(h.app).get('/api/v1/drive/callback').query({ state, code: 'code-a' });
    expect(elsewhere.headers.location).toContain('error=browser_mismatch');
    // The state was consumed by that attempt.
    const replay = await who.user.agent.get('/api/v1/drive/callback').query({ state, code: 'code-a' });
    expect(replay.headers.location).toContain('error=invalid_state');
    expect(await DriveConnectionModel.countDocuments({ organizationId: who.org })).toBe(0);
  });

  it('refuses a grant without the Drive permission and revokes it', async () => {
    const who = await driveOrg(h.app);
    drive.grantedScope = 'openid';
    const landed = await connectDrive(who, 'narrow');
    expect(landed.searchParams.get('error')).toBe('missing_permissions');
    expect(drive.revoked).toContain('synthetic-refresh-narrow');
    expect(await IntegrationCredentialModel.countDocuments({ organizationId: who.org })).toBe(0);
  });

  it('requires integration permissions', async () => {
    const owner = await driveOrg(h.app);
    const viewer = { ...owner, user: await registerUser(h.app, 'Viewer') };
    await addMember(owner.user, owner.orgId, viewer.user, 'VIEWER');
    expect((await as(viewer).post('/connect')).status).toBe(403);
    expect((await as(viewer).put('/root', { action: 'create' })).status).toBe(403);
    expect((await as(viewer).post('/sync', { contentId: String(new Types.ObjectId()) })).status).toBe(403);
    expect((await request(h.app).get('/api/v1/drive/status')).status).toBe(401);
  });

  it('refreshes an expired access token once and keeps going', async () => {
    const { who, upload } = await queuedVideo();
    drive.expireAccessTokens();
    await expect(run(upload)).resolves.toEqual({ status: 'UPLOADED' });
    expect((await as(who).get('/status')).body.data.connection.status).toBe('ACTIVE');
  });

  it('asks for reconnection when Google revoked the refresh token, and resumes after it', async () => {
    const { who, upload } = await queuedVideo();
    drive.expireAccessTokens();
    drive.deadRefreshTokens.add(`synthetic-refresh-${who.account}`);
    await expect(run(upload)).rejects.toBeInstanceOf(SyncPermanentError);
    await expectFailure(upload, 'AUTH', 'ACTION_REQUIRED');
    expect((await as(who).get('/status')).body.data.connection.status).toBe('REAUTH_REQUIRED');
    drive.deadRefreshTokens.clear();
    expect((await connectDrive(who, who.account)).searchParams.get('connected')).toBe('reauthorized');
    const [after] = await h.work(who.org);
    expect(after!.status).toBe('UPLOADED');
  });

  it('disconnects: revokes, deletes the tokens, cancels waiting uploads and keeps the local file', async () => {
    const { who, video, upload } = await queuedVideo();
    const gone = await as(who).delete('/connection');
    expect(gone.body.data).toMatchObject({ revoked: true, status: { connection: null } });
    expect(drive.revoked).toContain(`synthetic-refresh-${who.account}`);
    expect(await IntegrationCredentialModel.countDocuments({ organizationId: who.org })).toBe(0);
    await expectFailure(upload, 'DISCONNECTED', 'CANCELLED');
    await expect(run(upload)).resolves.toEqual({ status: 'CANCELLED' });
    expect(await h.ctx.media.storage.size(video.storageKey)).toBe(1024);
    expect((await as(who).delete('/connection')).status).toBe(409);
    expect((await as(who).post('/sync', { videoProjectId: video.id })).status).toBe(409);
  });

  it('does not revoke a grant another organization depends on', async () => {
    const first = await connected({ account: 'shared', root: false });
    await connected({ account: 'shared', root: false });
    drive.revoked.length = 0;
    expect((await as(first).delete('/connection')).body.data.revoked).toBe(false);
    expect(drive.revoked).toEqual([]);
  });

  it('forgets the folder when a different Google account is connected', async () => {
    const who = await connected();
    await connectDrive(who, 'someone-else');
    expect((await as(who).get('/status')).body.data.connection).toMatchObject({ account: { email: 'someone-else@example.test' }, rootFolder: null });
  });
});

describe('destination folder and preferences', () => {
  it('creates "Pulse Grow" once and lets a person choose another folder', async () => {
    const who = await connected();
    await createRoot(who);
    expect(drive.folders(who.account).map((f) => f.name)).toEqual(['Pulse Grow']);
    const mine = drive.addFolder(who.account, 'Marketing files');
    const listed = (await as(who).get('/folders')).body.data.folders.map((f: { name: string }) => f.name);
    expect(listed).toEqual(['Pulse Grow', 'Marketing files']);
    const chosen = await as(who).put('/root', { action: 'select', folderId: mine });
    expect(chosen.body.data.connection.rootFolder).toMatchObject({ id: mine, name: 'Marketing files', openUrl: `https://drive.google.com/drive/folders/${mine}` });
  });

  it('refuses folders it cannot use, including another organization’s', async () => {
    const a = await connected({ account: 'both' });
    const b = await connected({ account: 'both', root: false });
    const rootOfA = (await as(a).get('/status')).body.data.connection.rootFolder.id;
    expect((await as(b).put('/root', { action: 'select', folderId: rootOfA })).status).toBe(400);
    expect((await as(b).get('/folders')).body.data.folders).toEqual([]);
    expect((await as(b).put('/root', { action: 'select', folderId: 'does-not-exist' })).status).toBe(400);
    await createRoot(b);
    expect((await as(b).get('/status')).body.data.connection.rootFolder.id).not.toBe(rootOfA);
  });

  it('starts with sensible preferences and saves changes', async () => {
    const who = await connected();
    expect((await as(who).get('/status')).body.data.connection.preferences).toEqual({ autoUpload: true, sourceFiles: true, images: true, organizeByYear: true });
    expect((await as(who).put('/preferences', { sourceFiles: false })).body.data.connection.preferences).toMatchObject({ sourceFiles: false, images: true });
    expect((await as(who).put('/preferences', {})).status).toBe(400);
    expect((await as(who).put('/preferences', { everything: true })).status).toBe(400);
  });

  it('keeps names safe', () => {
    expect(safeName('..\\..//Intake: "2026"?*<>|\u0000‮')).toBe('Intake 2026');
    expect(safeName(' ... ')).toBe('Untitled');
    expect(safeName('लंदन आवास')).toBe('लंदन आवास');
    expect(Array.from(safeName('x'.repeat(500)))).toHaveLength(DRIVE_LIMITS.folderName);
    expect(fileName('a/b', 'MP4', 3)).toBe('a b (v3).mp4');
  });
});

describe('an approved article', () => {
  async function article(title = 'SYNTHETIC: rooms near campus?') {
    const who = await connected();
    const source = await sourceArticle(who.orgId, title);
    await ContentItemModel.updateOne({ _id: source.itemId, organizationId: who.org }, { $set: { body: { introduction: '<p>Intro</p>', sections: [{ heading: 'Costs', level: 2, html: '<ul><li>Rent</li></ul>' }] } } });
    const assets = await ContentAssetModel.find({ organizationId: who.org }).sort({ _id: 1 });
    for (const [i, a] of assets.entries()) {
      const storageKey = `${who.orgId}/images/${a._id}.png`;
      await h.ctx.media.storage.put(storageKey, Buffer.from(`synthetic image ${i}`), 'image/png');
      await ContentAssetModel.updateOne({ _id: a._id, organizationId: who.org }, { $set: { storageKey, mimeType: 'image/png' } });
    }
    return { who, source };
  }

  it('goes to Blogs/<year>/<title> once, with checksums, associations and open links', async () => {
    const { who, source } = await article();
    await source.approve();
    const sent = await as(who).post('/sync', { objectiveId: source.objectiveId });
    expect(sent.status).toBe(202);
    expect(sent.body.data).toMatchObject({ queued: 6, unchanged: 0, reason: null });
    const records = await h.work(who.org);
    expect(records.map((r) => r.status)).toEqual(Array(6).fill('UPLOADED'));
    const folder = `Pulse Grow/Blogs/${new Date().getUTCFullYear()}/SYNTHETIC rooms near campus`;
    expect(drive.documents(who.account).map((f) => drive.pathOf(f.id)).sort()).toEqual(['article.docx', 'article.html', 'article.md', 'article.pdf', 'images/image-1.png', 'images/image-2.png'].map((n) => `${folder}/${n}`));
    for (const r of records) {
      const file = drive.files.get(r.externalFileId!)!;
      expect(createHash('sha256').update(file.content!).digest('hex')).toBe(r.checksum);
      expect(r).toMatchObject({ bytesTotal: file.content!.length, bytesSent: file.content!.length, externalFolderId: file.parents[0], revision: 1 });
      expect(String(r.contentId)).toBe(source.itemId);
      expect(String(r.objective!.id)).toBe(source.objectiveId);
    }
    const listed = await as(who).get(`/uploads?contentId=${source.itemId}`);
    expect(listed.body.data.items).toHaveLength(6);
    expect(listed.body.data.items[0].openUrl).toMatch(/^https:\/\/drive\.google\.com\/file\/d\//);
    expect(listed.body.meta.pagination.total).toBe(6);

    // The same revision again: nothing is queued, no second folder or file.
    const again = await as(who).post('/sync', { contentId: source.itemId });
    expect(again.body.data).toMatchObject({ queued: 0, unchanged: 6 });
    await Promise.all(records.map((r) => run(r)));
    expect(drive.documents(who.account)).toHaveLength(6);
    expect(drive.folders(who.account)).toHaveLength(5);
  });

  it('changes no approval, review or content, whether the upload succeeds or fails', async () => {
    const { who, source } = await article();
    await source.approve();
    const snapshot = async () =>
      JSON.stringify([
        await ObjectiveInstanceModel.find({ organizationId: who.org }).lean(),
        await ObjectiveReviewModel.find({ organizationId: who.org }).lean(),
        await ContentItemModel.find({ organizationId: who.org }).lean(),
        await ContentReviewModel.find({ organizationId: who.org }).lean(),
        await ContentAssetModel.find({ organizationId: who.org }).lean(),
      ]);
    const before = await snapshot();
    drive.fail(isStart, () => driveFailure(403, 'storageQuotaExceeded'), 3);
    await as(who).post('/sync', { objectiveId: source.objectiveId });
    const records = await h.work(who.org);
    expect(new Set(records.map((r) => r.status))).toEqual(new Set(['ACTION_REQUIRED', 'UPLOADED']));
    expect(await snapshot()).toBe(before);
  });

  it('uploads nothing that is not approved, and drops a queued file that loses its approval', async () => {
    const { who, source } = await article();
    const early = await as(who).post('/sync', { objectiveId: source.objectiveId });
    expect(early.body.data).toMatchObject({ queued: 0 });
    expect(early.body.data.reason).toContain('approval does not cover');
    await source.approve();
    await as(who).post('/sync', { objectiveId: source.objectiveId });
    await source.withdraw();
    const records = await h.work(who.org);
    expect(records.every((r) => r.status === 'CANCELLED' && r.error?.code === 'SUPERSEDED')).toBe(true);
    expect(drive.documents(who.account)).toEqual([]);
    // Approved again: the same records run.
    await source.approve();
    await as(who).post('/sync', { objectiveId: source.objectiveId });
    expect((await h.work(who.org)).every((r) => r.status === 'UPLOADED')).toBe(true);
  });

  it('keeps the old file and adds a new revision when approved content changes', async () => {
    const { who, source } = await article();
    await source.approve();
    await as(who).post('/sync', { objectiveId: source.objectiveId });
    await h.work(who.org);
    await ContentItemModel.updateOne({ _id: source.itemId, organizationId: who.org }, { $set: { 'body.conclusion': '<p>New ending</p>' } });
    expect((await as(who).post('/sync', { objectiveId: source.objectiveId })).body.data).toMatchObject({ queued: 4, unchanged: 2 });
    await h.work(who.org);
    const names = drive.documents(who.account).map((f) => f.name).filter((n) => n.startsWith('article'));
    expect(names.sort()).toEqual(['article (v2).docx', 'article (v2).html', 'article (v2).md', 'article (v2).pdf', 'article.docx', 'article.html', 'article.md', 'article.pdf']);
  });

  it('follows the preferences, and gives two articles with one title their own folders', async () => {
    const { who, source } = await article('SYNTHETIC same title');
    const twin = await sourceArticle(who.orgId, 'SYNTHETIC same title').catch(() => null);
    await as(who).put('/preferences', { sourceFiles: false, images: false, organizeByYear: false });
    await source.approve();
    await as(who).post('/sync', { objectiveId: source.objectiveId });
    if (twin) {
      await twin.approve();
      await as(who).post('/sync', { objectiveId: twin.objectiveId });
    }
    await h.work(who.org);
    const paths = drive.documents(who.account).map((f) => drive.pathOf(f.id));
    expect(paths).toContain('Pulse Grow/Blogs/SYNTHETIC same title/article.html');
    expect(paths.some((p) => p.endsWith('.md') || p.includes('/images/'))).toBe(false);
    if (twin) expect(new Set(paths.map((p) => p.split('/')[2])).size).toBe(2);
  });

  it('builds Word and PDF copies, and skips the PDF it cannot write faithfully', () => {
    const input: Parameters<typeof articleBlocks>[0] = { title: 'T & <t>', status: 'APPROVED', language: 'en', publicationUrl: null, body: { introduction: '<p>Café — “quoted”</p>', sections: [{ heading: 'H', level: 2, html: `<p>${'word '.repeat(2000)}</p>` }] } as never };
    const blocks = articleBlocks(input);
    const docx = buildDocx(blocks);
    expect(docx.subarray(0, 2).toString()).toBe('PK');
    expect(docx.toString('utf8')).toContain('T &amp; &lt;t&gt;');
    const pdf = buildTextPdf(blocks)!;
    expect(pdf.subarray(0, 8).toString()).toBe('%PDF-1.4');
    expect(pdf.toString('latin1').match(/\/Type \/Page /g)!.length).toBeGreaterThan(1);
    expect(Number(/startxref\n(\d+)/.exec(pdf.toString('latin1'))![1])).toBe(pdf.toString('latin1').indexOf('xref\n0 '));
    expect(buildTextPdf(articleBlocks({ ...input, title: 'लंदन' }))).toBeNull();
  });
});

describe('background uploads', () => {
  const big = DRIVE_LIMITS.chunkBytes * 2 + 12_345;

  it('sends a large file in pieces and resumes an interrupted one where it stopped', async () => {
    const { who, data, upload } = await queuedVideo(big);
    const reads: number[] = [];
    const original = h.ctx.media.storage.readRange.bind(h.ctx.media.storage);
    h.ctx.media.storage.readRange = async (key, start, length) => {
      reads.push(length);
      return original(key, start, length);
    };
    drive.calls.length = 0;
    let chunks = 0;
    drive.fail((c) => isChunk(c) && c.bytes > 0 && (chunks += 1) === 2, () => {
      throw new TypeError('synthetic network interruption');
    });
    await expect(run(upload)).rejects.toMatchObject({ code: 'TRANSIENT' });
    const interrupted = await expectFailure(upload, 'TRANSIENT', 'PENDING');
    expect(interrupted.session).toHaveProperty('ct');
    expect(JSON.stringify(interrupted)).not.toContain('upload_id');
    expect(interrupted.bytesSent).toBe(DRIVE_LIMITS.chunkBytes);

    drive.calls.length = 0;
    await expect(run(interrupted)).resolves.toEqual({ status: 'UPLOADED' });
    const puts = drive.calls.filter(isChunk);
    expect(puts[0]!.contentRange).toBe(`bytes */${big}`);
    expect(puts[1]!.contentRange).toMatch(new RegExp(`^bytes ${DRIVE_LIMITS.chunkBytes}-`));
    expect(drive.calls.filter(isStart)).toHaveLength(0);
    expect(Math.max(...reads)).toBeLessThanOrEqual(DRIVE_LIMITS.chunkBytes);
    const [file] = drive.documents(who.account);
    expect(file!.content!.equals(data)).toBe(true);
    expect((await record(upload._id)).session).toBeNull();
    h.ctx.media.storage.readRange = original;
  });

  it('starts again when the upload session expired', async () => {
    const { upload } = await queuedVideo();
    drive.fail(isChunk, () => driveFailure(404, 'notFound'));
    await expect(run(upload)).rejects.toMatchObject({ code: 'TRANSIENT' });
    await expect(run(await record(upload._id))).resolves.toEqual({ status: 'UPLOADED' });
  });

  it.each<[string, number, string, DriveErrorCode]>([
    ['a full account', 403, 'storageQuotaExceeded', 'QUOTA'],
    ['a refused permission', 403, 'insufficientFilePermissions', 'PERMISSION'],
  ])('stops for %s and keeps the local file; retry works afterwards', async (_label, status, reason, code) => {
    const { who, video, upload } = await queuedVideo();
    drive.fail(isStart, () => driveFailure(status, reason));
    await expect(run(upload)).rejects.toBeInstanceOf(SyncPermanentError);
    await expectFailure(upload, code, 'ACTION_REQUIRED');
    expect(await h.ctx.media.storage.size(video.storageKey)).toBe(1024);
    const listed = (await as(who).get('/uploads?status=ACTION_REQUIRED')).body.data.items[0];
    expect(listed.error.message).not.toContain('synthetic');
    expect((await as(who).post(`/uploads/${upload._id}/retry`)).status).toBe(202);
    expect((await h.work(who.org))[0]!.status).toBe('UPLOADED');
  });

  it('waits out a rate limit without using up attempts', async () => {
    const { upload } = await queuedVideo();
    drive.fail(isStart, () => driveFailure(429, 'rateLimitExceeded', { 'retry-after': '7' }));
    const error = await run(upload).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SyncRateLimitedError);
    expect((error as SyncRateLimitedError).retryAfterMs).toBe(7000);
    expect(await expectFailure(upload, 'RATE_LIMIT', 'PENDING')).toMatchObject({ attempts: 0, waits: 1 });
    await expect(run(await record(upload._id))).resolves.toEqual({ status: 'UPLOADED' });
  });

  it('retries server errors and gives up when the attempts are used', async () => {
    const { upload } = await queuedVideo();
    drive.fail(isStart, () => driveFailure(500, 'backendError'), 100);
    for (let i = 1; i < DRIVE_LIMITS.maxAttempts; i += 1) {
      await expect(run(upload)).rejects.toMatchObject({ code: 'TRANSIENT' });
      expect(await record(upload._id)).toMatchObject({ status: 'PENDING', attempts: i });
    }
    await expect(run(upload, true)).rejects.toBeInstanceOf(SyncPermanentError);
    await expectFailure(upload, 'TRANSIENT', 'FAILED');
    await expect(run(upload)).resolves.toEqual({ status: 'FAILED' });
  });

  it('reports a missing local file', async () => {
    const { upload, video } = await queuedVideo();
    await h.ctx.media.storage.delete(video.storageKey);
    await expect(run(upload)).rejects.toBeInstanceOf(SyncPermanentError);
    await expectFailure(upload, 'SOURCE_MISSING', 'ACTION_REQUIRED');
  });

  it('never sends one file twice when workers overlap', async () => {
    const { who, upload } = await queuedVideo();
    const results = await Promise.allSettled([run(upload), run(upload)]);
    expect(results.filter((r) => r.status === 'fulfilled').map((r) => (r as PromiseFulfilledResult<unknown>).value)).toContainEqual({ status: 'UPLOADED' });
    expect(drive.documents(who.account)).toHaveLength(1);
  });

  it('recovers an upload a crashed worker left behind, without a second copy', async () => {
    const { who, upload } = await queuedVideo();
    await run(upload);
    // The worker stopped after Drive stored the file and before the record said so.
    await DriveUploadModel.updateOne({ _id: upload._id, organizationId: who.org }, { $set: { status: 'UPLOADING', leaseUntil: new Date(Date.now() + 60_000), externalFileId: null } });
    await expect(run(upload)).rejects.toBeInstanceOf(SyncRateLimitedError);
    await DriveUploadModel.updateOne({ _id: upload._id, organizationId: who.org }, { $set: { leaseUntil: new Date(Date.now() - 1000) } });
    expect((await h.services.uploads.sweep(new Date(Date.now() + 1000))).recovered).toBeGreaterThanOrEqual(1);
    const next = await record(upload._id);
    expect(next).toMatchObject({ status: 'PENDING', dispatch: upload.dispatch + 1 });
    // The job of the earlier dispatch is stale.
    await expect(run(upload)).resolves.toEqual({ status: 'PENDING' });
    drive.calls.length = 0;
    await expect(run(next)).resolves.toEqual({ status: 'UPLOADED' });
    expect(drive.calls.filter(isStart)).toHaveLength(0);
    expect(drive.documents(who.account)).toHaveLength(1);
  });

  it('makes a deleted folder again, and asks for a new one when the destination is gone', async () => {
    const { who, video, upload } = await queuedVideo();
    await run(upload);
    const file = drive.documents(who.account)[0]!;
    drive.files.get(file.parents[0]!)!.trashed = true;
    file.trashed = true;
    await as(who).post('/sync', { videoProjectId: video.id });
    expect((await h.work(who.org))[0]!.status).toBe('UPLOADED');
    expect(drive.documents(who.account).map((f) => drive.pathOf(f.id))).toEqual(['Pulse Grow/Videos/Remotion/SYNTHETIC studio video/final-video.mp4']);

    for (const f of drive.files.values()) if (f.account === who.account) f.trashed = true;
    await as(who).post(`/uploads/${upload._id}/check`);
    await expectFailure(upload, 'FILE_DELETED', 'ACTION_REQUIRED');
    await as(who).post(`/uploads/${upload._id}/retry`);
    await h.work(who.org);
    await expectFailure(upload, 'FOLDER_MISSING', 'ACTION_REQUIRED');
    expect((await as(who).get('/status')).body.data.connection.lastError.code).toBe('FOLDER_MISSING');
    await createRoot(who);
    expect((await h.work(who.org))[0]!.status).toBe('UPLOADED');
  });

  it('cancels a waiting or running upload', async () => {
    const waiting = await queuedVideo();
    expect((await as(waiting.who).post(`/uploads/${waiting.upload._id}/cancel`)).body.data.upload.status).toBe('CANCELLED');
    await expect(run(waiting.upload)).resolves.toEqual({ status: 'CANCELLED' });

    const running = await queuedVideo(big);
    drive.fail(isChunk, () => {
      void 0;
      return new Response(null, { status: 308, headers: {} });
    });
    const original = h.ctx.media.storage.readRange.bind(h.ctx.media.storage);
    let reads = 0;
    h.ctx.media.storage.readRange = async (key, start, length) => {
      if ((reads += 1) === 5) await DriveUploadModel.updateOne({ _id: running.upload._id, organizationId: running.who.org }, { $set: { cancelRequested: true } });
      return original(key, start, length);
    };
    await expect(run(running.upload)).resolves.toEqual({ status: 'CANCELLED' });
    h.ctx.media.storage.readRange = original;
    expect(drive.documents(running.who.account)).toEqual([]);
  });

  it('removes a Drive copy only on a confirmed request, leaving the local file', async () => {
    const { who, video, upload } = await queuedVideo();
    await run(upload);
    expect((await as(who).delete(`/uploads/${upload._id}/file`)).status).toBe(400);
    expect(drive.documents(who.account)).toHaveLength(1);
    const removed = await as(who).delete(`/uploads/${upload._id}/file`, { confirm: true });
    expect(removed.body.data.upload).toMatchObject({ status: 'CANCELLED', openUrl: null, error: { code: 'FILE_DELETED' } });
    expect(drive.documents(who.account)).toEqual([]);
    expect(await h.ctx.media.storage.size(video.storageKey)).toBe(1024);
    // Planning on a schedule never brings it back; a person can.
    await h.services.uploads.sweep();
    expect((await record(upload._id)).status).toBe('CANCELLED');
  });

  it('queues a studio video when it is approved in Video Production', async () => {
    const who = await connected();
    const video = await studioVideo(who.org, Buffer.from('studio render'));
    await VideoProjectModel.collection.updateOne({ _id: new Types.ObjectId(video.id) }, { $set: { status: 'IN_REVIEW', review: [], qa: [], evidence: [], version: 1, ownerId: new Types.ObjectId(who.user.user.id), objective: 'SYNTHETIC', topic: 'SYNTHETIC', sopSnapshot: null, qaConfirmed: [] } });
    const approved = await who.user.agent.post(`/api/v1/video/projects/${video.id}/review`).set(ORGANIZATION_HEADER, who.orgId).send({ action: 'approve', checklist: ['one', 'two', 'three'], version: 1 });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect((await h.work(who.org)).map((r) => [r.fileName, r.status])).toEqual([['final-video.mp4', 'UPLOADED']]);
  });

  it('queues work approved after connecting when the approval signal was missed, and nothing older', async () => {
    const who = await connected();
    const older = await studioVideo(who.org, Buffer.from('older'), 'SYNTHETIC older video');
    await VideoProjectModel.collection.updateOne({ _id: new Types.ObjectId(older.id) }, { $set: { updatedAt: new Date(Date.now() - 3_600_000) } });
    await studioVideo(who.org, Buffer.from('newer'), 'SYNTHETIC newer video');
    await h.services.uploads.sweep();
    const records = await DriveUploadModel.find({ organizationId: who.org }).lean<DriveUpload[]>();
    expect(records.map((r) => r.title)).toEqual(['SYNTHETIC newer video']);
    await as(who).put('/preferences', { autoUpload: false });
    await studioVideo(who.org, Buffer.from('third'), 'SYNTHETIC third video');
    await h.services.uploads.sweep();
    expect(await DriveUploadModel.countDocuments({ organizationId: who.org })).toBe(1);
  });

  it('queues automatically on a Content Studio approval, only with a folder and automatic upload on', async () => {
    for (const [root, auto, expected] of [[true, true, 1], [false, true, 0], [true, false, 0]] as const) {
      const who = await connected({ root });
      if (!auto) await as(who).put('/preferences', { autoUpload: false });
      const content = (path: string, body: object) => who.user.agent.post(`/api/v1/content-studio${path}`).set(ORGANIZATION_HEADER, who.orgId).send(body);
      const created = await content('/items', { type: 'SOCIAL', platform: 'LINKEDIN', format: 'TEXT_POST', purpose: 'EDUCATIONAL', title: 'SYNTHETIC studio post' });
      expect(created.status).toBe(201);
      const item = created.body.data.item;
      await ContentItemModel.updateOne({ _id: item.id, organizationId: who.org }, { $set: { body: { hook: 'Synthetic hook', caption: 'Synthetic caption', cta: 'Read more', hashtags: ['#synthetic'] } } });
      const submitted = await content(`/items/${item.id}/review`, { action: 'submit', version: item.version });
      expect(submitted.status).toBe(200);
      const approved = await content(`/items/${item.id}/review`, { action: 'approve', version: submitted.body.data.item.version });
      expect(approved.status).toBe(200);
      expect(approved.body.data.item.status).toBe('APPROVED');
      await driveIdle();
      expect(await DriveUploadModel.countDocuments({ organizationId: who.org })).toBe(expected);
      if (expected) expect((await h.work(who.org))[0]).toMatchObject({ status: 'UPLOADED', fileName: 'post-copy.txt', folderPath: ['Social Media', 'LinkedIn', 'SYNTHETIC studio post'] });
    }
  });
});

describe('tenant isolation', () => {
  it('shows and changes only the organization’s own uploads, folders and credentials', async () => {
    const a = await queuedVideo();
    await run(a.upload);
    const b = await connected();
    expect((await as(b).get('/uploads')).body.data.items).toEqual([]);
    expect((await as(b).get('/status')).body.data.counts.UPLOADED).toBe(0);
    for (const action of ['retry', 'cancel', 'check']) expect((await as(b).post(`/uploads/${a.upload._id}/${action}`)).status).toBe(404);
    expect((await as(b).delete(`/uploads/${a.upload._id}/file`, { confirm: true })).status).toBe(404);
    expect((await as(b).post('/sync', { videoProjectId: a.video.id })).status).toBe(404);
    await expect(h.services.uploads.process(b.orgId, String(a.upload._id), { isFinal: false })).resolves.toEqual({ status: 'MISSING' });
    // Another organization's ID in the header is refused outright.
    expect((await b.user.agent.get('/api/v1/drive/uploads').set(ORGANIZATION_HEADER, a.who.orgId)).status).toBe(403);
    const credential = await IntegrationCredentialModel.findOne({ organizationId: a.who.org }).lean();
    await expect(h.ctx.integrations.credentials.read({ organizationId: b.org }, credential!.integrationId)).resolves.toBeNull();
    expect(drive.documents(b.account)).toEqual([]);
    expect(await DriveFolderModel.countDocuments({ organizationId: b.org })).toBe(0);
  });

  it('does not upload for a record whose connection belongs to someone else', async () => {
    const a = await queuedVideo();
    const b = await connected();
    const other = await DriveConnectionModel.findOne({ organizationId: b.org }).lean();
    await DriveUploadModel.updateOne({ _id: a.upload._id, organizationId: a.who.org }, { $set: { connectionId: other!._id } });
    await expect(run(await record(a.upload._id))).resolves.toEqual({ status: 'CANCELLED' });
    expect(drive.documents(b.account)).toEqual([]);
  });
});

describe('a redirect URI under integrations/google-drive', () => {
  it('scopes the browser cookie to it and completes the connection there', async () => {
    const redirect = 'http://localhost:4000/api/v1/integrations/google-drive/callback';
    const app = buildApp(driveContext(new FakeDrive(), { GOOGLE_DRIVE_REDIRECT_URI: redirect }));
    const who = await driveOrg(app);
    const started = await who.user.agent.post('/api/v1/drive/connect').set(ORGANIZATION_HEADER, who.orgId).send({});
    expect(setCookieHeader(started, 'mp_oauth_google_drive')).toContain('Path=/api/v1/integrations/google-drive/callback');
    const url = new URL(started.body.data.authorizationUrl as string);
    expect(url.searchParams.get('redirect_uri')).toBe(redirect);
    const landed = await who.user.agent.get('/api/v1/integrations/google-drive/callback').query({ state: url.searchParams.get('state')!, code: 'code-alias' });
    expect(landed.headers.location).toContain('/workspace/integrations/google-drive?connected=new');
    expect(await DriveConnectionModel.countDocuments({ organizationId: who.org, status: 'ACTIVE' })).toBe(1);
  });
});
