import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { Types } from 'mongoose';
import {
  AUDIT_ACTIONS,
  DEFAULT_DRIVE_PREFERENCES,
  DRIVE_ERROR_MESSAGES,
  DRIVE_LIMITS,
  DRIVE_UPLOAD_STATUSES,
  OBJECTIVE_TYPE_DEFS,
  OBJECTIVE_TYPES,
  hasPermission,
  type DriveErrorCode,
  type DriveUploadStatus,
  type ObjectiveType,
} from '@mp/shared';
import type { DriveUploadDto, PaginationMeta } from '@mp/types';
import type { DriveSyncInput, DriveUploadListQuery } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { paginationMeta } from '../../lib/http';
import type { TenantContext } from '../../middleware/organization-context';
import { ContentItemModel } from '../content-studio/models';
import { SyncPermanentError, SyncRateLimitedError } from '../integrations/sync/sync-engine';
import { ObjectiveInstanceModel } from '../objectives/models';
import { VideoProjectModel } from '../video/models';
import type { DriveConnectionService } from './connection.service';
import { orgMark } from './connection.service';
import { DriveError, type ByteSource, type RemoteFile } from './destination';
import { driveOpenUrl } from './google-drive.client';
import { ensureFolders } from './folders';
import { DriveConnectionModel, DriveUploadModel, type DriveConnection, type DriveUpload } from './models';
import { shortHash } from './names';
import { DrivePlanner, plannedFileName, type PlannedFile, type PlanTarget } from './planner';

type Org = Types.ObjectId;

/** An upload that has not reported progress for this long is considered interrupted. Longer than one chunk may take. */
const LEASE_MS = 6 * 60_000;
/** Pending records untouched for this long are queued again if they have no job. */
const STALE_PENDING_MS = 2 * 60_000;
const SWEEP_WINDOW_MS = 24 * 3_600_000;
const UNFINISHED: DriveUploadStatus[] = ['PENDING', 'UPLOADING', 'FAILED', 'ACTION_REQUIRED'];

export interface SyncResult {
  queued: number;
  /** Files already uploaded or already waiting. */
  unchanged: number;
  reason: string | null;
}

export class DriveUploadService {
  readonly planner: DrivePlanner;
  /** Planning started by an approval, so tests and shutdown can wait for it. */
  readonly pending = new Set<Promise<unknown>>();

  constructor(
    private readonly ctx: AppContext,
    private readonly connections: DriveConnectionService,
  ) {
    this.planner = new DrivePlanner(ctx);
  }

  // ── Planning ───────────────────────────────────────────────────────────

  /**
   * Called after work is approved. It runs in the background and can never fail, delay or change the approval: at worst
   * nothing is queued here and the sweep (or a person) queues it later.
   */
  trigger(org: Org, target: PlanTarget): void {
    if (this.connections.unavailableReason()) return;
    const run = (async () => {
      const connection = await this.connections.find(org);
      if (!connection || connection.status === 'DISCONNECTED' || !connection.rootFolder || !connection.preferences.autoUpload) return;
      await this.planAndQueue(connection, target, { trigger: 'auto', requestedBy: null });
    })().catch((error: unknown) => this.ctx.logger.warn({ organizationId: String(org), err: { message: (error as Error).message } }, 'Google Drive planning failed'));
    this.pending.add(run);
    void run.finally(() => this.pending.delete(run));
  }

  async idle(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  async planAndQueue(connection: DriveConnection, target: PlanTarget, options: { trigger: 'auto' | 'manual'; requestedBy: Org | null }): Promise<SyncResult> {
    const org = connection.organizationId;
    const preferences = { ...DEFAULT_DRIVE_PREFERENCES, ...connection.preferences };
    const plan = await this.planner.plan(org, target, preferences);
    let queued = 0;
    let unchanged = 0;
    for (const file of plan.files) {
      if (await this.queueFile(connection, file, options)) queued += 1;
      else unchanged += 1;
    }
    return { queued, unchanged, reason: plan.reason };
  }

  /** Records and queues one file revision. Returns false when there is nothing new to do. */
  private async queueFile(connection: DriveConnection, file: PlannedFile, options: { trigger: 'auto' | 'manual'; requestedBy: Org | null }): Promise<boolean> {
    const org = connection.organizationId;
    const key = shortHash(String(org), connection.account.id, file.recordKey, file.slot, file.revisionKey);
    const blocked = connection.status === 'REAUTH_REQUIRED' ? ({ status: 'ACTION_REQUIRED', error: { code: 'AUTH', at: new Date() } } as const) : null;

    const existing = await DriveUploadModel.findOne({ organizationId: org, key }).lean<DriveUpload>();
    if (existing) {
      let again = existing.status === 'CANCELLED' && existing.error?.code === 'SUPERSEDED';
      if (options.trigger === 'manual') {
        again = ['FAILED', 'ACTION_REQUIRED', 'CANCELLED'].includes(existing.status) || (existing.status === 'UPLOADED' && (await this.removedFromDrive(connection, existing)));
      }
      if (!again || blocked) return false;
      await this.supersede(org, file, key);
      return this.requeue(existing, options.requestedBy, options.trigger);
    }

    await this.supersede(org, file, key);
    const last = await DriveUploadModel.findOne({ organizationId: org, recordKey: file.recordKey, slot: file.slot, accountId: connection.account.id, externalFileId: { $ne: null } }, { revision: 1 }).sort({ revision: -1 }).lean<DriveUpload>();
    const revision = (last?.revision ?? 0) + 1;
    let record: DriveUpload;
    try {
      const created = await DriveUploadModel.create({
        organizationId: org, connectionId: connection._id, accountId: connection.account.id, key,
        recordKey: file.recordKey, slot: file.slot, revisionKey: file.revisionKey, revision,
        objective: file.objective, access: file.access, contentId: file.contentId, videoProjectId: file.videoProjectId, assetId: file.assetId,
        label: file.label, title: file.title, folderPath: file.folder.map((f) => f.name), fileName: plannedFileName(file, revision), mimeType: file.mimeType,
        trigger: options.trigger, requestedBy: options.requestedBy, ...blocked,
      });
      record = created.toObject();
    } catch (error) {
      // Planned at the same moment elsewhere: that record is the one.
      if ((error as { code?: number }).code === 11000) return false;
      throw error;
    }
    if (!blocked) await this.enqueue(record);
    return true;
  }

  /** Older revisions of the same file that never finished are dropped; uploaded ones stay in Drive. */
  private async supersede(org: Org, file: Pick<PlannedFile, 'recordKey' | 'slot'>, key: string): Promise<void> {
    const where = { organizationId: org, recordKey: file.recordKey, slot: file.slot, key: { $ne: key } };
    await DriveUploadModel.updateMany({ ...where, status: 'UPLOADING' }, { $set: { cancelRequested: true } });
    await DriveUploadModel.updateMany({ ...where, status: { $in: ['PENDING', 'FAILED', 'ACTION_REQUIRED'] } }, { $set: { status: 'CANCELLED', error: { code: 'SUPERSEDED', at: new Date() }, session: null } });
  }

  private async removedFromDrive(connection: DriveConnection, record: DriveUpload): Promise<boolean> {
    if (!record.externalFileId || connection.status !== 'ACTIVE') return false;
    return this.connections.guard(connection, async (destination) => {
      const found = await destination.getFileMetadata(record.externalFileId!);
      return !found || found.trashed;
    });
  }

  private async requeue(record: DriveUpload, requestedBy: Org | null, trigger: 'auto' | 'manual'): Promise<boolean> {
    const next = await DriveUploadModel.findOneAndUpdate(
      { _id: record._id, organizationId: record.organizationId, dispatch: record.dispatch, status: { $ne: 'UPLOADING' } },
      { $set: { status: 'PENDING', attempts: 0, waits: 0, error: null, cancelRequested: false, bytesSent: 0, leaseUntil: null, trigger, ...(requestedBy && { requestedBy }) }, $inc: { dispatch: 1 } },
      { returnDocument: 'after' },
    ).lean<DriveUpload>();
    if (!next) return false;
    await this.enqueue(next);
    return true;
  }

  /** Without Redis the record stays pending; the worker's sweep queues it once Redis is available. */
  private async enqueue(record: Pick<DriveUpload, '_id' | 'organizationId' | 'dispatch'>, delayMs = 0): Promise<void> {
    const queues = this.ctx.queues?.integrations;
    if (!queues) return;
    try {
      await queues.enqueueDriveUpload({ organizationId: String(record.organizationId), uploadId: String(record._id), dispatch: record.dispatch }, delayMs);
    } catch (error) {
      this.ctx.logger.warn({ uploadId: String(record._id), err: { message: (error as Error).message } }, 'Could not queue a Google Drive upload');
    }
  }

  /** After a reconnect or a new destination folder: continue what was waiting for it. */
  async resume(org: Org): Promise<void> {
    const connection = await this.connections.find(org);
    if (!connection || connection.status !== 'ACTIVE' || !connection.rootFolder) return;
    const records = await DriveUploadModel.find({
      organizationId: org,
      accountId: connection.account.id,
      $or: [{ status: 'PENDING' }, { status: 'ACTION_REQUIRED', 'error.code': { $in: ['AUTH', 'NO_FOLDER', 'FOLDER_MISSING', 'DISCONNECTED'] } }, { status: 'CANCELLED', 'error.code': 'DISCONNECTED' }],
    }).limit(200).lean<DriveUpload[]>();
    for (const r of records) {
      await DriveUploadModel.updateOne({ _id: r._id, organizationId: org }, { $set: { connectionId: connection._id } });
      await this.requeue(r, null, r.trigger);
    }
  }

  // ── Worker ─────────────────────────────────────────────────────────────

  /**
   * Uploads one record. Safe to run more than once: the record is claimed, the file is looked up in Drive by its key
   * before anything is sent, and an interrupted upload resumes its session.
   */
  async process(organizationId: string, uploadId: string, attempt: { isFinal: boolean }, dispatch?: number): Promise<{ status: string }> {
    const org = new Types.ObjectId(organizationId);
    const id = new Types.ObjectId(uploadId);
    const now = new Date();
    const record = await DriveUploadModel.findOneAndUpdate(
      { _id: id, organizationId: org, ...(dispatch !== undefined && { dispatch }), $or: [{ status: 'PENDING' }, { status: 'UPLOADING', leaseUntil: { $lt: now } }] },
      { $set: { status: 'UPLOADING', leaseUntil: new Date(now.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    )
      .select('+session')
      .lean<DriveUpload>();
    if (!record) {
      const other = await DriveUploadModel.findOne({ _id: id, organizationId: org }).lean<DriveUpload>();
      // A previous worker's claim has not expired yet: come back when it has.
      if (other?.status === 'UPLOADING' && other.leaseUntil && (dispatch === undefined || other.dispatch === dispatch)) throw new SyncRateLimitedError(Math.max(1_000, other.leaseUntil.getTime() - now.getTime()), 'Upload already claimed');
      return { status: other?.status ?? 'MISSING' };
    }
    const finish = async (set: Record<string, unknown>) => {
      await DriveUploadModel.updateOne({ _id: id, organizationId: org, status: 'UPLOADING' }, { $set: { leaseUntil: null, ...set } });
    };
    const cancel = async (code: DriveErrorCode) => {
      await finish({ status: 'CANCELLED', error: { code, at: new Date() }, session: null });
      return { status: 'CANCELLED' };
    };
    if (record.cancelRequested) return cancel('CANCELLED');

    const connection = await this.connections.find(org);
    if (!connection || connection.status === 'DISCONNECTED' || String(connection._id) !== String(record.connectionId) || connection.account.id !== record.accountId) return cancel('DISCONNECTED');

    try {
      if (connection.status !== 'ACTIVE') throw new DriveError('AUTH', 'Google Drive needs to be reconnected');
      if (this.connections.unavailableReason()) throw new DriveError('TRANSIENT', 'Google Drive is not configured on this worker');
      if (!connection.rootFolder) throw new DriveError('NO_FOLDER', 'No destination folder');

      // Planned again from the current records: a file that changed or lost its approval is not sent.
      const target: PlanTarget = record.objective ? { objectiveId: String(record.objective.id) } : record.contentId ? { contentId: String(record.contentId) } : { videoProjectId: String(record.videoProjectId) };
      const plan = await this.planner.plan(org, target, { ...DEFAULT_DRIVE_PREFERENCES, organizeByYear: connection.preferences.organizeByYear, sourceFiles: true, images: true });
      const file = plan.files.find((f) => f.recordKey === record.recordKey && f.slot === record.slot && f.revisionKey === record.revisionKey);
      if (!file) return cancel('SUPERSEDED');

      const source = await file.load();
      const sums = await this.checksums(source);
      const destination = this.connections.destination(connection);
      const folderId = await ensureFolders(destination, connection, file.folder);
      await DriveUploadModel.updateOne({ _id: id, organizationId: org, status: 'UPLOADING' }, { $set: { bytesTotal: source.size, checksum: sums.sha256, externalFolderId: folderId, folderPath: file.folder.map((f) => f.name), leaseUntil: new Date(Date.now() + LEASE_MS) } });

      const existing = (await destination.listFiles({ property: ['pgKey', record.key] }))[0];
      let uploaded: RemoteFile;
      if (existing && existing.md5 === sums.md5) uploaded = existing;
      else {
        const previous = !existing && record.externalFileId ? await destination.getFileMetadata(record.externalFileId) : null;
        const replace = existing?.id ?? (previous && !previous.trashed ? previous.id : null);
        const aad = `mp-drive-session:v1:${org}:${id}`;
        const request = {
          name: record.fileName,
          mimeType: record.mimeType,
          properties: { pgKey: record.key, pgOrg: orgMark(org) },
          source,
          resume: {
            uri: record.session ? this.ctx.integrations.vault!.decrypt(record.session, aad) : null,
            save: async (uri: string | null) => {
              await DriveUploadModel.updateOne({ _id: id, organizationId: org }, { $set: { session: uri ? this.ctx.integrations.vault!.encrypt(uri, aad) : null } });
            },
          },
          onProgress: async (sent: number) => {
            const live = await DriveUploadModel.findOneAndUpdate({ _id: id, organizationId: org, status: 'UPLOADING' }, { $set: { bytesSent: sent, leaseUntil: new Date(Date.now() + LEASE_MS) } }, { returnDocument: 'after' }).lean<DriveUpload>();
            return Boolean(live && !live.cancelRequested);
          },
        };
        uploaded = replace ? await destination.replaceFile(replace, request) : await destination.uploadFile({ ...request, parentId: folderId });
        if (uploaded.md5 && uploaded.md5 !== sums.md5) {
          await DriveUploadModel.updateOne({ _id: id, organizationId: org }, { $set: { externalFileId: uploaded.id } });
          throw new DriveError('TRANSIENT', 'The uploaded file does not match the original');
        }
      }
      const done = new Date();
      await finish({ status: 'UPLOADED', externalFileId: uploaded.id, externalFolderId: folderId, webUrl: uploaded.openUrl, bytesSent: source.size, uploadedAt: done, error: null, session: null });
      await DriveConnectionModel.updateOne({ _id: connection._id, organizationId: org }, { $set: { lastUploadAt: done, lastError: null } });
      return { status: 'UPLOADED' };
    } catch (error) {
      const failure = error instanceof DriveError ? error : new DriveError('UNKNOWN', (error as Error).message ?? 'Upload failed', { retry: 'backoff' });
      this.ctx.logger.warn({ organizationId, uploadId, code: failure.code, err: { message: failure.message.slice(0, 300) } }, 'Google Drive upload did not finish');
      if (failure.code === 'CANCELLED') return cancel('CANCELLED');
      if (failure.code === 'DISCONNECTED') return cancel('DISCONNECTED');
      const problem = { code: failure.code, at: new Date() };
      // A folder or file deleted mid-way is made or sent again.
      const retry = failure.notFound ? 'backoff' : failure.retry;
      if (retry === 'wait') {
        if (record.waits >= DRIVE_LIMITS.maxRateLimitDelays) {
          await finish({ status: 'FAILED', error: problem });
          throw new SyncPermanentError(failure.message);
        }
        await DriveUploadModel.updateOne({ _id: id, organizationId: org, status: 'UPLOADING' }, { $set: { status: 'PENDING', leaseUntil: null, error: problem }, $inc: { waits: 1, attempts: -1 } });
        throw new SyncRateLimitedError(failure.retryAfterMs ?? Math.min(60_000 * 2 ** Math.min(record.waits, 4), 15 * 60_000), failure.message);
      }
      if (retry === 'backoff') {
        const exhausted = attempt.isFinal || record.attempts >= DRIVE_LIMITS.maxAttempts;
        await finish({ status: exhausted ? 'FAILED' : 'PENDING', error: problem, ...(exhausted && { session: null }) });
        if (exhausted) throw new SyncPermanentError(failure.message);
        throw failure;
      }
      await finish({ status: failure.code === 'UNKNOWN' ? 'FAILED' : 'ACTION_REQUIRED', error: problem, session: null });
      if (failure.code === 'AUTH') await this.connections.markReauthorization(connection);
      if (['AUTH', 'QUOTA', 'PERMISSION', 'FOLDER_MISSING'].includes(failure.code)) await DriveConnectionModel.updateOne({ _id: connection._id, organizationId: org }, { $set: { lastError: problem } });
      throw new SyncPermanentError(failure.message);
    }
  }

  private async checksums(source: ByteSource): Promise<{ sha256: string; md5: string }> {
    const sha = createHash('sha256');
    const md5 = createHash('md5');
    for (let at = 0; at < source.size; at += DRIVE_LIMITS.chunkBytes) {
      const chunk = await source.read(at, Math.min(DRIVE_LIMITS.chunkBytes, source.size - at));
      sha.update(chunk);
      md5.update(chunk);
    }
    return { sha256: sha.digest('hex'), md5: md5.digest('hex') };
  }

  /**
   * Recovery, run on a schedule across organizations: interrupted uploads go back to pending, pending records without a
   * job are queued, and work approved since the connection (within the last day) that was missed is planned.
   */
  async sweep(now = new Date()): Promise<{ recovered: number; queued: number; planned: number }> {
    const queues = this.ctx.queues?.integrations;
    let recovered = 0;
    let queued = 0;
    let planned = 0;
    const stuck = await DriveUploadModel.find({ status: 'UPLOADING', updatedAt: { $lt: now }, leaseUntil: { $lt: now } }).setOptions({ skipTenantGuard: true }).limit(200).lean<DriveUpload[]>();
    for (const r of stuck) {
      const exhausted = r.attempts >= DRIVE_LIMITS.maxAttempts;
      const next = await DriveUploadModel.findOneAndUpdate(
        { _id: r._id, organizationId: r.organizationId, status: 'UPLOADING', leaseUntil: { $lt: now } },
        exhausted ? { $set: { status: 'FAILED', leaseUntil: null, error: { code: 'TRANSIENT', at: now } } } : { $set: { status: 'PENDING', leaseUntil: null }, $inc: { dispatch: 1 } },
        { returnDocument: 'after' },
      ).lean<DriveUpload>();
      if (!next) continue;
      recovered += 1;
      if (!exhausted) await this.enqueue(next);
    }
    if (queues) {
      const waiting = await DriveUploadModel.find({ status: 'PENDING', updatedAt: { $lt: new Date(now.getTime() - STALE_PENDING_MS) } }).setOptions({ skipTenantGuard: true }).sort({ updatedAt: 1 }).limit(200).lean<DriveUpload[]>();
      for (const r of waiting) {
        if (await queues.driveJobAlive({ organizationId: String(r.organizationId), uploadId: String(r._id), dispatch: r.dispatch })) continue;
        const next = await DriveUploadModel.findOneAndUpdate({ _id: r._id, organizationId: r.organizationId, status: 'PENDING', dispatch: r.dispatch }, { $inc: { dispatch: 1 } }, { returnDocument: 'after' }).lean<DriveUpload>();
        if (!next) continue;
        await this.enqueue(next);
        queued += 1;
      }
    }
    if (!this.connections.unavailableReason()) {
      const active = await DriveConnectionModel.find({ status: 'ACTIVE', rootFolder: { $ne: null }, 'preferences.autoUpload': true }).setOptions({ skipTenantGuard: true }).limit(500).lean<DriveConnection[]>();
      for (const connection of active) {
        try {
          for (const target of await this.recentlyApproved(connection, now)) planned += (await this.planAndQueue(connection, target, { trigger: 'auto', requestedBy: null })).queued;
        } catch (error) {
          this.ctx.logger.warn({ organizationId: String(connection.organizationId), err: { message: (error as Error).message } }, 'Google Drive sweep failed for an organization');
        }
      }
    }
    return { recovered, queued, planned };
  }

  private async recentlyApproved(connection: DriveConnection, now: Date): Promise<PlanTarget[]> {
    const org = connection.organizationId;
    // Only work touched after the connection was made: connecting never uploads the back catalogue.
    const since = new Date(Math.max(connection.connectedAt.getTime(), now.getTime() - SWEEP_WINDOW_MS));
    const recent = { organizationId: org, updatedAt: { $gte: since } };
    const [objectives, items, videos] = await Promise.all([
      ObjectiveInstanceModel.find({ ...recent, status: { $ne: 'CANCELLED' }, 'deliverables.approval': 'APPROVED' }, { _id: 1 }).sort({ updatedAt: -1 }).limit(50).lean<Array<{ _id: Org }>>(),
      ContentItemModel.find({ ...recent, objectiveLink: null, archivedAt: null, status: { $in: ['APPROVED', 'SCHEDULED', 'PUBLISHED'] } }, { _id: 1 }).sort({ updatedAt: -1 }).limit(50).lean<Array<{ _id: Org }>>(),
      VideoProjectModel.find({ ...recent, objectiveLink: null, status: 'APPROVED' }, { _id: 1 }).sort({ updatedAt: -1 }).limit(25).lean<Array<{ _id: Org }>>(),
    ]);
    return [...objectives.map((o) => ({ objectiveId: String(o._id) })), ...items.map((i) => ({ contentId: String(i._id) })), ...videos.map((v) => ({ videoProjectId: String(v._id) }))];
  }

  // ── People ─────────────────────────────────────────────────────────────

  /** Which records' files a member may see: the same read permission as the work they come from. */
  private visible(tenant: TenantContext): Record<string, unknown> {
    const types = OBJECTIVE_TYPES.filter((t) => hasPermission(tenant.permissions, OBJECTIVE_TYPE_DEFS[t].permissions.read));
    const content = hasPermission(tenant.permissions, OBJECTIVE_TYPE_DEFS.BLOG.permissions.read);
    return { organizationId: tenant.organizationId, access: { $in: [...types, ...(content ? [null] : [])] as Array<ObjectiveType | null> } };
  }

  private async find(tenant: TenantContext, id: string): Promise<DriveUpload> {
    const record = await DriveUploadModel.findOne({ ...this.visible(tenant), _id: new Types.ObjectId(id) }).lean<DriveUpload>();
    if (!record) throw Errors.notFound('Upload');
    return record;
  }

  async list(tenant: TenantContext, query: DriveUploadListQuery): Promise<{ items: DriveUploadDto[]; meta: { pagination: PaginationMeta } }> {
    const filter: Record<string, unknown> = {
      ...this.visible(tenant),
      ...(query.status && { status: query.status }),
      ...(query.objectiveId && { 'objective.id': new Types.ObjectId(query.objectiveId) }),
      ...(query.contentId && { contentId: new Types.ObjectId(query.contentId) }),
      ...(query.videoProjectId && { videoProjectId: new Types.ObjectId(query.videoProjectId) }),
    };
    const [rows, total] = await Promise.all([
      DriveUploadModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean<DriveUpload[]>(),
      DriveUploadModel.countDocuments(filter),
    ]);
    return { items: rows.map((r) => this.dto(r)), meta: { pagination: paginationMeta(query.page, query.limit, total) } };
  }

  async counts(tenant: TenantContext): Promise<Record<DriveUploadStatus, number>> {
    const rows = await DriveUploadModel.aggregate<{ _id: DriveUploadStatus; n: number }>([{ $match: this.visible(tenant) }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
    return Object.fromEntries(DRIVE_UPLOAD_STATUSES.map((s) => [s, rows.find((r) => r._id === s)?.n ?? 0])) as Record<DriveUploadStatus, number>;
  }

  /** "Send to Drive": the finished files of one record, now. Works with automatic upload turned off. */
  async sync(req: Request, tenant: TenantContext, userId: Org, input: DriveSyncInput): Promise<SyncResult> {
    const connection = await this.connections.requireActive(tenant.organizationId);
    if (!connection.rootFolder) throw Errors.conflict(DRIVE_ERROR_MESSAGES.NO_FOLDER);
    await this.assertReadable(tenant, input);
    const target: PlanTarget = input.objectiveId ? { objectiveId: input.objectiveId } : input.contentId ? { contentId: input.contentId } : { videoProjectId: input.videoProjectId! };
    const result = await this.planAndQueue(connection, target, { trigger: 'manual', requestedBy: userId });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.DRIVE_UPLOAD_REQUESTED, resourceType: 'DriveConnection', resourceId: connection._id, metadata: { ...input, queued: result.queued } });
    return result;
  }

  /** The member must be allowed to read the record whose files they are sending. */
  private async assertReadable(tenant: TenantContext, input: DriveSyncInput): Promise<void> {
    const org = tenant.organizationId;
    let objectiveId = input.objectiveId ?? null;
    if (input.contentId) {
      const item = await ContentItemModel.findOne({ _id: new Types.ObjectId(input.contentId), organizationId: org }, { objectiveLink: 1 }).lean();
      if (!item) throw Errors.notFound('Content');
      objectiveId = item.objectiveLink ? String(item.objectiveLink.objectiveId) : null;
    }
    if (input.videoProjectId) {
      const project = await VideoProjectModel.findOne({ _id: new Types.ObjectId(input.videoProjectId), organizationId: org }, { objectiveLink: 1 }).lean();
      if (!project) throw Errors.notFound('Video project');
      objectiveId = project.objectiveLink ? String(project.objectiveLink.objectiveId) : null;
    }
    let type: ObjectiveType = 'BLOG';
    if (objectiveId) {
      const objective = await ObjectiveInstanceModel.findOne({ _id: new Types.ObjectId(objectiveId), organizationId: org }, { type: 1 }).lean();
      if (!objective) throw Errors.notFound('Objective');
      type = objective.type;
    }
    if (!hasPermission(tenant.permissions, OBJECTIVE_TYPE_DEFS[type].permissions.read)) throw Errors.forbidden('You cannot view this work');
  }

  async retry(req: Request, tenant: TenantContext, userId: Org, id: string): Promise<DriveUploadDto> {
    const record = await this.find(tenant, id);
    const connection = await this.connections.requireActive(tenant.organizationId);
    if (!connection.rootFolder) throw Errors.conflict(DRIVE_ERROR_MESSAGES.NO_FOLDER);
    if (record.accountId !== connection.account.id) throw Errors.conflict('This upload belongs to a Google account that is no longer connected. Send the work to Drive again.');
    const deleted = record.status === 'UPLOADED' && (await this.removedFromDrive(connection, record));
    if (!deleted && !['FAILED', 'ACTION_REQUIRED', 'CANCELLED'].includes(record.status)) throw Errors.conflict(record.status === 'UPLOADED' ? 'The file is already in Google Drive.' : 'The upload is already waiting or running.');
    await DriveUploadModel.updateOne({ _id: record._id, organizationId: tenant.organizationId }, { $set: { connectionId: connection._id } });
    if (!(await this.requeue(record, userId, 'manual'))) throw Errors.conflict('The upload changed. Reload and try again.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.DRIVE_UPLOAD_REQUESTED, resourceType: 'DriveUpload', resourceId: record._id, metadata: { retry: true } });
    return this.dto(await this.find(tenant, id));
  }

  async cancel(req: Request, tenant: TenantContext, id: string): Promise<DriveUploadDto> {
    const record = await this.find(tenant, id);
    const where = { _id: record._id, organizationId: tenant.organizationId };
    const stopped = await DriveUploadModel.updateOne({ ...where, status: { $in: UNFINISHED.filter((s) => s !== 'UPLOADING') } }, { $set: { status: 'CANCELLED', error: { code: 'CANCELLED', at: new Date() }, session: null } });
    if (!stopped.modifiedCount) {
      // A running upload stops between two pieces.
      const asked = await DriveUploadModel.updateOne({ ...where, status: 'UPLOADING' }, { $set: { cancelRequested: true } });
      if (!asked.matchedCount) throw Errors.conflict('This upload has already finished.');
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.DRIVE_UPLOAD_CANCELLED, resourceType: 'DriveUpload', resourceId: record._id, metadata: {} });
    return this.dto(await this.find(tenant, id));
  }

  /** Moves the Drive copy to the Drive trash, on an explicit confirmed request. The local file and the content stay. */
  async deleteFile(req: Request, tenant: TenantContext, id: string): Promise<DriveUploadDto> {
    const record = await this.find(tenant, id);
    const connection = await this.connections.requireActive(tenant.organizationId);
    if (record.status !== 'UPLOADED' || !record.externalFileId) throw Errors.conflict('There is no uploaded file to remove.');
    if (record.accountId !== connection.account.id) throw Errors.conflict('This file belongs to a Google account that is no longer connected.');
    await this.connections.guard(connection, (destination) => destination.deleteFile(record.externalFileId!));
    await DriveUploadModel.updateOne({ _id: record._id, organizationId: tenant.organizationId }, { $set: { status: 'CANCELLED', error: { code: 'FILE_DELETED', at: new Date() }, webUrl: null } });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.DRIVE_FILE_DELETED, resourceType: 'DriveUpload', resourceId: record._id, metadata: { fileName: record.fileName } });
    return this.dto(await this.find(tenant, id));
  }

  /** Whether Drive still has the file, for the details view. */
  async check(tenant: TenantContext, id: string): Promise<DriveUploadDto> {
    const record = await this.find(tenant, id);
    const connection = await this.connections.requireActive(tenant.organizationId);
    if (record.status !== 'UPLOADED' || record.accountId !== connection.account.id) return this.dto(record);
    if (await this.removedFromDrive(connection, record)) {
      await DriveUploadModel.updateOne({ _id: record._id, organizationId: tenant.organizationId, status: 'UPLOADED' }, { $set: { status: 'ACTION_REQUIRED', error: { code: 'FILE_DELETED', at: new Date() }, webUrl: null } });
    }
    return this.dto(await this.find(tenant, id));
  }

  dto(r: DriveUpload): DriveUploadDto {
    return {
      id: String(r._id),
      fileName: r.fileName,
      mimeType: r.mimeType,
      label: r.label,
      title: r.title,
      storageProvider: 'google_drive',
      status: r.status,
      folderPath: r.folderPath,
      bytesTotal: r.bytesTotal,
      bytesSent: r.bytesSent,
      attempts: r.attempts,
      checksum: r.checksum,
      externalFileId: r.externalFileId,
      externalFolderId: r.externalFolderId,
      openUrl: r.status === 'UPLOADED' && r.externalFileId ? (r.webUrl ?? driveOpenUrl(r.externalFileId)) : null,
      error: r.error ? { code: r.error.code, message: DRIVE_ERROR_MESSAGES[r.error.code] ?? DRIVE_ERROR_MESSAGES.UNKNOWN, at: r.error.at.toISOString() } : null,
      objective: r.objective ? { id: String(r.objective.id), type: r.objective.type } : null,
      contentId: r.contentId ? String(r.contentId) : null,
      videoProjectId: r.videoProjectId ? String(r.videoProjectId) : null,
      revision: r.revision,
      createdAt: r.createdAt.toISOString(),
      uploadedAt: r.uploadedAt?.toISOString() ?? null,
    };
  }
}
