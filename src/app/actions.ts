import { toast } from 'sonner';
import type { Library } from '@/library/library.ts';
import { cleanTitle, diskName, displayTitle } from '@/library/names.ts';
import {
  type Attachment,
  type Id,
  type Item,
  isAttachment,
  isBlank,
  isItemDirty,
} from '@/library/types.ts';
import { confirm, openDialog } from './dialogs.ts';
import { addFiles, downloadFile, freeName, reportFileError } from './files.ts';
import { keepLinks, notesWithLinkTo, targetsOf } from './links.ts';
import { titleFromContent } from './notes.ts';
import { getEditingMode, getPreferences, setPreferences } from './preferences.ts';
import { currentRoute, navigate, sameView, type View } from './route.ts';
import { getServices } from './services.ts';
import { buildArchive, download, type IncomingFile, importNotes, readFiles } from './transfer.ts';

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

const isAre = (count: number): string => (count === 1 ? 'is' : 'are');

/** "3 notes and 1 file", without what there is none of. */
export function countItems(items: readonly Item[]): string {
  const files = items.filter(isAttachment).length;
  const notes = items.length - files;
  const parts = [notes > 0 && plural(notes, 'note'), files > 0 && plural(files, 'file')];
  return parts.filter(Boolean).join(' and ');
}

/* ----------------------------------------------------------------- notes */

/** The new note that should get the cursor in its title as soon as it is shown. */
let fresh: Id | null = null;

export function takeFresh(id: Id): boolean {
  const isFresh = fresh === id;
  if (isFresh) fresh = null;
  return isFresh;
}

/** Creates the note where it will be visible: in the folder, with the tag, or pinned. */
export function createNote(view: View = currentRoute().view): void {
  const { library } = getServices();
  const note = library.createNote({
    folderId: view.type === 'folder' && library.folders.has(view.id) ? view.id : null,
    pinned: view.type === 'pinned',
    content: view.type === 'tag' ? `#${view.tag}\n\n` : '',
  });
  fresh = note.id;
  if (getPreferences().mode === 'preview') setPreferences({ mode: getEditingMode() });
  const isVisible = view.type !== 'trash' && view.type !== 'files';
  navigate({ view: isVisible ? view : { type: 'all' }, itemId: note.id });
}

/** Tidies up after someone leaves a note: no empty notes, and none without a title. */
export function leaveNote(id: Id): void {
  const { library } = getServices();
  const note = library.notes.get(id);
  if (!note || note.trashedAt !== null || library.discardIfBlank(id)) return;
  if (!note.title.trim() && !isBlank(note)) {
    library.setTitle(id, cleanTitle(titleFromContent(note.content)));
  }
}

export function duplicateNote(id: Id): void {
  const { library } = getServices();
  const note = library.notes.get(id);
  if (!note) return;
  const copy = library.createNote({
    title: `${displayTitle(note.title)} copy`,
    content: note.content,
    folderId: note.folderId,
  });
  navigate({ view: currentRoute().view, itemId: copy.id });
}

/* ------------------------------------------------------- notes and files */

function closeIfOpen(id: Id): void {
  const route = currentRoute();
  if (route.itemId === id) navigate({ ...route, itemId: null }, { replace: true });
}

export function trashItem(id: Id): void {
  const { library } = getServices();
  const item = library.item(id);
  if (!item) return;
  closeIfOpen(id);
  if (library.discardIfBlank(id)) return;
  const users = notesWithLinkTo(id).length;
  library.trash(id);
  toast(`Moved “${displayTitle(item.title)}” to the trash`, {
    description: users > 0 && `${plural(users, 'note')} ${users === 1 ? 'uses' : 'use'} it.`,
    action: { label: 'Undo', onClick: () => library.restore(id) },
  });
}

export function restoreItem(id: Id): void {
  const { library } = getServices();
  const item = library.item(id);
  if (!item) return;
  const isBackHome = library.restore(id);
  navigate({ view: { type: isAttachment(item) ? 'files' : 'all' }, itemId: id });
  toast(
    isBackHome
      ? `Restored “${displayTitle(item.title)}”`
      : `Restored “${displayTitle(item.title)}”. Its folder no longer exists, so it has none now.`,
  );
}

const itemsInTrash = (library: Library): Item[] =>
  library.items().filter((item) => item.trashedAt !== null && !item.purged);

/** Files outside the trash that nothing but these notes uses. Without them, nobody would miss them. */
function filesOnlyIn(library: Library, items: readonly Item[]): Attachment[] {
  const { places } = library;
  const leaving = new Set(items.map(({ id }) => id));
  const used = new Set<Id>();
  const left = new Set<Id>();
  for (const note of library.notes.values()) {
    if (note.purged) continue;
    for (const id of targetsOf(note, places)) (leaving.has(note.id) ? left : used).add(id);
  }
  return [...library.files.values()].filter(({ id }) => left.has(id) && !used.has(id));
}

export async function deleteForever(id: Id): Promise<void> {
  const { library } = getServices();
  const item = library.item(id);
  if (!item) return;
  const files = filesOnlyIn(library, [item]);
  const them = files.length === 1 ? 'a file' : plural(files.length, 'file');
  const { isConfirmed } = await confirm({
    title: `Delete “${displayTitle(item.title)}” for good?`,
    text: [
      item.synced ? 'It disappears from all your devices' : 'This can’t be undone',
      files.length > 0 &&
        `, and ${them} that only this note uses ${isAre(files.length)} deleted too`,
      '.',
      item.synced && ' Google Drive keeps a copy in its own trash for up to 30 days.',
    ]
      .filter(Boolean)
      .join(''),
    action: 'Delete forever',
    isDanger: true,
  });
  if (!isConfirmed) return;
  closeIfOpen(id);
  library.transact(() => {
    for (const each of [item, ...files]) library.purge(each.id);
  });
}

export async function emptyTrash(): Promise<void> {
  const { library } = getServices();
  const inTrash = itemsInTrash(library);
  if (inTrash.length === 0) return;
  const files = filesOnlyIn(library, inTrash);
  const { isConfirmed } = await confirm({
    title: `Delete ${countItems(inTrash)} for good?`,
    text: [
      'Everything in the trash disappears from all your devices',
      files.length > 0 &&
        `, together with ${plural(files.length, 'file')} that only these notes use`,
      '. Google Drive keeps a copy of what it has in its own trash for up to 30 days.',
    ]
      .filter(Boolean)
      .join(''),
    action: 'Empty trash',
    isDanger: true,
  });
  if (!isConfirmed) return;
  navigate({ view: { type: 'trash' }, itemId: null }, { replace: true });
  library.transact(() => {
    for (const { id } of [...itemsInTrash(library), ...files]) library.purge(id);
  });
}

const TRASH_DAYS = 30;

/**
 * Runs at every start. The same rule as in Google Drive. Files that only an old note has used go
 * to the trash, because nobody was asked about them.
 */
export function purgeOldTrash(now = Date.now()): void {
  const { library } = getServices();
  const limit = now - TRASH_DAYS * 24 * 60 * 60 * 1000;
  const old = itemsInTrash(library).filter(({ trashedAt }) => (trashedAt ?? now) < limit);
  if (old.length === 0) return;
  const files = filesOnlyIn(library, old);
  library.transact(() => {
    for (const { id } of old) library.purge(id);
    for (const { id } of files) library.trash(id);
  });
}

export function downloadItem(item: Item): void {
  if (isAttachment(item)) void downloadFile(item);
  else download(`${diskName(item.title)}.md`, item.content, 'text/markdown;charset=utf-8');
}

export function moveItem(id: Id, folderId: Id | null): void {
  const { library } = getServices();
  const item = library.item(id);
  if (!item || (item.folderId === folderId && item.trashedAt === null)) return;
  const { folderId: before, title, trashedAt } = item;
  const description = keepLinks(() => {
    library.move(id, folderId);
    if (isAttachment(item)) library.setTitle(id, freeName(title, folderId, id));
    if (trashedAt !== null) library.restore(id);
  });
  const name = folderId === null ? 'the top level' : `“${library.folders.get(folderId)?.name}”`;
  toast(`Moved to ${name}`, {
    description,
    action: {
      label: 'Undo',
      onClick: () =>
        keepLinks(() => {
          library.move(id, before);
          library.setTitle(id, title);
          if (trashedAt !== null) library.trash(id);
        }),
    },
  });
}

/** The title of a note has a field of its own. */
export function renameFile(id: Id, name: string): void {
  const { library } = getServices();
  const file = library.files.get(id);
  if (!file || file.title === name) return;
  const before = file.title;
  const title = freeName(name, file.folderId, id);
  const description = keepLinks(() => library.setTitle(id, title));
  toast(`Renamed to “${title}”`, {
    description,
    action: { label: 'Undo', onClick: () => keepLinks(() => library.setTitle(id, before)) },
  });
}

/* --------------------------------------------------------------- folders */

export function renameFolder(id: Id, name: string): void {
  const { library } = getServices();
  const change = keepLinks(() => library.renameFolder(id, name));
  if (change) toast(`Renamed to “${name}”`, { description: change });
}

export function moveFolder(id: Id, parentId: Id | null): void {
  const { library } = getServices();
  const change = keepLinks(() => library.moveFolder(id, parentId));
  if (change) toast('Moved the folder', { description: change });
}

export async function deleteFolder(id: Id): Promise<void> {
  const { library } = getServices();
  const folder = library.folders.get(id);
  if (!folder) return;
  const tree = library.folderTree(id);
  const inside = library
    .items()
    .filter((item) => item.trashedAt === null && item.folderId && tree.has(item.folderId));
  if (inside.length || tree.size > 1) {
    const parts = [countItems(inside), tree.size > 1 && plural(tree.size - 1, 'folder')];
    const { isConfirmed } = await confirm({
      title: `Delete the folder “${folder.name}”?`,
      text: `It contains ${parts.filter(Boolean).join(' and ')}. ${
        inside.length ? 'They go to the trash, where you can restore them for 30 days.' : ''
      }`,
      action: 'Delete folder',
      isDanger: true,
    });
    if (!isConfirmed) return;
  }
  const { view } = currentRoute();
  if (view.type === 'folder' && tree.has(view.id)) {
    navigate({ view: { type: 'all' }, itemId: null }, { replace: true });
  }
  library.deleteFolder(id);
}

/* ---------------------------------------------------- import and export */

/** For files that no note asks for yet. */
export async function addToLibrary(files: readonly File[]): Promise<void> {
  const { view } = currentRoute();
  try {
    const added = await addFiles(files, view.type === 'folder' ? view.id : undefined);
    const [first] = added;
    if (added.length === 1 && first) navigate({ view, itemId: first.id });
    else toast.success(`Added ${plural(added.length, 'file')}`);
  } catch (error) {
    reportFileError(error);
  }
}

export async function importFiles(source: Iterable<File>): Promise<void> {
  const { library } = getServices();
  let found: { files: IncomingFile[]; skipped: number };
  try {
    found = await readFiles(source);
  } catch {
    toast.error('These files could not be read.');
    return;
  }
  const { files, skipped } = found;
  if (!files.length) {
    toast.error('No Markdown or text files found.');
    return;
  }
  const { view } = currentRoute();
  const into = view.type === 'folder' ? view.id : null;
  const ids = importNotes(library, files, into);
  toast.success(
    `Imported ${plural(ids.length, 'note')}${skipped ? `, skipped ${plural(skipped, 'other file')}` : ''}`,
  );
  if (ids.length === 1 && ids[0]) navigate({ view, itemId: ids[0] });
}

/** For what was dropped beside a note. */
export async function importDropped(data: DataTransfer): Promise<void> {
  await importFiles([...data.files]);
}

export async function exportAll(): Promise<void> {
  const { library } = getServices();
  const { notes } = library.getSnapshot();
  const count = notes.filter((note) => note.trashedAt === null).length;
  if (!count) {
    toast('There is nothing to export yet.');
    return;
  }
  const data = await buildArchive(notes, library.folders);
  const today = new Date();
  const date = [today.getFullYear(), today.getMonth() + 1, today.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
  download(`NoteSync ${date}.zip`, data as Uint8Array<ArrayBuffer>, 'application/zip');
}

/* ------------------------------------------------------------------ sync */

/** Many people press Ctrl+S out of habit, so there is always an answer. */
export function saveNow(): void {
  const { sync } = getServices();
  const { phase } = sync.getSnapshot();
  if (phase === 'unavailable' || phase === 'disconnected') {
    toast('Everything is saved on this device already.');
  } else if (phase === 'signed-out' || phase === 'root-missing' || phase === 'other-account') {
    toast('Saved on this device, but not in Google Drive.', {
      action: { label: 'Why?', onClick: () => openDialog({ type: 'settings' }) },
    });
  } else {
    void sync.syncNow();
  }
}

/** The number of files that only Drive has. */
export function countAbsent(): number {
  const { library } = getServices();
  const isAbsent = (file: Attachment) => !file.purged && !library.hasData(file);
  return [...library.files.values()].filter(isAbsent).length;
}

export async function disconnectDrive(): Promise<void> {
  const { library, sync } = getServices();
  const pending = library.items().filter((item) => !item.purged && isItemDirty(item));
  const absent = countAbsent();
  const { isConfirmed, isOptionSet } = await confirm({
    title: 'Disconnect Google Drive?',
    text: [
      'Your files stay in Drive and the notes stay on this device, but they are no longer kept in step.',
      pending.length > 0 && `Drive does not have the latest changes of ${countItems(pending)}.`,
      absent > 0 && `${plural(absent, 'file')} will be missing here, because only Drive has them.`,
    ]
      .filter(Boolean)
      .join(' '),
    option: 'Also remove all notes from this device',
    action: 'Disconnect',
    isDanger: true,
  });
  if (!isConfirmed) return;
  try {
    await sync.disconnect({ removeNotes: isOptionSet });
    if (isOptionSet) navigate({ view: { type: 'all' }, itemId: null }, { replace: true });
  } catch {
    toast.error('The server is out of reach. Try again when you are online.');
  }
}

/** Goes back to the list on a phone, where the note covers it. */
export function closeNote(): void {
  const { view } = currentRoute();
  navigate({ view, itemId: null });
}

export function openView(view: View): void {
  const route = currentRoute();
  if (!sameView(route.view, view)) navigate({ view, itemId: null });
}
