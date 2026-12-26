/** How a program has put a text into a file. It says nothing about the text, but others may care. */
export interface TextStyle {
  /** Lines end the way they do on Windows. */
  hasCrlf?: boolean;
  /** An invisible mark at the start says that this is Unicode. */
  hasBom?: boolean;
}

const BOM = '\ufeff';
const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function decode(data: Uint8Array): string {
  const start = ((data[0] ?? 0) << 8) | (data[1] ?? 0);
  if (start === 0xfffe) return new TextDecoder('utf-16le', { ignoreBOM: true }).decode(data);
  if (start === 0xfeff) return new TextDecoder('utf-16be', { ignoreBOM: true }).decode(data);
  try {
    return strictUtf8.decode(data);
  } catch {
    // Most likely it is from an old program on Windows. Nothing gets lost this way in any case.
    return new TextDecoder('windows-1252').decode(data);
  }
}

/** Takes the text out of a file, with "\n" at the end of each line, and says how it was written. */
export function decodeText(data: Uint8Array): { text: string; style: TextStyle } {
  const raw = decode(data);
  const style: TextStyle = {};
  if (raw.startsWith(BOM)) style.hasBom = true;
  // If only some lines end that way, nobody can tell later which ones.
  if (raw.includes('\r\n') && !/(?:^|[^\r])\n|\r(?!\n)/.test(raw)) style.hasCrlf = true;
  const text = (style.hasBom ? raw.slice(1) : raw).replace(/\r\n?/g, '\n');
  return { text, style };
}

/** The other way round. What comes out is always UTF-8. */
export function encodeText(text: string, { hasCrlf, hasBom }: TextStyle = {}): string {
  return (hasBom ? BOM : '') + (hasCrlf ? text.replaceAll('\n', '\r\n') : text);
}
