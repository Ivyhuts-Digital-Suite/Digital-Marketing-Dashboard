import type { Types } from 'mongoose';
import { DriveError, type AssetDestination } from './destination';
import { DriveFolderModel, type DriveConnection, type DriveFolder } from './models';
import { orgMark } from './connection.service';
import { safeName, shortHash } from './names';
import type { FolderSegment } from './planner';

const LEASE_MS = 60_000;

const isDuplicateKey = (error: unknown) => (error as { code?: number }).code === 11000;

/**
 * Finds or creates the folders below the destination root, one level at a time and only when a file needs them. The
 * folder IDs are remembered; a deleted folder is noticed and made again. Two workers asking for the same folder at the
 * same time never both create it.
 */
export async function ensureFolders(destination: AssetDestination, connection: DriveConnection, segments: FolderSegment[], wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<string> {
  const org: Types.ObjectId = connection.organizationId;
  const rootId = connection.rootFolder!.id;
  const root = await destination.getFileMetadata(rootId);
  if (!root || root.trashed) throw new DriveError('FOLDER_MISSING', 'The destination folder is gone');

  let parentId = rootId;
  const chain: string[] = [];
  for (const segment of segments) {
    chain.push(segment.key);
    const where = { organizationId: org, accountId: connection.account.id, rootId, chainKey: chain.join('/') };
    parentId = await ensureOne(destination, where, parentId, segment, wait);
  }
  return parentId;
}

async function ensureOne(
  destination: AssetDestination,
  where: { organizationId: Types.ObjectId; accountId: string; rootId: string; chainKey: string },
  parentId: string,
  segment: FolderSegment,
  wait: (ms: number) => Promise<void>,
): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const cached = await DriveFolderModel.findOne(where).lean<DriveFolder>();
    if (cached?.folderId) {
      const found = await destination.getFileMetadata(cached.folderId);
      if (found && !found.trashed && cached.parentId === parentId) return cached.folderId;
      // Deleted in Drive, or its parent was made again: forget it and make a new one.
      await DriveFolderModel.deleteOne({ _id: cached._id, organizationId: where.organizationId, folderId: cached.folderId });
      continue;
    }

    // Claim the folder: insert it, or take over a claim whose owner stopped.
    const leaseUntil = new Date(Date.now() + LEASE_MS);
    let claim: DriveFolder | null = null;
    if (cached) {
      claim = await DriveFolderModel.findOneAndUpdate({ ...where, folderId: null, leaseUntil: { $lt: new Date() } }, { $set: { leaseUntil, parentId } }, { returnDocument: 'after' }).lean<DriveFolder>();
    } else {
      // Another record under the same parent may already use this title.
      const taken = await DriveFolderModel.exists({ organizationId: where.organizationId, accountId: where.accountId, rootId: where.rootId, parentId, name: segment.name, chainKey: { $ne: where.chainKey } });
      const name = taken ? `${safeName(segment.name, 'Folder', 90)} (${segment.key.slice(-6)})` : segment.name;
      try {
        claim = (await DriveFolderModel.create({ ...where, parentId, name, folderId: null, leaseUntil })).toObject();
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
      }
    }
    if (!claim) {
      await wait(250);
      continue;
    }

    try {
      const mark = shortHash(String(where.organizationId), where.rootId, where.chainKey);
      // A folder made by an attempt that stopped before recording it is reused.
      const existing = (await destination.listFiles({ foldersOnly: true, property: ['pgFolder', mark] }))[0];
      const folder = existing ?? (await destination.createFolder({ name: claim.name, parentId, properties: { pgFolder: mark, pgOrg: orgMark(where.organizationId) } }));
      await DriveFolderModel.updateOne({ _id: claim._id, organizationId: where.organizationId }, { $set: { folderId: folder.id, parentId, leaseUntil: null } });
      return folder.id;
    } catch (error) {
      await DriveFolderModel.deleteOne({ _id: claim._id, organizationId: where.organizationId, folderId: null });
      if (error instanceof DriveError && error.notFound) throw new DriveError('TRANSIENT', 'A parent folder is gone; it is made again');
      throw error;
    }
  }
  throw new DriveError('TRANSIENT', 'Another upload is still creating the folder');
}
