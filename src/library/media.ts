import { extensionOf } from './names.ts';
import type { Attachment } from './types.ts';

/** What the app can do with a file. */
export type MediaKind = 'picture' | 'sound' | 'video' | 'pdf' | 'text' | 'other';

const KINDS: Record<string, string> = {
  apng: 'image/apng',
  avif: 'image/avif',
  bmp: 'image/bmp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  ico: 'image/x-icon',
  jfif: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  svg: 'image/svg+xml',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  webp: 'image/webp',
  '3gp': 'video/3gpp',
  aac: 'audio/aac',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  oga: 'audio/ogg',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  m4v: 'video/mp4',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
  mp4: 'video/mp4',
  ogv: 'video/ogg',
  webm: 'video/webm',
  pdf: 'application/pdf',
  csv: 'text/csv',
  json: 'application/json',
  txt: 'text/plain',
};

/** The type of a file. The ending decides, because browsers and Drive often have no idea. */
export const typeOf = (name: string, given = ''): string =>
  KINDS[extensionOf(name)] ?? (given || 'application/octet-stream');

export function kindOf({ title, type }: Pick<Attachment, 'title' | 'type'>): MediaKind {
  const actual = typeOf(title, type);
  if (actual.startsWith('image/')) return 'picture';
  if (actual.startsWith('audio/')) return 'sound';
  if (actual.startsWith('video/')) return 'video';
  if (actual === 'application/pdf') return 'pdf';
  return actual === 'text/plain' ? 'text' : 'other';
}

const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'];

export function formatSize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  const maximumFractionDigits = unit > 1 && value < 10 ? 1 : 0;
  return new Intl.NumberFormat(undefined, {
    style: 'unit',
    unit: units[unit],
    unitDisplay: unit ? 'short' : 'long',
    maximumFractionDigits,
  }).format(value);
}

const WORDS: Record<MediaKind, string> = {
  picture: 'picture',
  sound: 'sound',
  video: 'video',
  pdf: 'PDF',
  text: 'text',
  other: 'file',
};

/** Something like "PNG picture, 1.2 MB". */
export function describeFile(file: Pick<Attachment, 'title' | 'type' | 'size'>): string {
  const kind = kindOf(file);
  const ending = extensionOf(file.title).toUpperCase();
  const name = kind === 'pdf' || !ending || ending.length > 5 ? '' : `${ending} `;
  return `${name}${WORDS[kind]}, ${formatSize(file.size)}`;
}
