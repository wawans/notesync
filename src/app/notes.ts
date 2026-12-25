import { diskName, displayTitle, titleFromFileName } from '@/library/names.ts';
import type { Folder, Id, Note } from '@/library/types.ts';
import { noteMeta, plainText, splitFrontMatter, tagKey } from '@/markdown/meta.ts';
import type { Sort } from './preferences.ts';
import { decodePart, type View } from './route.ts';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/* --------------------------------------------------------------- folders */

export interface FolderNode {
  folder: Folder;
  children: FolderNode[];
  /** Notes directly inside, without the trash. */
  count: number;
}

export function buildFolderTree(folders: readonly Folder[], notes: readonly Note[]): FolderNode[] {
  const counts = new Map<Id, number>();
  for (const { folderId, trashedAt } of notes) {
    if (folderId !== null && trashedAt === null)
      counts.set(folderId, (counts.get(folderId) ?? 0) + 1);
  }
  const sorted = [...folders].sort((a, b) => collator.compare(a.name, b.name));
  const nodes = new Map<Id, FolderNode>(
    sorted.map((folder) => [
      folder.id,
      { folder, children: [], count: counts.get(folder.id) ?? 0 },
    ]),
  );
  const roots: FolderNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.folder.parentId === null ? undefined : nodes.get(node.folder.parentId);
    (parent ? parent.children : roots).push(node);
  }
  return roots;
}

/** The names from the top level down, like "Work / Clients". Empty at the top level. */
export function folderPath(folders: ReadonlyMap<Id, Folder>, id: Id | null): string[] {
  const names: string[] = [];
  const seen = new Set<Id>();
  for (let at = id; at !== null && !seen.has(at); ) {
    seen.add(at);
    const folder = folders.get(at);
    if (!folder || folder.deletedAt !== null) break;
    names.unshift(folder.name);
    at = folder.parentId;
  }
  return names;
}

/**
 * Follows a relative link such as "../Work/Plan.md" to a note. If nothing is at that place, a
 * note with that name is good enough as long as there is only one.
 */
export function findByPath(
  notes: ReadonlyMap<Id, Note>,
  folders: ReadonlyMap<Id, Folder>,
  from: Id | null,
  path: string,
): Note | null {
  const decoded = decodePart(path.replace(/[?#].*$/, ''));
  const parts = decoded.startsWith('/') ? [] : folderPath(folders, from);
  for (const part of decoded.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  const key = (names: string[]) => names.map((name) => diskName(name).toLowerCase()).join('/');
  const name = titleFromFileName(parts.pop() ?? '');
  const wanted = key([...parts, name]);
  const sameName = [...notes.values()].filter(
    (note) => note.trashedAt === null && key([note.title]) === key([name]),
  );
  return (
    sameName.find((note) => key([...folderPath(folders, note.folderId), note.title]) === wanted) ??
    (sameName.length === 1 ? (sameName[0] ?? null) : null)
  );
}

/* ------------------------------------------------------------------ tags */

export interface TagCount {
  tag: string;
  count: number;
}

/** All tags of notes outside the trash. Different spellings count as one. */
export function countTags(notes: readonly Note[]): TagCount[] {
  const tags = new Map<string, TagCount>();
  for (const note of notes) {
    if (note.trashedAt !== null) continue;
    for (const tag of noteMeta(note).tags) {
      const known = tags.get(tagKey(tag));
      if (known) known.count++;
      else tags.set(tagKey(tag), { tag, count: 1 });
    }
  }
  return [...tags.values()].sort((a, b) => collator.compare(a.tag, b.tag));
}

/** "#work/clients" is also found under "#work". */
export function hasTag(note: Note, tag: string): boolean {
  const wanted = tagKey(tag);
  return noteMeta(note).tags.some((own) => {
    const key = tagKey(own);
    return key === wanted || key.startsWith(`${wanted}/`);
  });
}

/* ----------------------------------------------------------------- lists */

export function isInView(note: Note, view: View): boolean {
  if (view.type === 'trash') return note.trashedAt !== null;
  if (note.trashedAt !== null) return false;
  switch (view.type) {
    case 'pinned':
      return note.pinned;
    case 'folder':
      return note.folderId === view.id;
    case 'tag':
      return hasTag(note, view.tag);
    default:
      return true;
  }
}

const byDate = (a: Note, b: Note) => b.updatedAt - a.updatedAt;

const COMPARE: Record<Sort, (a: Note, b: Note) => number> = {
  updated: byDate,
  created: (a, b) => b.createdAt - a.createdAt,
  title: (a, b) => collator.compare(displayTitle(a.title), displayTitle(b.title)) || byDate(a, b),
};

export function listNotes(
  notes: readonly Note[],
  view: View,
  sort: Sort,
  query: Query | null = null,
): Note[] {
  const found = notes.filter((note) => isInView(note, view) && (!query || matches(note, query)));
  if (view.type === 'trash') {
    return found.sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0));
  }
  return found.sort((a, b) => {
    // A hit in the title is most likely what someone is looking for.
    if (query) return Number(inTitle(b, query)) - Number(inTitle(a, query)) || COMPARE[sort](a, b);
    return Number(b.pinned) - Number(a.pinned) || COMPARE[sort](a, b);
  });
}

/* ---------------------------------------------------------------- search */

/** Finds "café" with "cafe" and the other way round. */
const VARIANTS = [
  'aàáâãäåāăą',
  'cçćč',
  'dďđ',
  'eèéêëēėęě',
  'gğ',
  'iìíîïīįıİ',
  'lł',
  'nñńň',
  'oòóôõöøō',
  'rř',
  'sśšş',
  'tťţ',
  'uùúûüūůű',
  'yýÿ',
  'zźżž',
];

export interface Query {
  terms: RegExp[];
  /** Finds every place where any of the terms occurs. */
  any: RegExp;
}

function toPattern(term: string): string {
  return [...term.normalize('NFC')]
    .map((char) => {
      const variants = VARIANTS.find(
        (group) => group.includes(char) || group.includes(char.toLowerCase()),
      );
      // An accent can also be a character of its own that follows the letter.
      if (variants) return `[${variants}]\\p{M}*`;
      return char.replace(/[\\^$.*+?()[\]{}|]/, '\\$&');
    })
    .join('');
}

/** Every word has to occur somewhere in the note, in any order. */
export function parseQuery(text: string): Query | null {
  const patterns = text.trim().split(/\s+/).filter(Boolean).map(toPattern);
  if (!patterns.length) return null;
  return {
    terms: patterns.map((pattern) => new RegExp(pattern, 'iu')),
    any: new RegExp(patterns.toSorted((a, b) => b.length - a.length).join('|'), 'giu'),
  };
}

const matches = (note: Note, { terms }: Query): boolean =>
  terms.every((term) => term.test(note.title) || term.test(note.content));

const inTitle = (note: Note, { terms }: Query): boolean =>
  terms.every((term) => term.test(note.title));

export interface Piece {
  text: string;
  isHit: boolean;
}

/** Splits a text at the places a search found. */
export function markHits(text: string, query: Query | null): Piece[] {
  if (!query) return [{ text, isHit: false }];
  const pieces: Piece[] = [];
  let end = 0;
  for (const { 0: hit, index } of text.matchAll(query.any)) {
    if (index > end) pieces.push({ text: text.slice(end, index), isHit: false });
    pieces.push({ text: hit, isHit: true });
    end = index + hit.length;
  }
  if (end < text.length) pieces.push({ text: text.slice(end), isHit: false });
  return pieces;
}

/** The part of a note to show in the list: its beginning, or the first place a search found. */
export function snippetOf(note: Note, query: Query | null): string {
  const { snippet } = noteMeta(note);
  if (!query) return snippet;
  const shown = snippet.slice(0, 100);
  if (query.terms.some((term) => term.test(shown))) return snippet;
  const text = plainText(splitFrontMatter(note.content).body);
  const at = text.search(new RegExp(query.any.source, 'iu'));
  if (at < 0) return snippet;
  const start = at < 40 ? 0 : text.lastIndexOf(' ', at - 30) + 1;
  return (start > 0 ? '…' : '') + text.slice(start, start + 220);
}

/* ---------------------------------------------------------------- titles */

/** For notes that never got a title: their first line. */
export function titleFromContent(content: string): string {
  for (const line of splitFrontMatter(content).body.split('\n')) {
    const text = plainText(line);
    if (!text) continue;
    if (text.length <= 80) return text;
    const cut = text.slice(0, 80);
    return `${cut.slice(0, Math.max(40, cut.lastIndexOf(' ')))}…`;
  }
  return '';
}

/* ----------------------------------------------------------------- dates */

const DAY = 24 * 60 * 60 * 1000;
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' });

/** Short, and more precise the more recent it is. */
export function formatDate(at: number, now = Date.now()): string {
  const age = now - at;
  if (age < 60_000) return 'Just now';
  if (age < 60 * 60_000) return `${Math.floor(age / 60_000)} min ago`;
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (at >= midnight) return time.format(at);
  if (at >= midnight - DAY) return 'Yesterday';
  if (at >= midnight - 6 * DAY) return weekday.format(at);
  const isThisYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return (isThisYear ? day : date).format(at);
}

export const formatFullDate = (at: number): string => full.format(at);
