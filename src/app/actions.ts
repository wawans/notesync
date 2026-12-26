import { toast } from 'sonner';
import type { Library } from '@/library/library.ts';
import { formatSize } from '@/library/media.ts';
import { cleanTitle, diskName, displayTitle } from '@/library/names.ts';
import {
  type Attachment,
  type Id,
  type Item,
  isAttachment,
  isBlank,
  isItemDirty,
  isOutside,
} from '@/library/types.ts';
import { confirm, openDialog } from './dialogs.ts';
import { download, exportLibrary } from './export.ts';
import { addFiles, downloadFile, freeName, LARGEST_FILE, reportFileError } from './files.ts';
import {
  type Collection,
  collectDropped,
  collectFiles,
  type Imported,
  importCollection,
  undoImport,
} from './import.ts';
import { startJob } from './job.ts';
import { keepLinks, notesWithLinkTo, targetsOf } from './links.ts';
import { titleFromContent } from './notes.ts';
import { mayAddNote } from './plan.ts';
import { getEditingMode, getPreferences, setPreferences } from './preferences.ts';
import { currentRoute, navigate, sameView, type View } from './route.ts';
import { getServices } from './services.ts';

export const plural = (count: number, one: string, many = `${one}s`): string =>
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
  if (!mayAddNote()) return;
  const { library } = getServices();
  const note = library.createNote({
    folderId: view.type === 'folder' && library.folders.has(view.id) ? view.id : null,
    pinned: view.type === 'pinned',
    content: view.type === 'tag' ? `#${view.tag}\n\n` : '',
  });
  fresh = note.id;
  if (getPreferences().mode === 'preview') setPreferences({ mode: getEditingMode() });
  const isVisible = !['files', 'outside', 'trash'].includes(view.type);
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
  if (!note || !mayAddNote()) return;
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
  const remarks = [
    isOutside(item) && 'The file itself stays in Google Drive.',
    users > 0 && `${plural(users, 'note')} ${users === 1 ? 'uses' : 'use'} it.`,
  ];
  toast(`Moved “${displayTitle(item.title)}” to the trash`, {
    description: remarks.filter(Boolean).join(' '),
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

/**
 * Files outside the trash that nothing but these notes uses. Without them, nobody would miss them.
 * A note that stays elsewhere in Drive may be opened again, so it goes on using its files.
 */
function filesOnlyIn(library: Library, items: readonly Item[]): Attachment[] {
  const { places } = library;
  const leaving = new Set(items.flatMap((item) => (isOutside(item) ? [] : item.id)));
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
  const name = displayTitle(item.title);
  const { isConfirmed } = await confirm(
    isOutside(item)
      ? {
          title: `Remove “${name}” from NoteSync?`,
          text: 'It disappears from all your devices, but the file itself stays in Google Drive. You can open it from there again.',
          action: 'Remove',
        }
      : {
          title: `Delete “${name}” for good?`,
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
        },
  );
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
      inTrash.some(isOutside) && ' Files that are elsewhere in your Drive stay there.',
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
  else {
    const type = 'text/markdown;charset=utf-8';
    download(`${diskName(item.title)}.md`, new Blob([item.content], { type }));
  }
}

export function moveItem(id: Id, folderId: Id | null): void {
  const { library } = getServices();
  const item = library.item(id);
  if (!item || (item.folderId === folderId && item.trashedAt === null)) return;
  const { folderId: before, title, trashedAt } = item;
  const change = keepLinks(() => {
    library.move(id, folderId);
    if (isAttachment(item)) library.setTitle(id, freeName(title, folderId, id));
    if (trashedAt !== null) library.restore(id);
  });
  const name = folderId === null ? 'the top level' : `“${library.folders.get(folderId)?.name}”`;
  const remarks = [isOutside(item) && 'In Google Drive, the file stays where it is.', change];
  toast(`Moved to ${name}`, {
    description: remarks.filter(Boolean).join(' '),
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

/** “a.png”, or "3 files", with the first of their names. */
export function nameFiles(paths: readonly string[]): { subject: string; names: string } {
  const names = paths.map((path) => `“${path.split('/').at(-1)}”`);
  const [only = ''] = names;
  if (names.length === 1) return { subject: only, names: '' };
  const some = names.slice(0, 3).join(', ');
  const rest = names.length > 3 ? ' and others' : '';
  return { subject: plural(names.length, 'file'), names: `: ${some}${rest}` };
}

/** What someone should know about an import, apart from how much came in. */
function remarksOn({ added, known, tooLarge, unreadable }: Imported): string {
  const remarks: string[] = [];
  if (known > 0 && added.length > 0) {
    remarks.push(`${plural(known, 'other')} ${known === 1 ? 'was' : 'were'} here already.`);
  }
  if (unreadable.length > 0) {
    const { subject, names } = nameFiles(unreadable);
    remarks.push(`${subject} could not be read${names}.`);
  }
  if (tooLarge.length > 0) {
    const { subject, names } = nameFiles(tooLarge);
    const isOne = tooLarge.length === 1;
    remarks.push(
      `${subject} ${isOne ? 'is' : 'are'} larger than ${formatSize(LARGEST_FILE)}${names}.`,
    );
  }
  return remarks.join(' ');
}

function takeBack(imported: Imported): void {
  const { library } = getServices();
  for (const id of imported.added) closeIfOpen(id);
  undoImport(library, imported);
  const { view, itemId } = currentRoute();
  const isGone = view.type === 'folder' && library.folders.get(view.id)?.deletedAt !== null;
  if (isGone) navigate({ view: { type: 'all' }, itemId }, { replace: true });
  toast('What was imported is in the trash now.');
}

/** Shows no more folders than this at once. */
const MOST_OPEN_FOLDERS = 20;

/** The folders of a large collection would fill the sidebar, and then some. */
function closeFolders({ addedFolders, home }: Imported): void {
  if (addedFolders.length <= MOST_OPEN_FOLDERS) return;
  const { closedFolders } = getPreferences();
  const others = addedFolders.filter((id) => id !== home);
  setPreferences({ closedFolders: [...closedFolders, ...others] });
}

async function runImport(collecting: Promise<Collection>): Promise<void> {
  const { library } = getServices();
  const start = currentRoute();
  const { view } = start;
  const job = startJob('Importing');
  try {
    const collection = await collecting;
    const into = view.type === 'folder' ? view.id : null;
    const imported = await importCollection(library, collection, { into, ...job });
    const { added, home, known, tooLarge, unreadable } = imported;
    const items = added.flatMap((id) => library.item(id) ?? []);
    const description = remarksOn(imported);
    const hasProblem = tooLarge.length + unreadable.length > 0;
    const duration = hasProblem ? 20_000 : 10_000;
    if (items.length === 0) {
      if (known > 0) toast('Everything is here already', { description, duration });
      else toast.error('There is nothing to import', { description, duration });
      return;
    }
    closeFolders(imported);
    const show = hasProblem ? toast.warning : toast.success;
    show(`Imported ${countItems(items)}`, {
      description,
      duration,
      action: { label: 'Undo', onClick: () => takeBack(imported) },
    });
    // It may have taken a while, and whoever does something else by now should not be disturbed.
    if (currentRoute() !== start) return;
    if (home !== null) navigate({ view: { type: 'folder', id: home }, itemId: null });
    else if (added.length === 1 && added[0]) navigate({ view, itemId: added[0] });
  } catch (error) {
    if (job.signal.aborted) toast('The import was cancelled. Nothing has changed.');
    else reportFileError(error);
  } finally {
    job.end();
  }
}

/** For single files, for everything in a folder, and for archives. */
export const importFiles = (files: Iterable<File>): Promise<void> => runImport(collectFiles(files));

/** For what was dropped beside a note. */
export const importDropped = (data: DataTransfer): Promise<void> => runImport(collectDropped(data));

/** Saves everything as an archive. Returns false if that did not work. */
export async function exportAll(): Promise<boolean> {
  const { library, sync } = getServices();
  if (!library.items().some(({ trashedAt }) => trashedAt === null)) {
    toast('There is nothing to export yet.');
    return false;
  }
  const job = startJob('Exporting');
  try {
    const { archive, missing } = await exportLibrary(library, (file) => sync.loadFile(file), job);
    const today = new Date();
    const date = [today.getFullYear(), today.getMonth() + 1, today.getDate()]
      .map((part) => String(part).padStart(2, '0'))
      .join('-');
    download(`NoteSync ${date}.zip`, archive);
    if (missing.length > 0) {
      const { subject, names } = nameFiles(missing);
      toast.warning(`${subject} ${isAre(missing.length)} missing in the archive`, {
        description: `Only Google Drive has ${missing.length === 1 ? 'it' : 'them'}, and it can’t be reached right now${names}.`,
        duration: 20_000,
      });
    }
    return true;
  } catch (error) {
    if (!job.signal.aborted) {
      console.error('Could not export', error);
      toast.error('The export did not work. The browser may be short of memory or space.');
    }
    return false;
  } finally {
    job.end();
  }
}

/* ------------------------------------------------------------------ sync */

/** Many people press Ctrl+S out of habit, so there is always an answer. */
export function saveNow(): void {
  const { sync } = getServices();
  const { phase } = sync.getSnapshot();
  if (phase === 'demo') toast('Nothing is kept in the demo.');
  else if (phase === 'unavailable' || phase === 'disconnected') {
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
export function countAbsent(matches: (file: Attachment) => boolean = () => true): number {
  const { library } = getServices();
  const isAbsent = (file: Attachment) => !file.purged && !library.hasData(file);
  return [...library.files.values()].filter((file) => isAbsent(file) && matches(file)).length;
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
