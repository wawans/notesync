import { slugify } from '../markdown/links.ts';
import { withoutCode } from '../markdown/source.ts';
import { tidyDocument } from './layout.ts';

// Google Docs can write its own documents as Markdown. This makes a note of what it writes.

/** A picture in a document. */
export interface DocumentPicture {
  /** What the text calls it, such as "image1". */
  label: string;
  type: string;
  data: ArrayBuffer;
}

const PICTURE = /^\[([^[\]]+)\]: <data:(image\/[\w.+-]+);base64,$/;

/** The pictures are at the end of the text, each in one long line. */
function readPicture(line: string): DocumentPicture | null {
  const start = line.indexOf(',') + 1;
  const [, label = '', type = ''] = PICTURE.exec(line.slice(0, start)) ?? [];
  if (!label || !line.endsWith('>')) return null;
  try {
    const characters = atob(line.slice(start, -1));
    const data = Uint8Array.from(characters, (character) => character.charCodeAt(0));
    return { label, type, data: data.buffer };
  } catch {
    return null;
  }
}

/** Takes the pictures out of what Google has written. */
export function takePictures(exported: string): { text: string; pictures: DocumentPicture[] } {
  const pictures: DocumentPicture[] = [];
  const lines = exported.split('\n').filter((line) => {
    const picture = line.startsWith('[') ? readPicture(line) : null;
    if (picture) pictures.push(picture);
    return !picture;
  });
  return { text: lines.join('\n'), pictures };
}

/** Puts pieces of a text in place of others. */
function replaceAt(text: string, changes: { from: number; to: number; by: string }[]): string {
  let result = '';
  let done = 0;
  for (const { from, to, by } of changes) {
    result += text.slice(done, from) + by;
    done = to;
  }
  return result + text.slice(done);
}

/** What Google writes in a way that would mean something else in a note. */
function mendLines(text: string): string {
  const known = withoutCode(text).split('\n');
  const lines: string[] = [];
  text.split('\n').forEach((line, i) => {
    // Code has nothing but zeros here.
    if (!line || !known[i]?.replaceAll('\0', '')) {
      lines.push(line);
    } else if (/^(?:#{1,6} )?---\s*$/.test(line)) {
      // A line across the page, which would turn the text right above it into a heading.
      if (lines.at(-1)?.trim()) lines.push('');
      lines.push('---');
    } else {
      // Empty paragraphs can have a space in them, and headings have a name for links to them.
      lines.push(line.trim() && line.replace(/^(#{1,6} .*?)\s*\{#[^{}]*\}\s*$/, '$1'));
    }
  });
  return lines.join('\n');
}

const INSIDE = /\[([^[\]\n]*)\]\(#([^\s()]*)\)/g;

/** Links to headings go by names here that nobody else would give them. */
function mendAnchors(text: string): string {
  const matches = [...withoutCode(text).matchAll(INSIDE)];
  return replaceAt(
    text,
    matches.map(({ index: from, 0: all, 1: label = '' }) => {
      const to = from + all.length;
      const end = from + 1 + label.length;
      // The table of contents has the number of the page in it.
      const shown = text.slice(from + 1, end).replace(/\t\d+(?=\**$)/, '');
      const anchor = text.slice(end + '](#'.length, to - 1);
      // Nothing in the text says where a bookmark was.
      const isLost = /^(?:bookmark|heading)=/.test(anchor);
      return { from, to, by: isLost ? shown : `[${shown}](#${slugify(anchor)})` };
    }),
  );
}

const SHOWN = /!\[([^[\]]*)\]\[([^[\]\n]+)\]/g;

/** `addresses` says where the picture with a label is now. */
function showPictures(text: string, addresses: ReadonlyMap<string, string>): string {
  const changes = [...withoutCode(text).matchAll(SHOWN)].flatMap((match) => {
    const { index, 0: all, 1: alt = '', 2: label = '' } = match;
    const address = addresses.get(label);
    const from = index + '!['.length + alt.length + ']'.length;
    return address === undefined ? [] : [{ from, to: index + all.length, by: `(${address})` }];
  });
  return replaceAt(text, changes);
}

/** Makes a note of the text without its pictures. */
export function noteFromDocument(text: string, addresses: ReadonlyMap<string, string>): string {
  return tidyDocument(mendAnchors(mendLines(showPictures(text, addresses)))).trim();
}
