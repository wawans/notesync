import { toast } from 'sonner';
import { cleanTitle, diskName, displayTitle, titleFromFileName } from '@/library/names.ts';
import { type Id, isBlank, isNoteDirty, type Note } from '@/library/types.ts';
import { confirm, openDialog } from './dialogs.ts';
import { findByPath, titleFromContent } from './notes.ts';
import { getEditingMode, getPreferences, setPreferences } from './preferences.ts';
import { currentRoute, decodePart, navigate, sameView, type View } from './route.ts';
import { getServices } from './services.ts';
import { buildArchive, download, type IncomingFile, importNotes, readFiles } from './transfer.ts';

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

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
  navigate({ view: view.type === 'trash' ? { type: 'all' } : view, noteId: note.id });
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

function closeIfOpen(id: Id): void {
  const route = currentRoute();
  if (route.noteId === id) navigate({ ...route, noteId: null }, { replace: true });
}

export function trashNote(id: Id): void {
  const { library } = getServices();
  const note = library.notes.get(id);
  if (!note) return;
  closeIfOpen(id);
  if (library.discardIfBlank(id)) return;
  library.trashNote(id);
  toast(`Moved “${displayTitle(note.title)}” to the trash`, {
    action: { label: 'Undo', onClick: () => library.restoreNote(id) },
  });
}

export function restoreNote(id: Id): void {
  const { library } = getServices();
  const note = library.notes.get(id);
  if (!note) return;
  const isBackHome = library.restoreNote(id);
  navigate({ view: { type: 'all' }, noteId: id });
  toast(
    isBackHome
      ? `Restored “${displayTitle(note.title)}”`
      : `Restored “${displayTitle(note.title)}”. Its folder no longer exists, so it has none now.`,
  );
}

export async function deleteForever(id: Id): Promise<void> {
  const { library } = getServices();
  const note = library.notes.get(id);
  if (!note) return;
  const { isConfirmed } = await confirm({
    title: `Delete “${displayTitle(note.title)}” for good?`,
    text: note.synced
      ? 'It disappears from all your devices. Google Drive keeps a copy in its own trash for up to 30 days.'
      : 'This can’t be undone.',
    action: 'Delete forever',
    isDanger: true,
  });
  if (!isConfirmed) return;
  closeIfOpen(id);
  library.purgeNote(id);
}

export async function emptyTrash(): Promise<void> {
  const { library } = getServices();
  const inTrash = () => library.getSnapshot().notes.filter((note) => note.trashedAt !== null);
  const count = inTrash().length;
  if (!count) return;
  const { isConfirmed } = await confirm({
    title: `Delete ${plural(count, 'note')} for good?`,
    text: 'Everything in the trash disappears from all your devices. For notes that are in Google Drive, Drive keeps a copy in its own trash for up to 30 days.',
    action: 'Empty trash',
    isDanger: true,
  });
  if (!isConfirmed) return;
  navigate({ view: { type: 'trash' }, noteId: null }, { replace: true });
  library.transact(() => {
    for (const note of inTrash()) library.purgeNote(note.id);
  });
}

const TRASH_DAYS = 30;

/** Runs at every start. The same rule as in Google Drive. */
export function purgeOldTrash(now = Date.now()): void {
  const { library } = getServices();
  const limit = now - TRASH_DAYS * 24 * 60 * 60 * 1000;
  library.transact(() => {
    for (const note of library.getSnapshot().notes) {
      if (note.trashedAt !== null && note.trashedAt < limit) library.purgeNote(note.id);
    }
  });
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
  navigate({ view: currentRoute().view, noteId: copy.id });
}

export function downloadNote(note: Note): void {
  download(`${diskName(note.title)}.md`, note.content, 'text/markdown;charset=utf-8');
}

export function moveNote(id: Id, folderId: Id | null): void {
  const { library } = getServices();
  const note = library.notes.get(id);
  if (!note || (note.folderId === folderId && note.trashedAt === null)) return;
  const { folderId: before, trashedAt } = note;
  library.transact(() => {
    library.moveNote(id, folderId);
    if (trashedAt !== null) library.restoreNote(id);
  });
  const name = folderId === null ? 'the top level' : `“${library.folders.get(folderId)?.name}”`;
  toast(`Moved to ${name}`, {
    action: {
      label: 'Undo',
      onClick: () =>
        library.transact(() => {
          library.moveNote(id, before);
          if (trashedAt !== null) library.trashNote(id);
        }),
    },
  });
}

/* ----------------------------------------------------------------- links */

/** Opens a link from a note. Relative ones lead to other notes. */
export function openLink(href: string, from: Note): void {
  if (/^(?:https?|mailto|tel):/i.test(href)) {
    window.open(href, '_blank', 'noopener,noreferrer');
    return;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    toast.error('This kind of link can’t be opened from here.');
    return;
  }
  const { library } = getServices();
  const note = findByPath(library.notes, library.folders, from.folderId, href);
  if (note) {
    navigate({ view: currentRoute().view, noteId: note.id });
    return;
  }
  const name = titleFromFileName(
    decodePart(href.replace(/[?#].*$/, ''))
      .split('/')
      .at(-1) ?? '',
  );
  if (!name) return;
  toast(`There is no note called “${name}”`, {
    action: {
      label: 'Create it',
      onClick: () => {
        const created = library.createNote({ title: cleanTitle(name), folderId: from.folderId });
        navigate({ view: currentRoute().view, noteId: created.id });
      },
    },
  });
}

/* --------------------------------------------------------------- folders */

export async function deleteFolder(id: Id): Promise<void> {
  const { library } = getServices();
  const folder = library.folders.get(id);
  if (!folder) return;
  const tree = library.folderTree(id);
  const count = library
    .getSnapshot()
    .notes.filter((note) => note.trashedAt === null && note.folderId && tree.has(note.folderId));
  if (count.length || tree.size > 1) {
    const parts = [
      count.length > 0 && plural(count.length, 'note'),
      tree.size > 1 && plural(tree.size - 1, 'folder'),
    ].filter(Boolean);
    const { isConfirmed } = await confirm({
      title: `Delete the folder “${folder.name}”?`,
      text: `It contains ${parts.join(' and ')}. Notes go to the trash, where you can restore them for 30 days.`,
      action: 'Delete folder',
      isDanger: true,
    });
    if (!isConfirmed) return;
  }
  const { view } = currentRoute();
  if (view.type === 'folder' && tree.has(view.id)) {
    navigate({ view: { type: 'all' }, noteId: null }, { replace: true });
  }
  library.deleteFolder(id);
}

/* ---------------------------------------------------- import and export */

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
  if (ids.length === 1 && ids[0]) navigate({ view, noteId: ids[0] });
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

export async function disconnectDrive(): Promise<void> {
  const { library, sync } = getServices();
  const pending = library.getSnapshot().notes.filter(isNoteDirty).length;
  const { isConfirmed, isOptionSet } = await confirm({
    title: 'Disconnect Google Drive?',
    text: `Your files stay in Drive and the notes stay on this device, but they are no longer kept in step.${
      pending
        ? ` ${plural(pending, 'note has', 'notes have')} changes that are not in Drive yet.`
        : ''
    }`,
    option: 'Also remove all notes from this device',
    action: 'Disconnect',
    isDanger: true,
  });
  if (!isConfirmed) return;
  try {
    await sync.disconnect({ removeNotes: isOptionSet });
    if (isOptionSet) navigate({ view: { type: 'all' }, noteId: null }, { replace: true });
  } catch {
    toast.error('The server is out of reach. Try again when you are online.');
  }
}

/** Goes back to the list on a phone, where the note covers it. */
export function closeNote(): void {
  const { view } = currentRoute();
  navigate({ view, noteId: null });
}

export function openView(view: View): void {
  const route = currentRoute();
  if (!sameView(route.view, view)) navigate({ view, noteId: null });
}
