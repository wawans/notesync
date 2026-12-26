/**
 * Reads and writes zip archives piece by piece. With many pictures in it, an archive can be larger
 * than the memory of a phone, so it is never there as a whole.
 */

/** Every part of an archive starts with one of these numbers. */
const FILE = 0x04034b50;
const LISTED_FILE = 0x02014b50;
const END = 0x06054b50;
const LARGE_END = 0x06064b50;
const PLACE_OF_LARGE_END = 0x07064b50;

const FILE_SIZE = 30;
const LISTED_FILE_SIZE = 46;
const END_SIZE = 22;
const PLACE_SIZE = 20;
const LARGE_END_SIZE = 56;

/** The highest numbers that fit into two and four bytes. They say: too large, look elsewhere. */
const MAX_16 = 0xffff;
const MAX_32 = 0xffffffff;

const IS_ENCRYPTED = 1;
const IS_UTF_8 = 1 << 11;
const DEFLATED = 8;

/** Optional details of a file */
const LARGE_SIZES = 0x0001;
const EXACT_TIME = 0x5455;
const UTF_8_NAME = 0x7075;

type Bytes = Uint8Array<ArrayBuffer>;

/** For every value of a byte with no, one, two and three bytes behind it. */
const CRC = new Int32Array(4 * 256);
for (let i = 0; i < CRC.length; i++) {
  let value = i < 256 ? i : (CRC[i - 256] as number);
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  CRC[i] = value;
}

/** Takes four bytes at once. One after the other would be too slow for videos. */
function crc32(data: Uint8Array): number {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let crc = -1;
  let at = 0;
  for (; at + 4 <= data.length; at += 4) {
    crc ^= view.getInt32(at, true);
    crc =
      (CRC[768 + (crc & 255)] as number) ^
      (CRC[512 + ((crc >>> 8) & 255)] as number) ^
      (CRC[256 + ((crc >>> 16) & 255)] as number) ^
      (CRC[crc >>> 24] as number);
  }
  for (; at < data.length; at++) {
    crc = (crc >>> 8) ^ (CRC[(crc ^ view.getUint8(at)) & 255] as number);
  }
  return ~crc >>> 0;
}

async function convert(data: Bytes, by: GenericTransformStream): Promise<Bytes> {
  const stream = new Response(data).body?.pipeThrough(by);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/* ------------------------------------------------------------------ read */

export interface ZipEntry {
  /** Folders and name, separated by slashes. A folder has one at the end, too. */
  path: string;
  size: number;
  modifiedAt: number;
  /** Rejects if the data is damaged or needs a password. */
  read(): Promise<Bytes>;
}

const viewOf = async (file: Blob, from: number, to: number): Promise<DataView> =>
  new DataView(await file.slice(from, to).arrayBuffer());

/** Finds the list of all files. `shift` is the size of whatever was put in front of the archive. */
async function findList(file: Blob): Promise<{ list: DataView; shift: number }> {
  const start = Math.max(0, file.size - END_SIZE - MAX_16);
  const tail = await viewOf(file, start, file.size);
  let at = tail.byteLength - END_SIZE;
  while (at >= 0 && tail.getUint32(at, true) !== END) at--;
  if (at < 0) throw new Error('This is not a zip archive');

  let end = start + at;
  let size = tail.getUint32(at + 12, true);
  let from = tail.getUint32(at + 16, true);
  if (at >= PLACE_SIZE && tail.getUint32(at - PLACE_SIZE, true) === PLACE_OF_LARGE_END) {
    end = Number(tail.getBigUint64(at - PLACE_SIZE + 8, true));
    const large = await viewOf(file, end, end + LARGE_END_SIZE);
    if (large.getUint32(0, true) !== LARGE_END) throw new Error('This archive is damaged');
    size = Number(large.getBigUint64(40, true));
    from = Number(large.getBigUint64(48, true));
  }
  const shift = end - size - from;
  if (shift < 0) throw new Error('A part of this archive is missing');
  return { list: await viewOf(file, end - size, end), shift };
}

function detailsIn(view: DataView): Map<number, DataView> {
  const details = new Map<number, DataView>();
  for (let at = 0; at + 4 <= view.byteLength; ) {
    const size = Math.min(view.getUint16(at + 2, true), view.byteLength - at - 4);
    const detail = new DataView(view.buffer, view.byteOffset + at + 4, size);
    details.set(view.getUint16(at, true), detail);
    at += 4 + size;
  }
  return details;
}

/** What stands for the bytes from 128 on, in names from before Unicode. */
const OLD_LETTERS =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Not every program that uses UTF-8 for names says so, for example the one of macOS. */
function readName(name: Uint8Array, better: DataView | undefined): string {
  try {
    const isRight = better && better.getUint32(1, true) === crc32(name);
    return utf8.decode(
      isRight ? new Uint8Array(better.buffer, better.byteOffset + 5, better.byteLength - 5) : name,
    );
  } catch {
    return Array.from(name, (byte) =>
      byte < 128 ? String.fromCharCode(byte) : OLD_LETTERS[byte - 128],
    ).join('');
  }
}

function readTime(date: number, time: number, exact: DataView | undefined): number {
  if (exact && exact.byteLength >= 5 && exact.getUint8(0) & 1)
    return exact.getInt32(1, true) * 1000;
  const [year, month, day] = [1980 + (date >> 9), ((date >> 5) & 15) - 1, date & 31];
  return new Date(year, month, day, time >> 11, (time >> 5) & 63, (time & 31) * 2).getTime();
}

/** Lists what is in an archive. Nothing is read or unpacked before someone asks for it. */
export async function readZip(file: Blob): Promise<ZipEntry[]> {
  const { list, shift } = await findList(file);
  const entries: ZipEntry[] = [];
  for (let at = 0; at + LISTED_FILE_SIZE <= list.byteLength; ) {
    const start = at;
    const short = (offset: number) => list.getUint16(start + offset, true);
    const long = (offset: number) => list.getUint32(start + offset, true);
    if (long(0) !== LISTED_FILE) break;
    const [flags, method, time, date, crc] = [short(8), short(10), short(12), short(14), long(16)];
    const [nameSize, detailSize, commentSize] = [short(28), short(30), short(32)];
    const name = new Uint8Array(list.buffer, start + LISTED_FILE_SIZE, nameSize);
    const details = detailsIn(
      new DataView(list.buffer, start + LISTED_FILE_SIZE + nameSize, detailSize),
    );
    at += LISTED_FILE_SIZE + nameSize + detailSize + commentSize;
    const path = readName(name, details.get(UTF_8_NAME));
    const isFromWindows = short(4) >> 8 === 0;

    const large = details.get(LARGE_SIZES);
    let taken = 0;
    const real = (value: number): number => {
      if (value !== MAX_32 || !large || taken + 8 > large.byteLength) return value;
      taken += 8;
      return Number(large.getBigUint64(taken - 8, true));
    };
    const size = real(long(24));
    const packedSize = real(long(20));
    const place = real(long(42)) + shift;

    const read = async (): Promise<Bytes> => {
      if (flags & IS_ENCRYPTED) throw new Error('This file needs a password');
      const header = await viewOf(file, place, place + FILE_SIZE);
      if (header.getUint32(0, true) !== FILE) throw new Error('This file is missing');
      const from = place + FILE_SIZE + header.getUint16(26, true) + header.getUint16(28, true);
      const packed = new Uint8Array(await file.slice(from, from + packedSize).arrayBuffer());
      if (method !== 0 && method !== DEFLATED) throw new Error('This file is packed in a rare way');
      const data = method ? await convert(packed, new DecompressionStream('deflate-raw')) : packed;
      if (data.length !== size || crc32(data) !== crc) throw new Error('This file is damaged');
      return data;
    };
    entries.push({
      // Some programs there use the wrong slash, which can't be in a name.
      path: isFromWindows ? path.replaceAll('\\', '/') : path,
      size,
      modifiedAt: readTime(date, time, details.get(EXACT_TIME)),
      read,
    });
  }
  return entries;
}

/* ----------------------------------------------------------------- write */

type Field = [value: number, size: 1 | 2 | 4 | 8];

/** Puts numbers next to each other, each with a fixed number of bytes. */
function pack(...fields: Field[]): Bytes {
  const view = new DataView(new ArrayBuffer(fields.reduce((sum, [, size]) => sum + size, 0)));
  let at = 0;
  for (const [value, size] of fields) {
    if (size === 1) view.setUint8(at, value);
    else if (size === 2) view.setUint16(at, value, true);
    else if (size === 4) view.setUint32(at, value, true);
    else view.setBigUint64(at, BigInt(value), true);
    at += size;
  }
  return new Uint8Array(view.buffer);
}

const sizeOf = (pieces: readonly Bytes[]): number =>
  pieces.reduce((sum, { length }) => sum + length, 0);

/** The format can't express anything earlier. */
const EARLIEST = new Date(1980, 0, 2).getTime();
/** What is collected before it is handed over to the browser, which can move it to the disk. */
const PART_SIZE = 8 * 2 ** 20;

export class ZipWriter {
  readonly #parts: Blob[] = [];
  #waiting: Bytes[] = [];
  #waitingSize = 0;
  readonly #list: Bytes[] = [];
  #count = 0;
  #size: number;

  /** Places are counted from the start of the file, in case there is something else in front. */
  constructor(start = 0) {
    this.#size = start;
  }

  /** The path of a folder ends with a slash. `isPacked` is a waste of time for most pictures. */
  async add(path: string, data: Bytes, modifiedAt: number, isPacked: boolean): Promise<void> {
    const packed = isPacked ? await convert(data, new CompressionStream('deflate-raw')) : data;
    const isSmaller = packed.length < data.length;
    const body = isSmaller ? packed : data;
    const name = new TextEncoder().encode(path) as Bytes;
    const at = new Date(Math.max(modifiedAt, EARLIEST));
    const exactTime = pack([EXACT_TIME, 2], [5, 2], [1, 1], [Math.floor(at.getTime() / 1000), 4]);
    const about: Field[] = [
      [IS_UTF_8, 2],
      [isSmaller ? DEFLATED : 0, 2],
      [(at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1), 2],
      [((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(), 2],
      [crc32(data), 4],
      [body.length, 4],
      [data.length, 4],
      [name.length, 2],
    ];

    const place = this.#size;
    const isFar = place >= MAX_32;
    const farPlace = isFar ? pack([LARGE_SIZES, 2], [8, 2], [place, 8]) : pack();
    const version: Field = [isFar ? 45 : 20, 2];
    const listed = pack(
      [LISTED_FILE, 4],
      version,
      version,
      ...about,
      [exactTime.length + farPlace.length, 2],
      // No comment, on the first disk, and nothing special about it.
      [0, 2],
      [0, 2],
      [0, 2],
      [path.endsWith('/') ? 16 : 0, 4],
      [isFar ? MAX_32 : place, 4],
    );
    this.#list.push(listed, name, exactTime, farPlace);
    this.#count++;
    this.#write(pack([FILE, 4], [20, 2], ...about, [exactTime.length, 2]), name, exactTime, body);
  }

  #write(...pieces: Bytes[]): void {
    this.#waiting.push(...pieces);
    this.#waitingSize += sizeOf(pieces);
    this.#size += sizeOf(pieces);
    if (this.#waitingSize < PART_SIZE) return;
    this.#parts.push(new Blob(this.#waiting));
    this.#waiting = [];
    this.#waitingSize = 0;
  }

  finish(): Blob {
    const [count, place, size] = [this.#count, this.#size, sizeOf(this.#list)];
    const end = [
      pack(
        [END, 4],
        [0, 2],
        [0, 2],
        [Math.min(count, MAX_16), 2],
        [Math.min(count, MAX_16), 2],
        [Math.min(size, MAX_32), 4],
        [Math.min(place, MAX_32), 4],
        [0, 2],
      ),
    ];
    if (count >= MAX_16 || place >= MAX_32) {
      end.unshift(
        pack(
          [LARGE_END, 4],
          [LARGE_END_SIZE - 12, 8],
          [45, 2],
          [45, 2],
          [0, 4],
          [0, 4],
          [count, 8],
          [count, 8],
          [size, 8],
          [place, 8],
        ),
        pack([PLACE_OF_LARGE_END, 4], [0, 4], [place + size, 8], [1, 4]),
      );
    }
    const type = 'application/zip';
    return new Blob([...this.#parts, ...this.#waiting, ...this.#list, ...end], { type });
  }
}
