import { createHash, randomBytes } from 'node:crypto';

const FOLDER = 'application/vnd.google-apps.folder';
const DOCUMENT = 'application/vnd.google-apps.document';

/** Text for text files, bytes for everything else. */
export type Content = string | Uint8Array<ArrayBuffer>;

interface StoredFile {
  id: string;
  name: string;
  mimeType: string;
  parent: string;
  /** What Drive says about the file. When a folder goes to the trash, the files inside follow later. */
  trashed: boolean;
  /** Trashed itself, as opposed to sitting in a trashed folder. */
  explicitlyTrashed: boolean;
  trashedTime: string | null;
  version: number;
  content: Content | null;
  createdTime: string;
  modifiedTime: string;
  appProperties: Record<string, string>;
  /** Everything that was ever in it, up to the current content. */
  revisions: StoredRevision[];
}

interface StoredRevision {
  id: string;
  content: Content;
  modifiedTime: string;
  keepForever: boolean;
  /** Null for the person whose Drive it is. */
  author: string | null;
}

/** A large file on its way to Drive. */
interface Upload {
  metadata: Record<string, unknown>;
  size: number;
  received: Buffer;
  /** The answer after the last part. Drive repeats it when asked. */
  file: StoredFile | null;
}

const md5 = (content: Content): string => createHash('md5').update(content).digest('hex');

export const textOf = (content: Content | null): string => Buffer.from(content ?? '').toString();

const asContent = (data: Buffer, type: string): Content =>
  type.startsWith('text/') ? data.toString() : new Uint8Array(data);

/**
 * What goes wrong with a request:
 * - `drop`: it never reaches Drive
 * - `lose`: Drive carries it out, but the answer never arrives
 * - a number: Drive refuses with that status and does nothing
 */
export type Fault = 'drop' | 'lose' | keyof typeof REFUSALS | null;

export const REFUSALS = {
  403: {
    reason: 'accessNotConfigured',
    message:
      'Google Drive API has not been used in project 123 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=123 then retry.',
  },
  429: { reason: 'rateLimitExceeded', message: 'Rate Limit Exceeded' },
  500: { reason: 'backendError', message: 'Internal Error' },
};

type Fields = Map<string, Fields | null>;

/** Parses a partial-response mask such as "nextPageToken,files(id,name)". */
function parseFields(mask: string): Fields {
  let position = 0;
  const parse = (): Fields => {
    const fields: Fields = new Map();
    while (position < mask.length) {
      const name = /^[\w*]+/.exec(mask.slice(position))?.[0];
      if (!name) throw new Error(`Bad fields mask: ${mask}`);
      position += name.length;
      let children: Fields | null = null;
      if (mask[position] === '(') {
        position++;
        children = parse();
        position++;
      }
      fields.set(name, children);
      if (mask[position] !== ',') break;
      position++;
    }
    return fields;
  };
  return parse();
}

function pick(value: unknown, fields: Fields | null): unknown {
  if (!fields || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => pick(item, fields));
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [name, children] of fields) {
    if (source[name] !== undefined) result[name] = pick(source[name], children);
  }
  return result;
}

class HttpError extends Error {
  readonly status: number;
  readonly reason: string;

  constructor(status: number, reason: string, message = `${status} ${reason}`) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

/** What Drive answers when it says no. */
export function refusal(status: number, reason: string, message: string): Response {
  return Response.json({ error: { code: status, message, errors: [{ reason }] } }, { status });
}

/**
 * An in-memory Google Drive that speaks the subset of the v3 REST API NoteSync uses. How it behaves
 * was measured with the real one. "npm run test:drive" runs the same tests there.
 */
export class FakeDrive {
  readonly files = new Map<string, StoredFile>();
  readonly rootId = 'my-drive';
  readonly requests: { method: string; path: string }[] = [];
  account = { permissionId: 'account-1', emailAddress: 'ada@example.com' };
  validTokens = new Set(['token']);
  /** Decides per request what goes wrong. */
  fault: (request: { method: string; path: string }) => Fault = () => null;
  /** Runs when a request arrives, for changes that happen while a sync is under way. */
  onRequest: (request: { method: string; path: string }) => void | Promise<void> = () => {};
  /** File IDs that listings do not know about yet. */
  readonly unlisted = new Set<string>();
  /** File IDs this app is not allowed to change. */
  readonly readOnly = new Set<string>();
  /** File IDs that belong to other people, who have shared them. */
  readonly foreign = new Set<string>();
  /** File IDs this app knows nothing about, until someone picks them in Google's own window. */
  readonly hidden = new Set<string>();
  /** Large files that are on their way, by the ID in their address. */
  readonly uploads = new Map<string, Upload>();
  /** The revisions of a file that can be kept forever. */
  mostKept = 200;
  /** How many requests later something shows up that Drive does not do at once. */
  lag: () => number = () => 0;

  #changes: string[] = [];
  /** How far the change log can be read already. In the real Drive it is some seconds behind. */
  #readable = 0;
  #version = 1;
  #clock = Date.parse('2026-01-01T00:00:00Z');
  #tick = 0;
  #pending: { due: number; work: () => void }[] = [];

  /** Lets everything that is still under way arrive. */
  settled(): void {
    while (this.#pending.length > 0) for (const { work } of this.#pending.splice(0)) work();
  }

  // What a person can do in the Drive web interface. Files go by their ID or by their name.

  find(name: string): StoredFile {
    const matches = [...this.files.values()].filter((file) => file.name === name);
    if (matches.length !== 1) throw new Error(`${matches.length} files named ${name}`);
    return matches[0] as StoredFile;
  }

  /** Paths of everything outside the trash, folders with a trailing slash. */
  paths(): string[] {
    return this.entries()
      .filter((file) => !file.isTrashed)
      .map((file) => file.path + (file.mimeType === FOLDER ? '/' : ''))
      .sort();
  }

  /** Everything there is, with what is in the trash. */
  entries() {
    return [...this.files.values()].map((file) => ({
      ...file,
      path: this.#path(file),
      isTrashed: this.#isInTrash(file),
    }));
  }

  read(id: string): string {
    return textOf(this.#file(id).content);
  }

  #path(file: StoredFile): string {
    const parent = this.files.get(file.parent);
    return parent ? `${this.#path(parent)}/${file.name}` : file.name;
  }

  /** True for everything in a trashed folder as well, whether Drive says so already or not. */
  #isInTrash(file: StoredFile): boolean {
    const parent = this.files.get(file.parent);
    return file.explicitlyTrashed || (parent ? this.#isInTrash(parent) : false);
  }

  write(file: string, content: Content, author: string | null = null): void {
    this.#write(this.#pick(file), { content, modifiedTime: this.#now() }, author);
  }

  /** What was in a file from the first version on. */
  versions(id: string): string[] {
    return this.#pick(id).revisions.map(({ content }) => textOf(content));
  }

  /** The same, but only what Drive keeps for good. */
  keptVersions(id: string): string[] {
    const kept = this.#pick(id).revisions.filter(({ keepForever }) => keepForever);
    return kept.map(({ content }) => textOf(content));
  }

  /** What Drive does with earlier versions after 30 days. */
  forgetEarlier(file: string): void {
    const { revisions } = this.#pick(file);
    const [last] = revisions.splice(-1);
    const kept = revisions.filter(({ keepForever }) => keepForever);
    revisions.splice(0, revisions.length, ...kept, ...(last ? [last] : []));
  }

  rename(file: string, name: string): void {
    this.#touch(this.#pick(file), { name });
  }

  move(file: string, folder: string): void {
    this.#move(this.#pick(file), folder === this.rootId ? folder : this.#pick(folder).id);
  }

  trash(file: string): void {
    this.#trash(this.#pick(file));
  }

  untrash(file: string): void {
    this.#restore(this.#pick(file));
  }

  /** Deletes for good, together with everything inside. */
  remove(file: string): void {
    const { id } = this.#pick(file);
    for (const child of [...this.files.values()]) if (child.parent === id) this.remove(child.id);
    this.files.delete(id);
    this.#log(id);
  }

  #pick(file: string): StoredFile {
    return this.files.get(file) ?? this.find(file);
  }

  add(file: Partial<StoredFile> & { name: string }): StoredFile {
    const now = this.#now();
    const created: StoredFile = {
      id: randomBytes(12).toString('hex'),
      mimeType: 'text/markdown',
      parent: this.rootId,
      trashed: false,
      explicitlyTrashed: false,
      trashedTime: null,
      version: 0,
      content: file.mimeType === FOLDER ? null : '',
      createdTime: now,
      modifiedTime: now,
      appProperties: {},
      revisions: [],
      ...file,
    };
    this.files.set(created.id, created);
    this.#write(created, {});
    return created;
  }

  // The HTTP side

  readonly fetch = async (
    input: string | URL | Request,
    init: RequestInit = {},
  ): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init.method ?? 'GET';
    const request = { method, path: url.pathname };
    // Real requests take a while. Yielding lets other work interleave as it would in a browser.
    await new Promise((resolve) => setImmediate(resolve));
    this.requests.push(request);
    this.#tick++;
    const arrived = this.#pending.filter(({ due }) => due <= this.#tick);
    this.#pending = this.#pending.filter(({ due }) => due > this.#tick);
    for (const { work } of arrived) work();
    await this.onRequest(request);

    const body = Buffer.from(await new Response(init.body).arrayBuffer());
    const fault = this.fault(request);
    if (fault === 'drop') throw new TypeError('Failed to fetch');
    const response = this.#respond(method, url, new Headers(init.headers), body, fault);
    if (fault === 'lose') throw new TypeError('Failed to fetch');
    return response;
  };

  #respond(method: string, url: URL, headers: Headers, body: Buffer, fault: Fault): Response {
    try {
      const token = headers.get('authorization')?.replace('Bearer ', '');
      // The address of an upload is as good as a token.
      const upload = url.searchParams.get('upload_id');
      if (!upload && !this.validTokens.has(token ?? '')) throw new HttpError(401, 'authError');
      if (typeof fault === 'number') {
        throw new HttpError(fault, REFUSALS[fault].reason, REFUSALS[fault].message);
      }
      const result = upload
        ? this.#receive(this.uploads.get(upload), headers.get('content-range') ?? '', body)
        : this.#route(method, url, headers, body);
      if (result instanceof Response) return result;
      if (typeof result === 'string' || result instanceof Uint8Array) {
        return new Response(result as Content);
      }
      const mask = url.searchParams.get('fields');
      return Response.json(mask ? pick(result, parseFields(mask)) : result);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return refusal(error.status, error.reason, error.message);
    }
  }

  #route(method: string, url: URL, headers: Headers, body: Buffer): unknown {
    const { searchParams: query } = url;
    const path = url.pathname.replace(/^(\/upload)?\/drive\/v3/, '');
    const isUpload = url.pathname.startsWith('/upload/');

    if (path === '/about') return { user: this.account };
    if (path === '/changes/startPageToken') return { startPageToken: String(this.#readable) };
    if (path === '/changes') return this.#listChanges(query.get('pageToken') ?? '');
    if (path === '/files/generateIds') {
      const ids = Array.from({ length: Number(query.get('count')) }, () =>
        randomBytes(12).toString('hex'),
      );
      return { ids };
    }
    if (path === '/files' && method === 'GET') return this.#listFiles(query);
    if (path === '/files' && method === 'POST') {
      if (query.get('uploadType') === 'resumable') return this.#announce(url, headers, body);
      const [metadata, content] = this.#body(headers, body, isUpload);
      return this.#create(metadata, content);
    }

    const [, id, isExport, isEarlier, revisionId] =
      /^\/files\/([\w-]+)(?:(\/export)|(\/revisions(?:\/(\w+))?))?$/.exec(path) ?? [];
    if (!id) throw new HttpError(404, 'notFound');
    if (this.hidden.has(id)) throw new HttpError(404, 'notFound');
    const file = this.#file(id);
    if (isEarlier) return this.#revision(method, file, revisionId, query, body);
    if (isExport) {
      // What the document says is kept as the Markdown that Google would make of it.
      if (file.mimeType !== DOCUMENT) throw new HttpError(403, 'fileNotExportable');
      return file.content ?? '';
    }
    if (method === 'GET' && query.get('alt') === 'media') {
      if (file.mimeType === DOCUMENT) throw new HttpError(403, 'fileNotDownloadable');
      return file.content;
    }
    if (method === 'GET') return this.#resource(file);
    if (method === 'PATCH') {
      return this.#update(file, query, ...this.#body(headers, body, isUpload));
    }
    throw new HttpError(405, 'methodNotAllowed');
  }

  #revision(
    method: string,
    file: StoredFile,
    id: string | undefined,
    query: URLSearchParams,
    body: Buffer,
  ): unknown {
    const { revisions } = file;
    const resource = ({ content, author, ...revision }: StoredRevision) => ({
      ...revision,
      size: String(Buffer.from(content).length),
      md5Checksum: md5(content),
      lastModifyingUser: { displayName: author ?? 'Ada Lovelace', me: author === null },
    });
    if (!id) return { revisions: revisions.map(resource) };
    const revision = revisions.find((each) => each.id === id);
    if (!revision) throw new HttpError(404, 'notFound');
    if (method === 'GET')
      return query.get('alt') === 'media' ? revision.content : resource(revision);
    if (this.readOnly.has(file.id)) throw new HttpError(403, 'insufficientFilePermissions');
    if (method === 'DELETE') {
      if (revisions.length === 1) throw new HttpError(400, 'cannotDeleteOnlyRevision');
      revisions.splice(revisions.indexOf(revision), 1);
      this.#touch(file, {});
      return new Response(null, { status: 204 });
    }
    const { keepForever } = JSON.parse(body.toString()) as { keepForever: boolean };
    const kept = revisions.filter((each) => each.keepForever && each !== revision);
    if (keepForever && kept.length >= this.mostKept) {
      throw new HttpError(403, 'keptRevisionsLimitExceeded');
    }
    revision.keepForever = keepForever;
    this.#touch(file, {});
    return resource(revision);
  }

  #body(
    headers: Headers,
    body: Buffer,
    isUpload: boolean,
  ): [Record<string, unknown>, Content | null, string?] {
    if (!isUpload) return [JSON.parse(body.toString()) as Record<string, unknown>, null];
    const type = headers.get('content-type') ?? '';
    const boundary = /^multipart\/related; boundary=(.+)$/.exec(type)?.[1];
    if (!boundary) throw new HttpError(400, 'badContent');
    // One character per byte
    const parts = `\r\n${body.toString('latin1')}`.split(`\r\n--${boundary}`);
    if (parts.length !== 4 || parts[3] !== '--\r\n') throw new HttpError(400, 'badContent');
    const [metadata, content] = parts.slice(1, 3).map((part) => {
      const start = part.indexOf('\r\n\r\n');
      return {
        type: /^content-type: ([^;\r]+)/im.exec(part.slice(0, start))?.[1] ?? '',
        data: Buffer.from(part.slice(start + 4), 'latin1'),
      };
    });
    if (!metadata || !content) throw new HttpError(400, 'badContent');
    return [
      JSON.parse(metadata.data.toString()) as Record<string, unknown>,
      asContent(content.data, content.type),
      content.type,
    ];
  }

  /** The beginning of an upload in parts. Drive does not check much before the end. */
  #announce(url: URL, headers: Headers, body: Buffer): Response {
    const id = randomBytes(12).toString('hex');
    this.uploads.set(id, {
      metadata: JSON.parse(body.toString()) as Record<string, unknown>,
      size: Number(headers.get('x-upload-content-length')),
      received: Buffer.alloc(0),
      file: null,
    });
    const address = new URL(url);
    address.searchParams.set('upload_id', id);
    return new Response(null, { headers: { Location: address.href } });
  }

  #receive(upload: Upload | undefined, range: string, body: Buffer): unknown {
    if (!upload) throw new HttpError(404, 'notFound');
    const [, start, end, size] = /^bytes (?:(\d+)-(\d+)|\*)\/(\d+)$/.exec(range) ?? [];
    if (Number(size) !== upload.size) throw new HttpError(400, 'badRequest');
    const known = upload.received.length;
    if (start !== undefined) {
      const from = Number(start);
      const isLast = from + body.length === upload.size;
      if (Number(end) - from + 1 !== body.length) throw new HttpError(400, 'badRequest');
      if (body.length % 2 ** 18 !== 0 && !isLast) throw new HttpError(400, 'badRequest');
      if (from > known) throw new HttpError(503, 'backendError');
      upload.received = Buffer.concat([upload.received, body.subarray(known - from)]);
    }
    const { length } = upload.received;
    if (length < upload.size) {
      const headers: HeadersInit = length > 0 ? { Range: `bytes=0-${length - 1}` } : {};
      return new Response(null, { status: 308, headers });
    }
    if (!upload.file) {
      const type = String(upload.metadata.mimeType);
      const { id } = this.#create(upload.metadata, asContent(upload.received, type));
      upload.file = this.#file(String(id));
    }
    return this.#resource(upload.file);
  }

  #create(metadata: Record<string, unknown>, content: Content | null): Record<string, unknown> {
    const id = String(metadata.id);
    if (this.files.has(id)) throw new HttpError(409, 'fileIdInUse');
    const parent = (metadata.parents as string[] | undefined)?.[0] ?? this.rootId;
    if (parent !== this.rootId) this.#file(parent);
    const now = this.#now();
    const file = this.add({
      id,
      parent,
      name: String(metadata.name),
      mimeType: String(metadata.mimeType),
      content,
      createdTime: String(metadata.createdTime ?? now),
      modifiedTime: String(metadata.modifiedTime ?? now),
      appProperties: (metadata.appProperties as Record<string, string> | undefined) ?? {},
    });
    return this.#resource(file);
  }

  #update(
    file: StoredFile,
    query: URLSearchParams,
    metadata: Record<string, unknown>,
    content: Content | null,
    type?: string,
  ): unknown {
    if (this.readOnly.has(file.id)) throw new HttpError(403, 'insufficientFilePermissions');
    const target = query.get('addParents');
    for (let id = target ?? this.rootId; id !== this.rootId; id = this.#file(id).parent) {
      if (id === file.id) throw new HttpError(400, 'badRequest', 'Bad Request');
    }
    // Restoring comes first: what is moved out of a trashed folder without it stays in the trash.
    if (metadata.trashed === false) this.#restore(file, target);
    else if (target) this.#move(file, target);
    if (metadata.trashed === true) this.#trash(file);

    const patch: Partial<StoredFile> = {};
    if (metadata.name !== undefined) patch.name = String(metadata.name);
    // A new pin is an edit to Drive, but a new place is not.
    const isEdit = content !== null || metadata.name !== undefined || metadata.appProperties;
    if (metadata.modifiedTime !== undefined) patch.modifiedTime = String(metadata.modifiedTime);
    else if (isEdit) patch.modifiedTime = this.#now();
    if (content !== null) patch.content = content;
    // The type is that of the last upload, unless it says nothing.
    if (type?.startsWith('text/')) patch.mimeType = type;
    if (metadata.appProperties) {
      const properties = { ...file.appProperties };
      for (const [key, value] of Object.entries(metadata.appProperties)) {
        if (value === null) delete properties[key];
        else properties[key] = String(value);
      }
      patch.appProperties = properties;
    }
    if (content === null) this.#touch(file, patch);
    else this.#write(file, patch);
    return this.#resource(file);
  }

  #listFiles(query: URLSearchParams): unknown {
    const q = query.get('q') ?? '';
    const property = /appProperties has { key='([\w-]+)' and value='([\w-]+)' }/.exec(q);
    const parents = [...q.matchAll(/'([\w-]+)' in parents/g)].map((match) => match[1] ?? '');
    for (const id of parents) if (id !== this.rootId) this.#file(id);
    const matches = [...this.files.values()].filter((file) => {
      if (this.unlisted.has(file.id) || this.hidden.has(file.id)) return false;
      if (q.includes('trashed = false') && file.trashed) return false;
      if (q.includes(`mimeType = '${FOLDER}'`) && file.mimeType !== FOLDER) return false;
      if (property) {
        // The real one does not look at the files of other people here, whatever their marks say.
        if (this.foreign.has(file.id)) return false;
        if (file.appProperties[property[1] as string] !== property[2]) return false;
      }
      if (q === "not 'me' in owners") return this.foreign.has(file.id);
      return parents.length === 0 || parents.includes(file.parent);
    });
    // Small pages, so that paging is exercised all the time.
    const start = Number(query.get('pageToken') ?? 0);
    const end = start + Math.min(Number(query.get('pageSize')), 7);
    return {
      files: matches.slice(start, end).map((file) => this.#resource(file)),
      nextPageToken: end < matches.length ? String(end) : undefined,
    };
  }

  #listChanges(token: string): unknown {
    if (!/^\d+$/.test(token)) throw new HttpError(400, 'invalid', 'Invalid Value');
    // A token from the future is as good as the latest one.
    const start = Math.min(Number(token), this.#readable);
    const end = Math.min(start + 7, this.#readable);
    const mentioned = this.#changes.slice(start, end).filter((id) => !this.hidden.has(id));
    const changes = [...new Set(mentioned)].map((fileId) => {
      const file = this.files.get(fileId);
      return { fileId, removed: !file, file: file && this.#resource(file) };
    });
    return end < this.#readable
      ? { changes, nextPageToken: String(end) }
      : { changes, newStartPageToken: String(end) };
  }

  #resource(file: StoredFile): Record<string, unknown> {
    // Documents of Google have no data of their own.
    const content = file.mimeType === DOCUMENT ? null : file.content;
    return {
      kind: 'drive#file',
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      parents: [file.parent],
      trashed: file.trashed,
      explicitlyTrashed: file.explicitlyTrashed,
      trashedTime: file.trashedTime ?? undefined,
      version: String(file.version),
      headRevisionId: content === null ? undefined : file.revisions.at(-1)?.id,
      size: content === null ? undefined : String(Buffer.from(content).length),
      md5Checksum: content === null ? undefined : md5(content),
      createdTime: file.createdTime,
      modifiedTime: file.modifiedTime,
      appProperties: Object.keys(file.appProperties).length > 0 ? file.appProperties : undefined,
    };
  }

  #file(id: string): StoredFile {
    const file = this.files.get(id);
    if (!file) throw new HttpError(404, 'notFound');
    return file;
  }

  /** Without the folder it was in, a file ends up at the top of the Drive. */
  #restore(file: StoredFile, target?: string | null): void {
    const isFolderGone = file.trashed && this.files.get(file.parent)?.trashed;
    const parent = target ?? (isFolderGone ? this.rootId : file.parent);
    const wasTrashed = file.trashed;
    this.#touch(file, { parent, trashed: false, explicitlyTrashed: false, trashedTime: null });
    if (wasTrashed) this.#spread(file);
  }

  #trash(file: StoredFile): void {
    this.#touch(file, { trashed: true, explicitlyTrashed: true, trashedTime: this.#now() });
    this.#spread(file);
  }

  #move(file: StoredFile, parent: string): void {
    this.#touch(file, { parent, explicitlyTrashed: file.trashed });
  }

  /** Files follow their folder into the trash and back out, one level after the other. */
  #spread(folder: StoredFile): void {
    if (folder.mimeType !== FOLDER) return;
    this.#later(() => {
      const { trashed } = folder;
      for (const child of [...this.files.values()]) {
        if (child.parent !== folder.id || child.trashed === trashed) continue;
        // Those that were trashed one by one before come back as well.
        this.#touch(child, trashed ? { trashed } : { trashed, explicitlyTrashed: false });
        this.#spread(child);
      }
    });
  }

  /** New text gets a second version a moment later, without anyone doing anything. */
  #write(file: StoredFile, patch: Partial<StoredFile>, author: string | null = null): void {
    this.#touch(file, patch);
    const { content, modifiedTime } = file;
    if (content === null) return;
    const id = randomBytes(12).toString('hex');
    file.revisions.push({ id, content, modifiedTime, keepForever: false, author });
    this.#later(() => this.files.has(file.id) && this.#touch(file, {}));
  }

  #touch(file: StoredFile, patch: Partial<StoredFile>): void {
    Object.assign(file, patch, { version: this.#version++ });
    this.#log(file.id);
  }

  #log(id: string): void {
    const position = this.#changes.push(id);
    this.#later(() => {
      this.#readable = Math.max(this.#readable, position);
    });
  }

  #later(work: () => void): void {
    const lag = this.lag();
    if (lag > 0) this.#pending.push({ due: this.#tick + lag, work });
    else work();
  }

  #now(): string {
    this.#clock += 1000;
    return new Date(this.#clock).toISOString();
  }
}
