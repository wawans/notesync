import { strFromU8, strToU8, unzipSync, Zip, ZipDeflate, ZipPassThrough, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { readZip, type ZipEntry, ZipWriter } from '@/app/zip.ts';

type Bytes = Uint8Array<ArrayBuffer>;

const bytes = (text: string) => strToU8(text) as Bytes;
const archive = (...parts: BlobPart[]) => new Blob(parts);
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

async function contentOf(entries: readonly ZipEntry[]): Promise<Record<string, string>> {
  const content: Record<string, string> = {};
  for (const entry of entries) content[entry.path] = strFromU8(await entry.read());
  return content;
}

const TEXT = 'The same words again and again. '.repeat(50);
const FILES = {
  'Vault/note.md': TEXT,
  'Vault/Bilder/größe 一.png': 'x',
  'Vault/empty.md': '',
};

describe('reading archives', () => {
  it('finds everything in them, packed or not', async () => {
    const files = Object.fromEntries(Object.entries(FILES).map(([k, v]) => [k, bytes(v)]));
    for (const level of [0, 9] as const) {
      const entries = await readZip(archive(zipSync(files, { level }) as Bytes));
      expect(await contentOf(entries)).toEqual(FILES);
      expect(entries.map(({ size }) => size)).toEqual([TEXT.length, 1, 0]);
    }
  });

  it('understands those that were written in one go, like the ones from macOS', async () => {
    // The size of each file stands behind it, and in the list at the end.
    const parts: Bytes[] = [];
    const zip = new Zip((_, part) => parts.push(part as Bytes));
    for (const [name, content] of Object.entries(FILES)) {
      const file = content.length > 10 ? new ZipDeflate(name) : new ZipPassThrough(name);
      zip.add(file);
      file.push(bytes(content), true);
    }
    zip.end();
    expect(await contentOf(await readZip(archive(...parts)))).toEqual(FILES);
  });

  it('copes with a comment and with something in front', async () => {
    const zip = zipSync({ 'a.md': bytes('text') }, { comment: 'Made at home' }) as Bytes;
    const entries = await readZip(archive('#!/bin/sh\nexit\n', zip));
    expect(await contentOf(entries)).toEqual({ 'a.md': 'text' });
  });

  it('knows when files were changed', async () => {
    const at = new Date(2024, 4, 6, 7, 8, 10).getTime();
    const zip = zipSync({ 'a.md': [bytes('text'), { mtime: at }] }) as Bytes;
    expect((await readZip(archive(zip)))[0]?.modifiedAt).toBe(at);
  });

  it('reads names from any program', async () => {
    const nameIn = async (change: (zip: DataView, listed: number) => void, name: string) => {
      const zip = zipSync({ [name]: bytes('text') }) as Bytes;
      const view = new DataView(zip.buffer, zip.byteOffset, zip.length);
      change(view, view.getUint32(zip.length - 6, true));
      return (await readZip(archive(zip)))[0]?.path;
    };
    const isUtf8 = 2 ** 11;
    const forget = (view: DataView, at: number) => {
      expect(view.getUint16(at + 8, true)).toBe(isUtf8);
      view.setUint16(at + 8, 0, true);
    };
    // Archives of macOS don't say that names are in UTF-8.
    expect(await nameIn(forget, 'Grün/Café.md')).toBe('Grün/Café.md');
    // The Explorer of Windows often uses the letters of MS-DOS.
    const old = await nameIn((view, at) => {
      view.setUint8(at + 46, 0x9a);
      view.setUint8(at + 47, 0x82);
    }, 'XX.md');
    expect(old).toBe('Üé.md');
    expect(await nameIn(() => {}, 'Vault\\note.md')).toBe('Vault/note.md');
    const onLinux = (view: DataView, at: number) => view.setUint8(at + 5, 3);
    expect(await nameIn(onLinux, 'a\\b.md')).toBe('a\\b.md');
  });

  it('never hands over anything that is damaged', async () => {
    const files = { 'a.md': bytes(TEXT), 'b.png': bytes('picture') };
    const zip = zipSync(files, { level: 0 }) as Bytes;
    zip[60] = (zip[60] ?? 0) ^ 1;
    const [a, b] = await readZip(archive(zip));
    await expect(a?.read()).rejects.toThrow('damaged');
    expect(strFromU8((await b?.read()) as Bytes)).toBe('picture');

    const packed = zipSync(files) as Bytes;
    packed.fill(255, 40, 50);
    await expect((await readZip(archive(packed)))[0]?.read()).rejects.toThrow();

    const locked = zipSync(files) as Bytes;
    const view = new DataView(locked.buffer, locked.byteOffset);
    const listed = view.getUint32(locked.length - 6, true);
    view.setUint16(listed + 8, 1, true);
    await expect((await readZip(archive(locked)))[0]?.read()).rejects.toThrow('password');
  });

  it('refuses what is no archive, and only half of one', async () => {
    await expect(readZip(archive('Not a zip archive, but quite a long text'))).rejects.toThrow();
    await expect(readZip(archive())).rejects.toThrow();
    const zip = zipSync({ 'a.md': bytes('text'), 'b.md': bytes(TEXT) }) as Bytes;
    await expect(readZip(archive(zip.subarray(0, 80)))).rejects.toThrow();
    await expect(readZip(archive(zip.subarray(80)))).rejects.toThrow('missing');
  });
});

describe('writing archives', () => {
  const at = new Date(2025, 11, 24, 18, 30, 7).getTime();

  it('writes what every program can read', async () => {
    const writer = new ZipWriter();
    await writer.add('Vault/Empty folder/', new Uint8Array(), at, false);
    for (const [path, content] of Object.entries(FILES)) {
      await writer.add(path, bytes(content), at, path.endsWith('.md'));
    }
    const blob = writer.finish();
    expect(blob.type).toBe('application/zip');
    const zip = await bytesOf(blob);
    expect(zip.length).toBeLessThan(TEXT.length);
    const files = unzipSync(zip);
    const all = { 'Vault/Empty folder/': '', ...FILES };
    expect(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strFromU8(v)]))).toEqual(
      all,
    );

    const entries = await readZip(blob);
    expect(await contentOf(entries)).toEqual(all);
    // Other programs have to do with even seconds.
    expect(entries.map(({ modifiedAt }) => modifiedAt)).toEqual(entries.map(() => at));
  });

  it('writes more files than the format was made for', { timeout: 30_000 }, async () => {
    const writer = new ZipWriter();
    const count = 2 ** 16 + 1;
    for (let i = 0; i < count; i++) await writer.add(`${i}.md`, bytes(String(i)), at, false);
    const blob = writer.finish();
    const entries = await readZip(blob);
    expect(entries).toHaveLength(count);
    expect(strFromU8((await entries.at(-1)?.read()) as Bytes)).toBe(String(count - 1));
    expect(Object.keys(unzipSync(await bytesOf(blob), { filter: () => true }))).toHaveLength(count);
  });

  it('can be larger than 4 GB', async () => {
    // Nobody has that much memory for a test. So most of it is only claimed to be there.
    const front = 5 * 2 ** 30;
    const writer = new ZipWriter(front);
    for (const name of ['a.md', 'b.md']) await writer.add(name, bytes(name), at, false);
    const end = writer.finish();
    const file = {
      size: front + end.size,
      slice: (from: number, to: number) => end.slice(from - front, to - front),
    } as Blob;
    expect(await contentOf(await readZip(file))).toEqual({ 'a.md': 'a.md', 'b.md': 'b.md' });
  });
});
