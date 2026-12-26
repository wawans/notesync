import { md5OfFile } from '../sync/md5.ts';
import { mergeText } from '../sync/merge.ts';
import { Connection, isDiskFull } from './db.ts';
import { newId } from './ids.ts';
import { attachmentTitle, cleanTitle } from './names.ts';
import { Places } from './places.ts';
import {
  type Attachment,
  type Folder,
  type Id,
  type Item,
  isAttachment,
  isBlank,
  type Note,
  type SyncedText,
} from './types.ts';
import { type Change, UnsavedChanges } from './unsaved.ts';
import { follow, pickSuperfluous, roomFor, type Spell, type Version } from './versions.ts';

const FLUSH_DELAY = 200;
/** Upper bound on how long steady typing can postpone a write. */
const FLUSH_MAX_DELAY = 1000;
/** Until a write that failed is tried again. */
const RETRY_DELAY = 10_000;

export interface LibrarySnapshot {
  notes: readonly Note[];
  folders: readonly Folder[];
  files: readonly Attachment[];
  /** Set when the browser refused to store changes, for example because the disk is full. */
  saveError: string | null;
}

/** Combines our version of a record with one another tab stored, given the version both started from. */
type RowMerge<T> = (base: T | null, ours: T, theirs: T) => T;

/** Takes each field from whichever side changed it. Our side wins when both did. */
function mergeFields<T extends object>(base: T | null, ours: T, theirs: T): T {
  const merged = { ...theirs };
  for (const key of Object.keys(ours) as (keyof T)[]) {
    if (!base || !Object.is(ours[key], base[key])) merged[key] = ours[key];
  }
  return merged;
}

const mergeNotes: RowMerge<Note> = (base, ours, theirs) => {
  const merged = mergeFields(base, ours, theirs);
  if (base && ours.rev !== base.rev && theirs.rev !== base.rev && ours.rev !== theirs.rev) {
    merged.content = mergeText(base.content, ours.content, theirs.content).text;
    merged.rev = newId();
  }
  return merged;
};

type Row = Note | Folder | Attachment;
type TableName = 'notes' | 'folders' | 'files';

class Table<T extends { id: Id }> {
  readonly rows = new Map<Id, T>();
  /** What IndexedDB holds, as far as this tab knows. */
  readonly stored = new Map<Id, { seq: number; row: T }>();
  readonly dirty = new Set<Id>();
  readonly writing = new Set<Id>();
  readonly merge: RowMerge<T>;

  constructor(merge: RowMerge<T>) {
    this.merge = merge;
  }

  load(id: Id, seq: number, row: T): void {
    this.rows.set(id, row);
    this.stored.set(id, { seq, row });
  }

  put(row: T): void {
    if (this.rows.get(row.id) === row) return;
    this.rows.set(row.id, row);
    this.dirty.add(row.id);
  }

  remove(id: Id): void {
    if (this.rows.delete(id)) this.dirty.add(id);
  }

  /** Everything that IndexedDB has not confirmed yet. */
  unsaved(): Change<T>[] {
    return [...new Set([...this.dirty, ...this.writing])].map((id) => ({
      id,
      row: this.rows.get(id) ?? null,
      stored: this.stored.get(id) ?? null,
    }));
  }

  /** Continues where another page had to stop. */
  resume(changes: Change<T>[]): void {
    for (const { id, row, stored } of changes) {
      if (row) this.rows.set(id, row);
      else this.rows.delete(id);
      if (stored) this.stored.set(id, stored);
      else this.stored.delete(id);
      this.dirty.add(id);
    }
  }
}

type RowIds = { [Name in TableName]?: Id[] };

interface ChangeMessage extends RowIds {
  /** MD5 of the files whose data came or went. */
  data?: string[];
  /** The library was emptied. */
  cleared?: boolean;
}

/** What it takes to add a file that is not a note. */
export interface FileInit {
  /** With the ending */
  title: string;
  type: string;
  data: ArrayBuffer;
  /** Only if it is known already. */
  md5?: string;
  folderId?: Id | null;
  createdAt?: number;
  updatedAt?: number;
}

type NoteInit = Partial<
  Pick<Note, 'title' | 'content' | 'folderId' | 'pinned' | 'createdAt' | 'updatedAt' | 'rev'>
>;

/** A note that is in no library yet. */
export function newNote(init: NoteInit = {}): Note {
  const now = Date.now();
  return {
    id: newId(),
    title: '',
    content: '',
    folderId: null,
    pinned: false,
    createdAt: now,
    updatedAt: now,
    trashedAt: null,
    purged: false,
    rev: newId(),
    draftFileId: null,
    synced: null,
    ...init,
  };
}

/**
 * All notes, folders and files, held in memory and written behind to IndexedDB. Only the data of
 * files stays there until someone needs it.
 *
 * Reads and writes are synchronous, so the sync engine can compare and update a note in one step
 * while someone is typing. Several tabs may have the library open: every write checks whether
 * another tab got there first and merges instead of overwriting.
 */
export class Library {
  readonly #connection: Connection;
  readonly #channel: BroadcastChannel | null;
  readonly #unsaved: UnsavedChanges | null;
  readonly #notes = new Table<Note>(mergeNotes);
  readonly #folders = new Table<Folder>(mergeFields);
  readonly #files = new Table<Attachment>(mergeFields);
  /** All of the above, for what works the same way with each of them. */
  readonly #tables = [
    ['notes', this.#notes],
    ['folders', this.#folders],
    ['files', this.#files],
  ] as unknown as [TableName, Table<Row>][];
  readonly #texts = new Map<Id, SyncedText | null>();
  /** What notes said before, on its way to IndexedDB. */
  #versions: Version[] = [];
  /** Notes that were deleted for good. What they said before goes with them. */
  readonly #forgotten = new Set<Id>();
  readonly #spells = new Map<Id, Spell>();
  /** MD5 of the files whose data is on this device. */
  readonly #data = new Set<string>();
  readonly #listeners = new Set<() => void>();
  #snapshot: LibrarySnapshot | null = null;
  #places: Places | null = null;
  #arePlacesChecked = false;
  #saveError: string | null = null;
  #depth = 0;
  #changed = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #firstUnsaved = 0;
  #writes: Promise<void> = Promise.resolve();

  private constructor(
    connection: Connection,
    channel: BroadcastChannel | null,
    unsaved: UnsavedChanges | null,
  ) {
    this.#connection = connection;
    this.#channel = channel;
    this.#unsaved = unsaved;
    channel?.addEventListener('message', (event: MessageEvent<ChangeMessage>) => {
      void this.#reload(event.data);
    });
  }

  /** `storage` is for changes that are made while the page is being closed. */
  static async open(name = 'notesync', storage: Storage | null = null): Promise<Library> {
    const connection = new Connection(name);
    const [notes, folders, files, data] = await connection.run((db) =>
      Promise.all([
        db.getAll('notes'),
        db.getAll('folders'),
        db.getAll('files'),
        db.getAllKeys('data'),
      ]),
    );
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(name);
    const unsaved = storage && new UnsavedChanges(storage, name);
    const library = new Library(connection, channel, unsaved);
    for (const { id, seq, row } of notes) library.#notes.load(id, seq, row);
    for (const { id, seq, row } of folders) library.#folders.load(id, seq, row);
    for (const { id, seq, row } of files) library.#files.load(id, seq, row);
    for (const md5 of data) library.#data.add(md5);
    // A failure surfaces through `saveError`, and the changes stay where they are.
    await unsaved
      ?.recover((changes) => {
        library.#notes.resume(changes.notes);
        library.#folders.resume(changes.folders);
        library.#files.resume(changes.files ?? []);
        for (const [id, text] of changes.texts) library.#texts.set(id, text);
        library.#versions.push(...(changes.versions ?? []));
        return library.flush();
      })
      .catch(() => {});
    return library;
  }

  close(): void {
    clearTimeout(this.#timer);
    this.#channel?.close();
    this.#connection.close();
  }

  // Reading

  get notes(): ReadonlyMap<Id, Note> {
    return this.#notes.rows;
  }

  get folders(): ReadonlyMap<Id, Folder> {
    return this.#folders.rows;
  }

  get files(): ReadonlyMap<Id, Attachment> {
    return this.#files.rows;
  }

  /** All notes and files. */
  items(): Item[] {
    return [...this.#notes.rows.values(), ...this.#files.rows.values()];
  }

  item(id: Id): Item | undefined {
    return this.#notes.rows.get(id) ?? this.#files.rows.get(id);
  }

  /** Where everything is. Stays the same object until something is somewhere else. */
  get places(): Places {
    if (!this.#places || !this.#arePlacesChecked) {
      this.#places = Places.of(this.#folders.rows, this.items(), this.#places);
      this.#arePlacesChecked = true;
    }
    return this.#places;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): LibrarySnapshot => {
    this.#snapshot ??= {
      notes: [...this.#notes.rows.values()].filter((note) => !note.purged),
      folders: [...this.#folders.rows.values()].filter((folder) => folder.deletedAt === null),
      files: [...this.#files.rows.values()].filter((file) => !file.purged),
      saveError: this.#saveError,
    };
    return this.#snapshot;
  };

  // Low-level writes, shared by the actions below and the sync engine

  /** Groups changes so that subscribers hear about them once and they are stored together. */
  transact<T>(change: () => T): T {
    this.#depth++;
    try {
      return change();
    } finally {
      this.#depth--;
      if (this.#depth === 0 && this.#changed) {
        this.#changed = false;
        this.#emit();
        this.#scheduleFlush();
      }
    }
  }

  #touch(): void {
    this.#changed = true;
    this.#arePlacesChecked = false;
  }

  putItem(item: Item): void {
    this.transact(() => {
      if (isAttachment(item)) {
        this.#files.put(item);
      } else {
        const before = this.#notes.rows.get(item.id);
        if (before && !item.purged) this.#keepVersion(before, item);
        this.#notes.put(item);
      }
      this.#touch();
    });
  }

  removeItem(id: Id): void {
    this.transact(() => {
      if (this.#notes.rows.has(id)) {
        this.#texts.set(id, null);
        this.#forgetVersions(id);
      }
      this.#notes.remove(id);
      this.#files.remove(id);
      this.#touch();
    });
  }

  putFolder(folder: Folder): void {
    this.transact(() => {
      this.#folders.put(folder);
      this.#touch();
    });
  }

  removeFolder(id: Id): void {
    this.transact(() => {
      this.#folders.remove(id);
      this.#touch();
    });
  }

  async syncedText(id: Id): Promise<SyncedText | null> {
    const pending = this.#texts.get(id);
    if (pending !== undefined) return pending;
    return (await this.#connection.run((db) => db.get('texts', id))) ?? null;
  }

  putSyncedText(text: SyncedText): void {
    this.transact(() => {
      this.#texts.set(text.id, text);
      this.#touch();
    });
  }

  async getMeta<T>(key: string): Promise<T | null> {
    return ((await this.#connection.run((db) => db.get('meta', key))) as T | undefined) ?? null;
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.#connection.run((db) => db.put('meta', value, key));
  }

  // The data of files

  /** False when only Drive has it. */
  hasData(file: Attachment): boolean {
    return this.#data.has(file.md5);
  }

  async readData({ md5 }: Attachment): Promise<ArrayBuffer | null> {
    const data = await this.#connection.run((db) => db.get('data', md5));
    if (!data && this.#data.delete(md5)) this.#emit();
    return data ?? null;
  }

  /** Keeps what was downloaded. Does nothing if the file is gone or has changed since. */
  async storeData(md5: string, data: ArrayBuffer): Promise<void> {
    await this.flush();
    const isUsed = await this.#connection.run(async (db) => {
      const tx = db.transaction(['files', 'data'], 'readwrite');
      const store = async () => {
        const users = await tx.objectStore('files').index('md5').count(md5);
        if (users > 0) await tx.objectStore('data').put(data, md5);
        return users > 0;
      };
      return (await Promise.all([store(), tx.done]))[0];
    });
    if (!isUsed || this.#data.has(md5)) return;
    this.#data.add(md5);
    this.#emit();
    this.#post({ data: [md5] });
  }

  /**
   * Stores files that come from outside, all of them or none. Data is too large to wait in memory
   * until later, so this is the one change that is only made once the browser has agreed to it.
   */
  async addFiles(incoming: readonly FileInit[]): Promise<Attachment[]> {
    const now = Date.now();
    const files: Attachment[] = [];
    for (const init of incoming) {
      const { title, type, data, md5, folderId = null, createdAt, updatedAt } = init;
      files.push({
        id: newId(),
        title: attachmentTitle(title),
        type,
        size: data.byteLength,
        md5: md5 ?? (await md5OfFile(new Uint8Array(data))),
        uploadAddress: null,
        folderId,
        pinned: false,
        createdAt: createdAt ?? now,
        updatedAt: updatedAt ?? now,
        trashedAt: null,
        purged: false,
        rev: newId(),
        draftFileId: null,
        synced: null,
      });
    }
    await this.#connection.run((db) => {
      const tx = db.transaction(['files', 'data'], 'readwrite');
      return Promise.all([
        ...files.map((row) => tx.objectStore('files').put({ id: row.id, seq: 1, row })),
        ...files.map(({ md5 }, i) =>
          tx.objectStore('data').put(incoming[i]?.data as ArrayBuffer, md5),
        ),
        tx.done,
      ]);
    });
    for (const file of files) {
      this.#files.load(file.id, 1, file);
      this.#data.add(file.md5);
    }
    this.#emit();
    this.#post({ files: files.map(({ id }) => id), data: files.map(({ md5 }) => md5) });
    return files;
  }

  // Notes and files

  createNote(init?: NoteInit): Note {
    const note = newNote(init);
    this.putItem(note);
    return note;
  }

  #patch(id: Id, patch: Partial<Pick<Item, 'pinned' | 'folderId' | 'trashedAt'>>): void {
    const item = this.item(id);
    if (item) this.putItem({ ...item, ...patch });
  }

  setContent(id: Id, content: string, updatedAt = Date.now()): void {
    const note = this.#notes.rows.get(id);
    if (!note || note.content === content) return;
    this.putItem({ ...note, content, rev: newId(), updatedAt });
  }

  /** Goes back to an earlier version. What the note says now becomes one, too. */
  setVersion(id: Id, content: string): void {
    this.#spells.delete(id);
    this.setContent(id, content);
  }

  setTitle(id: Id, title: string): void {
    const item = this.item(id);
    if (!item || item.title === title) return;
    this.putItem({ ...item, title, updatedAt: Date.now() });
  }

  setPinned(id: Id, pinned: boolean): void {
    this.#patch(id, { pinned });
  }

  move(id: Id, folderId: Id | null): void {
    this.#patch(id, { folderId });
  }

  trash(id: Id): void {
    this.#patch(id, { trashedAt: Date.now() });
  }

  /** Returns false when the item's folder is gone, in which case it lands at the top level. */
  restore(id: Id): boolean {
    const item = this.item(id);
    if (!item) return true;
    const folder = item.folderId === null ? null : this.#folders.rows.get(item.folderId);
    const hasHome = item.folderId === null || folder?.deletedAt === null;
    this.putItem({ ...item, trashedAt: null, folderId: hasHome ? item.folderId : null });
    return hasHome;
  }

  /** Deletes for good. The Drive copy goes to, or stays in, Drive's own trash. */
  purge(id: Id): void {
    const item = this.item(id);
    if (!item) return;
    const driveIsDone = item.synced ? item.synced.trashed : item.draftFileId === null;
    if (driveIsDone) {
      this.removeItem(id);
    } else {
      this.#forgetVersions(id);
      this.putItem({
        ...item,
        ...(isAttachment(item) ? {} : { content: '' }),
        rev: item.synced?.rev ?? item.rev,
        trashedAt: item.trashedAt ?? Date.now(),
        purged: true,
      });
    }
  }

  /** Drops a note that was created and never filled in. */
  discardIfBlank(id: Id): boolean {
    const note = this.#notes.rows.get(id);
    if (!note || note.synced || note.draftFileId || !isBlank(note)) return false;
    this.removeItem(id);
    return true;
  }

  // Earlier versions of notes

  /** What a note said before, as far as this device knows. The latest comes first. */
  async versions(id: Id): Promise<Version[]> {
    // Without space there may be nothing new, but still something to show.
    await this.flush().catch(() => {});
    const found = await this.#connection.run((db) => db.getAll('versions', versionsOf(id)));
    return found.reverse();
  }

  #keepVersion(before: Note, after: Note): void {
    if (before.rev === after.rev || before.content === after.content) return;
    const { id } = before;
    const textOf = ({ content, updatedAt }: Note) => ({ content, at: updatedAt });
    const { spell, kept } = follow(this.#spells.get(id), textOf(before), textOf(after));
    this.#spells.set(id, spell);
    if (kept) this.#versions.push({ noteId: id, ...kept });
  }

  #forgetVersions(id: Id): void {
    this.#versions = this.#versions.filter(({ noteId }) => noteId !== id);
    this.#spells.delete(id);
    this.#forgotten.add(id);
  }

  /** Runs before the new text is stored, so that there is no moment without either of them. */
  async #writeVersions(): Promise<void> {
    const versions = this.#versions.splice(0);
    const forgotten = [...this.#forgotten];
    if (versions.length === 0 && forgotten.length === 0) return;
    this.#forgotten.clear();
    try {
      await this.#connection.run(async (db) => {
        const tx = db.transaction('versions', 'readwrite');
        const work = async () => {
          for (const version of versions) {
            const { noteId, content } = version;
            await tx.store.put(version);
            const times = (await tx.store.getAllKeys(versionsOf(noteId))).map(([, at]) => at);
            for (const at of pickSuperfluous(times, roomFor(content.length))) {
              await tx.store.delete([noteId, at]);
            }
          }
          for (const id of forgotten) await tx.store.delete(versionsOf(id));
        };
        await Promise.all([work(), tx.done]);
      });
    } catch (error) {
      for (const id of forgotten) this.#forgotten.add(id);
      // When space is short, it is better spent on what notes say now.
      if (!isDiskFull(error)) this.#versions.unshift(...versions);
    }
  }

  // Folders

  createFolder(name: string, parentId: Id | null = null): Folder {
    const folder: Folder = {
      id: newId(),
      name: cleanTitle(name),
      parentId,
      deletedAt: null,
      draftFileId: null,
      synced: null,
    };
    this.putFolder(folder);
    return folder;
  }

  renameFolder(id: Id, name: string): void {
    const folder = this.#folders.rows.get(id);
    const clean = cleanTitle(name);
    if (folder && clean) this.putFolder({ ...folder, name: clean });
  }

  /** Returns false when the target is the folder itself or something inside it. */
  moveFolder(id: Id, parentId: Id | null): boolean {
    const folder = this.#folders.rows.get(id);
    if (!folder || (parentId !== null && this.folderTree(id).has(parentId))) return false;
    this.putFolder({ ...folder, parentId });
    return true;
  }

  /** The folder and everything below it, parents before children. */
  folderTree(id: Id): Set<Id> {
    const tree = new Set([id]);
    // A Set iterates over entries added on the way, which makes this a breadth-first walk.
    for (const parent of tree) {
      for (const folder of this.#folders.rows.values()) {
        if (folder.parentId === parent) tree.add(folder.id);
      }
    }
    return tree;
  }

  /** Deletes a folder with its subfolders and moves the notes and files inside to the trash. */
  deleteFolder(id: Id): Id[] {
    return this.transact(() => {
      const tree = this.folderTree(id);
      const trashed: Id[] = [];
      for (const { id: itemId, folderId, trashedAt } of this.items()) {
        if (folderId === null || !tree.has(folderId) || trashedAt !== null) continue;
        this.trash(itemId);
        trashed.push(itemId);
      }
      for (const folderId of tree) {
        const folder = this.#folders.rows.get(folderId);
        if (!folder) continue;
        if (folder.synced || folder.draftFileId) {
          this.putFolder({ ...folder, deletedAt: Date.now() });
        } else {
          this.removeFolder(folderId);
        }
      }
      return trashed;
    });
  }

  /** Forgets everything on this device. Drive is left alone. */
  async clear(): Promise<void> {
    clearTimeout(this.#timer);
    await this.#writes.catch(() => {});
    this.#unsaved?.clear();
    await this.#connection.run((db) => {
      const tx = db.transaction(db.objectStoreNames, 'readwrite');
      return Promise.all([
        ...Array.from(db.objectStoreNames, (name) => tx.objectStore(name).clear()),
        tx.done,
      ]);
    });
    this.#forgetAll();
    this.#post({ cleared: true });
  }

  // Persistence

  /** Resolves once every change made so far is stored. Rejects if the browser refuses. */
  flush(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#firstUnsaved = 0;
    this.#writes = this.#writes.catch(() => {}).then(() => this.#write());
    return this.#writes;
  }

  /** Like `flush`, for a page that may be gone before IndexedDB gets to answer. */
  flushBeforeClosing(): void {
    const changes = {
      notes: this.#notes.unsaved(),
      folders: this.#folders.unsaved(),
      files: this.#files.unsaved(),
      texts: [...this.#texts],
      versions: this.#versions,
    };
    if (Object.values(changes).every((list) => list.length === 0)) return;
    this.#unsaved?.keep(changes);
    void this.flush().catch(() => {});
  }

  #scheduleFlush(): void {
    const now = Date.now();
    this.#firstUnsaved ||= now;
    this.#flushAfter(Math.min(FLUSH_DELAY, this.#firstUnsaved + FLUSH_MAX_DELAY - now));
  }

  #flushAfter(delay: number): void {
    clearTimeout(this.#timer);
    // Failures surface through `saveError`.
    this.#timer = setTimeout(() => void this.flush().catch(() => {}), Math.max(0, delay));
  }

  async #write(): Promise<void> {
    await this.#writeVersions();
    const texts = [...this.#texts];
    const work = this.#tables.map(([name, table]) => ({ name, table, ids: [...table.dirty] }));
    if (texts.length === 0 && work.every(({ ids }) => ids.length === 0)) return;
    for (const { table, ids } of work) {
      for (const id of ids) table.writing.add(id);
      table.dirty.clear();
    }

    try {
      const { rows, unused } = await this.#connection.run(async (db) => {
        const tx = db.transaction(['notes', 'folders', 'files', 'texts', 'data'], 'readwrite');
        const write = async () => {
          const written = await Promise.all(
            work.map(({ name, table, ids }) =>
              writeRows(table, ids, tx.objectStore(name) as unknown as RowStore<Row>),
            ),
          );
          const left = await this.#leftBehind(written.flat(), (md5) =>
            tx.objectStore('files').index('md5').count(md5),
          );
          for (const md5 of left) await tx.objectStore('data').delete(md5);
          return { rows: written, unused: left };
        };
        const textStore = tx.objectStore('texts');
        const [result] = await Promise.all([
          write(),
          ...texts.map(([id, text]) => (text ? textStore.put(text) : textStore.delete(id))),
          tx.done,
        ]);
        return result;
      });
      for (const [id, text] of texts) {
        if (this.#texts.get(id) === text) this.#texts.delete(id);
      }
      for (const md5 of unused) this.#data.delete(md5);
      // Changes made since are written next, and until then the older copy does no harm.
      if (this.#texts.size === 0 && this.#tables.every(([, table]) => table.dirty.size === 0)) {
        this.#unsaved?.discard();
      }
      const adopted = work.map(({ table }, i) => settle(table, rows[i] ?? []));
      if (adopted.includes(true) || this.#saveError) {
        this.#saveError = null;
        this.#emit();
      }
      const changed = work.filter(({ ids }) => ids.length > 0);
      if (changed.length > 0) {
        const ids: RowIds = Object.fromEntries(changed.map(({ name, ids: list }) => [name, list]));
        this.#post({ ...ids, data: unused });
      }
    } catch (error) {
      for (const { table, ids } of work) for (const id of ids) table.dirty.add(id);
      this.#saveError = isDiskFull(error)
        ? 'This device is out of storage space.'
        : 'The browser refused to store the change.';
      this.#emit();
      this.#flushAfter(RETRY_DELAY);
      throw error;
    } finally {
      for (const { table, ids } of work) for (const id of ids) table.writing.delete(id);
    }
  }

  /** The data that no file needs any more, now that these rows are written. */
  async #leftBehind(
    written: readonly WrittenRow<Row>[],
    countUsers: (md5: string) => Promise<number>,
  ): Promise<string[]> {
    const left = new Set<string>();
    for (const { id, row } of written) {
      const before = this.#files.stored.get(id)?.row.md5;
      const now = row && 'md5' in row ? row.md5 : null;
      if (before && before !== now && (await countUsers(before)) === 0) left.add(before);
    }
    return [...left];
  }

  // Other tabs

  #post(message: ChangeMessage): void {
    this.#channel?.postMessage(message);
  }

  async #reload({ cleared, data = [], ...changed }: ChangeMessage): Promise<void> {
    if (cleared) return this.#forgetAll();
    const work = this.#tables.map(([name, table]) => ({ name, table, ids: changed[name] ?? [] }));
    const [rows, keys] = await this.#connection.run((db) => {
      const tx = db.transaction(['notes', 'folders', 'files', 'data']);
      return Promise.all([
        Promise.all(
          work.map(({ name, ids }) => Promise.all(ids.map((id) => tx.objectStore(name).get(id)))),
        ),
        Promise.all(data.map((md5) => tx.objectStore('data').getKey(md5))),
      ]);
    });
    const adopted = work.map(({ table, ids }, i) => adoptRows(table, ids, rows[i] ?? []));
    data.forEach((md5, i) => {
      if (keys[i] === undefined) this.#data.delete(md5);
      else this.#data.add(md5);
    });
    if (adopted.includes(true) || data.length > 0) this.#emit();
  }

  #forgetAll(): void {
    for (const [, table] of this.#tables) {
      table.rows.clear();
      table.stored.clear();
      table.dirty.clear();
    }
    this.#texts.clear();
    this.#data.clear();
    this.#versions = [];
    this.#forgotten.clear();
    this.#spells.clear();
    this.#emit();
  }

  #emit(): void {
    this.#snapshot = null;
    this.#arePlacesChecked = false;
    for (const listener of this.#listeners) listener();
  }
}

/** The keys of all versions of a note, from the first to the last. */
const versionsOf = (id: Id): IDBKeyRange => IDBKeyRange.bound([id], [id, []]);

interface RowStore<T> {
  get(id: Id): Promise<{ id: Id; seq: number; row: T } | undefined>;
  put(value: { id: Id; seq: number; row: T }): Promise<unknown>;
  delete(id: Id): Promise<void>;
}

interface WrittenRow<T> {
  id: Id;
  seq: number;
  /** What this tab had when the write began. */
  ours: T | null;
  /** What was stored, including anything another tab had changed. */
  row: T | null;
}

function writeRows<T extends { id: Id }>(
  table: Table<T>,
  ids: Id[],
  store: RowStore<T>,
): Promise<WrittenRow<T>[]> {
  return Promise.all(
    ids.map(async (id) => {
      const ours = table.rows.get(id) ?? null;
      const known = table.stored.get(id);
      const found = await store.get(id);
      const seq = (found?.seq ?? known?.seq ?? 0) + 1;
      if (!ours) {
        await store.delete(id);
        return { id, seq, ours, row: null };
      }
      const overtaken = found !== undefined && found.seq !== known?.seq;
      const row = overtaken ? table.merge(known?.row ?? null, ours, found.row) : ours;
      await store.put({ id, seq, row });
      return { id, seq, ours, row };
    }),
  );
}

/** Records what was stored. Returns true when that brought in another tab's changes. */
function settle<T extends { id: Id }>(table: Table<T>, written: WrittenRow<T>[]): boolean {
  let adopted = false;
  for (const { id, seq, ours, row } of written) {
    if (row) table.stored.set(id, { seq, row });
    else table.stored.delete(id);
    if (row === ours || !row || !ours) continue;
    const current = table.rows.get(id);
    if (!current) continue;
    // The record may have been edited again while the write was running.
    table.rows.set(id, current === ours ? row : table.merge(ours, current, row));
    adopted = true;
  }
  return adopted;
}

/** Takes over records another tab stored, except those this tab is about to write itself. */
function adoptRows<T extends { id: Id }>(
  table: Table<T>,
  ids: Id[],
  found: ({ seq: number; row: T } | undefined)[],
): boolean {
  let changed = false;
  ids.forEach((id, index) => {
    if (table.dirty.has(id) || table.writing.has(id)) return;
    const record = found[index];
    if (!record) {
      table.stored.delete(id);
      changed = table.rows.delete(id) || changed;
    } else if (record.seq > (table.stored.get(id)?.seq ?? 0)) {
      table.load(id, record.seq, record.row);
      changed = true;
    }
  });
  return changed;
}
