import { toast } from 'sonner';
import type { LinkOption } from '@/editor/suggest.ts';
import type { Library } from '@/library/library.ts';
import { kindOf } from '@/library/media.ts';
import { cleanTitle, extensionOf, renamed, titleFromFileName } from '@/library/names.ts';
import { folderPath, type Places } from '@/library/places.ts';
import {
  type Folder,
  type Id,
  type Item,
  isAttachment,
  isOutside,
  type Note,
} from '@/library/types.ts';
import {
  decodeAddress,
  encodeInAngles,
  encodePath,
  type FoundLink,
  findLinks,
  isLocal,
  splitAddress,
  wikiLinkAt,
} from '@/markdown/links.ts';
import { headingsOf, isCodeAt } from '@/markdown/render.ts';
import { closeDialog, openDialog } from './dialogs.ts';
import { findTarget } from './media.ts';
import { latestDate } from './notes.ts';
import { mayAddNote } from './plan.ts';
import { currentRoute, navigate } from './route.ts';
import { getServices } from './services.ts';

const plural = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;

/* ---------------------------------------------------------- write a link */

const escapeLabel = (text: string): string => text.replace(/[[\]\\]/g, '\\$&');

/** Folders and names from the top level. Notes go without their ending. */
function writtenPath(item: Item, places: Places): string {
  const path = places.pathOf(item);
  return isAttachment(item) ? path : path.replace(/\.md$/, '');
}

/** An ordinary link. Google Docs takes "./Note.md" for what it is, but adds "http://" to "Note.md". */
export function markdownLink(item: Item, from: Id | null, label: string, anchor = ''): string {
  const path = getServices().library.places.relativePath(item, from);
  const address = encodePath(path.startsWith('.') ? path : `./${path}`);
  return `[${escapeLabel(label)}](${address}${anchor && `#${encodeURIComponent(anchor)}`})`;
}

/** A link in double brackets, with the folders only if there are others with the same name. */
export function linkTo(item: Item, from: Id | null, anchor = '', isEmbed = false): string {
  const { places } = getServices().library;
  const full = writtenPath(item, places);
  const name = full.split('/').at(-1) ?? '';
  const path = places.locate(name, from)?.id === item.id ? name : full;
  const mark = isEmbed ? '!' : '';
  // Some names can't be written that way.
  if (/[[\]|#^\\]/.test(path)) return mark + markdownLink(item, from, name, anchor);
  return `${mark}[[${path}${anchor && `#${anchor}`}]]`;
}

/** Everything that a note can link to. What was used last comes first. */
export function linkOptions(from: Id, isEmbed: boolean): LinkOption[] {
  const { library } = getServices();
  const { notes, files } = library.getSnapshot();
  const folderId = library.notes.get(from)?.folderId ?? null;
  const usable = (items: readonly Item[]) =>
    items
      .filter(({ id, trashedAt, title }) => id !== from && trashedAt === null && title.trim())
      .sort((a, b) => latestDate(b) - latestDate(a));
  const all = isEmbed ? [usable(files), usable(notes)] : [usable(notes), usable(files)];
  return all.flat().map((item) => ({
    label: item.title.trim(),
    detail: folderPath(library.folders, item.folderId).join(' / '),
    text: linkTo(item, folderId, '', isEmbed),
  }));
}

export function headingOptions(from: Id, path: string, isEmbed: boolean): LinkOption[] {
  const { library } = getServices();
  const note = library.notes.get(from);
  if (!note) return [];
  const { folderId } = note;
  const target = path ? library.item(library.places.locate(path, folderId)?.id ?? '') : note;
  if (!target || isAttachment(target)) return [];
  return [...new Set(headingsOf(target.content))].map((heading) => ({
    label: heading,
    text: path
      ? linkTo(target, folderId, heading, isEmbed)
      : `${isEmbed ? '!' : ''}[[#${heading}]]`,
  }));
}

/* ----------------------------------------------------------- open a link */

/** The place to scroll to as soon as a note is shown. */
let goal: { id: Id; anchor: string } | null = null;
const goalListeners = new Set<() => void>();

export function takeGoal(id: Id): string | null {
  if (goal?.id !== id) return null;
  const { anchor } = goal;
  goal = null;
  return anchor;
}

export function onGoal(listener: () => void): () => void {
  goalListeners.add(listener);
  return () => goalListeners.delete(listener);
}

/** Opens a note at a heading, or wherever it was left if there is no anchor. */
export function openItem(id: Id, anchor = ''): void {
  // The link may have been in there.
  closeDialog();
  goal = anchor ? { id, anchor } : null;
  navigate({ view: currentRoute().view, itemId: id });
  for (const listener of goalListeners) listener();
}

/** Opens a link from a note. Those without a scheme lead to other notes and files. */
export function openLink(address: string, from: Id): void {
  if (/^(?:https?|mailto|tel):|^\/\//i.test(address)) {
    window.open(address, '_blank', 'noopener,noreferrer');
    return;
  }
  if (!isLocal(address)) {
    toast.error('This kind of link can’t be opened from here.');
    return;
  }
  const { path, anchor } = splitAddress(address);
  const { library } = getServices();
  const folderId = library.notes.get(from)?.folderId ?? null;
  const item = path ? findTarget(library, address, folderId) : library.item(from);
  if (!item) offerToCreate(path, folderId);
  else if (isAttachment(item) && kindOf(item) === 'picture') {
    openDialog({ type: 'picture', id: item.id });
  } else openItem(item.id, anchor);
}

/** For links to something that does not exist, or no longer. */
function offerToCreate(path: string, folderId: Id | null): void {
  const { library } = getServices();
  const names = decodeAddress(path).split('/');
  const name = names.pop() ?? '';
  const title = cleanTitle(titleFromFileName(name));
  if (!name) return;
  if (isFileName(name)) {
    toast(`There is no file called “${name}”`);
    return;
  }
  toast(`There is no note called “${title}”`, {
    action: {
      label: 'Create it',
      onClick: () => {
        if (!mayAddNote()) return;
        const place = names.length > 0 ? folderAt(library, names, folderId) : folderId;
        openItem(library.createNote({ title, folderId: place }).id);
      },
    },
  });
}

/** "Version 2.0" is most likely a note, "cat.png" is not. */
const isFileName = (name: string): boolean =>
  /^(?!md$|markdown$)[a-z][a-z0-9]{1,4}$/.test(extensionOf(name));

/** The folder a path describes. Creates what is missing. */
function folderAt(library: Library, names: string[], from: Id | null): Id | null {
  const childOf = (parentId: Id | null, name: string): Folder | undefined =>
    [...library.folders.values()].find(
      (folder) =>
        folder.deletedAt === null &&
        folder.parentId === parentId &&
        folder.name.toLowerCase() === name.toLowerCase(),
    );
  const [first = ''] = names;
  const isRelative = first.startsWith('.') || (first !== '' && childOf(from, first));
  return library.transact(() => {
    let at = isRelative ? from : null;
    for (const name of names) {
      if (name === '..') at = library.folders.get(at ?? '')?.parentId ?? null;
      else if (name && name !== '.') at = (childOf(at, name) ?? library.createFolder(name, at)).id;
    }
    return at;
  });
}

/* ----------------------------------------------------- who links to whom */

const found = new Map<Id, { content: string; links: FoundLink[] }>();

export function linksIn({ id, content }: Note): FoundLink[] {
  const known = found.get(id);
  if (known?.content === content) return known.links;
  const links = findLinks(content);
  found.set(id, { content, links });
  return links;
}

interface Targets {
  links: FoundLink[];
  places: Places;
  folderId: Id | null;
  ids: ReadonlySet<Id>;
}

const targets = new Map<Id, Targets>();

/** The notes and files that a note links to or shows. */
export function targetsOf(note: Note, places: Places): ReadonlySet<Id> {
  const links = linksIn(note);
  const known = targets.get(note.id);
  const { folderId } = note;
  if (known?.links === links && known.places === places && known.folderId === folderId) {
    return known.ids;
  }
  const ids = new Set(links.flatMap(({ path }) => places.locate(path, folderId)?.id ?? []));
  targets.set(note.id, { links, places, folderId, ids });
  return ids;
}

/** All notes outside the trash that link to something or show it, without the thing itself. */
export function notesWithLinkTo(id: Id): Note[] {
  const { library } = getServices();
  const { places } = library;
  return library
    .getSnapshot()
    .notes.filter(
      (note) => note.trashedAt === null && note.id !== id && targetsOf(note, places).has(id),
    );
}

/** Everything that any note outside the trash links to or shows. */
export function allTargets(library: Library): Set<Id> {
  const { places } = library;
  const live = library.getSnapshot().notes.filter((note) => note.trashedAt === null);
  return new Set(live.flatMap((note) => [...targetsOf(note, places)]));
}

/* ------------------------------------------------ links that stay right */

interface Edit {
  from: number;
  to: number;
  insert: string;
}

/** The first way to write the path of an item that leads there, and nowhere else. */
function pathTo(
  { style, path: old }: FoundLink,
  item: Item,
  from: Id | null,
  places: Places,
  wasExact: boolean,
): string | null {
  const hasFolder = old.includes('/');
  const name = places.pathOf(item).split('/').at(-1) ?? '';
  const [full, relative] = [places.pathOf(item), places.relativePath(item, from)];
  let options = hasFolder ? [full, relative] : [name, relative, full];
  if (style === 'wiki') options = hasFolder ? [full, name] : [name, full];
  else if (old.startsWith('/')) options = [`/${full}`];
  else if (old.startsWith('./') && !relative.startsWith('.')) options = [`./${relative}`];
  else if (wasExact || old.startsWith('.')) options = [relative];
  const fits = options.find((path) => {
    const place = places.locate(path, from);
    if (place?.id !== item.id || place.isGuess) return false;
    return place.isExact || style === 'wiki' || !wasExact;
  });
  if (fits === undefined || isAttachment(item) || /\.md$/i.test(old)) return fits ?? null;
  return fits.replace(/\.md$/, '');
}

function editOf(text: string, link: FoundLink, path: string, item: Item): Edit {
  const { from, to, style } = link;
  if (style === 'bare') return { from, to, insert: encodePath(path) };
  if (style === 'angle') return { from, to, insert: encodeInAngles(path) };
  if (style === 'html') return { from, to, insert: encodePath(path).replaceAll('&', '&amp;') };
  if (!/[[\]|#^\\]/.test(path)) return { from, to, insert: path };
  // Some names can't be written in double brackets.
  const start = text.lastIndexOf('[[', from) - (/!\[\[$/.test(text.slice(0, from)) ? 1 : 0);
  const whole = wikiLinkAt(text, start);
  if (!whole) return { from, to, insert: path };
  const label = whole.label ?? (whole.isEmbed ? '' : path.split('/').at(-1));
  const address = encodePath(isAttachment(item) ? path : `${path.replace(/\.md$/, '')}.md`);
  const anchor = whole.anchor && `#${encodeURIComponent(whole.anchor)}`;
  const mark = whole.isEmbed ? '!' : '';
  const insert = `${mark}[${label?.replace(/[[\]\\]/g, '\\$&')}](${address}${anchor})`;
  return { from: start, to: whole.to, insert };
}

/** Where everything is, and the folder of the note whose links are followed. */
interface Position {
  places: Places;
  folderId: Id | null;
}

/**
 * Returns the text of a note with links that lead to the same things as before. Those that do so
 * anyway stay as they are. `itemOf` knows what everything is called now.
 */
export function relink(
  note: Note,
  before: Position,
  after: Position,
  itemOf: (id: Id) => Item | undefined,
): string {
  return withLinks(note, (link) => {
    const old = before.places.locate(link.path, before.folderId);
    const item = old && after.places.get(old.id) && itemOf(old.id);
    if (!item) return null;
    const now = after.places.locate(link.path, after.folderId);
    const isLoose = link.style === 'wiki' || !old.isExact;
    const isAsGood = now?.isExact || (isLoose && (old.isGuess || !now?.isGuess));
    if (now?.id === item.id && isAsGood) return null;
    const path = pathTo(link, item, after.folderId, after.places, old.isExact);
    return path === null ? null : { path, item };
  });
}

/**
 * The same for a note that is elsewhere in Drive. Other programs follow its links from there, and
 * don't know in which folder it is here. All they see of a change is that a file has a new name.
 */
function relinkOutside(note: Note, before: Position, itemOf: (id: Id) => Item | undefined): string {
  return withLinks(note, (link) => {
    const old = before.places.locate(link.path, before.folderId);
    const item = old && itemOf(old.id);
    if (!item || before.places.get(old.id)?.title === item.title) return null;
    const [, folder = '', name = ''] = /^(.*\/)?(.*)$/s.exec(link.path) ?? [];
    // A slash in a name would divide it.
    return { path: folder + renamed(item, name).replaceAll('/', '-'), item };
  });
}

/** Writes other paths into the links of a note. Null leaves a link as it is. */
function withLinks(
  note: Note,
  change: (link: FoundLink) => { path: string; item: Item } | null,
): string {
  const { content } = note;
  const edits = linksIn(note).flatMap((link): Edit[] => {
    const goal = change(link);
    return goal ? [editOf(content, link, goal.path, goal.item)] : [];
  });
  let text = '';
  let end = 0;
  for (const { from, to, insert } of edits) {
    if (isCodeAt(content, from)) continue;
    text += content.slice(end, from) + insert;
    end = to;
  }
  return text + content.slice(end);
}

/**
 * Corrects every link that leads somewhere else since something got another name or place. `before`
 * is how things were when the links were right. Returns the number of notes that were changed.
 */
export function correctLinks(library: Library, before: Places): number {
  const after = library.places;
  if (after === before) return 0;
  return library.transact(() => {
    let count = 0;
    for (const note of [...library.notes.values()]) {
      if (note.trashedAt !== null || note.purged) continue;
      const { folderId } = note;
      const former = { places: before, folderId: (before.get(note.id) ?? note).folderId };
      const itemOf = (id: Id) => library.item(id);
      const text = isOutside(note)
        ? relinkOutside(note, former, itemOf)
        : relink(note, former, { places: after, folderId }, itemOf);
      if (text === note.content) continue;
      // Nobody has edited the note, so it stays where it is in the list.
      library.setContent(note.id, text, note.updatedAt);
      count++;
    }
    return count;
  });
}

/** Moves or renames something, and has all links follow. Returns a sentence about that, or null. */
export function keepLinks(change: () => void): string | null {
  const { library } = getServices();
  const before = library.places;
  const count = library.transact(() => {
    change();
    return correctLinks(library, before);
  });
  return count > 0 ? `Links to it were updated in ${plural(count, 'note')}.` : null;
}
