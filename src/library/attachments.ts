import { md5OfFile } from '../sync/md5.ts';
import type { FileInit, Library } from './library.ts';
import { extensionOf, nameKey } from './names.ts';
import { type Attachment, type Id, isOutside } from './types.ts';

/* Where pictures and other files go that are added to notes, and what they are called there. */

const FOLDER = 'Attachments';

const ENDINGS: Record<string, string> = { jpeg: 'jpg', 'svg+xml': 'svg', 'x-icon': 'ico' };

/** "jpg" for "image/jpeg". */
export function endingFor(type: string): string {
  const kind = type.split('/')[1] ?? '';
  return ENDINGS[kind] ?? (kind || 'png');
}

/** "photo.jpg", or "photo (2).jpg" if there is such a file already. */
export function uniqueName(name: string, isTaken: (name: string) => boolean): string {
  const ending = extensionOf(name);
  const stem = ending ? name.slice(0, -ending.length - 1) : name;
  for (let count = 1; ; count++) {
    const next =
      count === 1 ? name : `${stem} (${count})${ending && name.slice(-ending.length - 1)}`;
    if (!isTaken(next)) return next;
  }
}

/** Says whether a folder has something with this name, also for computers that ignore case. */
export function takenIn(
  library: Library,
  folderId: Id | null,
  except?: Id,
): (name: string) => boolean {
  const names = new Set(
    [...library.files.values()]
      .filter((file) => file.folderId === folderId && !file.purged && file.id !== except)
      .map((file) => nameKey(file.title)),
  );
  return (name) => names.has(nameKey(name));
}

function folderForAttachments(library: Library): Id {
  const known = [...library.folders.values()].find(
    ({ name, parentId, deletedAt }) =>
      parentId === null && deletedAt === null && name.toLowerCase() === FOLDER.toLowerCase(),
  );
  return (known ?? library.createFolder(FOLDER)).id;
}

/** What is there already, and is no worse than another copy. */
const findTwin = (library: Library, md5: string): Attachment | undefined =>
  [...library.files.values()].find(
    (file) => file.md5 === md5 && file.trashedAt === null && !file.purged && !isOutside(file),
  );

async function add(
  library: Library,
  files: readonly FileInit[],
  folderId?: Id | null,
): Promise<Attachment[]> {
  const all: (Attachment | FileInit)[] = [];
  for (const file of files) {
    const md5 = file.md5 ?? (await md5OfFile(new Uint8Array(file.data)));
    const twin = folderId === undefined ? findTwin(library, md5) : undefined;
    all.push(twin ?? { ...file, md5 });
  }
  const fresh = all.filter((file): file is FileInit => 'data' in file);
  if (fresh.length === 0) return all as Attachment[];

  const place = folderId === undefined ? folderForAttachments(library) : folderId;
  const isTaken = takenIn(library, place);
  const names = new Set<string>();
  for (const init of fresh) {
    init.folderId = place;
    init.title = uniqueName(init.title, (name) => isTaken(name) || names.has(nameKey(name)));
    names.add(nameKey(init.title));
  }
  const added = await library.addFiles(fresh);
  return all.map((file) => added[fresh.indexOf(file as FileInit)] ?? (file as Attachment));
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Puts files into the library. Without a folder they go to the one for attachments, except for
 * those that are there already: a second copy would be of no use. This happens one after the other,
 * so that no two files get the same name.
 */
export function addAttachments(
  library: Library,
  files: readonly FileInit[],
  folderId?: Id | null,
): Promise<Attachment[]> {
  const added = queue.then(() => add(library, files, folderId));
  queue = added.catch(() => {});
  return added;
}
