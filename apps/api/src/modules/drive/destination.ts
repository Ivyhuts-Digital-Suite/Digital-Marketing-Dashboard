import type { DriveErrorCode } from '@mp/shared';

/**
 * The contract between Pulse Grow's files and an external place they are copied to. The Content Library and its storage
 * stay the source; a destination only receives copies. Google Drive is the one implementation. Connecting, status and
 * disconnecting belong to the connection service, because they are about the organization's authorization.
 */
export interface AssetDestination {
  readonly provider: 'google_drive';
  account(): Promise<{ id: string; email: string | null; name: string | null }>;
  createFolder(input: { name: string; parentId: string | null; properties: Record<string, string> }): Promise<RemoteFile>;
  /** Null when the file does not exist or this app has no access to it. */
  getFileMetadata(id: string): Promise<RemoteFile | null>;
  /** Files this app can see that are not in the trash. */
  listFiles(query: { foldersOnly?: boolean; property?: [string, string]; limit?: number }): Promise<RemoteFile[]>;
  uploadFile(request: UploadRequest & { parentId: string }): Promise<RemoteFile>;
  /** Writes new content to an existing file, keeping its ID, location and Drive revision history. */
  replaceFile(id: string, request: UploadRequest): Promise<RemoteFile>;
  /** Moves a file to the Drive trash. Only ever called for an explicit, confirmed request by an authorized person. */
  deleteFile(id: string): Promise<void>;
  getOpenUrl(id: string, isFolder?: boolean): string;
}

export interface RemoteFile {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  md5: string | null;
  openUrl: string;
  isFolder: boolean;
  trashed: boolean;
  canAddChildren: boolean;
  properties: Record<string, string>;
}

/** A file read in pieces, so a large video is never held whole in memory. */
export interface ByteSource {
  size: number;
  read(start: number, length: number): Promise<Buffer>;
}

export const bufferSource = (data: Buffer): ByteSource => ({ size: data.length, read: async (start, length) => data.subarray(start, start + length) });

export interface UploadRequest {
  name: string;
  mimeType: string;
  properties: Record<string, string>;
  source: ByteSource;
  /** The resumable session of an interrupted attempt, and where to keep a new one. It authorizes writes: store it encrypted. */
  resume: { uri: string | null; save(uri: string | null): Promise<void> };
  /** Called between pieces. Returning false stops the upload. */
  onProgress(bytesSent: number): Promise<boolean>;
}

/**
 * What a failure means for the upload:
 * - backoff: try again later, counting an attempt (network, server errors)
 * - wait:    try again after a pause without counting an attempt (rate limits)
 * - stop:    a person has to act first
 */
export type RetryPolicy = 'backoff' | 'wait' | 'stop';

/** A destination failure. Messages never contain tokens, session URLs or response bodies. */
export class DriveError extends Error {
  readonly retry: RetryPolicy;
  readonly retryAfterMs: number | null;
  readonly notFound: boolean;

  constructor(
    readonly code: DriveErrorCode,
    message: string,
    options: { retry?: RetryPolicy; retryAfterMs?: number | null; notFound?: boolean } = {},
  ) {
    super(message);
    this.name = 'DriveError';
    this.retry = options.retry ?? (code === 'TRANSIENT' ? 'backoff' : code === 'RATE_LIMIT' ? 'wait' : 'stop');
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.notFound = options.notFound ?? false;
  }
}
