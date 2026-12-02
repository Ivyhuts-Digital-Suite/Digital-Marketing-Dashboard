import { DRIVE_LIMITS } from '@mp/shared';
import { readJson, retryAfterHeader, type FetchLike } from '../integrations/providers/provider-error';
import { DriveError, type AssetDestination, type RemoteFile, type UploadRequest } from './destination';

/** Google Drive API v3 over REST. See docs/GOOGLE_DRIVE.md. */
export const DRIVE_API = 'https://www.googleapis.com/drive/v3';
export const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,mimeType,size,md5Checksum,webViewLink,trashed,appProperties,capabilities(canAddChildren)';
const REQUEST_TIMEOUT_MS = 30_000;
/** A whole chunk has to arrive within this, even on a slow connection. */
const CHUNK_TIMEOUT_MS = 5 * 60_000;
const RATE_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'sharingRateLimitExceeded', 'dailyLimitExceeded']);

interface ApiFile {
  id?: string;
  name?: string;
  mimeType?: string;
  size?: string;
  md5Checksum?: string;
  webViewLink?: string;
  trashed?: boolean;
  appProperties?: Record<string, string>;
  capabilities?: { canAddChildren?: boolean };
}

const q = (value: string) => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

export const driveOpenUrl = (id: string, isFolder = false) =>
  isFolder ? `https://drive.google.com/drive/folders/${encodeURIComponent(id)}` : `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`;

/** Supplies an access token; `refresh` asks for a new one after Drive rejected the current one. */
export type DriveTokenSource = (refresh: boolean) => Promise<string>;

export class GoogleDriveClient implements AssetDestination {
  readonly provider = 'google_drive' as const;

  constructor(
    private readonly fetchImpl: FetchLike,
    private readonly token: DriveTokenSource,
    private readonly chunkBytes: number = DRIVE_LIMITS.chunkBytes,
  ) {}

  async account() {
    const body = await this.json<{ user?: { permissionId?: string; emailAddress?: string; displayName?: string } }>(`${DRIVE_API}/about?fields=${encodeURIComponent('user(permissionId,emailAddress,displayName)')}`);
    if (!body.user?.permissionId) throw new DriveError('UNKNOWN', 'Google Drive did not say which account is connected');
    return { id: body.user.permissionId, email: body.user.emailAddress ?? null, name: body.user.displayName ?? null };
  }

  async createFolder(input: { name: string; parentId: string | null; properties: Record<string, string> }) {
    const body = await this.json<ApiFile>(`${DRIVE_API}/files?fields=${encodeURIComponent(FIELDS)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ name: input.name, mimeType: FOLDER_MIME, appProperties: input.properties, ...(input.parentId && { parents: [input.parentId] }) }),
    });
    return this.file(body);
  }

  async getFileMetadata(id: string): Promise<RemoteFile | null> {
    try {
      return this.file(await this.json<ApiFile>(`${DRIVE_API}/files/${encodeURIComponent(id)}?fields=${encodeURIComponent(FIELDS)}`));
    } catch (error) {
      if (error instanceof DriveError && error.notFound) return null;
      throw error;
    }
  }

  async listFiles(query: { foldersOnly?: boolean; property?: [string, string]; limit?: number }) {
    const clauses = ['trashed = false'];
    if (query.foldersOnly) clauses.push(`mimeType = '${FOLDER_MIME}'`);
    if (query.property) clauses.push(`appProperties has { key='${q(query.property[0])}' and value='${q(query.property[1])}' }`);
    const params = new URLSearchParams({ q: clauses.join(' and '), fields: `files(${FIELDS})`, pageSize: String(Math.min(query.limit ?? 100, 100)), orderBy: 'folder,name', spaces: 'drive' });
    const body = await this.json<{ files?: ApiFile[] }>(`${DRIVE_API}/files?${params}`);
    return (body.files ?? []).map((f) => this.file(f));
  }

  uploadFile(request: UploadRequest & { parentId: string }) {
    return this.resumable('POST', `${DRIVE_UPLOAD_API}/files`, { name: request.name, mimeType: request.mimeType, parents: [request.parentId], appProperties: request.properties }, request);
  }

  replaceFile(id: string, request: UploadRequest) {
    return this.resumable('PATCH', `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(id)}`, { name: request.name, appProperties: request.properties }, request);
  }

  async deleteFile(id: string) {
    try {
      await this.json(`${DRIVE_API}/files/${encodeURIComponent(id)}?fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify({ trashed: true }) });
    } catch (error) {
      // Already gone is the outcome that was asked for.
      if (!(error instanceof DriveError && error.notFound)) throw error;
    }
  }

  getOpenUrl(id: string, isFolder = false) {
    return driveOpenUrl(id, isFolder);
  }

  // ── Resumable upload ───────────────────────────────────────────────────

  private async resumable(method: 'POST' | 'PATCH', endpoint: string, metadata: Record<string, unknown>, request: UploadRequest): Promise<RemoteFile> {
    const total = request.source.size;
    let session = request.resume.uri && request.resume.uri.startsWith(`${DRIVE_UPLOAD_API}/`) ? request.resume.uri : null;
    let offset = 0;

    if (session) {
      const status = await this.put(session, `bytes */${total}`, null);
      if (status.done) return status.done;
      if (status.expired) session = null;
      else offset = status.offset;
    }
    if (!session) {
      const response = await this.send(`${endpoint}?uploadType=resumable&fields=${encodeURIComponent(FIELDS)}`, {
        method,
        headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': request.mimeType, 'X-Upload-Content-Length': String(total) },
        body: JSON.stringify(metadata),
      });
      if (!response.ok) throw await this.failure(response);
      session = response.headers.get('location');
      if (!session || !session.startsWith(`${DRIVE_UPLOAD_API}/`)) throw new DriveError('TRANSIENT', 'Google Drive did not start an upload session');
      await request.resume.save(session);
      offset = 0;
    }

    // Every pass must move forward; a session that stops accepting bytes ends the attempt.
    for (let stalled = 0; ; ) {
      if (!(await request.onProgress(offset))) throw new DriveError('CANCELLED', 'The upload was cancelled');
      const length = Math.min(this.chunkBytes, total - offset);
      const chunk = length > 0 ? await request.source.read(offset, length) : null;
      const range = chunk ? `bytes ${offset}-${offset + length - 1}/${total}` : `bytes */${total}`;
      const result = await this.put(session, range, chunk);
      if (result.done) {
        await request.resume.save(null);
        await request.onProgress(total);
        return result.done;
      }
      if (result.expired) {
        await request.resume.save(null);
        throw new DriveError('TRANSIENT', 'The upload session expired; it starts again');
      }
      stalled = result.offset > offset ? 0 : stalled + 1;
      if (stalled >= 3) throw new DriveError('TRANSIENT', 'Google Drive stopped accepting the upload');
      offset = result.offset;
    }
  }

  private async put(session: string, range: string, chunk: Buffer | null): Promise<{ done: RemoteFile | null; expired: boolean; offset: number }> {
    const response = await this.send(session, { method: 'PUT', headers: { 'Content-Range': range }, ...(chunk && { body: new Uint8Array(chunk) }), redirect: 'manual' }, CHUNK_TIMEOUT_MS);
    if (response.status === 200 || response.status === 201) return { done: this.file(((await readJson(response)) ?? {}) as ApiFile), expired: false, offset: 0 };
    // 308 "Resume Incomplete": the Range header says how far Drive got.
    if (response.status === 308) {
      const end = /bytes=0-(\d+)/.exec(response.headers.get('range') ?? '')?.[1];
      return { done: null, expired: false, offset: end ? Number(end) + 1 : 0 };
    }
    if (response.status === 404 || response.status === 410) return { done: null, expired: true, offset: 0 };
    throw await this.failure(response);
  }

  // ── HTTP ───────────────────────────────────────────────────────────────

  /** One authorized request. A rejected token is refreshed once. Network failures are retryable. */
  private async send(url: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
      const token = await this.token(attempt > 0);
      let response: Response;
      try {
        response = await this.fetchImpl(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) });
      } catch {
        throw new DriveError('TRANSIENT', 'Could not reach Google Drive');
      }
      if (response.status !== 401) return response;
      if (attempt > 0) throw new DriveError('AUTH', 'Google Drive rejected the access token');
    }
  }

  private async json<T>(url: string, init: RequestInit = {}): Promise<T> {
    const response = await this.send(url, init);
    if (!response.ok) throw await this.failure(response);
    return ((await readJson(response)) ?? {}) as T;
  }

  private async failure(response: Response): Promise<DriveError> {
    const body = (await readJson(response).catch(() => null)) as { error?: { errors?: Array<{ reason?: string }> } } | null;
    const reason = body?.error?.errors?.[0]?.reason ?? '';
    const detail = `Google Drive returned ${response.status}${/^[A-Za-z]{1,60}$/.test(reason) ? ` (${reason})` : ''}`;
    const wait = retryAfterHeader(response);
    if (response.status === 429 || (response.status === 403 && RATE_REASONS.has(reason))) return new DriveError('RATE_LIMIT', detail, { retryAfterMs: wait });
    if (reason === 'storageQuotaExceeded' || reason === 'teamDriveFileLimitExceeded') return new DriveError('QUOTA', detail);
    if (response.status === 403) return new DriveError('PERMISSION', detail);
    if (response.status === 404) return new DriveError('UNKNOWN', detail, { notFound: true });
    if (response.status >= 500 || response.status === 408) return new DriveError('TRANSIENT', detail, { retryAfterMs: wait });
    return new DriveError('UNKNOWN', detail);
  }

  private file(f: ApiFile): RemoteFile {
    if (!f.id) throw new DriveError('TRANSIENT', 'Google Drive returned an incomplete file record');
    const isFolder = f.mimeType === FOLDER_MIME;
    return {
      id: f.id,
      name: f.name ?? '',
      mimeType: f.mimeType ?? 'application/octet-stream',
      size: f.size === undefined ? null : Number(f.size),
      md5: f.md5Checksum ?? null,
      openUrl: f.webViewLink?.startsWith('https://') ? f.webViewLink : driveOpenUrl(f.id, isFolder),
      isFolder,
      trashed: Boolean(f.trashed),
      canAddChildren: f.capabilities?.canAddChildren !== false,
      properties: f.appProperties ?? {},
    };
  }
}
