import { createHash } from 'node:crypto';

/**
 * A synthetic Google Drive and Google OAuth server behind a `fetch` function, for tests and browser reviews. It keeps
 * files in memory, follows the resumable-upload protocol and can be told to fail. Nothing here reaches the network, and
 * it is not evidence of how the real service behaves.
 */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'application/vnd.google-apps.folder';

export interface FakeFile {
  id: string;
  account: string;
  name: string;
  mimeType: string;
  parents: string[];
  appProperties: Record<string, string>;
  trashed: boolean;
  content: Buffer | null;
  /** Content replacements, like Drive's own revision history. */
  versions: number;
}

export interface FakeCall {
  method: string;
  url: URL;
  authorization: string | null;
  contentRange: string | null;
  bytes: number;
  body: string | null;
}

interface Session {
  account: string;
  fileId: string | null;
  metadata: { name?: string; mimeType?: string; parents?: string[]; appProperties?: Record<string, string> };
  total: number;
  mimeType: string;
  parts: Buffer[];
  received: number;
  done: string | null;
}

type Failure = { matcher: (call: FakeCall) => boolean; respond: (call: FakeCall) => Response; remaining: number };

const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
export const driveFailure = (status: number, reason: string, headers: Record<string, string> = {}) => reply({ error: { code: status, errors: [{ reason }], message: `synthetic ${reason}` } }, status, headers);
export const isChunk = (c: FakeCall) => c.method === 'PUT' && c.url.pathname.startsWith('/upload/');
export const isStart = (c: FakeCall) => c.url.pathname.startsWith('/upload/') && c.method !== 'PUT';

export class FakeDrive {
  readonly files = new Map<string, FakeFile>();
  readonly calls: FakeCall[] = [];
  readonly revoked: string[] = [];
  /** Refresh tokens Google no longer accepts. */
  readonly deadRefreshTokens = new Set<string>();
  grantedScope = DRIVE_SCOPE;
  private readonly accessTokens = new Map<string, string>();
  private readonly sessions = new Map<string, Session>();
  private failures: Failure[] = [];
  private counter = 0;

  fail(matcher: Failure['matcher'], respond: Failure['respond'], times = 1): void {
    this.failures.push({ matcher, respond, remaining: times });
  }
  clearFailures(): void {
    this.failures = [];
  }
  expireAccessTokens(): void {
    this.accessTokens.clear();
  }
  folders(account?: string) {
    return [...this.files.values()].filter((f) => f.mimeType === FOLDER && !f.trashed && (!account || f.account === account));
  }
  documents(account?: string) {
    return [...this.files.values()].filter((f) => f.mimeType !== FOLDER && !f.trashed && (!account || f.account === account));
  }
  /** The path of a file below the root, like "Pulse Grow/Blogs/2026/Title/article.html". */
  pathOf(id: string): string {
    const f = this.files.get(id)!;
    return f.parents[0] && this.files.has(f.parents[0]) ? `${this.pathOf(f.parents[0])}/${f.name}` : f.name;
  }
  /** A folder the person made themselves and gave the app access to. */
  addFolder(account: string, name: string, appProperties: Record<string, string> = {}): string {
    return this.store({ account, name, mimeType: FOLDER, parents: [], appProperties, content: null }).id;
  }

  private store(f: Omit<FakeFile, 'id' | 'trashed' | 'versions'>): FakeFile {
    this.counter += 1;
    const file = { ...f, id: `fake-file-${this.counter}`, trashed: false, versions: 1 };
    this.files.set(file.id, file);
    return file;
  }

  private dto(f: FakeFile) {
    return {
      id: f.id, name: f.name, mimeType: f.mimeType, trashed: f.trashed, appProperties: f.appProperties, capabilities: { canAddChildren: true },
      webViewLink: f.mimeType === FOLDER ? `https://drive.google.com/drive/folders/${f.id}` : `https://drive.google.com/file/d/${f.id}/view`,
      ...(f.content && { size: String(f.content.length), md5Checksum: createHash('md5').update(f.content).digest('hex') }),
    };
  }

  readonly fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    const body = typeof init.body === 'string' ? init.body : null;
    const binary = init.body instanceof Uint8Array ? Buffer.from(init.body) : null;
    const call: FakeCall = { method: (init.method ?? 'GET').toUpperCase(), url, authorization: headers.get('authorization'), contentRange: headers.get('content-range'), bytes: binary?.length ?? 0, body };
    this.calls.push(call);
    const failure = this.failures.find((f) => f.remaining > 0 && f.matcher(call));
    if (failure) {
      failure.remaining -= 1;
      return failure.respond(call);
    }
    if (url.hostname === 'oauth2.googleapis.com') return this.oauth(url, new URLSearchParams(body ?? ''));
    if (url.hostname !== 'www.googleapis.com') throw new Error(`FakeDrive: unexpected host ${url.hostname}`);
    const account = this.accessTokens.get((call.authorization ?? '').replace('Bearer ', ''));
    if (!account) return driveFailure(401, 'authError');

    if (url.pathname === '/drive/v3/about') return reply({ user: { permissionId: account, emailAddress: `${account}@example.test`, displayName: `Synthetic ${account}` } });
    if (url.pathname.startsWith('/upload/drive/v3/files')) return call.method === 'PUT' ? this.chunk(url, call, binary) : this.startSession(url, account, headers, body);

    const id = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname)?.[1];
    if (id) {
      const file = this.files.get(decodeURIComponent(id));
      if (!file || file.account !== account) return driveFailure(404, 'notFound');
      if (call.method === 'PATCH') Object.assign(file, JSON.parse(body ?? '{}') as Partial<FakeFile>);
      return reply(this.dto(file));
    }
    if (url.pathname === '/drive/v3/files' && call.method === 'POST') {
      const meta = JSON.parse(body ?? '{}') as { name: string; mimeType: string; parents?: string[]; appProperties?: Record<string, string> };
      if (meta.parents?.[0] && !this.usable(meta.parents[0], account)) return driveFailure(404, 'notFound');
      return reply(this.dto(this.store({ account, name: meta.name, mimeType: meta.mimeType, parents: meta.parents ?? [], appProperties: meta.appProperties ?? {}, content: null })));
    }
    if (url.pathname === '/drive/v3/files') {
      const q = url.searchParams.get('q') ?? '';
      const property = /appProperties has \{ key='([^']+)' and value='([^']+)' \}/.exec(q);
      const files = [...this.files.values()].filter((f) => f.account === account && !f.trashed && (!q.includes(`mimeType = '${FOLDER}'`) || f.mimeType === FOLDER) && (!property || f.appProperties[property[1]!] === property[2]));
      return reply({ files: files.map((f) => this.dto(f)) });
    }
    return driveFailure(404, 'notFound');
  };

  private usable(id: string, account: string) {
    const f = this.files.get(id);
    return Boolean(f && f.account === account && !f.trashed);
  }

  private oauth(url: URL, form: URLSearchParams): Response {
    if (url.pathname === '/revoke') {
      this.revoked.push(form.get('token') ?? '');
      return reply({});
    }
    this.counter += 1;
    if (form.get('grant_type') === 'authorization_code') {
      const account = /^code-(.+)$/.exec(form.get('code') ?? '')?.[1];
      if (!account || !form.get('code_verifier')) return reply({ error: 'invalid_grant' }, 400);
      const access = `synthetic-access-${account}-${this.counter}`;
      this.accessTokens.set(access, account);
      return reply({ access_token: access, refresh_token: `synthetic-refresh-${account}`, expires_in: 3600, scope: this.grantedScope, token_type: 'Bearer' });
    }
    const refresh = form.get('refresh_token') ?? '';
    const account = /^synthetic-refresh-(.+)$/.exec(refresh)?.[1];
    if (!account || this.deadRefreshTokens.has(refresh)) return reply({ error: 'invalid_grant' }, 400);
    const access = `synthetic-access-${account}-${this.counter}`;
    this.accessTokens.set(access, account);
    return reply({ access_token: access, expires_in: 3600 });
  }

  private startSession(url: URL, account: string, headers: Headers, body: string | null): Response {
    const fileId = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname)?.[1] ?? null;
    const metadata = JSON.parse(body ?? '{}') as Session['metadata'];
    if (fileId ? !this.usable(fileId, account) : !this.usable(metadata.parents?.[0] ?? '', account)) return driveFailure(404, 'notFound');
    this.counter += 1;
    const id = `session-${this.counter}`;
    this.sessions.set(id, { account, fileId, metadata, total: Number(headers.get('x-upload-content-length')), mimeType: headers.get('x-upload-content-type') ?? 'application/octet-stream', parts: [], received: 0, done: null });
    return reply(null, 200, { location: `https://www.googleapis.com/upload/drive/v3/files?upload_id=${id}` });
  }

  private chunk(url: URL, call: FakeCall, binary: Buffer | null): Response {
    const session = this.sessions.get(url.searchParams.get('upload_id') ?? '');
    if (!session) return driveFailure(404, 'notFound');
    if (session.done) return reply(this.dto(this.files.get(session.done)!));
    const range = /^bytes (\d+)-(\d+)\/\d+$/.exec(call.contentRange ?? '');
    if (range && binary) {
      const start = Number(range[1]);
      if (start === session.received) {
        session.parts.push(binary);
        session.received += binary.length;
      }
    }
    if (session.received < session.total) return new Response(null, { status: 308, headers: session.received ? { range: `bytes=0-${session.received - 1}` } : {} });
    const content = Buffer.concat(session.parts);
    let file: FakeFile;
    if (session.fileId) {
      file = this.files.get(session.fileId)!;
      Object.assign(file, { content, versions: file.versions + 1, name: session.metadata.name ?? file.name, appProperties: { ...file.appProperties, ...session.metadata.appProperties } });
    } else file = this.store({ account: session.account, name: session.metadata.name!, mimeType: session.mimeType, parents: session.metadata.parents ?? [], appProperties: session.metadata.appProperties ?? {}, content });
    session.done = file.id;
    return reply(this.dto(file));
  }
}
