import { createHash, randomBytes } from 'node:crypto';

const FOLDER = 'application/vnd.google-apps.folder';

interface StoredFile {
  id: string;
  name: string;
  mimeType: string;
  parent: string;
  /** Trashed itself, as opposed to sitting in a trashed folder. */
  trashed: boolean;
  trashedTime: string | null;
  version: number;
  content: string | null;
  createdTime: string;
  modifiedTime: string;
  appProperties: Record<string, string>;
}

/**
 * What goes wrong with a request:
 * - `drop`: it never reaches Drive
 * - `lose`: Drive carries it out, but the answer never arrives
 * - a number: Drive refuses with that status and does nothing
 */
export type Fault = 'drop' | 'lose' | keyof typeof REFUSALS | null;

const REFUSALS = {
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

/** An in-memory Google Drive that speaks the subset of the v3 REST API NoteSync uses. */
export class FakeDrive {
  readonly files = new Map<string, StoredFile>();
  readonly rootId = 'my-drive';
  readonly requests: { method: string; path: string }[] = [];
  account = { permissionId: 'account-1', emailAddress: 'ada@example.com' };
  validTokens = new Set(['token']);
  /** Decides per request what goes wrong. */
  fault: (request: { method: string; path: string }) => Fault = () => null;
  /** Runs when a request arrives, for changes that happen while a sync is under way. */
  onRequest: (request: { method: string; path: string }) => void = () => {};
  /** File IDs that listings do not know about yet. */
  readonly unlisted = new Set<string>();
  /** File IDs this app is not allowed to change. */
  readonly readOnly = new Set<string>();

  #changes: string[] = [];
  #version = 1;
  #clock = Date.parse('2026-01-01T00:00:00Z');

  // What a person can do in the Drive web interface

  find(name: string): StoredFile {
    const matches = [...this.files.values()].filter((file) => file.name === name);
    if (matches.length !== 1) throw new Error(`${matches.length} files named ${name}`);
    return matches[0] as StoredFile;
  }

  /** Paths of everything outside the trash, folders with a trailing slash. */
  paths(): string[] {
    return [...this.files.values()]
      .filter((file) => !this.isTrashed(file))
      .map((file) => this.path(file) + (file.mimeType === FOLDER ? '/' : ''))
      .sort();
  }

  path(file: StoredFile): string {
    const parent = this.files.get(file.parent);
    return parent ? `${this.path(parent)}/${file.name}` : file.name;
  }

  isTrashed(file: StoredFile): boolean {
    if (file.trashed) return true;
    const parent = this.files.get(file.parent);
    return parent ? this.isTrashed(parent) : false;
  }

  write(id: string, content: string): void {
    this.#touch(this.#file(id), { content, modifiedTime: this.#now() });
  }

  rename(id: string, name: string): void {
    this.#touch(this.#file(id), { name });
  }

  move(id: string, parent: string): void {
    this.#touch(this.#file(id), { parent });
  }

  trash(id: string): void {
    this.#touch(this.#file(id), { trashed: true, trashedTime: this.#now() });
  }

  untrash(id: string): void {
    this.#touch(this.#file(id), { trashed: false, trashedTime: null });
  }

  /** Deletes for good, together with everything inside. */
  remove(id: string): void {
    for (const file of [...this.files.values()]) if (file.parent === id) this.remove(file.id);
    this.files.delete(id);
    this.#changes.push(id);
  }

  add(file: Partial<StoredFile> & { name: string }): StoredFile {
    const now = this.#now();
    const created: StoredFile = {
      id: randomBytes(12).toString('hex'),
      mimeType: 'text/markdown',
      parent: this.rootId,
      trashed: false,
      trashedTime: null,
      version: 0,
      content: file.mimeType === FOLDER ? null : '',
      createdTime: now,
      modifiedTime: now,
      appProperties: {},
      ...file,
    };
    this.files.set(created.id, created);
    this.#touch(created, {});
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
    this.onRequest(request);

    const fault = this.fault(request);
    if (fault === 'drop') throw new TypeError('Failed to fetch');
    const response = this.#respond(method, url, init, fault);
    if (fault === 'lose') throw new TypeError('Failed to fetch');
    return response;
  };

  #respond(method: string, url: URL, init: RequestInit, fault: Fault): Response {
    try {
      const token = new Headers(init.headers).get('authorization')?.replace('Bearer ', '');
      if (!token || !this.validTokens.has(token)) throw new HttpError(401, 'authError');
      if (typeof fault === 'number') {
        throw new HttpError(fault, REFUSALS[fault].reason, REFUSALS[fault].message);
      }
      const result = this.#route(method, url, init);
      if (typeof result === 'string') return new Response(result);
      const mask = url.searchParams.get('fields');
      return Response.json(mask ? pick(result, parseFields(mask)) : result);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return Response.json(
        {
          error: { code: error.status, message: error.message, errors: [{ reason: error.reason }] },
        },
        { status: error.status },
      );
    }
  }

  #route(method: string, url: URL, init: RequestInit): unknown {
    const { searchParams: query } = url;
    const path = url.pathname.replace(/^(\/upload)?\/drive\/v3/, '');
    const isUpload = url.pathname.startsWith('/upload/');

    if (path === '/about') return { user: this.account };
    if (path === '/changes/startPageToken') return { startPageToken: String(this.#changes.length) };
    if (path === '/changes') return this.#listChanges(query.get('pageToken') ?? '');
    if (path === '/files/generateIds') {
      const ids = Array.from({ length: Number(query.get('count')) }, () =>
        randomBytes(12).toString('hex'),
      );
      return { ids };
    }
    if (path === '/files' && method === 'GET') return this.#listFiles(query);
    if (path === '/files' && method === 'POST') return this.#create(...this.#body(init, isUpload));

    const id = /^\/files\/([\w-]+)$/.exec(path)?.[1];
    if (!id) throw new HttpError(404, 'notFound');
    const file = this.#file(id);
    if (method === 'GET') return query.get('alt') === 'media' ? file.content : this.#resource(file);
    if (method === 'PATCH') return this.#update(file, query, ...this.#body(init, isUpload));
    throw new HttpError(405, 'methodNotAllowed');
  }

  #body(init: RequestInit, isUpload: boolean): [Record<string, unknown>, string | null] {
    const body = String(init.body);
    if (!isUpload) return [JSON.parse(body) as Record<string, unknown>, null];
    const type = new Headers(init.headers).get('content-type') ?? '';
    const boundary = /^multipart\/related; boundary=(.+)$/.exec(type)?.[1];
    if (!boundary) throw new HttpError(400, 'badContent');
    const parts = `\r\n${body}`.split(`\r\n--${boundary}`);
    if (parts.length !== 4 || parts[3] !== '--\r\n') throw new HttpError(400, 'badContent');
    const [metadata = '', content = ''] = parts
      .slice(1, 3)
      .map((part) => part.slice(part.indexOf('\r\n\r\n') + 4));
    return [JSON.parse(metadata) as Record<string, unknown>, content];
  }

  #create(metadata: Record<string, unknown>, content: string | null): unknown {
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
    content: string | null,
  ): unknown {
    if (this.readOnly.has(file.id)) throw new HttpError(403, 'insufficientFilePermissions');
    const patch: Partial<StoredFile> = {};
    if (metadata.name !== undefined) patch.name = String(metadata.name);
    if (metadata.modifiedTime !== undefined) patch.modifiedTime = String(metadata.modifiedTime);
    if (metadata.trashed !== undefined) {
      patch.trashed = metadata.trashed === true;
      patch.trashedTime = patch.trashed ? this.#now() : null;
    }
    if (content !== null) patch.content = content;
    if (metadata.appProperties) {
      const properties = { ...file.appProperties };
      for (const [key, value] of Object.entries(metadata.appProperties)) {
        if (value === null) delete properties[key];
        else properties[key] = String(value);
      }
      patch.appProperties = properties;
    }
    const addParents = query.get('addParents');
    if (addParents) {
      if (query.get('removeParents') !== file.parent) throw new HttpError(400, 'invalid');
      for (let id = addParents; id !== this.rootId; id = this.#file(id).parent) {
        if (id === file.id) throw new HttpError(403, 'cannotAddParent');
      }
      patch.parent = addParents;
    }
    this.#touch(file, patch);
    return this.#resource(file);
  }

  #listFiles(query: URLSearchParams): unknown {
    const q = query.get('q') ?? '';
    const property = /appProperties has { key='(\w+)' and value='(\w+)' }/.exec(q);
    const parents = [...q.matchAll(/'([\w-]+)' in parents/g)].map((match) => match[1]);
    const matches = [...this.files.values()].filter((file) => {
      if (this.unlisted.has(file.id)) return false;
      if (q.includes('trashed = false') && this.isTrashed(file)) return false;
      if (q.includes(`mimeType = '${FOLDER}'`) && file.mimeType !== FOLDER) return false;
      if (property && file.appProperties[property[1] as string] !== property[2]) return false;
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
    const start = Number(token);
    if (!/^\d+$/.test(token) || start > this.#changes.length) throw new HttpError(400, 'invalid');
    const end = Math.min(start + 7, this.#changes.length);
    const changes = [...new Set(this.#changes.slice(start, end))].map((fileId) => {
      const file = this.files.get(fileId);
      return { fileId, removed: !file, file: file && this.#resource(file) };
    });
    return end < this.#changes.length
      ? { changes, nextPageToken: String(end) }
      : { changes, newStartPageToken: String(end) };
  }

  #resource(file: StoredFile): Record<string, unknown> {
    return {
      kind: 'drive#file',
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      parents: [file.parent],
      trashed: this.isTrashed(file),
      explicitlyTrashed: file.trashed,
      trashedTime: file.trashedTime ?? undefined,
      version: String(file.version),
      md5Checksum:
        file.content === null ? undefined : createHash('md5').update(file.content).digest('hex'),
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

  #touch(file: StoredFile, patch: Partial<StoredFile>): void {
    Object.assign(file, patch, { version: this.#version++ });
    this.#changes.push(file.id);
  }

  #now(): string {
    this.#clock += 1000;
    return new Date(this.#clock).toISOString();
  }
}
