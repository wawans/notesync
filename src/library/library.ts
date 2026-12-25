import { mergeText } from '../sync/merge.ts';
import { Connection, isDiskFull } from './db.ts';
import { newId } from './ids.ts';
import { cleanTitle } from './names.ts';
import { type Folder, type Id, isBlank, type Note, type SyncedText } from './types.ts';
import { type Change, UnsavedChanges } from './unsaved.ts';

const FLUSH_DELAY = 200;
/** Upper bound on how long steady typing can postpone a write. */
const FLUSH_MAX_DELAY = 1000;
/** Until a write that failed is tried again. */
const RETRY_DELAY = 10_000;

export interface LibrarySnapshot {
  notes: readonly Note[];
  folders: readonly Folder[];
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

interface ChangeMessage {
  notes: Id[];
  folders: Id[];
  /** The library was emptied. */
  cleared?: boolean;
}

/**
 * All notes and folders, held in memory and written behind to IndexedDB.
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
  readonly #texts = new Map<Id, SyncedText | null>();
  readonly #listeners = new Set<() => void>();
  #snapshot: LibrarySnapshot | null = null;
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
    const [notes, folders] = await connection.run((db) =>
      Promise.all([db.getAll('notes'), db.getAll('folders')]),
    );
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(name);
    const unsaved = storage && new UnsavedChanges(storage, name);
    const library = new Library(connection, channel, unsaved);
    for (const { id, seq, row } of notes) library.#notes.load(id, seq, row);
    for (const { id, seq, row } of folders) library.#folders.load(id, seq, row);
    // A failure surfaces through `saveError`, and the changes stay where they are.
    await unsaved
      ?.recover((changes) => {
        library.#notes.resume(changes.notes);
        library.#folders.resume(changes.folders);
        for (const [id, text] of changes.texts) library.#texts.set(id, text);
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

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): LibrarySnapshot => {
    this.#snapshot ??= {
      notes: [...this.#notes.rows.values()].filter((note) => !note.purged),
      folders: [...this.#folders.rows.values()].filter((folder) => folder.deletedAt === null),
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

  putNote(note: Note): void {
    this.transact(() => {
      this.#notes.put(note);
      this.#changed = true;
    });
  }

  removeNote(id: Id): void {
    this.transact(() => {
      this.#notes.remove(id);
      this.#texts.set(id, null);
      this.#changed = true;
    });
  }

  putFolder(folder: Folder): void {
    this.transact(() => {
      this.#folders.put(folder);
      this.#changed = true;
    });
  }

  removeFolder(id: Id): void {
    this.transact(() => {
      this.#folders.remove(id);
      this.#changed = true;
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
      this.#changed = true;
    });
  }

  async getMeta<T>(key: string): Promise<T | null> {
    return ((await this.#connection.run((db) => db.get('meta', key))) as T | undefined) ?? null;
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.#connection.run((db) => db.put('meta', value, key));
  }

  // Notes

  createNote(
    init: Partial<
      Pick<Note, 'title' | 'content' | 'folderId' | 'pinned' | 'createdAt' | 'updatedAt' | 'rev'>
    > = {},
  ): Note {
    const now = Date.now();
    const note: Note = {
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
    this.putNote(note);
    return note;
  }

  #patchNote(id: Id, patch: Partial<Note>): void {
    const note = this.#notes.rows.get(id);
    if (note) this.putNote({ ...note, ...patch });
  }

  setContent(id: Id, content: string): void {
    const note = this.#notes.rows.get(id);
    if (!note || note.content === content) return;
    this.putNote({ ...note, content, rev: newId(), updatedAt: Date.now() });
  }

  setTitle(id: Id, title: string): void {
    const note = this.#notes.rows.get(id);
    if (!note || note.title === title) return;
    this.putNote({ ...note, title, updatedAt: Date.now() });
  }

  setPinned(id: Id, pinned: boolean): void {
    this.#patchNote(id, { pinned });
  }

  moveNote(id: Id, folderId: Id | null): void {
    this.#patchNote(id, { folderId });
  }

  trashNote(id: Id): void {
    this.#patchNote(id, { trashedAt: Date.now() });
  }

  /** Returns false when the note's folder is gone, in which case it lands at the top level. */
  restoreNote(id: Id): boolean {
    const note = this.#notes.rows.get(id);
    if (!note) return true;
    const folder = note.folderId === null ? null : this.#folders.rows.get(note.folderId);
    const hasHome = note.folderId === null || folder?.deletedAt === null;
    this.putNote({ ...note, trashedAt: null, folderId: hasHome ? note.folderId : null });
    return hasHome;
  }

  /** Deletes for good. The Drive copy goes to, or stays in, Drive's own trash. */
  purgeNote(id: Id): void {
    const note = this.#notes.rows.get(id);
    if (!note) return;
    const driveIsDone = note.synced ? note.synced.trashed : note.draftFileId === null;
    if (driveIsDone) {
      this.removeNote(id);
    } else {
      this.putNote({
        ...note,
        content: '',
        rev: note.synced?.rev ?? note.rev,
        trashedAt: note.trashedAt ?? Date.now(),
        purged: true,
      });
    }
  }

  /** Drops a note that was created and never filled in. */
  discardIfBlank(id: Id): boolean {
    const note = this.#notes.rows.get(id);
    if (!note || note.synced || note.draftFileId || !isBlank(note)) return false;
    this.removeNote(id);
    return true;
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

  /** Deletes a folder with its subfolders and moves the notes inside to the trash. */
  deleteFolder(id: Id): Id[] {
    return this.transact(() => {
      const tree = this.folderTree(id);
      const trashed: Id[] = [];
      for (const note of [...this.#notes.rows.values()]) {
        if (note.folderId !== null && tree.has(note.folderId) && note.trashedAt === null) {
          this.trashNote(note.id);
          trashed.push(note.id);
        }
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
      const tx = db.transaction(['notes', 'folders', 'texts', 'meta'], 'readwrite');
      return Promise.all([
        tx.objectStore('notes').clear(),
        tx.objectStore('folders').clear(),
        tx.objectStore('texts').clear(),
        tx.objectStore('meta').clear(),
        tx.done,
      ]);
    });
    this.#forgetAll();
    this.#post({ notes: [], folders: [], cleared: true });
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
      texts: [...this.#texts],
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
    const texts = [...this.#texts];
    const noteIds = [...this.#notes.dirty];
    const folderIds = [...this.#folders.dirty];
    if (texts.length + noteIds.length + folderIds.length === 0) return;

    const tables = [this.#notes, this.#folders] as const;
    for (const table of tables) {
      for (const id of table.dirty) table.writing.add(id);
      table.dirty.clear();
    }

    try {
      const [writtenNotes, writtenFolders] = await this.#connection.run((db) => {
        const tx = db.transaction(['notes', 'folders', 'texts'], 'readwrite');
        const textStore = tx.objectStore('texts');
        return Promise.all([
          writeRows(this.#notes, noteIds, tx.objectStore('notes')),
          writeRows(this.#folders, folderIds, tx.objectStore('folders')),
          ...texts.map(([id, text]) => (text ? textStore.put(text) : textStore.delete(id))),
          tx.done,
        ]);
      });
      for (const [id, text] of texts) {
        if (this.#texts.get(id) === text) this.#texts.delete(id);
      }
      // Changes made since are written next, and until then the older copy does no harm.
      if (this.#notes.dirty.size + this.#folders.dirty.size + this.#texts.size === 0) {
        this.#unsaved?.discard();
      }
      const adopted = [settle(this.#notes, writtenNotes), settle(this.#folders, writtenFolders)];
      if (adopted.includes(true) || this.#saveError) {
        this.#saveError = null;
        this.#emit();
      }
      if (noteIds.length + folderIds.length > 0) this.#post({ notes: noteIds, folders: folderIds });
    } catch (error) {
      for (const id of noteIds) this.#notes.dirty.add(id);
      for (const id of folderIds) this.#folders.dirty.add(id);
      this.#saveError = isDiskFull(error)
        ? 'This device is out of storage space.'
        : 'The browser refused to store the change.';
      this.#emit();
      this.#flushAfter(RETRY_DELAY);
      throw error;
    } finally {
      for (const id of noteIds) this.#notes.writing.delete(id);
      for (const id of folderIds) this.#folders.writing.delete(id);
    }
  }

  // Other tabs

  #post(message: ChangeMessage): void {
    this.#channel?.postMessage(message);
  }

  async #reload({ notes, folders, cleared }: ChangeMessage): Promise<void> {
    if (cleared) return this.#forgetAll();
    const [noteRows, folderRows] = await this.#connection.run((db) => {
      const tx = db.transaction(['notes', 'folders']);
      return Promise.all([
        Promise.all(notes.map((id) => tx.objectStore('notes').get(id))),
        Promise.all(folders.map((id) => tx.objectStore('folders').get(id))),
      ]);
    });
    const changedNotes = adoptRows(this.#notes, notes, noteRows);
    const changedFolders = adoptRows(this.#folders, folders, folderRows);
    if (changedNotes || changedFolders) this.#emit();
  }

  #forgetAll(): void {
    for (const table of [this.#notes, this.#folders]) {
      table.rows.clear();
      table.stored.clear();
      table.dirty.clear();
    }
    this.#texts.clear();
    this.#emit();
  }

  #emit(): void {
    this.#snapshot = null;
    for (const listener of this.#listeners) listener();
  }
}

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
