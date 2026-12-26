import type { Insertion } from '@/editor/insert.ts';
import { type Attachment, type Id, isAttachment } from '@/library/types.ts';
import { importDropped } from './actions.ts';
import { addFiles, markdownFor, reportFileError } from './files.ts';
import { hasFolder, importCollection, incomingFile, MARKDOWN_FILE } from './import.ts';
import { linkTo } from './links.ts';
import { getServices } from './services.ts';

/** Marks a note or file of this library that is dragged out of a list. */
export const DRAG_TYPE = 'application/x-notesync';

export const canReceive = ({ types }: DataTransfer): boolean =>
  types.includes('Files') || types.includes(DRAG_TYPE);

/** Office apps add a picture of the text that was copied, and file managers the names of the files. */
function isMoreThanText(data: DataTransfer, files: readonly File[]): boolean {
  const text = data.getData('text/plain').trim();
  if (files.length === 0 || !text) return files.length > 0;
  const names = files.map(({ name }) => name);
  return text.split(/\r?\n/).every((line) => names.some((name) => line.endsWith(name)));
}

/**
 * Turns what was pasted or dropped into something to insert into a note. Null if it is just text.
 * Everything has to be read from `data` at once, because it is empty a moment later.
 */
export function receive(data: DataTransfer, noteId: Id): Promise<Insertion[]> | null {
  const { library } = getServices();
  const folderId = library.notes.get(noteId)?.folderId ?? null;
  const dragged = library.item(data.getData(DRAG_TYPE));
  if (dragged) {
    const link = { text: linkTo(dragged, folderId), isShown: false };
    return Promise.resolve([isAttachment(dragged) ? markdownFor(dragged, folderId) : link]);
  }
  if (hasFolder(data)) {
    // That is too much for a note, but not for the library.
    void importDropped(data);
    return Promise.resolve([]);
  }
  const files = [...data.files];
  return isMoreThanText(data, files) ? insertFiles(files, noteId) : null;
}

/** Stores files and says how a note shows them. Markdown files become notes, with a link to them. */
export async function insertFiles(files: readonly File[], noteId: Id): Promise<Insertion[]> {
  const { library } = getServices();
  const isNote = ({ name }: File) => MARKDOWN_FILE.test(name);
  const home = () => library.notes.get(noteId)?.folderId ?? null;
  try {
    const added = await addFiles(files.filter((file) => !isNote(file)));
    const notes = files.filter(isNote).map((file) => incomingFile(file));
    const collection = { files: notes, folders: [], unreadable: [] };
    const { ids } = await importCollection(library, collection, { into: home() });
    return files.flatMap((file) => {
      if (!isNote(file)) return markdownFor(added.shift() as Attachment, home());
      const note = library.item(ids.shift() ?? '');
      return note ? { text: linkTo(note, home()), isShown: false } : [];
    });
  } catch (error) {
    reportFileError(error);
    throw error;
  }
}

/** For something that took so long that another note was opened. */
export function insertLate(id: Id, insertions: readonly Insertion[]): void {
  const { library } = getServices();
  const note = library.notes.get(id);
  if (!note) return;
  const text = insertions.map(({ text }) => text).join('\n\n');
  library.setContent(id, `${note.content.trimEnd()}\n\n${text}\n`.trimStart());
}
