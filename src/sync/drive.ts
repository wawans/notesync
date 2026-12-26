import { decodeText, encodeText, type TextStyle } from '../library/encoding.ts';
import { newId } from '../library/ids.ts';
import { pickSuperfluous } from '../library/versions.ts';
import { md5 } from './md5.ts';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
/** A document of Google Docs. It is no file, but Google can write one from it. */
export const DOCUMENT_TYPE = 'application/vnd.google-apps.document';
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

/**
 * Notes on files that were in Drive already and stay where they are. Nobody sees them, except for
 * this app. That goes for everyone who uses it with the same file, so each account has its own.
 */
const marksFor = (accountId: string) => ({
  /** Says that NoteSync shows the file. The value is the mark of the root folder. */
  outside: `outside-${accountId}`,
  /** The ID of the folder it is shown in. */
  folder: `folder-${accountId}`,
  pinned: `pinned-${accountId}`,
  /** When it went to the trash of NoteSync. Drive knows nothing about that. */
  trashed: `trashed-${accountId}`,
});

/** Files from outside can be in the shared drives of a company as well. */
const SHARED_DRIVES = { supportsAllDrives: 'true' };

const MAX_RETRIES = 5;
const MAX_BACKOFF = 32_000;
/** For an answer. Data gets more time, enough for the slowest connection anyone would sync with. */
const TIME_LIMIT = 60_000;
const SLOWEST_BYTES_PER_MS = 16;
/** Drive wants every part but the last to be a multiple of this. */
export const PART_UNIT = 2 ** 18;
/** Google does not write files that are larger than this. */
const LARGEST_EXPORT = 10_000_000;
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
  /**
   * The file was in Drive already and stays where it is. NoteSync only shows it, so `parentId` is
   * the folder it is shown in, and `trashed` can mean that it is just in the trash of NoteSync.
   */
  isOutside: boolean;
  /** In the trash of Drive itself, whatever the reason. */
  isInDriveTrash: boolean;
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

/** What has to be known about a file to change it. */
export type FileRef = Pick<RemoteFile, 'id'> &
  Partial<Pick<RemoteFile, 'isOutside' | 'isInDriveTrash' | 'type'>>;

export interface FilePatch {
  name?: string;
  move?: { from: string; to: string };
  pinned?: boolean;
  trashed?: boolean;
  text?: { content: string; style?: TextStyle };
  /** For a text file that is a note, although its name and type don't say so. */
  isNote?: boolean;
  /** Left out, Drive takes any change but a move for an edit that was made right now. */
  modifiedAt?: number;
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

function kindOf({ mimeType, name, appProperties }: FileResource): RemoteFile['kind'] {
  if (mimeType === FOLDER_TYPE) return 'folder';
  if (mimeType.startsWith('application/vnd.google-apps.')) return null;
  if (mimeType === MARKDOWN_TYPE || appProperties?.kind === 'note') return 'note';
  // Not everyone who uploads something knows about Markdown.
  const isText = mimeType.startsWith('text/') || mimeType === 'application/octet-stream';
  return isText && /\.(md|markdown)$/i.test(name) ? 'note' : 'file';
}

function toRemoteFile(file: FileResource, rootMark: string, accountId: string): RemoteFile {
  const properties = file.appProperties ?? {};
  const isInDriveTrash = file.trashed ?? false;
  const remote: RemoteFile = {
    id: file.id,
    name: file.name,
    isRoot: properties[MARK] === rootMark,
    kind: kindOf(file),
    type: file.mimeType,
    size: Number(file.size ?? 0),
    parentId: file.parents?.[0] ?? null,
    isOutside: false,
    isInDriveTrash,
    trashed: isInDriveTrash,
    explicitlyTrashed: file.explicitlyTrashed ?? false,
    trashedAt: file.trashedTime ? Date.parse(file.trashedTime) : null,
    version: file.version,
    revisionId: file.headRevisionId ?? null,
    md5: file.md5Checksum ?? '',
    createdAt: Date.parse(file.createdTime),
    modifiedAt: Date.parse(file.modifiedTime),
    pinned: properties.pinned === '1',
    written: properties.written ?? null,
  };
  const marks = marksFor(accountId);
  if (properties[marks.outside] !== rootMark) return remote;
  const trashedAt = properties[marks.trashed];
  const isTrashed = isInDriveTrash || trashedAt !== undefined;
  return {
    ...remote,
    isOutside: true,
    parentId: properties[marks.folder] ?? null,
    pinned: properties[marks.pinned] === '1',
    trashed: isTrashed,
    // It makes no difference if that is because of a folder, since nobody here knows that one.
    explicitlyTrashed: isTrashed,
    trashedAt: trashedAt === undefined ? remote.trashedAt : Number(trashedAt),
  };
}

/** Null removes a property, undefined leaves it as it is. */
type Properties = Record<string, string | null | undefined>;

const flag = (value: boolean | undefined): string | null | undefined =>
  value === undefined ? undefined : value ? '1' : null;

const unlessEmpty = (properties: Properties): Properties | undefined =>
  Object.values(properties).some((value) => value !== undefined) ? properties : undefined;

const timestamp = (at: number | undefined): string | undefined =>
  at === undefined ? undefined : new Date(at).toISOString();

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
  /** Whose NoteSync this is. It takes that to know which files from outside belong to it. */
  accountId = '';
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

  #understand(file: FileResource): RemoteFile {
    return toRemoteFile(file, this.root.mark, this.accountId);
  }

  async #file(url: string, init: RequestInit, size = 0): Promise<RemoteFile> {
    const read = (response: Response) => response.json() as Promise<FileResource>;
    return this.#understand(await this.#request(url, init, read, size));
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
        ...SHARED_DRIVES,
        includeItemsFromAllDrives: 'true',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await this.#json<{ files: FileResource[]; nextPageToken?: string }>(
        `${API}/files?${params}`,
      );
      files.push(...page.files.map((file) => this.#understand(file)));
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

  /**
   * All files that stay where they are, trashed ones included. Drive searches the marks only of what
   * someone owns, but shows them on everything. So it has to list what belongs to other people. That
   * is not much: NoteSync only sees what was picked for it.
   */
  async listOutside(): Promise<RemoteFile[]> {
    const { outside } = marksFor(this.accountId);
    const [own, shared] = await Promise.all([
      this.#search(`appProperties has { key='${outside}' and value='${this.root.mark}' }`),
      this.#search("not 'me' in owners"),
    ]);
    const files = [...own, ...shared].filter(({ isOutside }) => isOutside);
    return [...new Map(files.map((file) => [file.id, file])).values()];
  }

  /** Null when the file no longer exists or this app may no longer see it. */
  async get(fileId: string): Promise<RemoteFile | null> {
    try {
      const params = new URLSearchParams({ fields: FILE_FIELDS, ...SHARED_DRIVES });
      return await this.#file(`${API}/files/${fileId}?${params}`, {});
    } catch (error) {
      if (error instanceof DriveError && error.status === 404) return null;
      throw error;
    }
  }

  #data(path: string, params: Record<string, string>, size = 0): Promise<ArrayBuffer> {
    const query = new URLSearchParams({ alt: 'media', ...params });
    const read = (response: Response) => response.arrayBuffer();
    return this.#request(`${API}/files/${path}?${query}`, {}, read, size);
  }

  downloadData(fileId: string, size = 0): Promise<ArrayBuffer> {
    return this.#data(fileId, SHARED_DRIVES, size);
  }

  /** What a file says, and how that was put into it. */
  async download(fileId: string): Promise<{ text: string; style: TextStyle }> {
    return decodeText(new Uint8Array(await this.downloadData(fileId)));
  }

  /** Has Google write a document as Markdown. Its pictures are in the text as well. */
  exportDocument(fileId: string): Promise<string> {
    const query = new URLSearchParams({ mimeType: MARKDOWN_TYPE });
    const read = (response: Response) => response.text();
    return this.#request(`${API}/files/${fileId}/export?${query}`, {}, read, LARGEST_EXPORT);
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

  async downloadRevision(fileId: string, revisionId: string): Promise<string> {
    const data = await this.#data(`${fileId}/revisions/${revisionId}`, {});
    return decodeText(new Uint8Array(data)).text;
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
    if (response.ok) return this.#understand(JSON.parse(body) as FileResource);
    if (response.status !== 308) throw parseError(response.status, body);
    const last = /-(\d+)$/.exec(response.headers.get('Range') ?? '')?.[1];
    return last === undefined ? 0 : Number(last) + 1;
  }

  /** Of a file from outside, others only notice a new name and what it says. */
  update(file: FileRef, patch: FilePatch): Promise<RemoteFile> {
    const { move, trashed, text } = patch;
    const params = new URLSearchParams({ fields: FILE_FIELDS, ...SHARED_DRIVES });
    if (move && !file.isOutside) {
      params.set('addParents', move.to);
      params.set('removeParents', move.from);
    }
    const content = text && encodeText(text.content, text.style);
    // Unless someone put the file itself into the trash of Drive. Not everyone may take it out.
    const isOnlyOutHere = file.isOutside && (trashed || !file.isInDriveTrash);
    const metadata = {
      name: patch.name,
      modifiedTime: timestamp(patch.modifiedAt),
      trashed: isOnlyOutHere ? undefined : trashed,
      appProperties: unlessEmpty({
        ...(file.isOutside ? this.#marksAfter(patch) : { pinned: flag(patch.pinned) }),
        kind: patch.isNote ? 'note' : undefined,
        written: content === undefined ? undefined : md5(content),
      }),
    };
    if (content === undefined) {
      return this.#file(`${API}/files/${file.id}?${params}`, {
        method: 'PATCH',
        ...json(metadata),
      });
    }
    params.set('uploadType', 'multipart');
    const isOther = file.isOutside && file.type?.startsWith('text/');
    const type = isOther ? `${file.type}; charset=UTF-8` : MARKDOWN_TEXT;
    return this.#file(`${UPLOAD_API}/files/${file.id}?${params}`, {
      method: 'PATCH',
      ...multipart(metadata, type, content),
    });
  }

  #marksAfter({ move, pinned, trashed }: FilePatch): Properties {
    const marks = marksFor(this.accountId);
    return {
      // The first place a file gets is what makes NoteSync show it.
      [marks.outside]: move && this.root.mark,
      [marks.folder]: move?.to,
      [marks.pinned]: flag(pinned),
      [marks.trashed]: trashed === undefined ? undefined : trashed ? String(Date.now()) : null,
    };
  }

  /** For a file from outside that someone has moved in here. From now on it is like all others. */
  takeIn({ id, pinned, modifiedAt }: RemoteFile): Promise<RemoteFile> {
    const params = new URLSearchParams({ fields: FILE_FIELDS });
    const marks = Object.values(marksFor(this.accountId)).map((mark) => [mark, null]);
    return this.#file(`${API}/files/${id}?${params}`, {
      method: 'PATCH',
      ...json({
        modifiedTime: timestamp(modifiedAt),
        appProperties: { ...Object.fromEntries(marks), pinned: flag(pinned) },
      }),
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
        ...SHARED_DRIVES,
        includeItemsFromAllDrives: 'true',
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
          changes.push({ fileId, file: isGone ? null : this.#understand(file) });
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
