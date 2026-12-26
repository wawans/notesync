import type { Library } from '@/library/library.ts';
import { kindOf, typeOf } from '@/library/media.ts';
import type { Attachment, Id, Item } from '@/library/types.ts';
import type { Surroundings } from '@/markdown/embeds.ts';
import { decodeAddress, splitAddress } from '@/markdown/links.ts';
import { getServices } from './services.ts';

/** How much may stay in memory of what is no longer shown. */
const MOST = 200 * 1000 * 1000;
/** Until something that was just loaded has to be on the page. */
const GRACE = 10_000;

interface Loaded {
  url: Promise<string>;
  /** Null as long as it is on its way. */
  ready: string | null;
  size: number;
  usedAt: number;
}

/** By MD5, those used last at the end. */
const loaded = new Map<string, Loaded>();

/** An address from which this page can show a file, wherever its data is at the moment. */
export function urlOf(file: Attachment): Promise<string> {
  const known = loaded.get(file.md5);
  const entry: Loaded = {
    url: known?.url ?? open(file),
    ready: known?.ready ?? null,
    size: file.size,
    usedAt: Date.now(),
  };
  loaded.delete(file.md5);
  loaded.set(file.md5, entry);
  if (!known) {
    entry.url.then(
      (url) => {
        const current = loaded.get(file.md5);
        if (current?.url === entry.url) current.ready = url;
        tidyUp();
      },
      () => {
        if (loaded.get(file.md5)?.url === entry.url) loaded.delete(file.md5);
      },
    );
  }
  return entry.url;
}

/** The same address, if it is known without waiting for anything. */
export function readyUrlOf(file: Attachment): string | null {
  const entry = loaded.get(file.md5);
  if (entry) entry.usedAt = Date.now();
  return entry?.ready ?? null;
}

/** In a tab of its own, a file could act on behalf of this app. So only harmless types get their name. */
async function open(file: Attachment): Promise<string> {
  const data = await getServices().sync.loadFile(file);
  const type = kindOf(file) === 'other' ? '' : typeOf(file.title, file.type);
  return URL.createObjectURL(new Blob([data], { type: type || 'application/octet-stream' }));
}

/** Lets go of what was shown a while ago, as soon as there is too much of it. */
function tidyUp(): void {
  let total = [...loaded.values()].reduce((sum, { size }) => sum + size, 0);
  if (total <= MOST) return;
  const shown = new Set(
    [...document.querySelectorAll('[src^="blob:"]')].map((element) => element.getAttribute('src')),
  );
  for (const [md5, { ready, size, usedAt }] of [...loaded]) {
    if (total <= MOST) return;
    if (ready === null || shown.has(ready) || Date.now() - usedAt < GRACE) continue;
    loaded.delete(md5);
    URL.revokeObjectURL(ready);
    total -= size;
  }
}

/** Finds what the address of a link leads to, for a note in the given folder. */
export function findTarget(library: Library, address: string, from: Id | null): Item | null {
  const { places } = library;
  const { path } = splitAddress(address);
  // Some write percent signs into names, and some write names without the ones they need.
  const place = places.locate(decodeAddress(path), from) ?? places.locate(path, from);
  return library.item(place?.id ?? '') ?? null;
}

export function surroundingsOf(noteId: Id): Surroundings {
  const { library } = getServices();
  return {
    noteId,
    find: (address) => findTarget(library, address, library.notes.get(noteId)?.folderId ?? null),
    load: urlOf,
    ready: readyUrlOf,
    isHere: (file) => library.hasData(file),
    of: ({ id }) => surroundingsOf(id),
  };
}

/** Whether a browser can show the file in a tab of its own without running anything in it. */
export const canOpenInTab = (file: Attachment): boolean =>
  !/svg/.test(typeOf(file.title, file.type)) && kindOf(file) !== 'other';

/* ----------------------------------------------------------- small pictures */

/** Twice as large as they are shown, for screens with many pixels. */
const THUMBNAIL = 88;
const thumbnails = new Map<string, Promise<string>>();

/** A tiny version of a picture for lists. Decoding all of them in full would take a lot of memory. */
export function thumbnailOf(file: Attachment): Promise<string> {
  let thumbnail = thumbnails.get(file.md5);
  if (!thumbnail) {
    thumbnail = shrink(file);
    thumbnails.set(file.md5, thumbnail);
    thumbnail.catch(() => thumbnails.delete(file.md5));
  }
  return thumbnail;
}

async function shrink(file: Attachment): Promise<string> {
  const image = new Image();
  const data = await getServices().sync.loadFile(file);
  // Not from `urlOf`, which would keep all of them in memory.
  const url = URL.createObjectURL(new Blob([data], { type: typeOf(file.title, file.type) }));
  try {
    image.src = url;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    const size = Math.min(width, height);
    if (size === 0) throw new Error('A picture without a size');
    const canvas = document.createElement('canvas');
    canvas.width = THUMBNAIL;
    canvas.height = THUMBNAIL;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('There is no canvas');
    context.imageSmoothingQuality = 'high';
    const [left, top] = [(width - size) / 2, (height - size) / 2];
    context.drawImage(image, left, top, size, size, 0, 0, THUMBNAIL, THUMBNAIL);
    return canvas.toDataURL('image/webp', 0.8);
  } finally {
    URL.revokeObjectURL(url);
  }
}
