import { randomUUID } from 'node:crypto';
import { refreshAccessToken } from '../../server/google.ts';
import type { RootFolder } from '../../src/sync/drive.ts';
import { type Content, type FakeDrive, type Fault, REFUSALS, refusal } from './fake-drive.ts';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const DOCUMENT = 'application/vnd.google-apps.document';
/** Longer than the change log was ever seen to take. */
const PATIENCE = 30_000;
/** Google counts the requests of all tests together. */
const LOOK_EVERY = 700;

let access: { token: string; expiresAt: number } | null = null;

async function accessToken(): Promise<string> {
  if (access && access.expiresAt > Date.now()) return access.token;
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, DRIVE_REFRESH_TOKEN } = process.env;
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !DRIVE_REFRESH_TOKEN) {
    throw new Error('Run this with "npm run test:drive"');
  }
  const client = { clientId: GOOGLE_CLIENT_ID.trim(), clientSecret: GOOGLE_CLIENT_SECRET.trim() };
  const tokens = await refreshAccessToken(fetch, client, DRIVE_REFRESH_TOKEN);
  access = {
    token: tokens.accessToken,
    expiresAt: Date.now() + (tokens.expiresIn - 120) * 1000,
  };
  return access.token;
}

/** Sends a request to Google. Waits and tries again when it is asked to slow down. */
async function send(url: string | URL, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${await accessToken()}`);
    const response = await fetch(url, { ...init, headers });
    const isBusy = response.status === 429 || response.status >= 500;
    if (!isBusy || attempt >= 5) return response;
    await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
  }
}

async function ask<T>(url: string, method = 'GET', body?: object): Promise<T> {
  const response = await send(url, {
    method,
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${url}: ${await response.text()}`);
  return (response.status === 204 ? null : await response.json()) as T;
}

interface SeenFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  modifiedTime: string;
  explicitlyTrashed: boolean;
  appProperties?: Record<string, string>;
  /** Folders and name, starting in the folder of the test. */
  path: string;
  /** In the trash, itself or with a folder around it. */
  isTrashed: boolean;
}

/**
 * A folder in a real Google Drive, with the same controls as the simulated one. Only what belongs
 * to the test is ever touched, and all of it is deleted at the end.
 */
export class RealDrive {
  readonly root: RootFolder;
  /** Plays the part of the top of the Drive. */
  readonly rootId: string;
  readonly requests: { method: string; path: string }[] = [];
  fault: FakeDrive['fault'] = () => null;
  onRequest: FakeDrive['onRequest'] = () => {};
  readonly unlisted = new Set<string>();
  readonly readOnly = new Set<string>();
  readonly #touched = new Set<string>();
  /** The version of every file that was changed, until the change log mentions it. Null: deleted. */
  readonly #awaited = new Map<string, bigint | null>();
  #position: string;

  private constructor(rootId: string, position: string) {
    this.rootId = rootId;
    this.#position = position;
    this.root = { name: 'NoteSync', mark: `test-${randomUUID()}`, parentId: rootId };
  }

  static async open(): Promise<RealDrive> {
    const { startPageToken } = await ask<{ startPageToken: string }>(
      `${API}/changes/startPageToken`,
    );
    const { id } = await ask<{ id: string }>(`${API}/files?fields=id`, 'POST', {
      name: 'NoteSync check',
      mimeType: FOLDER,
      appProperties: { notesync: 'test' },
    });
    return new RealDrive(id, startPageToken);
  }

  async close(): Promise<void> {
    const inside = new Set((await this.entries()).map(({ id }) => id));
    for (const id of this.#touched) {
      // Drive takes a file elsewhere when it is restored without the folder it was in.
      if (!inside.has(id)) await send(`${API}/files/${id}`, { method: 'DELETE' });
    }
    await ask(`${API}/files/${this.rootId}`, 'DELETE');
  }

  /** Waits until the change log tells about everything that has happened so far. */
  async settled(): Promise<void> {
    const deadline = Date.now() + PATIENCE;
    while (this.#awaited.size > 0) {
      await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY));
      const params = new URLSearchParams({
        pageToken: this.#position,
        spaces: 'drive',
        pageSize: '1000',
        fields: 'nextPageToken,newStartPageToken,changes(fileId,removed,file(version))',
      });
      const page = await ask<{
        nextPageToken?: string;
        newStartPageToken?: string;
        changes: { fileId: string; removed: boolean; file?: { version: string } }[];
      }>(`${API}/changes?${params}`);
      for (const { fileId, removed, file } of page.changes) {
        const version = this.#awaited.get(fileId);
        if (version === undefined) continue;
        const isSeen =
          version === null ? removed : removed || BigInt(file?.version ?? 0) >= version;
        if (isSeen) this.#awaited.delete(fileId);
      }
      if (page.nextPageToken) {
        this.#position = page.nextPageToken;
        continue;
      }
      this.#position = page.newStartPageToken ?? this.#position;
      if (this.#awaited.size > 0 && Date.now() > deadline) {
        throw new Error('The change log of Drive did not catch up');
      }
    }
  }

  // What a person can do in the Drive web interface. Files go by their ID or by their name.

  async find(name: string): Promise<SeenFile & { content: string | null }> {
    const matches = (await this.entries()).filter((file) => file.name === name);
    if (matches.length !== 1) throw new Error(`${matches.length} files named ${name}`);
    const file = matches[0] as SeenFile;
    return { ...file, content: file.mimeType === FOLDER ? null : await this.read(file.id) };
  }

  async read(id: string): Promise<string> {
    return (await send(`${API}/files/${id}?alt=media`)).text();
  }

  async paths(): Promise<string[]> {
    return (await this.entries())
      .filter((file) => !file.isTrashed)
      .map((file) => file.path + (file.mimeType === FOLDER ? '/' : ''))
      .sort();
  }

  /** Everything in the folder of the test, with what is in the trash. */
  async entries(): Promise<SeenFile[]> {
    const entries: SeenFile[] = [];
    let level = [{ id: this.rootId, path: '', isTrashed: false }];
    while (level.length > 0) {
      const above = new Map(level.map((folder) => [folder.id, folder]));
      const found = await this.#list(level.map(({ id }) => `'${id}' in parents`).join(' or '));
      const seen = found.map((file) => {
        const parent = above.get(file.parents?.[0] ?? '');
        return {
          ...file,
          path: parent?.path ? `${parent.path}/${file.name}` : file.name,
          isTrashed: file.explicitlyTrashed || (parent?.isTrashed ?? false),
        };
      });
      entries.push(...seen);
      level = seen.filter((file) => file.mimeType === FOLDER);
    }
    return entries;
  }

  async write(file: string, content: Content): Promise<void> {
    await this.#fill(await this.#pick(file), content);
  }

  async #fill(id: string, content: Content, type = 'text/markdown; charset=UTF-8') {
    const response = await send(`${UPLOAD_API}/files/${id}?uploadType=media&fields=id,version`, {
      method: 'PATCH',
      headers: typeof content === 'string' ? { 'Content-Type': type } : {},
      body: content,
    });
    this.#expect((await response.json()) as { id: string; version: string });
  }

  /** What was in a file from the first version on. */
  async versions(id: string): Promise<string[]> {
    const path = `${API}/files/${id}/revisions`;
    const { revisions } = await ask<{ revisions: { id: string }[] }>(path);
    const texts = revisions.map(async (version) =>
      (await send(`${path}/${version.id}?alt=media`)).text(),
    );
    return Promise.all(texts);
  }

  /** The same, but only what Drive keeps for good. */
  async keptVersions(file: string): Promise<string[]> {
    const path = `${API}/files/${await this.#pick(file)}/revisions`;
    const { revisions } = await ask<{ revisions: { id: string; keepForever?: boolean }[] }>(
      `${path}?fields=revisions(id,keepForever)`,
    );
    const kept = revisions.filter(({ keepForever }) => keepForever);
    return Promise.all(kept.map(async ({ id }) => (await send(`${path}/${id}?alt=media`)).text()));
  }

  /** Deletes earlier versions, as Drive does by itself after 30 days. */
  async forgetEarlier(file: string): Promise<void> {
    const path = `${API}/files/${await this.#pick(file)}/revisions`;
    const { revisions } = await ask<{ revisions: { id: string }[] }>(path);
    for (const { id } of revisions.slice(0, -1)) await ask(`${path}/${id}`, 'DELETE');
  }

  async rename(file: string, name: string): Promise<void> {
    await this.#patch(file, { name });
  }

  async move(file: string, folder: string): Promise<void> {
    const to = folder === this.rootId ? folder : await this.#pick(folder);
    await this.#patch(file, {}, `&addParents=${to}`);
  }

  async trash(file: string): Promise<void> {
    await this.#patch(file, { trashed: true });
  }

  async untrash(file: string): Promise<void> {
    await this.#patch(file, { trashed: false });
  }

  async remove(file: string): Promise<void> {
    const id = await this.#pick(file);
    await ask(`${API}/files/${id}`, 'DELETE');
    this.#awaited.set(id, null);
  }

  async add(file: {
    name: string;
    mimeType?: string;
    parent?: string;
    content?: Content;
  }): Promise<{ id: string }> {
    const created = await ask<{ id: string; version: string }>(
      `${API}/files?fields=id,version`,
      'POST',
      {
        name: file.name,
        mimeType: file.mimeType ?? 'text/markdown',
        parents: [file.parent ?? this.rootId],
      },
    );
    this.#expect(created);
    // Google makes a document of Markdown.
    const type = file.mimeType === DOCUMENT ? undefined : file.mimeType;
    if (file.content !== undefined) await this.#fill(created.id, file.content, type);
    return created;
  }

  // What the devices send goes through here

  readonly fetch = async (
    input: string | URL | Request,
    init: RequestInit = {},
  ): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const request = { method: init.method ?? 'GET', path: url.pathname };
    this.requests.push(request);
    await this.onRequest(request);

    const fault: Fault = this.fault(request);
    if (fault === 'drop') throw new TypeError('Failed to fetch');
    if (typeof fault === 'number') {
      return refusal(fault, REFUSALS[fault].reason, REFUSALS[fault].message);
    }
    const id = url.pathname.split('/files/')[1] ?? '';
    if (request.method === 'PATCH' && this.readOnly.has(id)) {
      return refusal(403, 'insufficientFilePermissions', 'Not allowed');
    }

    const response = await send(url, init);
    // The answer to the announcement of an upload in parts is empty.
    const isAnnouncement = response.headers.has('Location');
    const isAboutVersion = url.pathname.includes('/revisions');
    if (response.ok && request.method !== 'GET' && !isAnnouncement && !isAboutVersion) {
      this.#expect((await response.clone().json()) as { id: string; version: string });
    }
    if (fault === 'lose') throw new TypeError('Failed to fetch');
    if (this.unlisted.size > 0 && url.pathname.endsWith('/files')) {
      const page = (await response.json()) as { files: { id: string }[] };
      return Response.json({
        ...page,
        files: page.files.filter((file) => !this.unlisted.has(file.id)),
      });
    }
    return response;
  };

  #expect({ id, version }: { id: string; version: string }): void {
    this.#touched.add(id);
    this.#awaited.set(id, BigInt(version));
  }

  async #pick(file: string): Promise<string> {
    const entries = await this.entries();
    const matches = entries.filter(({ id, name }) => id === file || name === file);
    if (matches.length !== 1) throw new Error(`${matches.length} files named ${file}`);
    return matches[0]?.id ?? '';
  }

  async #patch(file: string, metadata: object, query = ''): Promise<void> {
    const id = await this.#pick(file);
    this.#expect(
      await ask<{ id: string; version: string }>(
        `${API}/files/${id}?fields=id,version${query}`,
        'PATCH',
        metadata,
      ),
    );
  }

  async #list(q: string): Promise<SeenFile[]> {
    const files: SeenFile[] = [];
    let pageToken: string | undefined = '';
    while (pageToken !== undefined) {
      const params = new URLSearchParams({
        q,
        pageSize: '1000',
        fields:
          'nextPageToken,files(id,name,mimeType,parents,modifiedTime,explicitlyTrashed,appProperties)',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const page: { files: SeenFile[]; nextPageToken?: string } = await ask(
        `${API}/files?${params}`,
      );
      files.push(...page.files);
      pageToken = page.nextPageToken;
    }
    return files;
  }
}
