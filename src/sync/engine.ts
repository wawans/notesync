import { newId } from '../library/ids.ts';
import type { Library } from '../library/library.ts';
import { displayTitle, fileNameFor, titleFromFileName } from '../library/names.ts';
import {
  type Folder,
  hasUnsyncedText,
  type Id,
  isFolderDirty,
  isNoteDirty,
  type Note,
  SEED_REV,
  type SyncedNote,
} from '../library/types.ts';
import {
  type DriveClient,
  DriveError,
  type FilePatch,
  isOlder,
  type RemoteChange,
  type RemoteFile,
} from './drive.ts';
import { mergeText } from './merge.ts';

export const ROOT_NAME = 'NoteSync';
const DOWNLOADS_AT_ONCE = 6;
const UPLOADS_AT_ONCE = 4;
const STATE_KEY = 'drive';

/** What a device remembers about its Drive connection between sessions. */
export interface DriveState {
  accountId: string;
  email: string;
  /** False after signing out. The rest is kept to pick up where we left off. */
  isActive: boolean;
  rootId: string | null;
  /** Position in Drive's change log. Null forces a full comparison. */
  pageToken: string | null;
  lastSyncedAt: number | null;
}

export interface SyncProgress {
  direction: 'down' | 'up';
  done: number;
  total: number;
}

export interface SyncIssue {
  noteId: Id;
  title: string;
  message: string;
}

export interface SyncReport {
  /** Titles of notes that were edited in two places and could not be merged. */
  conflicts: string[];
  /** Notes Drive refused. Everything else went through. */
  issues: SyncIssue[];
}

/** The NoteSync folder is gone from Drive while notes here still belong to it. */
export class RootMissingError extends Error {}

interface RemoteTree {
  /** Parents before children. */
  folders: RemoteFile[];
  files: RemoteFile[];
  /** Files we knew that no longer exist or left the NoteSync folder. */
  gone: Set<string>;
}

async function pool<T>(items: Iterable<T>, size: number, work: (item: T) => Promise<void>) {
  const queue = [...items];
  let failed = false;
  const worker = async () => {
    while (queue.length > 0 && !failed) {
      try {
        await work(queue.shift() as T);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  // Let requests in flight settle before reporting a failure: they still update the library.
  const results = await Promise.allSettled(Array.from({ length: size }, worker));
  const rejected = results.find((result) => result.status === 'rejected');
  if (rejected) throw rejected.reason;
}

function conflictTitle(title: string, at: number): string {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, '0');
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return `${displayTitle(title)} (conflict ${day} ${two(date.getHours())}.${two(date.getMinutes())})`;
}

export class SyncEngine {
  readonly #library: Library;
  readonly #drive: DriveClient;
  readonly #onProgress: (progress: SyncProgress) => void;
  #report: SyncReport = { conflicts: [], issues: [] };
  #rootId = '';
  /** Set when something was left undone that only a full comparison can pick up again. */
  #incomplete = false;

  constructor(
    library: Library,
    drive: DriveClient,
    onProgress: (progress: SyncProgress) => void = () => {},
  ) {
    this.#library = library;
    this.#drive = drive;
    this.#onProgress = onProgress;
  }

  readState(): Promise<DriveState | null> {
    return this.#library.getMeta<DriveState>(STATE_KEY);
  }

  writeState(state: DriveState): Promise<void> {
    return this.#library.setMeta(STATE_KEY, state);
  }

  hasPendingChanges(): boolean {
    for (const note of this.#library.notes.values()) if (isNoteDirty(note)) return true;
    for (const folder of this.#library.folders.values()) if (isFolderDirty(folder)) return true;
    return false;
  }

  /** Must not run twice at the same time on the same library. */
  async sync({ full = false } = {}): Promise<SyncReport> {
    const state = await this.readState();
    if (!state) throw new Error('No Drive account is linked');
    this.#report = { conflicts: [], issues: [] };
    this.#incomplete = false;
    this.#rootId = state.rootId ?? '';

    const news = full ? null : await this.#changesSince(state);
    let pageToken = news?.nextToken ?? null;
    if (!news || news.relevant) {
      // Taken before looking, so that changes made meanwhile show up next time.
      pageToken = await this.#drive.startPageToken();
      this.#rootId = await this.#findRoot(state.rootId);
      await this.writeState({ ...state, rootId: this.#rootId, pageToken: null });
      await this.#pull();
    }

    this.#library.transact(() => this.#settleFolders());
    // Merge results and conflict copies must be safe on this device before Drive is overwritten.
    await this.#library.flush();
    await this.#push();
    await this.#library.flush();

    await this.writeState({
      ...state,
      rootId: this.#rootId,
      pageToken: this.#incomplete ? null : pageToken,
      lastSyncedAt: Date.now(),
    });
    return this.#report;
  }

  /** Cuts every tie to Drive files, so that the next sync uploads everything as new. */
  async unlink(): Promise<void> {
    const library = this.#library;
    library.transact(() => {
      for (const note of [...library.notes.values()]) {
        if (note.purged) library.removeNote(note.id);
        else library.putNote({ ...note, synced: null, draftFileId: null });
      }
      for (const folder of [...library.folders.values()]) {
        if (folder.deletedAt !== null) library.removeFolder(folder.id);
        else library.putFolder({ ...folder, synced: null, draftFileId: null });
      }
    });
    await library.flush();
  }

  // Finding out what is new in Drive

  /** Returns null when only a full comparison will do. */
  async #changesSince(state: DriveState): Promise<{ relevant: boolean; nextToken: string } | null> {
    if (!state.pageToken || !state.rootId) return null;
    try {
      const { changes, nextToken } = await this.#drive.changesSince(state.pageToken);
      return { relevant: this.#hasNews(changes), nextToken };
    } catch (error) {
      // Drive forgets old tokens.
      if (error instanceof DriveError && !error.isRetryable) return null;
      throw error;
    }
  }

  /** Our own uploads show up in the change log as well. Those are not news. */
  #hasNews(changes: RemoteChange[]): boolean {
    if (changes.length === 0) return false;
    const versions = new Map<string, string>();
    for (const { synced } of this.#library.notes.values()) {
      if (synced) versions.set(synced.fileId, synced.version);
    }
    for (const { synced } of this.#library.folders.values()) {
      if (synced) versions.set(synced.fileId, synced.version);
    }
    return changes.some(({ fileId, file }) => {
      if (fileId === this.#rootId) return file === null || file.trashed;
      const known = versions.get(fileId);
      if (known === undefined) return file !== null && !file.trashed;
      return file === null || isOlder(known, file.version);
    });
  }

  async #findRoot(knownId: string | null): Promise<string> {
    const [known, marked] = await Promise.all([
      knownId ? this.#drive.get(knownId) : null,
      this.#drive.findRoots(),
    ]);
    const roots = new Map<string, RemoteFile>();
    for (const root of known ? [known, ...marked] : marked) {
      if (!root.trashed && !roots.has(root.id)) roots.set(root.id, root);
    }
    if (roots.size === 0) {
      for (const { synced } of this.#library.notes.values()) {
        if (synced && !synced.trashed) throw new RootMissingError();
      }
      return this.#createRoot();
    }
    const main = await this.#mergeRoots([...roots.values()]);
    // Another device started over in a new folder. Match up with what is there.
    if (known?.trashed !== false && knownId) await this.unlink();
    return main;
  }

  async #createRoot(): Promise<string> {
    const [id = ''] = await this.#drive.generateIds(1);
    const created = await this.#createFolder({ id, name: ROOT_NAME, isRoot: true });
    const others = (await this.#drive.findRoots()).filter((root) => root.id !== created.id);
    return this.#mergeRoots([created, ...others]);
  }

  /** Two devices that connect at the same moment both create a folder. Keep the older one. */
  async #mergeRoots(roots: RemoteFile[]): Promise<string> {
    const [main, ...extras] = roots.sort(
      (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1),
    );
    for (const extra of extras) {
      for (const child of await this.#drive.listChildren([extra.id])) {
        if (child.trashed) continue;
        await this.#drive.update(child.id, {
          move: { from: extra.id, to: (main as RemoteFile).id },
        });
      }
      await this.#drive.update(extra.id, { trashed: true });
    }
    return (main as RemoteFile).id;
  }

  /** Creating with a reserved ID can be repeated safely: Drive answers 409 the second time. */
  async #createFolder(folder: Parameters<DriveClient['createFolder']>[0]): Promise<RemoteFile> {
    try {
      return await this.#drive.createFolder(folder);
    } catch (error) {
      const existing =
        error instanceof DriveError && error.status === 409
          ? await this.#drive.get(folder.id)
          : null;
      if (!existing) throw error;
      return existing;
    }
  }

  // Drive → this device

  async #pull(): Promise<void> {
    const tree = await this.#readTree();
    await this.#verifyMissing(tree);
    const folderIds = this.#library.transact(() => this.#pullFolders(tree));
    await this.#pullNotes(tree, folderIds);
  }

  async #readTree(): Promise<RemoteTree> {
    const known = new Set<string>();
    for (const { synced } of this.#library.folders.values()) if (synced) known.add(synced.fileId);

    const tree: RemoteTree = { folders: [], files: [], gone: new Set() };
    const visited = new Set([this.#rootId]);
    let level = [this.#rootId];
    while (level.length > 0) {
      const next: string[] = [];
      for (const child of await this.#drive.listChildren(level)) {
        if (visited.has(child.id)) continue;
        visited.add(child.id);
        if (child.isMarkdown) tree.files.push(child);
        if (!child.isFolder) continue;
        tree.folders.push(child);
        // Trashed folders matter once, to learn which of our notes went with them.
        if (!child.trashed || known.has(child.id)) next.push(child.id);
      }
      level = next;
    }
    return tree;
  }

  /**
   * Listings can lag behind, so a file that is absent from one is not necessarily gone. Ask for
   * each of them by ID before drawing conclusions.
   */
  async #verifyMissing(tree: RemoteTree): Promise<void> {
    const listed = new Set([...tree.folders, ...tree.files].map((file) => file.id));
    const missing: string[] = [];
    for (const note of this.#library.notes.values()) {
      const fileId = note.synced?.fileId;
      const isInBothTrashes = note.synced?.trashed && note.trashedAt !== null;
      if (fileId && !listed.has(fileId) && !isInBothTrashes) missing.push(fileId);
    }
    for (const { synced } of this.#library.folders.values()) {
      if (synced && !listed.has(synced.fileId)) missing.push(synced.fileId);
    }

    const found: RemoteFile[] = [];
    await pool(missing, DOWNLOADS_AT_ONCE, async (fileId) => {
      const file = await this.#drive.get(fileId);
      if (file) found.push(file);
      else tree.gone.add(fileId);
    });

    const inside = new Set([this.#rootId, ...tree.folders.map((folder) => folder.id)]);
    let pending = found;
    // A lagging listing can miss a folder and its contents, so keep going while folders turn up.
    for (let progress = true; progress; ) {
      const outside: RemoteFile[] = [];
      for (const file of pending) {
        if (!file.parentId || !inside.has(file.parentId)) {
          outside.push(file);
        } else if (file.isFolder) {
          tree.folders.push(file);
          inside.add(file.id);
        } else {
          tree.files.push(file);
        }
      }
      progress = outside.length < pending.length;
      pending = outside;
    }
    // Moved out of the NoteSync folder: still in Drive, but no longer a note.
    for (const file of pending) tree.gone.add(file.id);
  }

  /** Returns the local folder for each Drive folder, with null for the top level. */
  #pullFolders(tree: RemoteTree): Map<string, Id | null> {
    const library = this.#library;
    const byFile = new Map<string, Id>();
    for (const folder of library.folders.values()) {
      const fileId = folder.synced?.fileId ?? folder.draftFileId;
      if (fileId) byFile.set(fileId, folder.id);
    }
    const localIds = new Map<string, Id | null>([[this.#rootId, null]]);

    for (const remote of tree.folders) {
      const parentId = localIds.get(remote.parentId ?? '');
      const knownId = byFile.get(remote.id);
      const local = knownId === undefined ? undefined : library.folders.get(knownId);

      if (!local) {
        if (remote.trashed || parentId === undefined) continue;
        const twin = this.#findUnsyncedFolder(remote.name, parentId);
        const id = twin?.id ?? newId();
        library.putFolder({
          id,
          name: remote.name,
          parentId,
          deletedAt: null,
          draftFileId: null,
          synced: syncedFolder(remote, parentId),
        });
        localIds.set(remote.id, id);
        continue;
      }

      const base = local.synced;
      if (base && isOlder(remote.version, base.version)) {
        localIds.set(remote.id, local.id);
        continue;
      }
      if (remote.trashed) {
        library.putFolder({ ...local, deletedAt: Date.now(), synced: null, draftFileId: null });
        continue;
      }
      const next: Folder = {
        ...local,
        draftFileId: null,
        synced: syncedFolder(remote, parentId === undefined ? local.parentId : parentId),
      };
      if (base && remote.name !== base.name && local.name === base.name) next.name = remote.name;
      if (
        base &&
        parentId !== undefined &&
        remote.parentId !== base.parentFileId &&
        local.parentId === base.parentId
      ) {
        next.parentId = parentId;
      }
      library.putFolder(next);
      localIds.set(remote.id, local.id);
    }

    for (const folder of [...library.folders.values()]) {
      if (folder.synced && tree.gone.has(folder.synced.fileId)) {
        library.putFolder({ ...folder, deletedAt: Date.now(), synced: null, draftFileId: null });
      }
    }
    return localIds;
  }

  /** Two devices that both had a "Work" folder before connecting should end up with one. */
  #findUnsyncedFolder(name: string, parentId: Id | null): Folder | undefined {
    for (const folder of this.#library.folders.values()) {
      const isFree = !folder.synced && !folder.draftFileId && folder.deletedAt === null;
      if (isFree && folder.name === name && folder.parentId === parentId) return folder;
    }
    return undefined;
  }

  async #pullNotes(tree: RemoteTree, folderIds: Map<string, Id | null>): Promise<void> {
    const library = this.#library;
    const byFile = new Map<string, Id>();
    for (const note of library.notes.values()) {
      const fileId = note.synced?.fileId ?? note.draftFileId;
      if (fileId) byFile.set(fileId, note.id);
    }

    library.transact(() => {
      for (const note of [...library.notes.values()]) {
        if (note.synced && tree.gone.has(note.synced.fileId)) this.#detach(note);
      }
      // A device that joins an existing collection has no use for its own welcome note.
      if (tree.files.some((file) => !file.trashed)) {
        for (const note of [...library.notes.values()]) {
          if (note.rev === SEED_REV && !note.synced && !note.draftFileId)
            library.removeNote(note.id);
        }
      }
    });

    const work = tree.files.filter((file) => {
      const id = byFile.get(file.id);
      if (id === undefined) return !file.trashed;
      const synced = library.notes.get(id)?.synced;
      const folderId = folderIds.get(file.parentId ?? '');
      return (
        !synced ||
        !isSameState(synced, file) ||
        (folderId !== undefined && folderId !== synced.folderId)
      );
    });
    let done = 0;
    await pool(work, DOWNLOADS_AT_ONCE, async (file) => {
      this.#onProgress({ direction: 'down', done, total: work.length });
      const id = byFile.get(file.id);
      try {
        if (id === undefined) await this.#pullNewNote(file, folderIds);
        else await this.#pullNote(id, file, folderIds);
      } catch (error) {
        this.#noteFailed(error, id, file.name);
      }
      done++;
    });
  }

  async #pullNewNote(remote: RemoteFile, folderIds: Map<string, Id | null>): Promise<void> {
    const folderId = folderIds.get(remote.parentId ?? '');
    if (folderId === undefined) {
      this.#incomplete = true;
      return;
    }
    const content = await this.#drive.download(remote.id);
    const library = this.#library;
    library.transact(() => {
      const title = titleFromFileName(remote.name);
      const twin = this.#findUnsyncedNote(title, folderId, content);
      const id = twin?.id ?? newId();
      const rev = newId();
      library.putNote({
        id,
        title,
        content,
        folderId,
        pinned: remote.pinned || (twin?.pinned ?? false),
        createdAt: remote.createdAt,
        updatedAt: remote.modifiedAt,
        trashedAt: null,
        purged: false,
        rev,
        draftFileId: null,
        synced: syncedNote(remote, { title, folderId, rev }),
      });
      library.putSyncedText({ id, agreed: content, uploading: null });
    });
  }

  /** The same note may be here already, for example because it was imported on both devices. */
  #findUnsyncedNote(title: string, folderId: Id | null, content: string): Note | undefined {
    for (const note of this.#library.notes.values()) {
      const isFree = !note.synced && !note.draftFileId && note.trashedAt === null;
      if (
        isFree &&
        note.title === title &&
        note.folderId === folderId &&
        note.content === content
      ) {
        return note;
      }
    }
    return undefined;
  }

  /**
   * Brings the state of a Drive file into the note that belongs to it. Returns false when that has
   * to wait for a full comparison, in which case the file must not be overwritten either.
   */
  async #pullNote(
    id: Id,
    remote: RemoteFile,
    folderIds: Map<string, Id | null> = this.#knownFolders(),
  ): Promise<boolean> {
    const library = this.#library;
    const before = library.notes.get(id)?.synced ?? null;
    if (before && isOlder(remote.version, before.version)) return true;
    const isMoved = remote.parentId !== before?.parentFileId;
    if (isMoved && !remote.trashed && !folderIds.has(remote.parentId ?? '')) {
      // Moved to a folder this device has not heard of yet.
      this.#incomplete = true;
      return false;
    }
    const hasNewText = before?.md5 !== remote.md5;
    const theirs = hasNewText ? await this.#drive.download(remote.id) : null;
    const texts = hasNewText ? await library.syncedText(id) : null;

    // No waiting from here on: the note cannot change while we compare and update it.
    return library.transact(() => {
      const note = library.notes.get(id);
      if (!note) return true;
      if (note.synced?.version !== before?.version) {
        this.#incomplete = true;
        return false;
      }
      const next = { ...note, draftFileId: null };
      const base = note.synced;
      let agreedRev = base?.rev ?? '';

      if (theirs !== null) {
        const isEdited = base === null || hasUnsyncedText(note);
        if (!isEdited) {
          next.content = theirs;
          next.updatedAt = remote.modifiedAt;
          next.rev = agreedRev = newId();
        } else if (note.content === theirs) {
          agreedRev = note.rev;
        } else {
          // If an earlier upload arrived but its response did not, what Drive has now is our own
          // text, and it is the right ancestor.
          const ancestor = texts?.uploading === theirs ? theirs : (texts?.agreed ?? null);
          const merged =
            ancestor === null
              ? { clean: false, text: note.content }
              : mergeText(ancestor, note.content, theirs);
          if (merged.text !== note.content) {
            next.content = merged.text;
            next.rev = newId();
          }
          agreedRev = merged.text === theirs ? next.rev : newId();
          if (!merged.clean) this.#keepConflictCopy(note, theirs, remote.modifiedAt);
        }
        library.putSyncedText({ id, agreed: theirs, uploading: null });
      }

      const remoteTitle =
        base && remote.name === base.name ? base.title : titleFromFileName(remote.name);
      if (base && note.title === base.title) next.title = remoteTitle;

      const mapped = folderIds.get(remote.parentId ?? '');
      const remoteFolder = mapped === undefined ? (base?.folderId ?? null) : mapped;
      if (base && note.folderId === base.folderId) next.folderId = remoteFolder;

      if (base && note.pinned === base.pinned) next.pinned = remote.pinned;

      const isTrashed = note.trashedAt !== null;
      const wasTrashed = base?.trashed ?? false;
      if (remote.trashed && !wasTrashed && !isTrashed) {
        if (next.rev === agreedRev) {
          next.trashedAt = remote.trashedAt ?? Date.now();
        } else if (!remote.explicitlyTrashed) {
          // It went to the trash with its folder and cannot be taken out on its own.
          this.#detach({ ...next, synced: base });
          return true;
        }
        // Otherwise the unsaved edit wins, and the upload takes the file out of the trash.
      } else if (!remote.trashed && wasTrashed && isTrashed) {
        next.trashedAt = null;
      } else if (!remote.trashed && isTrashed && theirs !== null && base) {
        // Someone kept working on it elsewhere after it was deleted here.
        next.trashedAt = null;
        next.purged = false;
      }

      if (next.purged && remote.trashed) {
        library.removeNote(id);
        return true;
      }
      next.synced = syncedNote(remote, {
        title: remoteTitle,
        folderId: remoteFolder,
        rev: agreedRev,
      });
      library.putNote(next);
      return true;
    });
  }

  /** The Drive file is gone. Unsaved edits get a new file, everything else goes to the trash. */
  #detach(note: Note): void {
    const library = this.#library;
    if (note.purged) {
      library.removeNote(note.id);
      return;
    }
    const isWorthKeeping = note.trashedAt === null && hasUnsyncedText(note);
    library.putNote({
      ...note,
      synced: null,
      draftFileId: null,
      trashedAt: isWorthKeeping ? null : (note.trashedAt ?? Date.now()),
    });
    library.putSyncedText({ id: note.id, agreed: null, uploading: null });
  }

  #keepConflictCopy(note: Note, theirs: string, modifiedAt: number): void {
    this.#library.createNote({
      title: conflictTitle(note.title, modifiedAt),
      content: theirs,
      folderId: note.folderId,
      createdAt: note.createdAt,
      updatedAt: modifiedAt,
    });
    this.#report.conflicts.push(displayTitle(note.title));
  }

  #knownFolders(): Map<string, Id | null> {
    const folderIds = new Map<string, Id | null>([[this.#rootId, null]]);
    for (const { id, synced } of this.#library.folders.values()) {
      if (synced) folderIds.set(synced.fileId, id);
    }
    return folderIds;
  }

  /** Leaves every live note and folder with a live parent, and no folder inside itself. */
  #settleFolders(): void {
    const library = this.#library;
    const isLoop = (start: Folder): boolean => {
      const seen = new Set([start.id]);
      let parent = start.parentId;
      while (parent !== null) {
        if (parent === start.id) return true;
        if (seen.has(parent)) return false;
        seen.add(parent);
        parent = library.folders.get(parent)?.parentId ?? null;
      }
      return false;
    };
    // Two devices moved two folders into each other. Drive's side of the story has no loop.
    for (const folder of [...library.folders.values()]) {
      if (isLoop(folder)) {
        library.putFolder({ ...folder, parentId: folder.synced?.parentId ?? null });
      }
    }

    /**
     * Makes sure the folder and everything above it exist. A folder whose deletion Drive has not
     * seen yet is brought back, one that is gone is replaced by the closest folder above it.
     */
    const homeFor = (folderId: Id | null): Id | null => {
      const folder = folderId === null ? undefined : library.folders.get(folderId);
      if (!folder) return null;
      const parentId = homeFor(folder.parentId);
      if (folder.deletedAt !== null && !folder.synced) return parentId;
      if (folder.deletedAt !== null || folder.parentId !== parentId) {
        library.putFolder({ ...folder, deletedAt: null, parentId });
      }
      return folder.id;
    };
    for (const note of [...library.notes.values()]) {
      if (note.trashedAt !== null) continue;
      const folderId = homeFor(note.folderId);
      if (folderId !== note.folderId) library.putNote({ ...note, folderId });
    }
    for (const folder of [...library.folders.values()]) {
      if (folder.deletedAt === null) homeFor(folder.id);
    }

    for (const folder of [...library.folders.values()]) {
      if (folder.deletedAt !== null && !folder.synced && !folder.draftFileId) {
        library.removeFolder(folder.id);
      }
    }
  }

  // This device → Drive

  async #push(): Promise<void> {
    const library = this.#library;
    const folders = this.#foldersByDepth();
    for (const id of folders) await this.#pushFolder(id);

    const notes = [...library.notes.values()].filter(isNoteDirty).map((note) => note.id);
    await this.#reserveIds(notes);
    let done = 0;
    await pool(notes, UPLOADS_AT_ONCE, async (id) => {
      this.#onProgress({ direction: 'up', done, total: notes.length });
      try {
        await this.#pushNote(id);
      } catch (error) {
        this.#noteFailed(error, id, library.notes.get(id)?.title ?? '');
      }
      done++;
    });

    for (const id of folders.reverse()) await this.#pushFolderDeletion(id);
  }

  #foldersByDepth(): Id[] {
    const { folders } = this.#library;
    const depth = (id: Id): number => {
      let level = 0;
      let parent = folders.get(id)?.parentId ?? null;
      while (parent !== null && level < folders.size) {
        parent = folders.get(parent)?.parentId ?? null;
        level++;
      }
      return level;
    };
    return [...folders.keys()]
      .map((id) => ({ id, level: depth(id) }))
      .sort((a, b) => a.level - b.level)
      .map(({ id }) => id);
  }

  #parentFileId(folderId: Id | null): string | null {
    if (folderId === null) return this.#rootId;
    return this.#library.folders.get(folderId)?.synced?.fileId ?? null;
  }

  async #pushFolder(id: Id): Promise<void> {
    const library = this.#library;
    const folder = library.folders.get(id);
    if (!folder || folder.deletedAt !== null || !isFolderDirty(folder)) return;
    const parentFileId = this.#parentFileId(folder.parentId);
    if (!parentFileId) return;

    const { synced } = folder;
    const patch: FilePatch = {};
    let remote: RemoteFile;
    try {
      if (synced) {
        if (folder.name !== synced.name) patch.name = folder.name;
        if (parentFileId !== synced.parentFileId) {
          patch.move = { from: synced.parentFileId, to: parentFileId };
        }
        remote = await this.#drive.update(synced.fileId, patch);
      } else {
        let fileId = folder.draftFileId;
        if (!fileId) {
          [fileId = ''] = await this.#drive.generateIds(1);
          library.putFolder({ ...folder, draftFileId: fileId });
          await library.flush();
        }
        remote = await this.#createFolder({
          id: fileId,
          name: folder.name,
          parentId: parentFileId,
        });
      }
    } catch (error) {
      if (!(error instanceof DriveError) || error.isRetryable) throw error;
      // The folder or its parent changed in Drive just now. Compare again next time.
      this.#incomplete = true;
      return;
    }

    const current = library.folders.get(id);
    if (!current) return;
    let agreed = syncedFolder(remote, folder.parentId);
    if (synced) {
      const expected = {
        ...synced,
        parentId: folder.parentId,
        name: patch.name === undefined ? synced.name : remote.name,
        parentFileId: patch.move ? (remote.parentId ?? '') : synced.parentFileId,
      };
      const isChangedElsewhere =
        remote.trashed ||
        remote.name !== expected.name ||
        remote.parentId !== expected.parentFileId;
      if (isChangedElsewhere) {
        // Keep the old version, so that the next comparison notices the rest.
        this.#incomplete = true;
        agreed = expected;
      }
    }
    library.putFolder({ ...current, draftFileId: null, synced: agreed });
  }

  /** Runs after the notes, which are trashed one by one, so that each can be restored alone. */
  async #pushFolderDeletion(id: Id): Promise<void> {
    const library = this.#library;
    const folder = library.folders.get(id);
    if (!folder || folder.deletedAt === null) return;
    // Something was put here while the sync was running. The next one sorts it out.
    for (const note of library.notes.values()) {
      if (note.folderId === id && note.trashedAt === null) return;
    }
    for (const child of library.folders.values()) {
      if (child.parentId === id && child.deletedAt === null) return;
    }
    const fileId = folder.synced?.fileId ?? folder.draftFileId;
    if (fileId) {
      try {
        await this.#drive.update(fileId, { trashed: true });
      } catch (error) {
        if (!(error instanceof DriveError) || error.isRetryable) throw error;
        if (error.status !== 404) {
          this.#incomplete = true;
          return;
        }
      }
    }
    library.removeFolder(id);
  }

  /** Notes that are new to Drive get their file ID up front, stored before anything is sent. */
  async #reserveIds(noteIds: Id[]): Promise<void> {
    const library = this.#library;
    const fresh = noteIds.filter((id) => {
      const note = library.notes.get(id);
      return note && !note.synced && !note.draftFileId && note.trashedAt === null;
    });
    for (let start = 0; start < fresh.length; start += 500) {
      const batch = fresh.slice(start, start + 500);
      const fileIds = await this.#drive.generateIds(batch.length);
      library.transact(() => {
        batch.forEach((id, index) => {
          const note = library.notes.get(id);
          if (note && !note.synced) {
            library.putNote({ ...note, draftFileId: fileIds[index] ?? null });
          }
        });
      });
    }
    if (fresh.length > 0) await library.flush();
  }

  async #pushNote(id: Id): Promise<void> {
    const library = this.#library;
    let note = library.notes.get(id);
    if (!note) return;
    if (!note.synced) return this.#pushNewNote(note);

    if (hasUnsyncedText(note)) {
      // Drive has no conditional update. Looking right before writing keeps the window in which
      // another device's edit could be overwritten down to a fraction of a second.
      const remote = await this.#drive.get(note.synced.fileId);
      if (!remote) {
        this.#incomplete = true;
        return;
      }
      if (!isSameState(note.synced, remote)) {
        if (!(await this.#pullNote(id, remote))) return;
        await library.flush();
        note = library.notes.get(id);
        if (!note) return;
      }
    }
    if (!isNoteDirty(note)) return;

    const { synced } = note;
    if (!synced) return;
    const patch: FilePatch = {};
    if (note.title !== synced.title) patch.name = fileNameFor(note.title);
    if (note.pinned !== synced.pinned) patch.pinned = note.pinned;
    if ((note.trashedAt !== null) !== synced.trashed) patch.trashed = note.trashedAt !== null;
    if (note.folderId !== synced.folderId) {
      const to = this.#parentFileId(note.folderId);
      if (to && to !== synced.parentFileId) patch.move = { from: synced.parentFileId, to };
      if (!to && note.trashedAt === null) {
        // The folder has not made it to Drive yet.
        this.#incomplete = true;
        return;
      }
    }
    if (hasUnsyncedText(note)) {
      patch.text = { content: note.content, modifiedAt: note.updatedAt };
      const texts = await library.syncedText(id);
      library.putSyncedText({ id, agreed: texts?.agreed ?? null, uploading: note.content });
      await library.flush();
    }

    const remote = await this.#drive.update(synced.fileId, patch);
    await this.#recordUpload(note, patch, remote);
  }

  async #pushNewNote(note: Note): Promise<void> {
    const library = this.#library;
    const { id, draftFileId } = note;
    if (!draftFileId) return;

    if (note.trashedAt !== null) {
      // Deleted before we learned whether the first upload had worked.
      const remote = await this.#drive.get(draftFileId);
      if (remote && !remote.trashed) await this.#drive.update(draftFileId, { trashed: true });
      const current = library.notes.get(id);
      if (current?.purged) library.removeNote(id);
      else if (current) library.putNote({ ...current, draftFileId: null });
      return;
    }

    const parentId = this.#parentFileId(note.folderId);
    if (!parentId) return;
    library.putSyncedText({ id, agreed: null, uploading: note.content });
    await library.flush();
    let remote: RemoteFile;
    try {
      remote = await this.#drive.createFile({
        id: draftFileId,
        name: fileNameFor(note.title),
        parentId,
        pinned: note.pinned,
        content: note.content,
        createdAt: note.createdAt,
        modifiedAt: note.updatedAt,
      });
    } catch (error) {
      const existing =
        error instanceof DriveError && error.status === 409
          ? await this.#drive.get(draftFileId)
          : null;
      if (!existing) throw error;
      // An earlier attempt did go through. Catch up with it, then send what changed since.
      if (!(await this.#pullNote(id, existing))) return;
      await library.flush();
      return this.#pushNote(id);
    }
    await this.#recordUpload(note, null, remote);
  }

  /**
   * `sent` is the note as it was when the request left. It may have been edited again since.
   * `patch` is null for a new file.
   */
  async #recordUpload(sent: Note, patch: FilePatch | null, remote: RemoteFile): Promise<void> {
    const library = this.#library;
    const before = sent.synced;
    let agreed = syncedNote(remote, sent);
    if (before && patch) {
      agreed = {
        ...before,
        title: sent.title,
        folderId: sent.folderId,
        rev: sent.rev,
        name: patch.name === undefined ? before.name : remote.name,
        parentFileId: patch.move ? (remote.parentId ?? '') : before.parentFileId,
        md5: patch.text ? remote.md5 : before.md5,
        pinned: patch.pinned ?? before.pinned,
        trashed: patch.trashed ?? before.trashed,
      };
    }
    const isChangedElsewhere = !isSameState(agreed, remote);
    if (!isChangedElsewhere) agreed.version = remote.version;

    library.transact(() => {
      const current = library.notes.get(sent.id);
      if (!current) return;
      if (patch?.trashed === false && remote.trashed) {
        // Still in the trash because its folder is. Give the note a file of its own instead.
        library.putNote({ ...current, synced: null, draftFileId: null });
        return;
      }
      if (current.purged && agreed.trashed) {
        library.removeNote(sent.id);
        return;
      }
      library.putSyncedText({ id: sent.id, agreed: sent.content, uploading: null });
      library.putNote({ ...current, draftFileId: null, synced: agreed });
    });
    // The answer describes the whole file, so it also reveals what another device did to it.
    if (isChangedElsewhere && library.notes.get(sent.id)?.synced) {
      await this.#pullNote(sent.id, remote);
    }
  }

  /** One bad file must not hold up the rest. Anything that affects all of them is passed on. */
  #noteFailed(error: unknown, noteId: Id | undefined, title: string): void {
    const isAboutThisFile =
      error instanceof DriveError && !error.isRetryable && error.reason !== 'storageQuotaExceeded';
    if (!isAboutThisFile) throw error;
    this.#incomplete = true;
    if (noteId !== undefined && error.status !== 404) {
      this.#report.issues.push({ noteId, title: displayTitle(title), message: error.message });
    }
  }
}

function syncedFolder(remote: RemoteFile, parentId: Id | null) {
  return {
    fileId: remote.id,
    version: remote.version,
    name: remote.name,
    parentFileId: remote.parentId ?? '',
    parentId,
  };
}

function syncedNote(
  remote: RemoteFile,
  local: { title: string; folderId: Id | null; rev: string },
): SyncedNote {
  return {
    fileId: remote.id,
    version: remote.version,
    name: remote.name,
    parentFileId: remote.parentId ?? '',
    md5: remote.md5,
    trashed: remote.trashed,
    pinned: remote.pinned,
    title: local.title,
    folderId: local.folderId,
    rev: local.rev,
  };
}

/** True when the Drive file still is as we last saw it. The version alone does not tell: trashing
 * a folder also trashes the files inside, without necessarily counting as a change to them. */
function isSameState(synced: SyncedNote, remote: RemoteFile): boolean {
  return (
    synced.md5 === remote.md5 &&
    synced.name === remote.name &&
    synced.parentFileId === remote.parentId &&
    synced.pinned === remote.pinned &&
    synced.trashed === remote.trashed
  );
}
