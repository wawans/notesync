import { type Item, isAttachment } from './types.ts';

export const UNTITLED = 'Untitled';

const MARKDOWN_EXTENSION = /\.(md|markdown|mdown|mkd|txt)$/i;

/** Titles are single-line: they double as file names. */
export function cleanTitle(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export function displayTitle(title: string): string {
  return title.trim() || UNTITLED;
}

export function fileNameFor(title: string): string {
  return `${displayTitle(title)}.md`;
}

/** The name of the file that belongs to a note or an attachment. */
export function fileNameOf(item: Item): string {
  return isAttachment(item) ? displayTitle(item.title) : fileNameFor(item.title);
}

/** macOS likes to write "é" as two characters. That looks the same, but is not equal. */
export function attachmentTitle(fileName: string): string {
  return displayTitle(cleanTitle(fileName.normalize('NFC')));
}

export function titleFromFileName(name: string): string {
  return displayTitle(name.normalize('NFC').replace(MARKDOWN_EXTENSION, ''));
}

/** The part after the last dot, in lower case. */
export function extensionOf(fileName: string): string {
  return /[^.]\.([^./\\\s]+)$/.exec(fileName)?.[1]?.toLowerCase() ?? '';
}

/** Makes a title safe as a file name on Windows, macOS and Linux. Drive itself has no limits. */
export function diskName(title: string): string {
  const safe = displayTitle(title)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what we strip
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '-')
    .replace(/[. ]+$/, '')
    .slice(0, 120);
  return safe || UNTITLED;
}
