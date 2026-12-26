import { toast } from 'sonner';
import type { Insertion } from '@/editor/insert.ts';
import { addAttachments, endingFor, takenIn, uniqueName } from '@/library/attachments.ts';
import type { FileInit } from '@/library/library.ts';
import { kindOf, typeOf } from '@/library/media.ts';
import { attachmentTitle, diskName, extensionOf } from '@/library/names.ts';
import type { Attachment, Id } from '@/library/types.ts';
import { encodePath } from '@/markdown/links.ts';
import { markdownLink } from './links.ts';
import { urlOf } from './media.ts';
import { getServices } from './services.ts';

/** The whole file has to fit into the memory of a phone, twice for a moment. */
export const LARGEST_FILE = 250 * 1000 * 1000;

/** Screenshots have no name of their own. Browsers call all of them "image.png". */
function nameFor(file: File, now = new Date()): string {
  const isNameless = !file.name || /^image\.\w+$/i.test(file.name);
  if (!isNameless) return attachmentTitle(file.name);
  const [date, time] = [
    [now.getFullYear(), now.getMonth() + 1, now.getDate()],
    [now.getHours(), now.getMinutes(), now.getSeconds()],
  ].map((parts) => parts.map((part) => String(part).padStart(2, '0')));
  const ending = extensionOf(file.name) || endingFor(file.type);
  return `image-${date?.join('-')}-${time?.join('')}.${ending}`;
}

/** The name for a file that is new in a folder. Links could not tell two with the same name apart. */
export const freeName = (name: string, folderId: Id | null, id?: Id): string =>
  uniqueName(name, takenIn(getServices().library, folderId, id));

/** Puts files into the library, without a folder into the one for attachments. */
export async function addFiles(
  files: readonly File[],
  folderId?: Id | null,
): Promise<Attachment[]> {
  const inits: FileInit[] = [];
  for (const file of files) {
    if (file.size > LARGEST_FILE) throw new TooLargeError(file.name);
    const title = nameFor(file);
    const data = await file.arrayBuffer();
    inits.push({ title, type: typeOf(title, file.type), data, updatedAt: file.lastModified });
  }
  return addAttachments(getServices().library, inits, folderId);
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
