import { z } from 'zod';
import { DRIVE_LIMITS, DRIVE_UPLOAD_STATUSES } from '@mp/shared';
import { objectIdSchema } from './common';

/** A Drive file or folder ID. Only ever looked up inside the caller's own connection. */
const driveIdSchema = z.string().regex(/^[A-Za-z0-9_-]{5,200}$/, 'Not a Google Drive folder ID');

export const driveRootSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), name: z.string().trim().min(1).max(DRIVE_LIMITS.folderName).optional() }).strict(),
  z.object({ action: z.literal('select'), folderId: driveIdSchema }).strict(),
]);

export const drivePreferencesSchema = z
  .object({ autoUpload: z.boolean().optional(), sourceFiles: z.boolean().optional(), images: z.boolean().optional(), organizeByYear: z.boolean().optional() })
  .strict()
  .refine((p) => Object.values(p).some((v) => v !== undefined), 'Nothing to change');

export const driveUploadListSchema = z
  .object({
    status: z.enum(DRIVE_UPLOAD_STATUSES).optional(),
    objectiveId: objectIdSchema.optional(),
    contentId: objectIdSchema.optional(),
    videoProjectId: objectIdSchema.optional(),
    page: z.coerce.number().int().min(1).max(500).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

/** Exactly one record whose finished files should be sent to Drive now. */
export const driveSyncSchema = z
  .object({ objectiveId: objectIdSchema.optional(), contentId: objectIdSchema.optional(), videoProjectId: objectIdSchema.optional() })
  .strict()
  .refine((s) => [s.objectiveId, s.contentId, s.videoProjectId].filter(Boolean).length === 1, 'Name one objective, content item or video');

export const driveDeleteFileSchema = z.object({ confirm: z.literal(true) }).strict();

export type DriveRootInput = z.infer<typeof driveRootSchema>;
export type DrivePreferencesInput = z.infer<typeof drivePreferencesSchema>;
export type DriveUploadListQuery = z.infer<typeof driveUploadListSchema>;
export type DriveSyncInput = z.infer<typeof driveSyncSchema>;
