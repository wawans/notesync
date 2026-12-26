import { uniqueName } from '@/library/attachments.ts';
import type { Library } from '@/library/library.ts';
import { typeOf } from '@/library/media.ts';
import { diskName } from '@/library/names.ts';
import { folderPath, Places } from '@/library/places.ts';
import { type Attachment, type Id, type Item, isAttachment } from '@/library/types.ts';
import { inBatches, type Watcher } from './batches.ts';
import { linksIn, relink } from './links.ts';
import { ZipWriter } from './zip.ts';

export interface Exported {
  archive: Blob;
  /** The names of files that only Drive has, if it can't be reached. */
  missing: string[];
}

/** What is as small as it can be. To pack it once more would only take time. */
const isDense = ({ title, type }: Attachment): boolean =>
  /^(?:image\/(?!svg|bmp)|audio\/(?!wav)|video\/)|pdf|zip/.test(typeOf(title, type));

/** Puts everything outside the trash into an archive, as files that every computer can take. */
export async function exportLibrary(
  library: Library,
  load: (file: Attachment) => Promise<ArrayBuffer>,
  watcher: Watcher = {},
): Promise<Exported> {
  const { notes, files, folders: ownFolders } = library.getSnapshot();
  const live = [...notes, ...files]
    .filter(({ trashedAt }) => trashedAt === null)
    .sort((a, b) => a.createdAt - b.createdAt);

  // Not every disk takes every name, and some can't tell upper from lower case.
  const folders = new Map(
    ownFolders.map((folder) => [folder.id, { ...folder, name: diskName(folder.name) }]),
  );
  const pathOf = (id: Id | null) =>
    folderPath(folders, id)
      .map((name) => `${name}/`)
      .join('');
  const keyOf = (path: string) => path.normalize('NFC').toLowerCase();
  const taken = new Set([...folders.keys()].map((id) => keyOf(pathOf(id).slice(0, -1))));
  const paths = new Map<Id, string>();
  const items = new Map<Id, Item>();
  for (const item of live) {
    const folder = pathOf(item.folderId);
    const ending = isAttachment(item) ? '' : '.md';
    const name = uniqueName(diskName(item.title) + ending, (each) =>
      taken.has(keyOf(folder + each)),
    );
    taken.add(keyOf(folder + name));
    paths.set(item.id, folder + name);
    items.set(item.id, { ...item, title: ending ? name.slice(0, -ending.length) : name });
  }

  // Links that would lead nowhere with the new names get them, too.
  const before = Places.forOthers(library.folders, live);
  const after = Places.forOthers(folders, [...items.values()]);
  const textOf = (note: Item): string => {
    if (isAttachment(note)) return '';
    const { folderId } = note;
    return linksIn(note).length === 0
      ? note.content
      : relink(note, { places: before, folderId }, { places: after, folderId }, (id) =>
          items.get(id),
        );
  };

  const writer = new ZipWriter();
  const missing: string[] = [];
  const queue = live.map((item) => ({
    item,
    size: isAttachment(item) ? item.size : item.content.length,
  }));
  const read = async (item: Item): Promise<Uint8Array<ArrayBuffer> | null> => {
    if (!isAttachment(item)) return new TextEncoder().encode(textOf(item));
    try {
      return new Uint8Array(await load(item));
    } catch (error) {
      console.warn(`Could not load ${item.title}`, error);
      return null;
    }
  };
  await inBatches(
    queue,
    async (batch) => {
      const all = await Promise.all(batch.map(({ item }) => read(item)));
      for (const [i, data] of all.entries()) {
        const { item } = batch[i] as { item: Item };
        const path = paths.get(item.id) as string;
        const isPacked = !isAttachment(item) || !isDense(item);
        if (data) await writer.add(path, data, item.updatedAt, isPacked);
        else missing.push(path);
      }
    },
    watcher,
  );
  // All other folders are in the path of something.
  const full = new Set([
    ...[...items.values()].map(({ folderId }) => folderId),
    ...[...folders.values()].map(({ parentId }) => parentId),
  ]);
  for (const id of folders.keys()) {
    if (!full.has(id)) await writer.add(pathOf(id), new Uint8Array(), Date.now(), false);
  }
  return { archive: writer.finish(), missing };
}

/** Hands a file over to the browser, which saves it. */
export function download(name: string, data: Blob): void {
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
