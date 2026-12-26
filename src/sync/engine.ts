import { addAttachments, endingFor } from '../library/attachments.ts';
import { encodeText, type TextStyle } from '../library/encoding.ts';
import { newId } from '../library/ids.ts';
import type { Library } from '../library/library.ts';
import {
  attachmentTitle,
  displayTitle,
  fileNameOf,
  renamed,
  stampedTitle,
  titleFromFileName,
} from '../library/names.ts';
import {
  type Folder,
  hasUnsyncedContent,
  type Id,
  type Item,
  isAttachment,
  isFolderDirty,
  isItemDirty,
  type Note,
  SEED_REV,
  type SyncedFolder,
  type SyncedItem,
  type SyncedText,
} from '../library/types.ts';
import { BREAK, isMostlyGone, LONGEST_SPELL } from '../library/versions.ts';
import { encodePath } from '../markdown/links.ts';
import { noteFromDocument, takePictures } from './documents.ts';
import {
  DOCUMENT_TYPE,
  type DriveClient,
  DriveError,
  type FilePatch,
  isOlder,
  type RemoteChange,
  type RemoteFile,
} from './drive.ts';
import { keepLayout } from './layout.ts';
import { md5 } from './md5.ts';
import { mergeText } from './merge.ts';
import { uploadFile } from './upload.ts';

const DOWNLOADS_AT_ONCE = 6;
const UPLOADS_AT_ONCE = 4;
/** How long one sync may spend on the data of files. The next one goes on with the rest. */
const TIME_FOR_FILES = 20_000;
/** What such a sync can manage at most. */
const FILES_PER_SYNC = 500;
/** A file that Drive has refused is not worth another try right away. */
const FILE_RETRY = 10 * 60_000;
/** Someone who has not typed for this long is waiting for the note to be uploaded. */
const SETTLED = 2_500;
/** Drive does not take more text than this with a single request. */
const LARGEST_NOTE = 5 * 2 ** 20;
/** What has to be copied goes through the memory of this device. */
const LARGEST_COPY = 100 * 2 ** 20;
/** Drive's change log should be all it takes. This is in case it ever leaves something out. */
const COMPARE_ALL_EVERY = 60 * 60_000;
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
  /** When everything was compared the last time. */
  comparedAt?: number;
  lastSyncedAt: number | null;
}

export interface SyncProgress {
  direction: 'down' | 'up';
  done: number;
  total: number;
}

export interface SyncIssue {
  itemId: Id;
  isNote: boolean;
  title: string;
  message: string;
}

export interface SyncReport {
  /** Titles of notes that were edited in two places and could not be merged. */
  conflicts: string[];
  /** Notes and files that Drive refused. Everything else went through. */
  issues: SyncIssue[];
  /** True when there was no time left to upload all files. */
  hasMoreFiles: boolean;
}

/** Files that someone has picked in Drive. */
export interface Picked {
  fileIds: readonly string[];
  /** Where to show them. */
  folderId: Id | null;
}

/** What has become of them. */
export interface Opened {
  /** Everything that can be used now, in the order it was picked. */
  ids: Id[];
  /** How many of these were here before. */
  known: number;
  /** Names of those that only others may change. They were copied instead. */
  copied: string[];
  /** Names of the documents of Google Docs, each of which was made a note of. */
  documents: string[];
  tooLarge: string[];
  /** Names of what is no file, such as a spreadsheet of Google. */
  unsupported: string[];
  /** How many can't be found or read. */
  failed: number;
}

export interface EngineOptions {
  onProgress?: (progress: SyncProgress) => void;
  onOpened?: (opened: Opened) => void;
  timeForFiles?: number;
}

interface SyncOptions {
  /** Compares everything, not just what the change log mentions. */
  full?: boolean;
  picked?: Picked | null;
}

type StyledText = Awaited<ReturnType<DriveClient['download']>>;

/** The local folder for each folder in Drive, with null for the top level. */
type FolderIds = Map<string, Id | null>;

const nothingOpened = () => ({
  opened: {
    ids: [],
    known: 0,
    copied: [],
    documents: [],
    tooLarge: [],
    unsupported: [],
    failed: 0,
  } as Opened,
  found: new Map<string, Id | null>(),
});

/** The NoteSync folder is gone from Drive while notes here still belong to it. */
export class RootMissingError extends Error {}

/** What is in the NoteSync folder. */
class RemoteTree {
  /** Parents before children. */
  readonly folders: RemoteFile[] = [];
  readonly files: RemoteFile[] = [];
  /** Files we knew that no longer exist or left the NoteSync folder. */
  readonly gone = new Set<string>();
  /** Every folder in here, and whether it is in the trash. */
  readonly #isTrashed: Map<string, boolean>;

  constructor(rootId: string) {
    this.#isTrashed = new Map([[rootId, false]]);
  }

  isInTrashedFolder({ parentId }: RemoteFile): boolean {
    return this.#isTrashed.get(parentId ?? '') ?? false;
  }

  /**
   * Returns null for a file in none of the folders so far. Otherwise corrects what it says about
   * the trash: files hear about their folder late, so what counts is the way up to the top.
   */
  add(file: RemoteFile): RemoteFile | null {
    const { parentId, isOutside, explicitlyTrashed } = file;
    // A file from outside is still there when the folder it was shown in is gone.
    const isInside = this.#isTrashed.has(parentId ?? '') || isOutside;
    if (!isInside) return null;
    const entry = { ...file, trashed: this.isInTrashedFolder(file) || explicitlyTrashed };
    if (file.kind === 'folder') {
      this.#isTrashed.set(file.id, entry.trashed);
      this.folders.push(entry);
    } else if (file.kind) {
      this.files.push(entry);
    }
    return entry;
  }

  /** True when the change log told about something that the listings did not show yet. */
  isBehind(changes: readonly RemoteChange[]): boolean {
    const versions = new Map(
      [...this.folders, ...this.files].map(({ id, version }) => [id, version]),
    );
    return changes.some(({ fileId, file }) => {
      if (!file || file.trashed || this.gone.has(fileId)) return false;
      const version = versions.get(fileId);
      return version === undefined || isOlder(version, file.version);
    });
  }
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

export class SyncEngine {
  readonly #library: Library;
  readonly #drive: DriveClient;
  readonly #onProgress: (progress: SyncProgress) => void;
  readonly #onOpened: (opened: Opened) => void;
  readonly #timeForFiles: number;
  #report: SyncReport = { conflicts: [], issues: [], hasMoreFiles: false };
  #rootId = '';
  /** Set when something was left undone that only a full comparison can pick up again. */
  #incomplete = false;
  /** What was picked last, and what has become of it so far. It can take a second try. */
  #opening: ({ picked: Picked } & ReturnType<typeof nothingOpened>) | null = null;
  /** Files that Drive has refused, and when to try again. */
  readonly #refused = new Map<Id, { issue: SyncIssue; until: number }>();
  /** When Drive was last told to keep what was in a file, by its ID. */
  readonly #keptAt = new Map<string, number>();

  constructor(library: Library, drive: DriveClient, options: EngineOptions = {}) {
    this.#library = library;
    this.#drive = drive;
    this.#onProgress = options.onProgress ?? (() => {});
    this.#onOpened = options.onOpened ?? (() => {});
    this.#timeForFiles = options.timeForFiles ?? TIME_FOR_FILES;
  }

  readState(): Promise<DriveState | null> {
    return this.#library.getMeta<DriveState>(STATE_KEY);
  }

  writeState(state: DriveState): Promise<void> {
    return this.#library.setMeta(STATE_KEY, state);
  }

  hasPendingChanges(): boolean {
    const { notes, files, folders } = this.#library;
    for (const note of notes.values()) if (isItemDirty(note)) return true;
    for (const file of files.values()) if (isItemDirty(file)) return true;
    for (const folder of folders.values()) if (isFolderDirty(folder)) return true;
    return false;
  }

  /** Must not run twice at the same time on the same library. */
  async sync({ full = false, picked = null }: SyncOptions = {}): Promise<SyncReport> {
    const state = await this.readState();
    if (!state) throw new Error('No Drive account is linked');
    this.#drive.accountId = state.accountId;
    this.#report = { conflicts: [], issues: [], hasMoreFiles: false };
    // Someone may have done something about it.
    if (full) this.#refused.clear();
    this.#incomplete = false;
    this.#rootId = state.rootId ?? '';

    const log = await this.#readLog(state);
    const news = log ? this.#newsIn(log.changes) : [];
    let pageToken = log?.nextToken ?? null;
    let { comparedAt = 0 } = state;
    const isDue = Math.abs(Date.now() - comparedAt) > COMPARE_ALL_EVERY;
    if (full || picked || isDue || !log || news.length > 0) {
      comparedAt = Date.now();
      // Taken before looking, so that changes made meanwhile show up next time.
      pageToken ??= await this.#drive.startPageToken();
      this.#rootId = await this.#findRoot(state.rootId);
      await this.writeState({ ...state, rootId: this.#rootId, pageToken: null });
      await this.#pull(news);
    }
    if (picked) {
      const opened = await this.#open(picked);
      await this.#library.flush();
      this.#opening = null;
      this.#onOpened(opened);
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
      comparedAt,
      lastSyncedAt: Date.now(),
    });
    return this.#report;
  }

  /**
   * Cuts every tie to Drive files, so that the next sync uploads everything as new. What is outside
   * the NoteSync folder does not depend on it, but only the same account can go on using that.
   */
  async unlink({ isSameAccount = false } = {}): Promise<void> {
    const library = this.#library;
    library.transact(() => {
      for (const item of library.items()) {
        if (isSameAccount && item.synced?.isOutside) {
          // The folders will have other IDs.
          const synced = { ...item.synced, parentFileId: '', folderId: null };
          library.putItem({ ...item, synced });
          continue;
        }
        // Without its data there is nothing to upload.
        const isOnlyInDrive = isAttachment(item) && !library.hasData(item);
        if (item.purged || isOnlyInDrive) library.removeItem(item.id);
        else library.putItem(unlinked(item));
      }
      for (const folder of [...library.folders.values()]) {
        if (folder.deletedAt !== null) library.removeFolder(folder.id);
        else library.putFolder({ ...folder, synced: null, draftFileId: null });
      }
    });
    await library.flush();
  }

  // Finding out what is new in Drive

  /** Returns null when there is no position in the change log to read on from. */
  async #readLog(
    state: DriveState,
  ): Promise<{ changes: RemoteChange[]; nextToken: string } | null> {
    if (!state.pageToken || !state.rootId) return null;
    try {
      return await this.#drive.changesSince(state.pageToken);
    } catch (error) {
      // Drive forgets old tokens.
      if (error instanceof DriveError && !error.isRetryable) return null;
      throw error;
    }
  }

  /**
   * Leaves out what changes nothing here. The change log mentions our own uploads as well, and the
   * new version that Drive gives to every new text a moment later.
   */
  #newsIn(changes: RemoteChange[]): RemoteChange[] {
    if (changes.length === 0) return [];
    const items = new Map<string, SyncedItem>();
    for (const { synced } of this.#library.items()) {
      if (synced) items.set(synced.fileId, synced);
    }
    const folders = new Map<string, SyncedFolder>();
    for (const { synced } of this.#library.folders.values()) {
      if (synced) folders.set(synced.fileId, synced);
    }
    return changes.filter(({ fileId, file }) => {
      if (fileId === this.#rootId) return !file || file.trashed;
      const item = items.get(fileId);
      const folder = folders.get(fileId);
      if (!item && !folder) {
        // Something new, if it is in here. A new folder gets a mention of its own.
        if (!file || file.kind === null || file.trashed) return false;
        const isInside = file.parentId === this.#rootId || folders.has(file.parentId ?? '');
        return isInside || file.isOutside || file.isRoot;
      }
      if (!file) return true;
      if (item) return !isOlder(file.version, item.version) && !isSameState(item, file);
      return folder && !isOlder(file.version, folder.version) && !isSameFolder(folder, file);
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
      for (const { synced } of this.#library.items()) {
        if (synced && !synced.trashed && !synced.isOutside) throw new RootMissingError();
      }
      return this.#createRoot();
    }
    const main = await this.#mergeRoots([...roots.values()]);
    // Another device started over in a new folder. Match up with what is there.
    if (known?.trashed !== false && knownId) await this.unlink({ isSameAccount: true });
    return main;
  }

  async #createRoot(): Promise<string> {
    const [id = ''] = await this.#drive.generateIds(1);
    const created = await this.#createFolder({ id, ...this.#drive.root });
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
        const { id } = child;
        await this.#drive.update({ id }, { move: { from: extra.id, to: (main as RemoteFile).id } });
      }
      await this.#drive.update(extra, { trashed: true });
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

  async #pull(news: readonly RemoteChange[]): Promise<void> {
    const tree = await this.#readTree();
    await this.#verifyMissing(tree);
    if (tree.isBehind(news)) this.#incomplete = true;
    const folderIds = this.#library.transact(() => this.#pullFolders(tree));
    await this.#pullItems(tree, folderIds);
  }

  async #readTree(): Promise<RemoteTree> {
    const tree = new RemoteTree(this.#rootId);
    const [outside, inside] = await Promise.all([this.#drive.listOutside(), this.#walk(tree)]);
    const others = outside.filter(({ id }) => !inside.has(id));
    await pool(others, UPLOADS_AT_ONCE, async (file) => {
      // Drive takes what is in a folder along to the trash. This file only looks as if it was.
      const isLeft = tree.isInTrashedFolder(file) && !file.trashed;
      const change = { trashed: true, modifiedAt: file.modifiedAt };
      tree.add(isLeft ? await unlessRefused(this.#drive.update(file, change), file) : file);
    });
    return tree;
  }

  /** Goes through all folders from the top down. Returns the IDs of everything that is in them. */
  async #walk(tree: RemoteTree): Promise<Set<string>> {
    const known = new Set<string>();
    for (const { synced } of this.#library.folders.values()) if (synced) known.add(synced.fileId);

    const visited = new Set([this.#rootId]);
    let level = [this.#rootId];
    while (level.length > 0) {
      const next: string[] = [];
      for (const listed of await this.#drive.listChildren(level)) {
        if (visited.has(listed.id)) continue;
        visited.add(listed.id);
        // Someone has moved a file from outside in here, which makes it one like all others.
        const isNew = listed.isOutside && !listed.isInDriveTrash;
        const child = isNew ? await unlessRefused(this.#drive.takeIn(listed), listed) : listed;
        const isTrashed = tree.add(child)?.trashed;
        // Trashed folders matter once, to learn which of our notes went with them.
        const isFolder = child.kind === 'folder';
        if (isFolder && (!isTrashed || known.has(child.id))) next.push(child.id);
      }
      level = next;
    }
    return visited;
  }

  /**
   * A file that is absent from the listings is not necessarily gone. Asks for each of them by ID
   * before drawing conclusions.
   */
  async #verifyMissing(tree: RemoteTree): Promise<void> {
    const listed = new Set([...tree.folders, ...tree.files].map((file) => file.id));
    const missing: string[] = [];
    for (const { synced, trashedAt } of this.#library.items()) {
      const isInBothTrashes = synced?.trashed && trashedAt !== null;
      if (synced && !listed.has(synced.fileId) && !isInBothTrashes) missing.push(synced.fileId);
    }
    for (const { synced } of this.#library.folders.values()) {
      if (synced && !listed.has(synced.fileId)) missing.push(synced.fileId);
    }

    let pending: RemoteFile[] = [];
    await pool(missing, DOWNLOADS_AT_ONCE, async (fileId) => {
      const file = await this.#drive.get(fileId);
      if (file) pending.push(file);
      else tree.gone.add(fileId);
    });
    // A folder can be missing together with its contents, so keep going while folders turn up.
    for (let progress = true; progress; ) {
      const outside = pending.filter((file) => !tree.add(file));
      progress = outside.length < pending.length;
      pending = outside;
    }
    // Moved out of the NoteSync folder: still in Drive, but no longer a note.
    for (const file of pending) tree.gone.add(file.id);
  }

  /** Returns the local folder for each Drive folder, with null for the top level. */
  #pullFolders(tree: RemoteTree): FolderIds {
    const library = this.#library;
    const byFile = new Map<string, Id>();
    for (const folder of library.folders.values()) {
      const fileId = folder.synced?.fileId ?? folder.draftFileId;
      if (fileId) byFile.set(fileId, folder.id);
    }
    const localIds: FolderIds = new Map([[this.#rootId, null]]);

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

  async #pullItems(tree: RemoteTree, folderIds: FolderIds): Promise<void> {
    const library = this.#library;
    const byFile = new Map<string, Id>();
    for (const item of library.items()) {
      const fileId = item.synced?.fileId ?? item.draftFileId;
      if (fileId) byFile.set(fileId, item.id);
    }

    library.transact(() => {
      for (const item of library.items()) {
        if (item.synced && tree.gone.has(item.synced.fileId)) this.#detach(item);
      }
      // A device that joins an existing collection has no use for its own welcome note.
      if (tree.files.some((file) => !file.trashed)) {
        for (const note of [...library.notes.values()]) {
          if (note.rev === SEED_REV && !note.synced && !note.draftFileId)
            library.removeItem(note.id);
        }
      }
    });

    const work = tree.files.filter((file) => {
      const id = byFile.get(file.id);
      if (id === undefined) return !file.trashed;
      const synced = library.item(id)?.synced;
      const folderId = folderFor(file, folderIds);
      return (
        !synced ||
        !isSameState(synced, file) ||
        (folderId !== undefined && folderId !== synced.folderId)
      );
    });
    // Of a file that is no note, this only stores that it exists. Its data follows in the background.
    const [files, notes] = split(work, (file) => file.kind === 'file');
    library.transact(() => {
      for (const file of files) if (!byFile.has(file.id)) this.#pullNewFile(file, folderIds);
    });
    const downloads = [...notes, ...files.filter((file) => byFile.has(file.id))];
    let done = 0;
    await pool(downloads, DOWNLOADS_AT_ONCE, async (file) => {
      this.#onProgress({ direction: 'down', done, total: downloads.length });
      const id = byFile.get(file.id);
      try {
        if (id === undefined) await this.#pullNewNote(file, folderIds);
        else await this.#pullItem(id, file, folderIds);
      } catch (error) {
        this.#itemFailed(error, id, file.name);
      }
      done++;
    });
  }

  /**
   * The text of a file. An edit in Google Docs changes the layout of the whole note, so there it
   * takes the text that NoteSync has written last to tell what is new. It is the same one for every
   * device, no matter which of them were there when it was written.
   */
  async #download(remote: RemoteFile, known: SyncedText | null): Promise<StyledText> {
    const { id, written } = remote;
    const { text, style } = await this.#drive.download(id);
    const isOurs = (each: string) => md5(encodeText(each, style)) === written;
    if (written === null || isOurs(text)) return { text, style };
    const agreed = known?.agreed ?? '';
    const own = [agreed, known?.uploading ?? ''].find(isOurs);
    const before = own ?? (await this.#drive.downloadEarlier(id, written)) ?? agreed;
    try {
      return { text: keepLayout(before, text), style };
    } catch (error) {
      // An odd layout must never keep a note from being synced.
      console.error('Could not restore the layout', error);
      return { text, style };
    }
  }

  /** Returns null if that has to wait for a full comparison. */
  async #pullNewNote(remote: RemoteFile, folderIds: FolderIds): Promise<Id | null> {
    const folderId = folderFor(remote, folderIds);
    if (folderId === undefined) {
      this.#incomplete = true;
      return null;
    }
    const { text: content, style } = await this.#download(remote, null);
    const library = this.#library;
    return library.transact(() => {
      const title = titleFromFileName(remote.name);
      const twin = this.#findTwin(library.notes.values(), title, folderId, (note) => {
        return note.content === content;
      });
      const note = { ...newItem(remote, title, folderId, twin, style), content };
      library.putItem(note);
      library.putSyncedText({ id: note.id, agreed: content, uploading: null });
      return note.id;
    });
  }

  #pullNewFile(remote: RemoteFile, folderIds: FolderIds): Id | null {
    const folderId = folderFor(remote, folderIds);
    if (folderId === undefined) {
      this.#incomplete = true;
      return null;
    }
    const library = this.#library;
    const title = attachmentTitle(remote.name);
    const twin = this.#findTwin(library.files.values(), title, folderId, (file) => {
      return file.md5 === remote.md5;
    });
    const file = {
      ...newItem(remote, title, folderId, twin),
      ...dataOf(remote),
      uploadAddress: null,
    };
    library.putItem(file);
    return file.id;
  }

  /** The same item may be here already, for example because it was imported on both devices. */
  #findTwin<T extends Item>(
    items: Iterable<T>,
    title: string,
    folderId: Id | null,
    hasSameContent: (item: T) => boolean,
  ): T | undefined {
    for (const item of items) {
      const isFree = !item.synced && !item.draftFileId && item.trashedAt === null;
      const isSamePlace = item.title === title && item.folderId === folderId;
      if (isFree && isSamePlace && hasSameContent(item)) return item;
    }
    return undefined;
  }

  // Files from outside the NoteSync folder

  /** Shows files that are somewhere else in Drive, and that stay there. */
  async #open(picked: Picked): Promise<Opened> {
    if (this.#opening?.picked !== picked) this.#opening = { picked, ...nothingOpened() };
    const { opened, found } = this.#opening;
    const { fileIds, folderId } = picked;
    const wanted = new Set(fileIds);
    const missing = [...wanted].filter((fileId) => !found.has(fileId));
    await pool(missing, DOWNLOADS_AT_ONCE, async (fileId) => {
      this.#onProgress({ direction: 'down', done: found.size, total: wanted.size });
      try {
        found.set(fileId, await this.#openFile(fileId, folderId, opened));
      } catch (error) {
        if (!(error instanceof DriveError) || error.isRetryable) throw error;
        opened.failed++;
        found.set(fileId, null);
      }
    });
    opened.ids = [...wanted].flatMap((fileId) => found.get(fileId) ?? []);
    return opened;
  }

  async #openFile(fileId: string, folderId: Id | null, opened: Opened): Promise<Id | null> {
    const library = this.#library;
    const known = library.items().find(({ synced }) => synced?.fileId === fileId);
    if (known && !known.purged) {
      if (known.trashedAt !== null) library.restore(known.id);
      opened.known++;
      return known.id;
    }
    // It was just about to be deleted here.
    if (known) library.removeItem(known.id);

    const file = await this.#drive.get(fileId);
    if (!file) {
      opened.failed++;
      return null;
    }
    const { name, kind, size, modifiedAt } = file;
    if (file.type === DOCUMENT_TYPE) return this.#convert(file, folderId, opened);
    if (kind === null || kind === 'folder') {
      opened.unsupported.push(name);
      return null;
    }
    // Whoever picks a text file wants to read and to change it.
    const isNote = kind === 'note' || file.type === 'text/plain';
    if (isNote && size > LARGEST_NOTE) {
      opened.tooLarge.push(name);
      return null;
    }

    const folderIds = this.#knownFolders();
    // What someone has put into the NoteSync folder in Drive can only be seen once it is picked.
    const isInside = !file.isOutside && folderIds.has(file.parentId ?? '');
    const isNew = !file.isOutside && !isInside;
    const isUnmarked = isNote && kind !== 'note';
    let shown = file;
    if (isNew || isUnmarked || file.trashed) {
      const to = this.#parentFileId(folderId) ?? this.#rootId;
      const patch: FilePatch = { trashed: false, isNote: isUnmarked, modifiedAt };
      if (isNew) patch.move = { from: '', to };
      try {
        shown = await this.#drive.update({ ...file, isOutside: !isInside }, patch);
      } catch (error) {
        if (!(error instanceof DriveError) || error.isRetryable) throw error;
        return this.#copy(file, isNote, folderId, opened);
      }
    }
    const id =
      shown.kind === 'note'
        ? await this.#pullNewNote(shown, folderIds)
        : this.#pullNewFile(shown, folderIds);
    // If the folder is not in Drive yet, the place of the file follows with the next upload.
    if (id !== null && isNew) library.move(id, folderId);
    return id;
  }

  /** For files that only others may change. */
  async #copy(
    file: RemoteFile,
    isNote: boolean,
    folderId: Id | null,
    opened: Opened,
  ): Promise<Id | null> {
    const library = this.#library;
    const { name, type, createdAt, modifiedAt: updatedAt } = file;
    let copy: Item | undefined;
    if (isNote) {
      const { text: content } = await this.#drive.download(file.id);
      const title = titleFromFileName(name);
      copy = library.createNote({ title, content, folderId, createdAt, updatedAt });
    } else if (file.size > LARGEST_COPY) {
      opened.tooLarge.push(name);
      return null;
    } else {
      const data = await this.#drive.downloadData(file.id, file.size);
      const init = { title: name, type, data, folderId, createdAt, updatedAt };
      [copy] = await library.addFiles([init]);
    }
    opened.copied.push(name);
    return copy?.id ?? null;
  }

  /** Makes a note of a document of Google Docs, which stays as it is. */
  async #convert(file: RemoteFile, folderId: Id | null, opened: Opened): Promise<Id | null> {
    const library = this.#library;
    const { name, createdAt, modifiedAt: updatedAt } = file;
    let written: string;
    try {
      written = await this.#drive.exportDocument(file.id);
    } catch (error) {
      if (!(error instanceof DriveError) || error.reason !== 'exportSizeLimitExceeded') throw error;
      opened.tooLarge.push(name);
      return null;
    }
    const { text, pictures } = takePictures(written);
    const title = titleFromFileName(name);
    const files = await addAttachments(
      library,
      pictures.map(({ type, data }, i) => {
        return { title: `${title} ${i + 1}.${endingFor(type)}`, type, data, createdAt, updatedAt };
      }),
    );
    const addresses = files.map((picture, i): [string, string] => {
      return [pictures[i]?.label ?? '', encodePath(library.places.relativePath(picture, folderId))];
    });
    const content = noteFromDocument(text, new Map(addresses));
    opened.documents.push(name);
    return library.createNote({ title, content, folderId, createdAt, updatedAt }).id;
  }

  /**
   * Same as pullItem, for what Drive answers while we upload. Files hear late that their folder
   * went to the trash or came back, and only a full comparison can tell which of it is true.
   */
  async #catchUp(id: Id, remote: RemoteFile): Promise<boolean> {
    if (!remote.trashed || remote.explicitlyTrashed) {
      return this.#pullItem(id, remote, this.#knownFolders());
    }
    this.#incomplete = true;
    return false;
  }

  /**
   * Brings the state of a Drive file into the item that belongs to it. Returns false when that has
   * to wait for a full comparison, in which case the file must not be overwritten either.
   */
  async #pullItem(id: Id, remote: RemoteFile, folderIds: FolderIds): Promise<boolean> {
    const library = this.#library;
    const before = library.item(id)?.synced ?? null;
    if (before && isOlder(remote.version, before.version)) return true;
    const isMoved = remote.parentId !== before?.parentFileId;
    if (isMoved && !remote.trashed && folderFor(remote, folderIds) === undefined) {
      // Moved to a folder this device has not heard of yet.
      this.#incomplete = true;
      return false;
    }
    const hasNewContent = before?.md5 !== remote.md5;
    const hasNewText = hasNewContent && library.notes.has(id);
    const texts = hasNewText ? await library.syncedText(id) : null;
    const theirs = hasNewText ? await this.#download(remote, texts) : null;

    // No waiting from here on: the item cannot change while we compare and update it.
    return library.transact(() => {
      const item = library.item(id);
      if (!item) return true;
      if (item.synced?.version !== before?.version) {
        this.#incomplete = true;
        return false;
      }
      const base = item.synced;
      let next: Item = { ...item, draftFileId: null };
      let agreedRev = base?.rev ?? '';
      if (isAttachment(next)) {
        // What is in it cannot have changed here, so there is nothing to compare.
        if (hasNewContent) {
          agreedRev = newId();
          next = { ...next, ...dataOf(remote), updatedAt: remote.modifiedAt, rev: agreedRev };
        }
        next.uploadAddress = null;
      } else if (theirs !== null) {
        agreedRev = this.#mergeInto(next, theirs.text, texts, remote.modifiedAt);
        library.putSyncedText({ id, agreed: theirs.text, uploading: null });
      }

      const remoteTitle =
        base && remote.name === base.name
          ? base.title
          : isAttachment(item)
            ? attachmentTitle(remote.name)
            : titleFromFileName(remote.name);
      if (base && item.title === base.title) next.title = remoteTitle;

      const mapped = folderFor(remote, folderIds);
      const remoteFolder = mapped === undefined ? (base?.folderId ?? null) : mapped;
      if (base && item.folderId === base.folderId) next.folderId = remoteFolder;

      if (base && item.pinned === base.pinned) next.pinned = remote.pinned;

      const isTrashed = item.trashedAt !== null;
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
      } else if (!remote.trashed && isTrashed && hasNewContent && base) {
        // Someone kept working on it elsewhere after it was deleted here.
        next.trashedAt = null;
        next.purged = false;
      }

      if (next.purged && remote.trashed) {
        library.removeItem(id);
        return true;
      }
      next.synced = syncedItem(remote, {
        title: remoteTitle,
        folderId: remoteFolder,
        rev: agreedRev,
        style: theirs ? theirs.style : base?.style,
      });
      library.putItem(next);
      return true;
    });
  }

  /**
   * Puts the text from Drive into a note, together with what was written here since. Returns the
   * rev that stands for the text in Drive.
   */
  #mergeInto(note: Note, theirs: string, texts: SyncedText | null, modifiedAt: number): string {
    if (note.synced && !hasUnsyncedContent(note)) {
      note.content = theirs;
      note.updatedAt = modifiedAt;
      note.rev = newId();
      return note.rev;
    }
    if (note.content === theirs) return note.rev;
    const ours = note.content;
    // If an earlier upload arrived but its response did not, what Drive has now is our own text,
    // and it is the right ancestor.
    const ancestor = texts?.uploading === theirs ? theirs : (texts?.agreed ?? null);
    const merged =
      ancestor === null ? { clean: false, text: ours } : mergeText(ancestor, ours, theirs);
    if (!merged.clean) this.#keepConflictCopy(note, theirs, modifiedAt);
    if (merged.text !== ours) {
      note.content = merged.text;
      note.rev = newId();
    }
    return merged.text === theirs ? note.rev : newId();
  }

  /**
   * The Drive file is gone. What was edited or restored since then gets a new file, everything
   * else goes to the trash.
   */
  #detach(item: Item): void {
    const library = this.#library;
    if (item.purged || (isAttachment(item) && !library.hasData(item))) {
      library.removeItem(item.id);
      return;
    }
    const isRestored = item.trashedAt === null && item.synced?.trashed;
    const isWorthKeeping = isRestored || (item.trashedAt === null && hasUnsyncedContent(item));
    library.putItem({
      ...unlinked(item),
      trashedAt: isWorthKeeping ? null : (item.trashedAt ?? Date.now()),
    });
    if (!isAttachment(item)) {
      library.putSyncedText({ id: item.id, agreed: null, uploading: null });
    }
  }

  #keepConflictCopy(note: Note, theirs: string, modifiedAt: number): void {
    this.#library.createNote({
      title: stampedTitle(note.title, 'conflict', modifiedAt),
      content: theirs,
      folderId: note.folderId,
      createdAt: note.createdAt,
      updatedAt: modifiedAt,
    });
    this.#report.conflicts.push(displayTitle(note.title));
  }

  #knownFolders(): FolderIds {
    const folderIds: FolderIds = new Map([[this.#rootId, null]]);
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
    for (const item of library.items()) {
      if (item.trashedAt !== null) continue;
      const folderId = homeFor(item.folderId);
      if (folderId !== item.folderId) library.putItem({ ...item, folderId });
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

    const [uploads, rest] = split(library.items().filter(isItemDirty), (item) => {
      return isAttachment(item) && !item.synced && item.trashedAt === null;
    });
    await this.#reserveIds(rest);
    let done = 0;
    await pool(rest, UPLOADS_AT_ONCE, async ({ id }) => {
      this.#onProgress({ direction: 'up', done, total: rest.length });
      try {
        await this.#pushItem(id);
      } catch (error) {
        this.#itemFailed(error, id, library.item(id)?.title ?? '');
      }
      done++;
    });

    for (const id of folders.reverse()) await this.#pushFolderDeletion(id);
    // Notes are what people wait for, and this can take hours.
    await this.#pushFiles(uploads);
  }

  /** Uploads new files until the time is up or there is something more important to do. */
  async #pushFiles(files: Item[]): Promise<void> {
    const library = this.#library;
    const deadline = Date.now() + this.#timeForFiles;
    const isTimeUp = () => {
      const now = Date.now();
      if (now >= deadline) return true;
      for (const note of library.notes.values()) {
        if (isItemDirty(note) && now - note.updatedAt > SETTLED) return true;
      }
      return false;
    };
    const ready: Item[] = [];
    for (const file of files) {
      const refused = this.#refused.get(file.id);
      if (refused && refused.until > Date.now()) this.#report.issues.push(refused.issue);
      else ready.push(file);
    }

    const batch = ready.slice(0, FILES_PER_SYNC);
    await this.#reserveIds(batch);
    let done = 0;
    let isFull = false;
    let isCutShort = batch.length < ready.length;
    await pool(batch, UPLOADS_AT_ONCE, async ({ id }) => {
      // At least one gets its turn, so that there is an end to it.
      if (isFull || (done > 0 && isTimeUp())) {
        isCutShort = true;
        return;
      }
      this.#onProgress({ direction: 'up', done, total: ready.length });
      try {
        if (!(await this.#pushFile(id, isTimeUp))) isCutShort = true;
      } catch (error) {
        isFull ||= error instanceof DriveError && error.reason === 'storageQuotaExceeded';
        this.#fileFailed(error, id);
      }
      done++;
    });
    this.#report.hasMoreFiles = isCutShort && !isFull;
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
          // Out of a trashed folder, it would stay in the trash otherwise.
          patch.trashed = false;
        }
        remote = await this.#drive.update({ id: synced.fileId }, patch);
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

  /** Runs after the items, which are trashed one by one, so that each can be restored alone. */
  async #pushFolderDeletion(id: Id): Promise<void> {
    const library = this.#library;
    const folder = library.folders.get(id);
    if (!folder || folder.deletedAt === null) return;
    // Something was put here while the sync was running. The next one sorts it out.
    for (const item of library.items()) {
      if (item.folderId === id && item.trashedAt === null) return;
    }
    for (const child of library.folders.values()) {
      if (child.parentId === id && child.deletedAt === null) return;
    }
    const fileId = folder.synced?.fileId ?? folder.draftFileId;
    if (fileId) {
      try {
        await this.#drive.update({ id: fileId }, { trashed: true });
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

  /** What is new to Drive gets its file ID up front, stored before anything is sent. */
  async #reserveIds(items: readonly Item[]): Promise<void> {
    const library = this.#library;
    const fresh = items.filter(({ id }) => {
      const item = library.item(id);
      return item && !item.synced && !item.draftFileId && item.trashedAt === null;
    });
    for (let start = 0; start < fresh.length; start += 500) {
      const batch = fresh.slice(start, start + 500);
      const fileIds = await this.#drive.generateIds(batch.length);
      library.transact(() => {
        batch.forEach(({ id }, index) => {
          const item = library.item(id);
          if (item && !item.synced) {
            library.putItem({ ...item, draftFileId: fileIds[index] ?? null });
          }
        });
      });
    }
    if (fresh.length > 0) await library.flush();
  }

  async #pushItem(id: Id): Promise<void> {
    const library = this.#library;
    let item = library.item(id);
    if (!item) return;
    if (!item.synced) return this.#pushNewItem(item);

    let before: RemoteFile | null = null;
    const isRestored = item.synced.trashed && item.trashedAt === null;
    if (hasUnsyncedContent(item) || isRestored || item.synced.isOutside) {
      // Drive has no conditional update. Looking right before writing keeps the window in which
      // another device's edit could be overwritten down to a fraction of a second.
      before = await this.#drive.get(item.synced.fileId);
      if (!before) {
        this.#incomplete = true;
        return;
      }
      if (!isSameState(item.synced, before)) {
        if (!(await this.#catchUp(id, before))) return;
        await library.flush();
        item = library.item(id);
        if (!item) return;
      }
    }
    if (!isItemDirty(item)) return;

    const { synced } = item;
    if (!synced) return;
    const patch: FilePatch = {};
    if (item.title !== synced.title) {
      patch.name = synced.isOutside ? renamed(item, synced.name) : fileNameOf(item);
    }
    if (item.pinned !== synced.pinned) patch.pinned = item.pinned;
    if ((item.trashedAt !== null) !== synced.trashed) patch.trashed = item.trashedAt !== null;
    if (item.folderId !== synced.folderId) {
      const to = this.#parentFileId(item.folderId);
      if (to && to !== synced.parentFileId) {
        patch.move = { from: synced.parentFileId, to };
        // Out of a trashed folder, it would stay in the trash otherwise.
        if (item.trashedAt === null) patch.trashed = false;
      }
      if (!to && item.trashedAt === null) {
        // The folder has not made it to Drive yet.
        this.#incomplete = true;
        return;
      }
    }
    if (hasUnsyncedContent(item) && !isAttachment(item)) {
      patch.text = { content: item.content, style: synced.style };
      const texts = await library.syncedText(id);
      library.putSyncedText({ id, agreed: texts?.agreed ?? null, uploading: item.content });
      await library.flush();
    }
    const isDated = patch.name !== undefined || patch.pinned !== undefined || patch.text;
    if (isDated || synced.isOutside) {
      // Drive would take a new pin for an edit, and the note for one that was changed just now.
      patch.modifiedAt = Math.max(item.updatedAt, before?.modifiedAt ?? 0);
    }

    const remote = await this.#drive.update(before ?? { id: synced.fileId }, patch);
    await this.#recordUpload(item, patch, remote);
    if (patch.text && before) await this.#keepReplaced(before, remote.size);
  }

  /**
   * Drive forgets what was in a file after 30 days, and much sooner when someone writes a lot. So
   * it is told what to keep: what was there before a break, and what is mostly gone now.
   */
  async #keepReplaced(before: RemoteFile, sizeNow: number): Promise<void> {
    const now = Date.now();
    const keptAt = this.#keptAt.get(before.id) ?? now;
    const isWorthKeeping =
      now - before.modifiedAt > BREAK ||
      now - keptAt > LONGEST_SPELL ||
      isMostlyGone(before.size, sizeNow);
    this.#keptAt.set(before.id, isWorthKeeping ? now : keptAt);
    if (!isWorthKeeping || !before.revisionId || before.size === 0) return;
    try {
      await this.#drive.keepRevision(before.id, before.revisionId);
    } catch (error) {
      // What matters has arrived already.
      if (!(error instanceof DriveError)) throw error;
    }
  }

  async #pushNewItem(item: Item): Promise<void> {
    const library = this.#library;
    const { id, draftFileId } = item;
    if (!draftFileId) return;
    if (item.trashedAt !== null) {
      // Deleted before we learned whether the first upload had worked.
      const remote = await this.#drive.get(draftFileId);
      if (remote && !remote.trashed) await this.#drive.update(remote, { trashed: true });
      const current = library.item(id);
      if (current?.purged) library.removeItem(id);
      else if (current) library.putItem(unlinked(current));
      return;
    }

    const parentId = this.#parentFileId(item.folderId);
    if (!parentId || isAttachment(item)) return;
    library.putSyncedText({ id, agreed: null, uploading: item.content });
    await library.flush();
    await this.#create(item, draftFileId, () =>
      this.#drive.createNote({ ...newFile(item, draftFileId, parentId), content: item.content }),
    );
  }

  /** The first upload of a file that is not a note. False if the time was up before the end. */
  async #pushFile(id: Id, isTimeUp: () => boolean): Promise<boolean> {
    const library = this.#library;
    const file = library.files.get(id);
    if (!file?.draftFileId || file.synced || file.trashedAt !== null) return true;
    const { draftFileId } = file;
    const parentId = this.#parentFileId(file.folderId);
    if (!parentId) return true;
    const data = await library.readData(file);
    if (!data) throw new LostDataError();
    return this.#create(file, draftFileId, () =>
      uploadFile(this.#drive, { ...newFile(file, draftFileId, parentId), type: file.type }, data, {
        address: file.uploadAddress,
        isTimeUp,
        onAddress: async (uploadAddress) => {
          const current = library.files.get(id);
          if (current) library.putItem({ ...current, uploadAddress });
          await library.flush();
        },
      }),
    );
  }

  /** False if `create` did not get to the end. */
  async #create(
    item: Item,
    draftFileId: string,
    create: () => Promise<RemoteFile | null>,
  ): Promise<boolean> {
    const library = this.#library;
    let remote: RemoteFile | null;
    try {
      remote = await create();
    } catch (error) {
      const existing =
        error instanceof DriveError && error.status === 409
          ? await this.#drive.get(draftFileId)
          : null;
      if (!existing) throw error;
      // An earlier attempt did go through. Catch up with it, then send what changed since.
      if (await this.#catchUp(item.id, existing)) {
        await library.flush();
        await this.#pushItem(item.id);
      }
      return true;
    }
    if (!remote) return false;
    // A large file still has the name and the folder of the time when its upload began.
    if (!isAttachment(item)) await this.#recordUpload(item, null, remote);
    else if (!(await this.#catchUp(item.id, remote))) await this.#rescue(item.id, remote);
    return true;
  }

  /**
   * If someone has deleted the folder since then, Drive puts the file in there all the same. Nobody
   * would find it in a folder that is in the trash, so it goes to where it belongs by now.
   */
  async #rescue(id: Id, remote: RemoteFile): Promise<void> {
    const from = remote.parentId ?? '';
    const to = this.#parentFileId(this.#library.item(id)?.folderId ?? null);
    if (!to || to === from) return;
    const folder = await this.#drive.get(from);
    if (folder && !folder.trashed) return;
    const moved = await this.#drive.update(remote, { move: { from, to }, trashed: false });
    await this.#catchUp(id, moved);
  }

  /**
   * `sent` is the item as it was when the request left. It may have been edited again since.
   * `patch` is null for a new file.
   */
  async #recordUpload(sent: Item, patch: FilePatch | null, remote: RemoteFile): Promise<void> {
    const library = this.#library;
    const before = sent.synced;
    let agreed = syncedItem(remote, sent);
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
    // Drive does not restore a file into a trashed folder but takes it to the top. That happens
    // when the folder was trashed just now. The next comparison finds a new place for the item.
    const isElsewhere = !remote.isOutside && remote.parentId !== before?.parentFileId;
    const isAstray = patch?.trashed === false && !patch.move && isElsewhere;
    if (isAstray) {
      this.#incomplete = true;
      await this.#drive.update(remote, { trashed: true });
    }

    library.transact(() => {
      const current = library.item(sent.id);
      if (!current) return;
      if (isAstray) {
        // Without its data a file cannot be uploaded again, so its copy in the trash will do.
        const isOnlyInDrive = isAttachment(current) && !library.hasData(current);
        if (isOnlyInDrive) library.removeItem(sent.id);
        else library.putItem(unlinked(current));
        return;
      }
      if (current.purged && agreed.trashed) {
        library.removeItem(sent.id);
        return;
      }
      if (!isAttachment(sent)) {
        library.putSyncedText({ id: sent.id, agreed: sent.content, uploading: null });
      }
      library.putItem({ ...unlinked(current), synced: agreed });
    });
    // The answer describes the whole file, so it also reveals what another device did to it.
    if (isChangedElsewhere && library.item(sent.id)?.synced) await this.#catchUp(sent.id, remote);
  }

  /** One bad file must not hold up the rest. Anything that affects all of them is passed on. */
  #itemFailed(error: unknown, itemId: Id | undefined, title: string): void {
    const isAboutThisFile =
      error instanceof DriveError && !error.isRetryable && error.reason !== 'storageQuotaExceeded';
    if (!isAboutThisFile) throw error;
    this.#incomplete = true;
    if (itemId !== undefined && error.status !== 404) {
      const isNote = this.#library.notes.has(itemId);
      const { message } = error;
      this.#report.issues.push({ itemId, isNote, title: displayTitle(title), message });
    }
  }

  /** The same for uploads of files, which can fail in more ways. By now all notes are safe. */
  #fileFailed(error: unknown, itemId: Id): void {
    let message: string;
    if (error instanceof LostDataError) {
      message = 'This device has lost what was in the file. Delete it and add it again.';
    } else if (error instanceof DriveError && !error.isRetryable) {
      if (error.status === 404) {
        // Its folder is gone.
        this.#incomplete = true;
        return;
      }
      const isFull = error.reason === 'storageQuotaExceeded';
      message = isFull ? 'Your Google Drive is full.' : error.message;
    } else {
      throw error;
    }
    const title = displayTitle(this.#library.item(itemId)?.title ?? '');
    const issue: SyncIssue = { itemId, isNote: false, title, message };
    this.#refused.set(itemId, { issue, until: Date.now() + FILE_RETRY });
    this.#report.issues.push(issue);
  }
}

/** The data of a file is not in the database although the file was never uploaded. */
class LostDataError extends Error {}

/** The item without any connection to a file in Drive. */
function unlinked(item: Item): Item {
  const next = { ...item, synced: null, draftFileId: null };
  return isAttachment(next) ? { ...next, uploadAddress: null } : next;
}

function split<T>(items: readonly T[], isFirst: (item: T) => boolean): [T[], T[]] {
  return [items.filter(isFirst), items.filter((item) => !isFirst(item))];
}

/** Resolves with the file as it was if Drive says no to a change that is not worth an error. */
async function unlessRefused(change: Promise<RemoteFile>, file: RemoteFile): Promise<RemoteFile> {
  try {
    return await change;
  } catch (error) {
    if (error instanceof DriveError && !error.isRetryable) return file;
    throw error;
  }
}

/**
 * The folder of a file. Undefined if this device has not heard of it yet. What is shown here from
 * outside can't get lost together with a folder, so it moves to the top.
 */
function folderFor(file: RemoteFile, folderIds: FolderIds): Id | null | undefined {
  const folderId = folderIds.get(file.parentId ?? '');
  return folderId === undefined && file.isOutside && !file.trashed ? null : folderId;
}

const dataOf = ({ type, size, md5: checksum }: RemoteFile) => ({ type, size, md5: checksum });

/** Everything about an item that comes from Drive for the first time, apart from its content. */
function newItem(
  remote: RemoteFile,
  title: string,
  folderId: Id | null,
  twin?: Item,
  style?: TextStyle,
) {
  const rev = newId();
  return {
    id: twin?.id ?? newId(),
    title,
    folderId,
    pinned: remote.pinned || (twin?.pinned ?? false),
    createdAt: remote.createdAt,
    updatedAt: remote.modifiedAt,
    trashedAt: null,
    purged: false,
    rev,
    draftFileId: null,
    synced: syncedItem(remote, { title, folderId, rev, style }),
  };
}

function newFile(item: Item, id: string, parentId: string) {
  return {
    id,
    name: fileNameOf(item),
    parentId,
    pinned: item.pinned,
    createdAt: item.createdAt,
    modifiedAt: item.updatedAt,
  };
}

function syncedFolder(remote: RemoteFile, parentId: Id | null): SyncedFolder {
  return {
    fileId: remote.id,
    version: remote.version,
    name: remote.name,
    parentFileId: remote.parentId ?? '',
    parentId,
  };
}

function syncedItem(
  remote: RemoteFile,
  local: { title: string; folderId: Id | null; rev: string; style?: TextStyle | undefined },
): SyncedItem {
  const { hasBom, hasCrlf } = local.style ?? {};
  return {
    ...(remote.isOutside && { isOutside: true }),
    ...((hasBom || hasCrlf) && { style: local.style }),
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

function isSameFolder(synced: SyncedFolder, remote: RemoteFile): boolean {
  return synced.name === remote.name && synced.parentFileId === remote.parentId && !remote.trashed;
}

/** True when the Drive file still is as we last saw it. The version alone does not tell. */
function isSameState(synced: SyncedItem, remote: RemoteFile): boolean {
  return (
    synced.md5 === remote.md5 &&
    synced.name === remote.name &&
    synced.parentFileId === remote.parentId &&
    synced.pinned === remote.pinned &&
    synced.trashed === remote.trashed &&
    (synced.isOutside ?? false) === remote.isOutside
  );
}
