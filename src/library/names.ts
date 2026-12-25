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

export function titleFromFileName(name: string): string {
  // macOS likes to write "é" as two characters. That looks the same, but is not equal.
  return name.normalize('NFC').replace(MARKDOWN_EXTENSION, '').trim() || UNTITLED;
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
