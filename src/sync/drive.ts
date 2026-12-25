import { newId } from '../library/ids.ts';
import { md5 } from './md5.ts';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const MARKDOWN_TYPE = 'text/markdown';
const FILE_FIELDS =
  'id,name,mimeType,parents,trashed,explicitlyTrashed,trashedTime,version,md5Checksum,createdTime,modifiedTime,appProperties';

/** The folder that holds all notes. */
export interface RootFolder {
  name: string;
  /** Tells it apart from other folders. Private to this app and invisible in the Drive interface. */
  mark: string;
  /** Only tests put it anywhere else than at the top. */
  parentId?: string;
}

const ROOT: RootFolder = { name: 'NoteSync', mark: 'root' };
const MARK = 'notesync';

const MAX_RETRIES = 5;
const MAX_BACKOFF = 32_000;
/** Keeps the search expression, which travels in the URL, at a sane length. */
const PARENTS_PER_QUERY = 40;

/** The request never got an answer. */
export class OfflineError extends Error {}

/** The Google session ended or was revoked. */
export class SignedOutError extends Error {}

/** Drive answered, and the answer was no. */
export class DriveError extends Error {
  readonly status: number;
  readonly reason: string;

  constructor(status: number, reason: string, message: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }

  get isRateLimit(): boolean {
    return this.status === 429 || /rateLimitExceeded$/i.test(this.reason);
  }

  get isRetryable(): boolean {
    return this.isRateLimit || this.status >= 500;
  }
}

export interface RemoteFile {
  id: string;
  name: string;
  /** The folder that holds all notes, or one that another device made for the same purpose. */
  isRoot: boolean;
  isFolder: boolean;
  isMarkdown: boolean;
  parentId: string | null;
  /** Files follow their folder into the trash and back out, but only after some seconds. */
  trashed: boolean;
  /** False when only a folder around it is in the trash. */
  explicitlyTrashed: boolean;
  trashedAt: number | null;
  version: string;
  md5: string;
  createdAt: number;
  modifiedAt: number;
  pinned: boolean;
  /**
   * The MD5 of the text that NoteSync has written last. Other programs leave this as it is when they
   * change the file, which gives them away.
   */
  written: string | null;
}

export interface RemoteChange {
  fileId: string;
  /** Null when the file is gone or out of reach. */
  file: RemoteFile | null;
}

export interface Account {
  id: string;
  email: string;
}

export interface TokenSource {
  /** Throws SignedOutError or OfflineError. */
  get(): Promise<string>;
  /** Drops a token that Google no longer accepts, or whichever there is if none is given. */
  invalidate(token?: string): void;
}

export interface FilePatch {
  name?: string;
  move?: { from: string; to: string };
  pinned?: boolean;
  trashed?: boolean;
  text?: { content: string; modifiedAt: number };
}

interface FileResource {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  trashed?: boolean;
  explicitlyTrashed?: boolean;
  trashedTime?: string;
  version: string;
  md5Checksum?: string;
  createdTime: string;
  modifiedTime: string;
  appProperties?: Record<string, string>;
}

function toRemoteFile(file: FileResource, rootMark: string): RemoteFile {
  const isGoogleType = file.mimeType.startsWith('application/vnd.google-apps.');
  return {
    id: file.id,
    name: file.name,
    isRoot: file.appProperties?.[MARK] === rootMark,
    isFolder: file.mimeType === FOLDER_TYPE,
    isMarkdown:
      !isGoogleType && (file.mimeType === MARKDOWN_TYPE || /\.(md|markdown)$/i.test(file.name)),
    parentId: file.parents?.[0] ?? null,
    trashed: file.trashed ?? false,
    explicitlyTrashed: file.explicitlyTrashed ?? false,
    trashedAt: file.trashedTime ? Date.parse(file.trashedTime) : null,
    version: file.version,
    md5: file.md5Checksum ?? '',
    createdAt: Date.parse(file.createdTime),
    modifiedAt: Date.parse(file.modifiedTime),
    pinned: file.appProperties?.pinned === '1',
    written: file.appProperties?.written ?? null,
  };
}

/** Drive versions are 64-bit counters sent as strings. */
export function isOlder(version: string, than: string): boolean {
  return BigInt(version) < BigInt(than);
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

function multipart(metadata: object, content: string): RequestInit {
  const boundary = `notesync-${newId()}`;
  return {
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      JSON.stringify(metadata),
      `--${boundary}`,
      `Content-Type: ${MARKDOWN_TYPE}; charset=UTF-8`,
      '',
      content,
      `--${boundary}--`,
      '',
    ].join('\r\n'),
  };
}

function json(body: object): RequestInit {
  return {
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify(body),
  };
}

export interface DriveClientOptions {
  tokens: TokenSource;
  root?: RootFolder;
  fetcher?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** The parts of the Drive v3 REST API that NoteSync uses, called straight from the browser. */
export class DriveClient {
  readonly root: RootFolder;
  readonly #tokens: TokenSource;
  readonly #fetch: typeof fetch;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor({ tokens, root, fetcher, sleep }: DriveClientOptions) {
    this.root = root ?? ROOT;
    this.#tokens = tokens;
    // Unbound, window.fetch throws "Illegal invocation".
    this.#fetch = fetcher ?? ((input, init) => fetch(input, init));
    this.#sleep = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async #request<T>(
    url: string,
    init: RequestInit,
    read: (response: Response) => Promise<T>,
  ): Promise<T> {
    let renewedToken = false;
    for (let attempt = 0; ; attempt++) {
      const token = await this.#tokens.get();
      let response: Response;
      let failure: string;
      try {
        response = await this.#fetch(url, {
          ...init,
          cache: 'no-store',
          headers: { ...init.headers, Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(60_000),
        });
        if (response.ok) return await read(response);
        failure = await response.text();
      } catch (cause) {
        throw new OfflineError('Google Drive is out of reach', { cause });
      }

      if (response.status === 401) {
        this.#tokens.invalidate(token);
        if (renewedToken) throw new SignedOutError('Google rejected the session');
        renewedToken = true;
        continue;
      }
      const error = parseError(response.status, failure);
      if (!error.isRetryable || attempt >= MAX_RETRIES) throw error;
      await this.#sleep(Math.min(MAX_BACKOFF, 1000 * 2 ** attempt + Math.random() * 1000));
    }
  }

  #json<T>(url: string, init: RequestInit = {}): Promise<T> {
    return this.#request(url, init, (response) => response.json() as Promise<T>);
  }

  async #file(url: string, init: RequestInit): Promise<RemoteFile> {
    return toRemoteFile(await this.#json<FileResource>(url, init), this.root.mark);
  }

  async #search(q: string): Promise<RemoteFile[]> {
    const files: RemoteFile[] = [];
    let pageToken = '';
    do {
      const params = new URLSearchParams({
        q,
        spaces: 'drive',
        pageSize: '1000',
        fields: `nextPageToken,files(${FILE_FIELDS})`,
      });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await this.#json<{ files: FileResource[]; nextPageToken?: string }>(
        `${API}/files?${params}`,
      );
      files.push(...page.files.map((file) => toRemoteFile(file, this.root.mark)));
      pageToken = page.nextPageToken ?? '';
    } while (pageToken);
    return files;
  }

  async account(): Promise<Account> {
    const { user } = await this.#json<{ user: { permissionId: string; emailAddress: string } }>(
      `${API}/about?fields=user(permissionId,emailAddress)`,
    );
    return { id: user.permissionId, email: user.emailAddress };
  }

  /** Usually one. Two devices that connect at the same moment can create two. */
  findRoots(): Promise<RemoteFile[]> {
    return this.#search(
      `mimeType = '${FOLDER_TYPE}' and trashed = false and appProperties has { key='${MARK}' and value='${this.root.mark}' }`,
    );
  }

  /** Direct children of the given folders, trashed ones included. */
  async listChildren(parentIds: readonly string[]): Promise<RemoteFile[]> {
    const pages = await Promise.all(
      chunk(parentIds, PARENTS_PER_QUERY).map((ids) =>
        this.#search(ids.map((id) => `'${id}' in parents`).join(' or ')),
      ),
    );
    return pages.flat();
  }

  /** Null when the file no longer exists or this app may no longer see it. */
  async get(fileId: string): Promise<RemoteFile | null> {
    try {
      return await this.#file(`${API}/files/${fileId}?fields=${FILE_FIELDS}`, {});
    } catch (error) {
      if (error instanceof DriveError && error.status === 404) return null;
      throw error;
    }
  }

  async #text(path: string): Promise<string> {
    const text = await this.#request(`${API}/files/${path}?alt=media`, {}, (response) =>
      response.text(),
    );
    // The editor works with \n, so Windows line endings would show up as phantom changes.
    return text.replace(/\r\n?/g, '\n');
  }

  download(fileId: string): Promise<string> {
    return this.#text(fileId);
  }

  /** What was in the file before. Drive forgets that after 30 days, or sooner if a lot happens. */
  async downloadEarlier(fileId: string, checksum: string): Promise<string | null> {
    try {
      const { revisions } = await this.#json<{ revisions: { id: string; md5Checksum?: string }[] }>(
        `${API}/files/${fileId}/revisions?pageSize=1000&fields=revisions(id,md5Checksum)`,
      );
      const match = revisions.find(({ md5Checksum }) => md5Checksum === checksum);
      return match ? await this.#text(`${fileId}/revisions/${match.id}`) : null;
    } catch (error) {
      if (error instanceof DriveError && !error.isRetryable) return null;
      throw error;
    }
  }

  async generateIds(count: number): Promise<string[]> {
    const { ids } = await this.#json<{ ids: string[] }>(
      `${API}/files/generateIds?count=${count}&space=drive&type=files&fields=ids`,
    );
    return ids;
  }

  createFolder(folder: {
    id: string;
    name: string;
    parentId?: string;
    mark?: string;
  }): Promise<RemoteFile> {
    return this.#file(`${API}/files?fields=${FILE_FIELDS}`, {
      method: 'POST',
      ...json({
        id: folder.id,
        name: folder.name,
        mimeType: FOLDER_TYPE,
        parents: folder.parentId ? [folder.parentId] : undefined,
        appProperties: folder.mark ? { [MARK]: folder.mark } : undefined,
      }),
    });
  }

  createFile(file: {
    id: string;
    name: string;
    parentId: string;
    pinned: boolean;
    content: string;
    createdAt: number;
    modifiedAt: number;
  }): Promise<RemoteFile> {
    return this.#file(`${UPLOAD_API}/files?uploadType=multipart&fields=${FILE_FIELDS}`, {
      method: 'POST',
      ...multipart(
        {
          id: file.id,
          name: file.name,
          mimeType: MARKDOWN_TYPE,
          parents: [file.parentId],
          createdTime: new Date(file.createdAt).toISOString(),
          modifiedTime: new Date(file.modifiedAt).toISOString(),
          appProperties: {
            pinned: file.pinned ? '1' : undefined,
            written: md5(file.content),
          },
        },
        file.content,
      ),
    });
  }

  update(fileId: string, patch: FilePatch): Promise<RemoteFile> {
    const params = new URLSearchParams({ fields: FILE_FIELDS });
    if (patch.move) {
      params.set('addParents', patch.move.to);
      params.set('removeParents', patch.move.from);
    }
    const metadata = {
      name: patch.name,
      trashed: patch.trashed,
      modifiedTime: patch.text && new Date(patch.text.modifiedAt).toISOString(),
      appProperties:
        patch.pinned === undefined && !patch.text
          ? undefined
          : {
              // Null removes the property.
              pinned: patch.pinned === undefined ? undefined : patch.pinned ? '1' : null,
              written: patch.text && md5(patch.text.content),
            },
    };
    if (!patch.text) {
      return this.#file(`${API}/files/${fileId}?${params}`, { method: 'PATCH', ...json(metadata) });
    }
    params.set('uploadType', 'multipart');
    return this.#file(`${UPLOAD_API}/files/${fileId}?${params}`, {
      method: 'PATCH',
      ...multipart(metadata, patch.text.content),
    });
  }

  async startPageToken(): Promise<string> {
    const { startPageToken } = await this.#json<{ startPageToken: string }>(
      `${API}/changes/startPageToken`,
    );
    return startPageToken;
  }

  /**
   * Everything that changed since the token was issued, and the token to use next time. The log is
   * a few seconds behind. What it does not mention yet, it will mention after that next token.
   */
  async changesSince(token: string): Promise<{ changes: RemoteChange[]; nextToken: string }> {
    const changes: RemoteChange[] = [];
    let pageToken = token;
    for (;;) {
      const params = new URLSearchParams({
        pageToken,
        spaces: 'drive',
        pageSize: '1000',
        includeRemoved: 'true',
        restrictToMyDrive: 'true',
        fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`,
      });
      const page = await this.#json<{
        changes: { fileId?: string; removed?: boolean; file?: FileResource }[];
        nextPageToken?: string;
        newStartPageToken?: string;
      }>(`${API}/changes?${params}`);
      for (const { fileId, removed, file } of page.changes) {
        const isGone = removed || !file;
        if (fileId) {
          changes.push({ fileId, file: isGone ? null : toRemoteFile(file, this.root.mark) });
        }
      }
      if (!page.nextPageToken) return { changes, nextToken: page.newStartPageToken ?? pageToken };
      pageToken = page.nextPageToken;
    }
  }
}

function parseError(status: number, body: string): DriveError {
  let reason = '';
  let message = `Google Drive answered with status ${status}`;
  try {
    const { error } = JSON.parse(body) as {
      error?: { message?: string; errors?: { reason?: string }[] };
    };
    reason = error?.errors?.[0]?.reason ?? '';
    message = error?.message ?? message;
  } catch {
    // Proxies in front of the API answer with HTML.
  }
  return new DriveError(status, reason, message);
}
