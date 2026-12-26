import { splitFrontMatter, withoutCode } from './source.ts';

/* ------------------------------------------------------------ [[links]] */

/** A link the way Obsidian and other apps for notes write it: "[[Folder/Note#Heading|text]]". */
export interface WikiLink {
  /** Behind the last bracket. */
  to: number;
  /** "![[…]]" shows what is there instead of a link to it. */
  isEmbed: boolean;
  /** Where the path stands in the text. */
  pathFrom: number;
  /** Empty for a place in the same note. */
  path: string;
  /** What follows after the first "#". */
  anchor: string;
  /** The text to show, if it is another one. For pictures it can be their size. */
  label: string | null;
}

// Shell scripts have "[[ -f file ]]", and "[[1]](address)" is an ordinary link. In tables, the bar
// needs a backslash.
const WIKI_LINK = /(!?)\[\[(?!\s)([^[\]\n|]*?)(?:\\?\|([^[\]\n]*))?\]\](?!\()/;
const WIKI_LINK_HERE = new RegExp(WIKI_LINK.source, 'y');
const WIKI_LINKS = new RegExp(WIKI_LINK.source, 'g');

function readWikiLink(match: RegExpExecArray): WikiLink | null {
  const [all, mark = '', target = '', label] = match;
  const hash = target.indexOf('#');
  const link: WikiLink = {
    to: match.index + all.length,
    isEmbed: mark !== '',
    pathFrom: match.index + mark.length + 2,
    path: (hash < 0 ? target : target.slice(0, hash)).trimEnd(),
    anchor: hash < 0 ? '' : target.slice(hash + 1).trim(),
    label: label?.trim() || null,
  };
  return link.path || link.anchor ? link : null;
}

/** The link that starts exactly at `pos`, or null. */
export function wikiLinkAt(text: string, pos: number): WikiLink | null {
  WIKI_LINK_HERE.lastIndex = pos;
  const match = WIKI_LINK_HERE.exec(text);
  return match && readWikiLink(match);
}

/** What a link shows: the text that was given, or something like "Note > Heading". */
export function wikiLinkText({ path, anchor, label }: WikiLink): string {
  const parts = [path, ...anchor.split('#').map((part) => part.replace(/^\^/, ''))];
  return label ?? parts.filter(Boolean).join(' > ');
}

/** Leaves only the text of such links, and nothing of pictures. */
export function withoutWikiLinks(text: string): string {
  if (!text.includes('[[')) return text;
  return text.replace(WIKI_LINKS, (all) => {
    const link = wikiLinkAt(all, 0);
    if (!link) return all;
    return link.isEmbed ? '' : wikiLinkText(link);
  });
}

/* ------------------------------------------------------------- addresses */

/** False for everything with a scheme, such as "https:". The rest leads to another note or file. */
export const isLocal = (address: string): boolean => !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(address);

/** Notes contain addresses with stray percent signs, which must not throw. */
export function decodeAddress(address: string): string {
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
}

/** Splits off what comes after "#" or "?". Only the first is of any use here. */
export function splitAddress(address: string): { path: string; anchor: string } {
  const end = address.search(/[?#]/);
  if (end < 0) return { path: address, anchor: '' };
  const hash = address.indexOf('#', end);
  return {
    path: address.slice(0, end),
    anchor: hash < 0 ? '' : decodeAddress(address.slice(hash + 1)),
  };
}

const encode = (character: string): string =>
  `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;

/** Replaces only what would end an address or mean something else. Letters stay readable. */
export const encodePath = (path: string): string => path.replace(/[ \t%()<>#?\\|"`[\]^]/g, encode);

/** The same for an address in angle brackets, which can have spaces. */
export const encodeInAngles = (path: string): string => path.replace(/[\t\n%<>#?\\]/g, encode);

/** The address that leads to the same place, so that there is only one kind of link to follow. */
export const wikiAddress = ({ path, anchor }: Pick<WikiLink, 'path' | 'anchor'>): string =>
  encodePath(path) + (anchor && `#${encodeURIComponent(anchor)}`);

/* ------------------------------------------------------------- all links */

/** A link to another note or file, or a picture. */
export interface FoundLink {
  /** Where the path stands, without anything that follows after a "#". */
  from: number;
  to: number;
  /** Written as "[[path]]", "(path)", "(<path>)" or `src="path"`. */
  style: 'wiki' | 'bare' | 'angle' | 'html';
  /** As in the names of folders and files, without percent signs and backslashes. */
  path: string;
}

const HAS_LINKS = /\[\[|\]\(|\]:|<(?:img|a|audio|video|source)\s/i;

/** One pair of brackets inside of the address is fine. */
const ADDRESS = '(?:<([^<>\\n]*)>|((?:[^\\s()<>]|\\([^\\s()]*\\))+))';
const INLINE = new RegExp(`\\]\\([ \\t]*\\n?[ \\t]*${ADDRESS}`, 'g');
const DEFINITION = new RegExp(`^[ >]*\\[(?!\\^)[^[\\]\\n]+\\]:[ \\t]*${ADDRESS}`, 'gm');
const HTML =
  /<(?:img|a|audio|video|source)\s(?:[^<>]*?\s)?(?:src|href)=(?:"([^"<>\n]*)"|'([^'<>\n]*)')/gi;

/** Where an address stands in a text, as it is written there. */
export interface FoundAddress {
  from: number;
  to: number;
  style: Exclude<FoundLink['style'], 'wiki'>;
}

/** The text with spaces instead of code, and where it starts below the properties at the top. */
function linksArea(content: string): { text: string; start: number } {
  const { body } = splitFrontMatter(content);
  const start = content.length - body.length;
  return { text: content.slice(0, start) + withoutCode(body), start };
}

/** Finds the addresses of all links and pictures, those on the web included. */
export function findAddresses(content: string, { text, start } = linksArea(content)) {
  const found: FoundAddress[] = [];
  const add = (end: number, length: number, style: FoundAddress['style']) =>
    found.push({ from: end - length, to: end, style });
  for (const pattern of [INLINE, DEFINITION]) {
    pattern.lastIndex = start;
    for (const { index, 0: all, 1: inside, 2: bare = '' } of text.matchAll(pattern)) {
      const end = index + all.length;
      if (inside === undefined) add(end, bare.length, 'bare');
      else add(end - 1, inside.length, 'angle');
    }
  }
  HTML.lastIndex = start;
  for (const { index, 0: all, 1: double, 2: single = '' } of text.matchAll(HTML)) {
    add(index + all.length - 1, (double ?? single).length, 'html');
  }
  return found.sort((a, b) => a.from - b.from);
}

/** The same scheme as GitHub, so that links to headings keep working elsewhere. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** What an address in Markdown means, without backslashes and percent signs. */
export const readAddress = (written: string): string =>
  decodeAddress(written.replace(/\\([!-/:-@[-`{-~])/g, '$1'));

/** Finds every link that leads to another note or file. Those to a place in the same note are none. */
export function findLinks(content: string): FoundLink[] {
  if (!HAS_LINKS.test(content)) return [];
  const area = linksArea(content);
  const links: FoundLink[] = [];
  // The properties at the top can have links of the first kind.
  for (const match of area.text.matchAll(WIKI_LINKS)) {
    const link = readWikiLink(match);
    if (!link?.path) continue;
    const { pathFrom: from, path } = link;
    const to = from + path.length;
    links.push({ from, to, style: 'wiki', path: content.slice(from, to) });
  }
  for (const { from, to, style } of findAddresses(content, area)) {
    const written = content.slice(from, to);
    const { path } = splitAddress(written);
    if (!path || !isLocal(written)) continue;
    const plain =
      style === 'html' ? decodeAddress(path.replaceAll('&amp;', '&')) : readAddress(path);
    links.push({ from, to: from + path.length, style, path: plain });
  }
  return links.sort((a, b) => a.from - b.from);
}
