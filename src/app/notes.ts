import { displayTitle } from '@/library/names.ts';
import {
  type Folder,
  type Id,
  type Item,
  isAttachment,
  isOutside,
  type Note,
} from '@/library/types.ts';
import { noteMeta, plainText, tagKey } from '@/markdown/meta.ts';
import { splitFrontMatter } from '@/markdown/source.ts';
import type { Sort } from './preferences.ts';
import type { View } from './route.ts';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/* --------------------------------------------------------------- folders */

export interface FolderNode {
  folder: Folder;
  children: FolderNode[];
  /** Notes and files directly inside, without the trash. */
  count: number;
}

export function buildFolderTree(folders: readonly Folder[], items: readonly Item[]): FolderNode[] {
  const counts = new Map<Id, number>();
  for (const { folderId, trashedAt } of items) {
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

export function isInView(item: Item, view: View): boolean {
  if (view.type === 'trash') return item.trashedAt !== null;
  if (item.trashedAt !== null) return false;
  switch (view.type) {
    case 'folder':
      return item.folderId === view.id;
    case 'files':
      return isAttachment(item);
    case 'outside':
      return isOutside(item);
    case 'pinned':
      return !isAttachment(item) && item.pinned;
    case 'tag':
      return !isAttachment(item) && hasTag(item, view.tag);
    default:
      return !isAttachment(item);
  }
}

/** When something was edited or, if it came from elsewhere, when it was added. */
export const latestDate = (item: Item): number =>
  isAttachment(item) ? Math.max(item.createdAt, item.updatedAt) : item.updatedAt;

const byDate = (a: Item, b: Item) => latestDate(b) - latestDate(a);

const COMPARE: Record<Sort, (a: Item, b: Item) => number> = {
  updated: byDate,
  created: (a, b) => b.createdAt - a.createdAt,
  title: (a, b) => collator.compare(displayTitle(a.title), displayTitle(b.title)) || byDate(a, b),
};

/** What a view shows, in this order. Searching everywhere also finds files, by their name. */
export function listItems(
  items: readonly Item[],
  view: View,
  sort: Sort,
  query: Query | null = null,
): Item[] {
  const isEverywhere = view.type === 'all' && query !== null;
  const found = items.filter((item) => {
    const isShown = isEverywhere ? item.trashedAt === null : isInView(item, view);
    return isShown && (!query || matches(item, query));
  });
  if (view.type === 'trash') {
    return found.sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0));
  }
  return found.sort((a, b) => {
    const kind = Number(isAttachment(a)) - Number(isAttachment(b));
    if (kind !== 0) return kind;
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

const matches = (item: Item, { terms }: Query): boolean =>
  terms.every((term) => term.test(item.title) || (!isAttachment(item) && term.test(item.content)));

const inTitle = ({ title }: Item, { terms }: Query): boolean =>
  terms.every((term) => term.test(title));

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
const longDay = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long' });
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
export const formatTime = (at: number): string => time.format(at);

/** For headings over what happened on a day. */
export function formatDay(at: number, now = Date.now()): string {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (at >= midnight) return 'Today';
  if (at >= midnight - DAY) return 'Yesterday';
  const isThisYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return (isThisYear ? longDay : date).format(at);
}
