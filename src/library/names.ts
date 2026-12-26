import { type Item, isAttachment } from './types.ts';

export const UNTITLED = 'Untitled';

const MARKDOWN_EXTENSION = /\.(md|markdown|mdown|mkd|txt)$/i;

/** Titles are single-line: they double as file names. */
export function cleanTitle(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

/**
 * The same for a name that comes from somewhere else, where links use it already. macOS likes to
 * write "é" as two characters, which looks the same, but is not equal. Everything else that can be
 * in one line stays, such as the narrow space in the names of its screenshots.
 */
export function cleanName(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, ' ')
    .trim();
}

export function displayTitle(title: string): string {
  return title.trim() || UNTITLED;
}

/** "Plan (conflict 2026-03-01 14.30)". Without a colon, which not every disk allows in names. */
export function stampedTitle(title: string, word: string, at: number): string {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, '0');
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return `${displayTitle(title)} (${word} ${day} ${two(date.getHours())}.${two(date.getMinutes())})`;
}

export function fileNameFor(title: string): string {
  return `${displayTitle(title)}.md`;
}

/** The name of the file that belongs to a note or an attachment. */
export function fileNameOf(item: Item): string {
  return isAttachment(item) ? displayTitle(item.title) : fileNameFor(item.title);
}

/** The same for a file that has a name already. Whatever its ending is, others rely on it. */
export function renamed(item: Item, before: string): string {
  if (isAttachment(item)) return fileNameOf(item);
  return displayTitle(item.title) + (MARKDOWN_EXTENSION.exec(before)?.[0] ?? '');
}

export function attachmentTitle(fileName: string): string {
  return displayTitle(cleanName(fileName));
}

export function titleFromFileName(name: string): string {
  return displayTitle(cleanName(name).replace(MARKDOWN_EXTENSION, ''));
}

/** The part after the last dot, in lower case. */
export function extensionOf(fileName: string): string {
  return /[^.]\.([^./\\\s]+)$/.exec(fileName)?.[1]?.toLowerCase() ?? '';
}

/** Without what Windows, macOS or Linux don't allow in names. Drive itself has no limits. */
const safeName = (name: string): string =>
  displayTitle(name)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what we strip
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '-')
    .replace(/[. ]+$/, '');

/** The same for two names that no other app can tell apart. A slash would divide a name in two. */
export const exactKey = (name: string): string =>
  cleanName(name).replaceAll('/', '-').toLowerCase();

/** The same for two names that can't be in one folder on many computers, or that look the same. */
export const nameKey = (name: string): string =>
  cleanTitle(safeName(name)).normalize('NFC').toLowerCase();

/** Most disks allow 255 bytes. This leaves room for ".md" and for a number. */
const LONGEST_NAME = 240;
const bytesIn = (text: string): number => new TextEncoder().encode(text).length;

/** Makes a title safe as a file name. */
export function diskName(title: string): string {
  const name = safeName(title) || UNTITLED;
  let room = LONGEST_NAME;
  if (bytesIn(name) <= room) return name;
  const ending = /\.\w{1,8}$/.exec(name)?.[0] ?? '';
  room -= ending.length;
  let stem = '';
  for (const character of name.slice(0, name.length - ending.length)) {
    room -= bytesIn(character);
    if (room < 0) break;
    stem += character;
  }
  return stem.trimEnd() + ending;
}
