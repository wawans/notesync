import { strToU8, type UnzipFileInfo, unzip, type Zippable, zip } from 'fflate';
import type { Library } from '@/library/library.ts';
import { diskName, titleFromFileName } from '@/library/names.ts';
import { folderPath } from '@/library/places.ts';
import type { Folder, Id, Note } from '@/library/types.ts';

export interface IncomingFile {
  /** Folders and file name, separated by slashes. */
  path: string;
  data: Uint8Array;
  modifiedAt: number;
}

export const MARKDOWN_FILE = /\.(?:md|markdown|mdown|mkd)$/i;
const NOTE_FILE = /\.(?:md|markdown|mdown|mkd|txt)$/i;
/** Folders in which apps keep their own files. */
const HIDDEN = /(?:^|\/)(?:\.|__MACOSX\/)/;

/* ---------------------------------------------------------------- import */

async function readArchive(file: File): Promise<IncomingFile[]> {
  const data = new Uint8Array(await file.arrayBuffer());
  const dates = new Map<string, number>();
  const entries = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    const filter = ({ name, mtime }: UnzipFileInfo) => {
      dates.set(name, mtime.getTime());
      return NOTE_FILE.test(name) && !HIDDEN.test(name);
    };
    unzip(data, { filter }, (error, result) => (error ? reject(error) : resolve(result)));
  });
  return Object.entries(entries).map(([path, content]) => ({
    path,
    data: content,
    modifiedAt: dates.get(path) || file.lastModified,
  }));
}

/** Reads what someone picked or dropped: single files, whole folders and zip archives. */
export async function readFiles(
  files: Iterable<File>,
): Promise<{ files: IncomingFile[]; skipped: number }> {
  const incoming: IncomingFile[] = [];
  let skipped = 0;
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    if (HIDDEN.test(path)) continue;
    if (/\.zip$/i.test(file.name)) {
      try {
        incoming.push(...(await readArchive(file)));
      } catch {
        skipped++;
      }
    } else if (NOTE_FILE.test(file.name)) {
      const data = new Uint8Array(await file.arrayBuffer());
      incoming.push({ path, data, modifiedAt: file.lastModified });
    } else {
      skipped++;
    }
  }
  return { files: incoming, skipped };
}

function decode(data: Uint8Array): string {
  // This decoder also removes the byte order mark that Windows editors like to add.
  return new TextDecoder('utf-8').decode(data).replace(/\r\n?/g, '\n');
}

/** Adds files as new notes. Folders that exist already are used again, notes never replaced. */
export function importNotes(
  library: Library,
  files: readonly IncomingFile[],
  into: Id | null = null,
): Id[] {
  return library.transact(() => {
    const folderFor = (names: string[]): Id | null => {
      let parentId = into;
      for (const name of names) {
        const siblings = [...library.folders.values()];
        const known = siblings.find(
          (folder) =>
            folder.deletedAt === null &&
            folder.parentId === parentId &&
            folder.name.toLowerCase() === name.toLowerCase(),
        );
        parentId = (known ?? library.createFolder(name, parentId)).id;
      }
      return parentId;
    };
    return files.map(({ path, data, modifiedAt }) => {
      const names = path.split('/').filter(Boolean);
      const fileName = names.pop() ?? '';
      const at = Math.min(modifiedAt || Date.now(), Date.now());
      return library.createNote({
        title: titleFromFileName(fileName),
        content: decode(data),
        folderId: folderFor(names),
        createdAt: at,
        updatedAt: at,
      }).id;
    });
  });
}

/* ---------------------------------------------------------------- export */

/** File systems don't allow two files with the same name, and some ignore upper and lower case. */
function uniquePath(taken: Set<string>, folder: string, name: string): string {
  for (let count = 1; ; count++) {
    const path = `${folder}${name}${count > 1 ? ` (${count})` : ''}.md`;
    if (taken.has(path.toLowerCase())) continue;
    taken.add(path.toLowerCase());
    return path;
  }
}

/** All notes outside the trash as Markdown files in their folders. */
export function buildArchive(
  notes: readonly Note[],
  folders: ReadonlyMap<Id, Folder>,
): Promise<Uint8Array> {
  const taken = new Set<string>();
  const files: Zippable = {};
  for (const note of notes) {
    if (note.trashedAt !== null) continue;
    const folder = folderPath(folders, note.folderId)
      .map((name) => `${diskName(name)}/`)
      .join('');
    // The zip format can't express dates before 1980.
    const mtime = Math.max(note.updatedAt, Date.UTC(1980, 0, 2));
    files[uniquePath(taken, folder, diskName(note.title))] = [strToU8(note.content), { mtime }];
  }
  return new Promise((resolve, reject) => {
    zip(files, (error, data) => (error ? reject(error) : resolve(data)));
  });
}

export function download(name: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
