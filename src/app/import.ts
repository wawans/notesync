import { type FileInit, type Library, newNote } from '@/library/library.ts';
import { typeOf } from '@/library/media.ts';
import { attachmentTitle, fileNameOf, nameKey, titleFromFileName } from '@/library/names.ts';
import { Places } from '@/library/places.ts';
import { type Folder, type Id, type Item, isAttachment, type Note } from '@/library/types.ts';
import { md5OfFile } from '@/sync/md5.ts';
import { inBatches, type Watcher } from './batches.ts';
import { LARGEST_FILE, uniqueName } from './files.ts';
import { relink } from './links.ts';
import { readZip } from './zip.ts';

export const MARKDOWN_FILE = /\.(?:md|markdown|mdown|mkd)$/i;
const TEXT_FILE = /\.txt$/i;
const ARCHIVE = /\.zip$/i;
/** What apps and systems keep for themselves, such as the settings of Obsidian. */
const HIDDEN = /(?:^|\/)(?:\.|__macosx(?:\/|$)|(?:desktop\.ini|thumbs\.db|icon\r)$)/i;

/** A file that someone wants to bring in. */
export interface IncomingFile {
  /** Folders and file name, separated by slashes. */
  path: string;
  /** The folder or the archive that it was picked with. A file alone is its own. */
  source: string;
  type: string;
  size: number;
  modifiedAt: number;
  read(): Promise<Uint8Array<ArrayBuffer>>;
}

export interface Collection {
  files: IncomingFile[];
  /** At least those with nothing in them. */
  folders: string[];
  /** The names of files that can't be read. */
  unreadable: string[];
}

/* --------------------------------------------------- what someone picked */

const partsOf = (path: string): string[] =>
  path.split('/').filter((part) => part !== '' && part !== '.' && part !== '..');

export const incomingFile = (file: File, path = file.name): IncomingFile => ({
  path,
  source: partsOf(path)[0] ?? '',
  type: file.type,
  size: file.size,
  modifiedAt: file.lastModified,
  read: async () => new Uint8Array(await file.arrayBuffer()),
});

async function collect(file: File, path: string, into: Collection): Promise<void> {
  if (HIDDEN.test(path)) return;
  // In a folder, an archive is a file like any other.
  if (path.includes('/') || !ARCHIVE.test(path)) {
    into.files.push(incomingFile(file, path));
    return;
  }
  try {
    for (const entry of await readZip(file)) {
      if (HIDDEN.test(entry.path)) continue;
      if (entry.path.endsWith('/')) into.folders.push(entry.path);
      else into.files.push({ ...entry, source: path, type: '' });
    }
  } catch (error) {
    console.error(`Could not open ${path}`, error);
    into.unreadable.push(path);
  }
}

const emptyCollection = (): Collection => ({ files: [], folders: [], unreadable: [] });

/** Takes single files, everything in a folder, and what is in archives. */
export async function collectFiles(files: Iterable<File>): Promise<Collection> {
  const found = emptyCollection();
  for (const file of files) await collect(file, file.webkitRelativePath || file.name, found);
  return found;
}

const isFolder = (entry: FileSystemEntry): entry is FileSystemDirectoryEntry => entry.isDirectory;

async function collectEntry(entry: FileSystemEntry, into: Collection): Promise<void> {
  const path = entry.fullPath.replace(/^\//, '');
  if (HIDDEN.test(path)) return;
  if (!isFolder(entry)) {
    try {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      await collect(file, path, into);
    } catch {
      into.unreadable.push(path);
    }
    return;
  }
  into.folders.push(path);
  const reader = entry.createReader();
  for (;;) {
    // Browsers don't list everything at once.
    const some = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (some.length === 0) return;
    for (const each of some) await collectEntry(each, into);
  }
}

/** Whether there is a folder in what was dropped. Among the files it looks like an odd one. */
export const hasFolder = ({ items }: DataTransfer): boolean =>
  [...(items ?? [])].some((item) => item.webkitGetAsEntry?.()?.isDirectory);

/** The same as `collectFiles`. What was dropped is gone a moment later, so this can't wait. */
export async function collectDropped({ items, files }: DataTransfer): Promise<Collection> {
  const entries = [...(items ?? [])].map((item) => item.webkitGetAsEntry?.() ?? null);
  const all = [...files];
  if (!entries.some((entry) => entry?.isDirectory)) return collectFiles(all);
  const found = emptyCollection();
  for (const entry of entries) if (entry) await collectEntry(entry, found);
  return found;
}

/* ------------------------------------------------------------ the import */

/** What an import has done. */
export interface Imported {
  /** What has become of each file, in the same order. Null if nothing has. */
  ids: (Id | null)[];
  /** The notes and files that were not there before. */
  added: Id[];
  addedFolders: Id[];
  /** The one folder that everything is in. Null if there is no such folder. */
  home: Id | null;
  /** How many were there already, in the same place and with the same content. */
  known: number;
  tooLarge: string[];
  unreadable: string[];
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/** Takes the text out of a file, without the invisible mark that some programs put at the start. */
function decode(data: Uint8Array): string {
  const start = ((data[0] ?? 0) << 8) | (data[1] ?? 0);
  if (start === 0xfffe) return new TextDecoder('utf-16le').decode(data);
  if (start === 0xfeff) return new TextDecoder('utf-16be').decode(data);
  try {
    return strictUtf8.decode(data);
  } catch {
    // Most likely it is from an old program on Windows. Nothing gets lost this way in any case.
    return new TextDecoder('windows-1252').decode(data);
  }
}

/** The same for two items that can't both be in a folder. */
const placeOf = (folderId: Id | null, fileName: string): string =>
  `${folderId ?? ''}/${nameKey(fileName)}`;

/** Knows what is in which place of the library, and finds a place for everything new. */
class Destination {
  readonly #library: Library;
  readonly #top: Id | null;
  readonly #items = new Map<string, Item[]>();
  readonly #folders = new Map<string, Id>();
  readonly added: Id[] = [];

  constructor(library: Library, top: Id | null) {
    this.#library = library;
    this.#top = top;
    for (const item of library.items()) if (item.trashedAt === null && !item.purged) this.put(item);
  }

  put(item: Item): void {
    const place = placeOf(item.folderId, fileNameOf(item));
    this.#items.set(place, [...(this.#items.get(place) ?? []), item]);
  }

  find(folderId: Id | null, fileName: string, isSame: (item: Item) => boolean): Item | undefined {
    return this.#items.get(placeOf(folderId, fileName))?.find(isSame);
  }

  freeName(folderId: Id | null, fileName: string): string {
    return uniqueName(fileName, (name) => this.#items.has(placeOf(folderId, name)));
  }

  /** Creates the folders that are missing. Upper and lower case don't matter. */
  folder(names: readonly string[]): Id | null {
    const name = names.at(-1);
    if (name === undefined) return this.#top;
    const { folders } = this.#library;
    const path = names.join('/');
    const known = this.#folders.get(path) ?? '';
    if (folders.get(known)?.deletedAt === null) return known;
    const parentId = this.folder(names.slice(0, -1));
    const twin = [...folders.values()].find(
      (each) =>
        each.deletedAt === null &&
        each.parentId === parentId &&
        nameKey(each.name) === nameKey(name),
    );
    const { id } = twin ?? this.#library.createFolder(name, parentId);
    if (!twin) this.added.push(id);
    this.#folders.set(path, id);
    return id;
  }
}

/** Where everything was before, as far as links are concerned. The ID of a folder is its path. */
function placesBefore(files: readonly { file: IncomingFile; item: Item }[]): Places {
  const folders = new Map<Id, Folder>();
  const folderAt = (names: readonly string[]): Id | null => {
    const name = names.at(-1);
    if (name === undefined) return null;
    const id = names.join('/');
    if (!folders.has(id)) {
      const parentId = folderAt(names.slice(0, -1));
      folders.set(id, { id, name, parentId, deletedAt: null, draftFileId: null, synced: null });
    }
    return id;
  };
  const items = files.map(({ file, item }) => {
    const names = partsOf(file.path);
    const name = names.pop() ?? '';
    const title = isAttachment(item) ? attachmentTitle(name) : titleFromFileName(name);
    return { ...item, title, folderId: folderAt(names) };
  });
  return Places.forOthers(folders, items);
}

/**
 * Brings files into the library, with the folders they are in. Nothing that is there already is
 * changed, and nothing comes in twice. Links are only touched if they would lead somewhere else
 * here. If anything goes wrong, or if someone stops it, the library is what it was before.
 */
export async function importCollection(
  library: Library,
  { files, folders, unreadable }: Collection,
  { into = null, report, signal }: { into?: Id | null } & Watcher = {},
): Promise<Imported> {
  // Next to Markdown files, a text file is something else: a list, a log or a licence.
  const withMarkdown = new Set(
    files.filter(({ path }) => MARKDOWN_FILE.test(path)).map(({ source }) => source),
  );
  const isNote = ({ path, source }: IncomingFile) =>
    MARKDOWN_FILE.test(path) || (TEXT_FILE.test(path) && !withMarkdown.has(source));

  const target = new Destination(library, into);
  const items = new Map<IncomingFile, Item>();
  const added: Item[] = [];
  const result: Imported = {
    ids: [],
    added: [],
    addedFolders: target.added,
    home: null,
    known: 0,
    tooLarge: [],
    unreadable: [...unreadable],
  };

  const read = async (batch: readonly IncomingFile[]) => {
    const all = await Promise.all(
      batch.map(async (file) => {
        try {
          return { file, data: await file.read() };
        } catch (error) {
          console.error(`Could not read ${file.path}`, error);
          result.unreadable.push(file.path);
          return null;
        }
      }),
    );
    return all.filter((each) => each !== null);
  };
  const timeOf = ({ modifiedAt }: IncomingFile) => {
    const at = Math.min(modifiedAt || Date.now(), Date.now());
    return { createdAt: at, updatedAt: at };
  };
  const placeFor = (file: IncomingFile) => {
    const names = partsOf(file.path);
    const name = names.pop() ?? '';
    return { name, folderId: target.folder(names) };
  };
  const recognize = (file: IncomingFile, item: Item) => {
    items.set(file, item);
    result.known++;
  };

  const storeFiles = async (batch: readonly IncomingFile[]) => {
    const hashed = await read(batch);
    const inits: FileInit[] = [];
    const sources: IncomingFile[] = [];
    for (const { file, data } of hashed) {
      const md5 = await md5OfFile(data);
      const { name, folderId } = placeFor(file);
      const title = attachmentTitle(name);
      const isSame = (item: Item) => isAttachment(item) && item.md5 === md5;
      const twin = target.find(folderId, title, isSame);
      if (twin) {
        recognize(file, twin);
        continue;
      }
      const type = typeOf(title, file.type);
      const free = target.freeName(folderId, title);
      inits.push({ title: free, type, data: data.buffer, md5, folderId, ...timeOf(file) });
      sources.push(file);
    }
    if (inits.length === 0) return;
    for (const [i, item] of (await library.addFiles(inits)).entries()) {
      items.set(sources[i] as IncomingFile, item);
      added.push(item);
      target.put(item);
    }
  };

  const texts = new Map<IncomingFile, string>();
  const readTexts = async (batch: readonly IncomingFile[]) => {
    for (const { file, data } of await read(batch)) {
      texts.set(file, decode(data).replace(/\r\n?/g, '\n'));
    }
  };

  const createNotes = () => {
    const drafts = new Map<Id, { note: Note; file: IncomingFile }>();
    for (const [file, content] of texts) {
      const { name, folderId } = placeFor(file);
      const title = titleFromFileName(name);
      const isSame = (item: Item) => !isAttachment(item) && item.content === content;
      const twin = target.find(folderId, `${title}.md`, isSame);
      if (twin) {
        recognize(file, twin);
        continue;
      }
      const free = target.freeName(folderId, `${title}.md`).slice(0, -'.md'.length);
      const note = newNote({ title: free, content, folderId, ...timeOf(file) });
      drafts.set(note.id, { note, file });
      items.set(file, note);
      target.put(note);
    }
    const before = placesBefore([...items].map(([file, item]) => ({ file, item })));
    const notes = [...drafts.values()].map(({ note }) => note);
    const after = Places.of(library.folders, [...library.items(), ...notes]);
    const itemOf = (id: Id) => drafts.get(id)?.note ?? library.item(id);
    for (const { note, file } of drafts.values()) {
      const former = {
        places: before,
        folderId: partsOf(file.path).slice(0, -1).join('/') || null,
      };
      const content = relink(note, former, { places: after, folderId: note.folderId }, itemOf);
      library.putItem({ ...note, content });
      added.push(note);
    }
  };

  const isSmall = ({ size }: IncomingFile) => size <= LARGEST_FILE;
  result.tooLarge = files.filter((file) => !isSmall(file)).map(({ path }) => path);
  // Notes come last. Until they are there, nobody misses anything.
  const queue = files.filter(isSmall).sort((a, b) => Number(isNote(a)) - Number(isNote(b)));
  try {
    const work = async (batch: IncomingFile[]) => {
      await storeFiles(batch.filter((file) => !isNote(file)));
      await readTexts(batch.filter(isNote));
    };
    await inBatches(queue, work, { report, signal });
    library.transact(() => {
      for (const path of folders) target.folder(partsOf(path));
      createNotes();
    });
    await library.flush();
  } catch (error) {
    undoImport(library, { ...result, added: added.map(({ id }) => id) }, true);
    throw error;
  }
  result.added = added.map(({ id }) => id);
  result.ids = files.map((file) => items.get(file)?.id ?? null);
  if (files.length === 0) return result;
  const tops = new Set([
    ...files.map(({ path }) => partsOf(path).slice(0, -1)[0]),
    ...folders.map((path) => partsOf(path)[0]),
  ]);
  const [top] = tops;
  if (tops.size === 1 && top !== undefined) result.home = target.folder([top]);
  return result;
}

/** Takes back what an import has added: for good, or to the trash. */
export function undoImport(
  library: Library,
  { added, addedFolders }: Pick<Imported, 'added' | 'addedFolders'>,
  isForGood = false,
): void {
  library.transact(() => {
    for (const id of added) {
      if (isForGood) library.purge(id);
      else library.trash(id);
    }
    const isLive = ({ trashedAt }: Item) => trashedAt === null;
    const full = new Set(
      library
        .items()
        .filter(isLive)
        .map(({ folderId }) => folderId),
    );
    // The last one was created in one of the others. By now there may be something else in them.
    for (const id of addedFolders.toReversed()) {
      const isParent = ({ parentId, deletedAt }: Folder) => parentId === id && deletedAt === null;
      const isEmpty = !full.has(id) && ![...library.folders.values()].some(isParent);
      if (isEmpty) library.deleteFolder(id);
    }
  });
}
