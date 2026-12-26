import { toast } from 'sonner';
import type { Insertion } from '@/editor/insert.ts';
import type { FileInit, Library } from '@/library/library.ts';
import { kindOf, typeOf } from '@/library/media.ts';
import { attachmentTitle, diskName, extensionOf, nameKey } from '@/library/names.ts';
import type { Attachment, Id } from '@/library/types.ts';
import { encodePath } from '@/markdown/links.ts';
import { md5OfFile } from '@/sync/md5.ts';
import { markdownLink } from './links.ts';
import { urlOf } from './media.ts';
import { getServices } from './services.ts';

/** Where pictures go that are added to a note. */
const FOLDER = 'Attachments';
/** The whole file has to fit into the memory of a phone, twice for a moment. */
export const LARGEST_FILE = 250 * 1000 * 1000;

const ENDINGS: Record<string, string> = { jpeg: 'jpg', 'svg+xml': 'svg', 'x-icon': 'ico' };

/** Screenshots have no name of their own. Browsers call all of them "image.png". */
function nameFor(file: File, now = new Date()): string {
  const isNameless = !file.name || /^image\.\w+$/i.test(file.name);
  if (!isNameless) return attachmentTitle(file.name);
  const [date, time] = [
    [now.getFullYear(), now.getMonth() + 1, now.getDate()],
    [now.getHours(), now.getMinutes(), now.getSeconds()],
  ].map((parts) => parts.map((part) => String(part).padStart(2, '0')));
  const kind = file.type.split('/')[1] ?? '';
  const ending = extensionOf(file.name) || (ENDINGS[kind] ?? (kind || 'png'));
  return `image-${date?.join('-')}-${time?.join('')}.${ending}`;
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
function takenIn(folderId: Id | null, except?: Id): (name: string) => boolean {
  const names = new Set(
    [...getServices().library.files.values()]
      .filter((file) => file.folderId === folderId && !file.purged && file.id !== except)
      .map((file) => nameKey(file.title)),
  );
  return (name) => names.has(nameKey(name));
}

/** The name for a file that is new in a folder. Links could not tell two with the same name apart. */
export const freeName = (name: string, folderId: Id | null, id?: Id): string =>
  uniqueName(name, takenIn(folderId, id));

function folderForAttachments(library: Library): Id {
  const known = [...library.folders.values()].find(
    ({ name, parentId, deletedAt }) =>
      parentId === null && deletedAt === null && name.toLowerCase() === FOLDER.toLowerCase(),
  );
  return (known ?? library.createFolder(FOLDER)).id;
}

/**
 * Puts files into the library. Without a folder they go to the one for attachments, except for
 * those that are there already: a second copy would be of no use.
 */
export async function addFiles(
  files: readonly File[],
  folderId?: Id | null,
): Promise<Attachment[]> {
  const { library } = getServices();
  const all: (Attachment | FileInit)[] = [];
  for (const file of files) {
    if (file.size > LARGEST_FILE) throw new TooLargeError(file.name);
    const data = await file.arrayBuffer();
    const md5 = await md5OfFile(new Uint8Array(data));
    const twin = [...library.files.values()].find(
      (known) => known.md5 === md5 && known.trashedAt === null && !known.purged,
    );
    const title = nameFor(file);
    if (twin && folderId === undefined) all.push(twin);
    else
      all.push({ title, type: typeOf(title, file.type), data, md5, updatedAt: file.lastModified });
  }
  const fresh = all.filter((file): file is FileInit => 'data' in file);
  if (fresh.length > 0) {
    const place = folderId === undefined ? folderForAttachments(library) : folderId;
    const isTaken = takenIn(place);
    const names = new Set<string>();
    for (const init of fresh) {
      init.folderId = place;
      init.title = uniqueName(init.title, (name) => isTaken(name) || names.has(nameKey(name)));
      names.add(nameKey(init.title));
    }
    const added = await library.addFiles(fresh);
    fresh.forEach((init, i) => {
      all[all.indexOf(init)] = added[i] as Attachment;
    });
  }
  return all as Attachment[];
}

export class TooLargeError extends Error {}

/** Says what went wrong when files could not be added. */
export function reportFileError(error: unknown): void {
  console.error('Could not add files', error);
  if (error instanceof TooLargeError) {
    toast.error(`“${error.message}” is too large. Files can have up to 250 MB.`);
  } else if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    toast.error('This device is out of storage space.');
  } else {
    toast.error('The file could not be added.');
  }
}

/** What a note has to say to show a file, or to link to it if there is nothing to show. */
export function markdownFor(file: Attachment, folderId: Id | null): Insertion {
  const { places } = getServices().library;
  const isShown = ['picture', 'sound', 'video'].includes(kindOf(file));
  const text = isShown
    ? `![](${encodePath(places.relativePath(file, folderId))})`
    : markdownLink(file, folderId, file.title);
  return { text, isShown };
}

/** Saves a file to the computer. */
export async function downloadFile(file: Attachment): Promise<void> {
  try {
    const link = document.createElement('a');
    link.href = await urlOf(file);
    link.download = diskName(file.title);
    link.click();
  } catch (error) {
    console.warn(`Could not download ${file.title}`, error);
    toast.error(`“${file.title}” can’t be loaded right now.`);
  }
}
