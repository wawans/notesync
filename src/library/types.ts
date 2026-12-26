import type { TextStyle } from './encoding.ts';

export type Id = string;

/**
 * The state this device and Drive last agreed on. Comparing it with the local record shows what
 * changed here, comparing it with the Drive file shows what changed there.
 */
export interface SyncedItem {
  fileId: string;
  /** Drive's own counter. It only ever grows, which exposes stale listings. */
  version: string;
  name: string;
  parentFileId: string;
  md5: string;
  trashed: boolean;
  /** The file was in Drive already and stays where it is, outside the NoteSync folder. */
  isOutside?: boolean;
  /** How the text was written into the file, if that is anything out of the ordinary. */
  style?: TextStyle;
  /** Local values that correspond to the Drive state above. */
  title: string;
  folderId: Id | null;
  pinned: boolean;
  rev: string;
}

interface ItemBase {
  id: Id;
  /** The name of the file. Notes go without the ".md" at the end. */
  title: string;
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
  synced: SyncedItem | null;
}

export interface Note extends ItemBase {
  content: string;
}

/**
 * Any file that is not a note, such as a picture. What is in it never changes here, only in Drive.
 */
export interface Attachment extends ItemBase {
  /** MIME type */
  type: string;
  /** In bytes */
  size: number;
  /** The name under which the data is stored. A device may know the file and not have the data yet. */
  md5: string;
  /** Where to go on with an upload that was interrupted. Only for large files. */
  uploadAddress: string | null;
}

/** Everything that has a place in a folder and a file of its own in Drive. */
export type Item = Note | Attachment;

export const isAttachment = (item: Item): item is Attachment => 'md5' in item;

/** Whether the file belongs to a place in Drive outside the NoteSync folder, where it stays. */
export const isOutside = ({ synced }: Item): boolean => synced?.isOutside === true;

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

/** True when Drive does not have the current content yet. */
export function hasUnsyncedContent(item: Item): boolean {
  return item.rev !== item.synced?.rev;
}

export function isItemDirty(item: Item): boolean {
  const { synced } = item;
  if (!synced) return item.draftFileId !== null || (item.trashedAt === null && !isBlank(item));
  return (
    item.rev !== synced.rev ||
    item.title !== synced.title ||
    item.folderId !== synced.folderId ||
    item.pinned !== synced.pinned ||
    (item.trashedAt !== null) !== synced.trashed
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
export function isBlank(item: Item): boolean {
  return !isAttachment(item) && item.title.trim() === '' && item.content.trim() === '';
}
