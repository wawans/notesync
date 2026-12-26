import { newId } from '../library/ids.ts';
import { pickSuperfluous } from '../library/versions.ts';
import { md5 } from './md5.ts';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const MARKDOWN_TYPE = 'text/markdown';
const MARKDOWN_TEXT = `${MARKDOWN_TYPE}; charset=UTF-8`;
const FILE_FIELDS =
  'id,name,mimeType,size,parents,trashed,explicitlyTrashed,trashedTime,version,headRevisionId,md5Checksum,createdTime,modifiedTime,appProperties';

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
/** For an answer. Data gets more time, enough for the slowest connection anyone would sync with. */
const TIME_LIMIT = 60_000;
const SLOWEST_BYTES_PER_MS = 16;
/** Drive wants every part but the last to be a multiple of this. */
export const PART_UNIT = 2 ** 18;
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
  /** Null for what is no use here, such as documents of Google Docs. */
  kind: 'folder' | 'note' | 'file' | null;
  /** MIME type */
  type: string;
  size: number;
  parentId: string | null;
  /** Files follow their folder into the trash and back out, but only after some seconds. */
  trashed: boolean;
  /** False when only a folder around it is in the trash. */
  explicitlyTrashed: boolean;
  trashedAt: number | null;
  /** Counts every change of the file. Not to be confused with its revisions. */
  version: string;
  /** Which of its revisions is in the file now. */
  revisionId: string | null;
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

/** What was in a file at some time. */
export interface Revision {
  id: string;
  /** When that was written. */
  at: number;
  size: number;
  md5: string;
  /** Drive deletes the others after 30 days, or as soon as there are 100 newer ones. */
  isKept: boolean;
  /** Null for the person who is signed in. */
  author: string | null;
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

/** A file that is not a note, on its way to Drive. */
export interface NewFile {
  id: string;
  name: string;
  parentId: string;
  type: string;
  createdAt: number;
  modifiedAt: number;
}

interface FileResource {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  parents?: string[];
  trashed?: boolean;
  explicitlyTrashed?: boolean;
  trashedTime?: string;
  version: string;
  headRevisionId?: string;
  md5Checksum?: string;
  createdTime: string;
  modifiedTime: string;
  appProperties?: Record<string, string>;
}

interface RevisionResource {
  id: string;
  modifiedTime: string;
  size?: string;
  md5Checksum?: string;
  keepForever?: boolean;
  lastModifyingUser?: { displayName?: string; me?: boolean };
}

function kindOf({ mimeType, name }: FileResource): RemoteFile['kind'] {
  if (mimeType === FOLDER_TYPE) return 'folder';
  if (mimeType.startsWith('application/vnd.google-apps.')) return null;
  if (mimeType === MARKDOWN_TYPE) return 'note';
  // Not everyone who uploads something knows about Markdown.
  const isText = mimeType.startsWith('text/') || mimeType === 'application/octet-stream';
  return isText && /\.(md|markdown)$/i.test(name) ? 'note' : 'file';
}

function toRemoteFile(file: FileResource, rootMark: string): RemoteFile {
  return {
    id: file.id,
    name: file.name,
    isRoot: file.appProperties?.[MARK] === rootMark,
    kind: kindOf(file),
    type: file.mimeType,
    size: Number(file.size ?? 0),
    parentId: file.parents?.[0] ?? null,
    trashed: file.trashed ?? false,
    explicitlyTrashed: file.explicitlyTrashed ?? false,
    trashedAt: file.trashedTime ? Date.parse(file.trashedTime) : null,
    version: file.version,
    revisionId: file.headRevisionId ?? null,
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

const timeLimit = (size: number): AbortSignal =>
  AbortSignal.timeout(TIME_LIMIT + Math.ceil(size / SLOWEST_BYTES_PER_MS));

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

function multipart(metadata: object, type: string, content: string | ArrayBuffer): RequestInit {
  const boundary = `notesync-${newId()}`;
  const head = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${type}`,
    '',
    '',
  ].join('\r\n');
  const encoder = new TextEncoder();
  const parts = [
    encoder.encode(head),
    typeof content === 'string' ? encoder.encode(content) : new Uint8Array(content),
    encoder.encode(`\r\n--${boundary}--\r\n`),
  ];
  const body = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let position = 0;
  for (const part of parts) {
    body.set(part, position);
    position += part.length;
  }
  return { headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body };
}

function metadataOf({ id, name, parentId, type, createdAt, modifiedAt }: NewFile) {
  return {
    id,
    name,
    mimeType: type,
    parents: [parentId],
    createdTime: new Date(createdAt).toISOString(),
    modifiedTime: new Date(modifiedAt).toISOString(),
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

  /** `size` is how much data goes in either direction, if it is a lot. */
  async #request<T>(
    url: string,
    init: RequestInit,
    read: (response: Response) => Promise<T>,
    size = 0,
  ): Promise<T> {
    let renewedToken = false;
    for (let attempt = 0; ; attempt++) {
      const token = await this.#tokens.get();
      const signal = timeLimit(size);
      let response: Response;
      let failure: string;
      try {
        response = await this.#fetch(url, {
          ...init,
          cache: 'no-store',
          headers: { ...init.headers, Authorization: `Bearer ${token}` },
          signal,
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
      await this.pause(attempt);
    }
  }

  /** Before something is tried again. Gets longer each time. */
  pause(attempt: number): Promise<void> {
    return this.#sleep(Math.min(MAX_BACKOFF, 1000 * 2 ** attempt + Math.random() * 1000));
  }

  #json<T>(url: string, init: RequestInit = {}): Promise<T> {
    return this.#request(url, init, (response) => response.json() as Promise<T>);
  }

  async #file(url: string, init: RequestInit, size = 0): Promise<RemoteFile> {
    const read = (response: Response) => response.json() as Promise<FileResource>;
    return toRemoteFile(await this.#request(url, init, read, size), this.root.mark);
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

  downloadData(fileId: string, size: number): Promise<ArrayBuffer> {
    const read = (response: Response) => response.arrayBuffer();
    return this.#request(`${API}/files/${fileId}?alt=media`, {}, read, size);
  }

  /** Everything that was in a file as far as Drive still knows, up to what is in it now. */
  async revisions(fileId: string): Promise<Revision[]> {
    const fields = 'id,modifiedTime,size,md5Checksum,keepForever,lastModifyingUser(displayName,me)';
    // There can't be more than 300: those that are kept, and 100 others.
    const { revisions } = await this.#json<{ revisions: RevisionResource[] }>(
      `${API}/files/${fileId}/revisions?pageSize=1000&fields=revisions(${fields})`,
    );
    return revisions.map((revision) => ({
      id: revision.id,
      at: Date.parse(revision.modifiedTime),
      size: Number(revision.size ?? 0),
      md5: revision.md5Checksum ?? '',
      isKept: revision.keepForever ?? false,
      author: revision.lastModifyingUser?.me
        ? null
        : (revision.lastModifyingUser?.displayName ?? null),
    }));
  }

  downloadRevision(fileId: string, revisionId: string): Promise<string> {
    return this.#text(`${fileId}/revisions/${revisionId}`);
  }

  /** What was in the file before, or null if Drive has forgotten it. */
  async downloadEarlier(fileId: string, checksum: string): Promise<string | null> {
    try {
      const revisions = await this.revisions(fileId);
      const match = revisions.find((revision) => revision.md5 === checksum);
      return match ? await this.downloadRevision(fileId, match.id) : null;
    } catch (error) {
      if (error instanceof DriveError && !error.isRetryable) return null;
      throw error;
    }
  }

  /** Makes sure that Drive does not forget a revision. */
  async keepRevision(fileId: string, revisionId: string): Promise<void> {
    const path = `${API}/files/${fileId}/revisions`;
    const mark = () =>
      this.#json(`${path}/${revisionId}?fields=id`, {
        method: 'PATCH',
        ...json({ keepForever: true }),
      });
    try {
      await mark();
    } catch (error) {
      if (!(error instanceof DriveError) || error.reason !== 'keptRevisionsLimitExceeded') {
        throw error;
      }
      // Of each file Drive keeps 200 that way. To take the mark from one of them makes no room.
      const kept = (await this.revisions(fileId)).filter(({ isKept }) => isKept);
      const [time] = pickSuperfluous(
        kept.map(({ at }) => at),
        kept.length - 1,
      );
      const superfluous = kept.find(({ at }) => at === time);
      if (!superfluous) throw error;
      await this.#request(`${path}/${superfluous.id}`, { method: 'DELETE' }, async () => {});
      await mark();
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

  createNote(
    file: Omit<NewFile, 'type'> & { pinned: boolean; content: string },
  ): Promise<RemoteFile> {
    const metadata = {
      ...metadataOf({ ...file, type: MARKDOWN_TYPE }),
      appProperties: { pinned: file.pinned ? '1' : undefined, written: md5(file.content) },
    };
    return this.#file(`${UPLOAD_API}/files?uploadType=multipart&fields=${FILE_FIELDS}`, {
      method: 'POST',
      ...multipart(metadata, MARKDOWN_TEXT, file.content),
    });
  }

  /** For files of up to 5 MB. */
  createFile(file: NewFile, data: ArrayBuffer): Promise<RemoteFile> {
    return this.#file(
      `${UPLOAD_API}/files?uploadType=multipart&fields=${FILE_FIELDS}`,
      { method: 'POST', ...multipart(metadataOf(file), file.type, data) },
      data.byteLength,
    );
  }

  /** Announces a file that is sent in parts. Returns the address they go to. It works for a week. */
  startUpload(file: NewFile, size: number): Promise<string> {
    const { headers, body } = json(metadataOf(file));
    return this.#request(
      `${UPLOAD_API}/files?uploadType=resumable&fields=${FILE_FIELDS}`,
      {
        method: 'POST',
        headers: {
          ...headers,
          'X-Upload-Content-Type': file.type,
          'X-Upload-Content-Length': String(size),
        },
        body,
      },
      async (response) => {
        const address = response.headers.get('Location');
        if (!address) throw new Error('Drive did not say where to send the file');
        return address;
      },
    );
  }

  /**
   * Sends the part of the file that starts at `from`, or nothing to find out where to go on.
   * Returns how much Drive has got so far, or the file as soon as it is complete.
   */
  async sendPart(
    address: string,
    size: number,
    from = 0,
    part?: Uint8Array<ArrayBuffer>,
  ): Promise<number | RemoteFile> {
    const length = part?.byteLength ?? 0;
    const range = part ? `${from}-${from + length - 1}` : '*';
    const signal = timeLimit(length);
    let response: Response;
    let body = '';
    try {
      // The address is all it takes. It must not travel with a token.
      response = await this.#fetch(address, {
        method: 'PUT',
        cache: 'no-store',
        headers: { 'Content-Range': `bytes ${range}/${size}` },
        body: part ?? null,
        signal,
      });
      // To a browser "308" means a redirect. It may hang up instead of reading on.
      if (response.status !== 308) body = await response.text();
    } catch (cause) {
      throw new OfflineError('Google Drive is out of reach', { cause });
    }
    if (response.ok) return toRemoteFile(JSON.parse(body) as FileResource, this.root.mark);
    if (response.status !== 308) throw parseError(response.status, body);
    const last = /-(\d+)$/.exec(response.headers.get('Range') ?? '')?.[1];
    return last === undefined ? 0 : Number(last) + 1;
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
      ...multipart(metadata, MARKDOWN_TEXT, patch.text.content),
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
