import { newId } from '../../src/library/ids.ts';
import { Library } from '../../src/library/library.ts';
import type { Note } from '../../src/library/types.ts';
import { DriveClient } from '../../src/sync/drive.ts';
import { SyncEngine, type SyncReport } from '../../src/sync/engine.ts';
import type { FakeDrive } from './fake-drive.ts';
import { RealDrive } from './real-drive.ts';

/** One browser with its own library, linked to a shared Drive. */
export class Device {
  readonly library: Library;
  readonly engine: SyncEngine;
  readonly #client: DriveClient;
  readonly #drive: FakeDrive | RealDrive;

  private constructor(library: Library, drive: FakeDrive | RealDrive) {
    this.library = library;
    this.#drive = drive;
    this.#client = new DriveClient({
      tokens: { get: async () => 'token', invalidate: () => {} },
      fetcher: drive.fetch as typeof fetch,
      // There is no point in waiting for the simulated one.
      ...(drive instanceof RealDrive ? { root: drive.root } : { sleep: async () => {} }),
    });
    this.engine = new SyncEngine(library, this.#client);
  }

  static async create(drive: FakeDrive | RealDrive): Promise<Device> {
    const device = new Device(await Library.open(`test-${newId()}`), drive);
    await device.link();
    return device;
  }

  link(): Promise<void> {
    return this.engine.writeState({
      accountId: 'account-1',
      email: 'ada@example.com',
      isActive: true,
      rootId: null,
      pageToken: null,
      lastSyncedAt: null,
    });
  }

  /** The current end of Drive's change log. */
  latestToken(): Promise<string> {
    return this.#client.startPageToken();
  }

  /** Syncs after everything that was done so far has got around in Drive. */
  async sync(options?: { full?: boolean }): Promise<SyncReport> {
    await this.#drive.settled();
    return this.engine.sync(options);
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

  /** Live notes as "Folder/Title = content", plus empty folders, in a stable order. */
  outline(): string[] {
    const folders = this.library.getSnapshot().folders.map((folder) => this.folderPath(folder.id));
    const notes = this.live().map(
      (note) =>
        `${this.folderPath(note.folderId)}${note.title || 'Untitled'}${note.pinned ? ' *' : ''} = ${note.content}`,
    );
    return [...folders, ...notes].sort();
  }
}
