export type Id = string;

/**
 * The state this device and Drive last agreed on. Comparing it with the local record shows what
 * changed here, comparing it with the Drive file shows what changed there.
 */
export interface SyncedNote {
  fileId: string;
  /** Drive's own counter. It only ever grows, which exposes stale listings. */
  version: string;
  name: string;
  parentFileId: string;
  md5: string;
  trashed: boolean;
  /** Local values that correspond to the Drive state above. */
  title: string;
  folderId: Id | null;
  pinned: boolean;
  rev: string;
}

export interface Note {
  id: Id;
  title: string;
  content: string;
  folderId: Id | null;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
  trashedAt: number | null;
  /** Deleted for good here, kept only until the Drive copy is in Drive's trash. */
  purged: boolean;
  /** Changes with every edit of the content. Compared for equality only. */
  rev: string;
  /** Drive file ID reserved before the first upload, so that a retry cannot create a duplicate. */
  draftFileId: string | null;
  synced: SyncedNote | null;
}

export interface SyncedFolder {
  fileId: string;
  version: string;
  name: string;
  parentFileId: string;
  parentId: Id | null;
}

export interface Folder {
  id: Id;
  name: string;
  parentId: Id | null;
  /** Set while the deletion still has to reach Drive. */
  deletedAt: number | null;
  draftFileId: string | null;
  synced: SyncedFolder | null;
}

/** Text used as the common ancestor in three-way merges. */
export interface SyncedText {
  id: Id;
  /** What this device and Drive last agreed on. */
  agreed: string | null;
  /** An upload in flight. If its response got lost, Drive may hold this text already. */
  uploading: string | null;
}

/** Rev of the built-in welcome note until someone edits it. */
export const SEED_REV = 'seed';

export function hasUnsyncedText(note: Note): boolean {
  return note.rev !== note.synced?.rev;
}

export function isNoteDirty(note: Note): boolean {
  const { synced } = note;
  if (!synced) return note.draftFileId !== null || (note.trashedAt === null && !isBlank(note));
  return (
    note.rev !== synced.rev ||
    note.title !== synced.title ||
    note.folderId !== synced.folderId ||
    note.pinned !== synced.pinned ||
    (note.trashedAt !== null) !== synced.trashed
  );
}

export function isFolderDirty(folder: Folder): boolean {
  const { synced } = folder;
  return (
    !synced ||
    folder.deletedAt !== null ||
    folder.name !== synced.name ||
    folder.parentId !== synced.parentId
  );
}

/** A new note nobody has typed into yet. Not worth a file in Drive. */
export function isBlank(note: Note): boolean {
  return note.title.trim() === '' && note.content.trim() === '';
}
