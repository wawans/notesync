import { newId } from '../../src/library/ids.ts';
import { Library } from '../../src/library/library.ts';
import type { Attachment, Id, Note } from '../../src/library/types.ts';
import { DriveClient } from '../../src/sync/drive.ts';
import { type Opened, SyncEngine, type SyncReport } from '../../src/sync/engine.ts';
import { type FakeDrive, refusal } from './fake-drive.ts';
import { RealDrive } from './real-drive.ts';

/** One browser with its own library, linked to a shared Drive. */
export class Device {
  readonly library: Library;
  readonly engine: SyncEngine;
  readonly client: DriveClient;
  readonly #drive: FakeDrive | RealDrive;
  readonly #accountId: string;
  #refusal: ((request: { method: string; path: string }) => Response | null) | null = null;
  #opened: Opened | null = null;

  private constructor(library: Library, drive: FakeDrive | RealDrive, accountId: string) {
    this.library = library;
    this.#drive = drive;
    this.#accountId = accountId;
    this.client = new DriveClient({
      tokens: { get: async () => 'token', invalidate: () => {} },
      fetcher: async (input, init) => {
        const { pathname: path } = new URL(input instanceof Request ? input.url : input);
        return this.#refusal?.({ method: init?.method ?? 'GET', path }) ?? drive.fetch(input, init);
      },
      // There is no point in waiting for the simulated one.
      ...(drive instanceof RealDrive ? { root: drive.root } : { sleep: async () => {} }),
    });
    this.engine = new SyncEngine(library, this.client, {
      onOpened: (opened) => {
        this.#opened = opened;
      },
    });
  }

  static async create(drive: FakeDrive | RealDrive, accountId = 'account-1'): Promise<Device> {
    const device = new Device(await Library.open(`test-${newId()}`), drive, accountId);
    await device.link();
    return device;
  }

  link(): Promise<void> {
    return this.engine.writeState({
      accountId: this.#accountId,
      email: 'ada@example.com',
      isActive: true,
      rootId: null,
      pageToken: null,
      lastSyncedAt: null,
    });
  }

  /** Adds a file that is not a note. */
  async addFile(title: string, content: string | Uint8Array, folderId: string | null = null) {
    const data = new Uint8Array(Buffer.from(content)).buffer;
    const type = title.endsWith('.png') ? 'image/png' : 'application/octet-stream';
    const [file] = await this.library.addFiles([{ title, type, data, folderId }]);
    return file as Attachment;
  }

  /** What is in a file, or null if this device does not have it. */
  async read(file: Attachment): Promise<string | null> {
    const data = await this.library.readData(file);
    return data && Buffer.from(data).toString();
  }

  /** Has some requests refused for a reason of its own, until the returned `stop` is called. */
  failWhen(
    matches: (request: { method: string; path: string }) => boolean,
    status: number,
    reason: string,
  ): { stop: () => void } {
    this.#refusal = (request) => (matches(request) ? refusal(status, reason, reason) : null);
    return { stop: () => (this.#refusal = null) };
  }

  /** The current end of Drive's change log. */
  latestToken(): Promise<string> {
    return this.client.startPageToken();
  }

  /** Syncs after everything that was done so far has got around in Drive. */
  async sync(options?: { full?: boolean }): Promise<SyncReport> {
    await this.#drive.settled();
    return this.engine.sync(options);
  }

  /** Opens files as if someone had picked them in Google's own window. */
  async pick(fileIds: string[], folderId: Id | null = null): Promise<Opened> {
    await this.#drive.settled();
    this.#opened = null;
    await this.engine.sync({ picked: { fileIds, folderId } });
    if (!this.#opened) throw new Error('Nobody was told what was opened');
    return this.#opened;
  }

  note(title: string): Note {
    const matches = this.live().filter((note) => note.title === title);
    if (matches.length !== 1) throw new Error(`${matches.length} live notes titled ${title}`);
    return matches[0] as Note;
  }

  live(): Note[] {
    return this.library.getSnapshot().notes.filter((note) => note.trashedAt === null);
  }

  trash(): Note[] {
    return this.library.getSnapshot().notes.filter((note) => note.trashedAt !== null);
  }

  file(title: string): Attachment {
    const files = this.library.getSnapshot().files.filter((file) => file.trashedAt === null);
    const matches = files.filter((file) => file.title === title);
    if (matches.length !== 1) throw new Error(`${matches.length} live files named ${title}`);
    return matches[0] as Attachment;
  }

  folder(name: string) {
    const matches = this.library.getSnapshot().folders.filter((folder) => folder.name === name);
    if (matches.length !== 1) throw new Error(`${matches.length} folders named ${name}`);
    return matches[0] as (typeof matches)[number];
  }

  folderPath(folderId: string | null): string {
    if (folderId === null) return '';
    const folder = this.library.folders.get(folderId);
    if (!folder) throw new Error(`Dangling folder ${folderId}`);
    return `${this.folderPath(folder.parentId)}${folder.name}/`;
  }

  /**
   * Live notes as "Folder/Title = content", files as "Folder/Name (MD5)" and folders as "Folder/",
   * in a stable order.
   */
  outline(): string[] {
    const { folders: known, files: all } = this.library.getSnapshot();
    const folders = known.map((folder) => this.folderPath(folder.id));
    const files = all
      .filter((file) => file.trashedAt === null)
      .map((file) => `${this.folderPath(file.folderId)}${file.title} (${file.md5})`);
    const notes = this.live().map(
      (note) =>
        `${this.folderPath(note.folderId)}${note.title || 'Untitled'}${note.pinned ? ' *' : ''} = ${note.content}`,
    );
    return [...folders, ...notes, ...files].sort();
  }
}
