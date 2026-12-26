import { createHash, randomBytes } from 'node:crypto';
import { expect, test } from 'vitest';
import { md5, md5OfFile } from '../../src/sync/md5.ts';

test('gives the same checksum as everyone else', () => {
  expect(md5('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
  const expected = (text: string) => createHash('md5').update(text).digest('hex');
  // Around the end of a block, everything depends on the length.
  for (let length = 0; length < 200; length++) {
    const text = 'ab\u00e4\u20ac🍏'.repeat(40).slice(0, length).toWellFormed();
    expect(md5(text), `${length} characters`).toBe(expected(text));
  }
  const long = 'A line of text\n'.repeat(100_000);
  expect(md5(long)).toBe(expected(long));
});

test('also for files, which are read in slices', async () => {
  const slice = 2 ** 20;
  for (const size of [0, 1, 55, 56, 63, 64, 65, slice - 1, slice, slice + 1, 2 * slice + 63]) {
    const data = new Uint8Array(randomBytes(size));
    const expected = createHash('md5').update(data).digest('hex');
    expect(await md5OfFile(data), `${size} bytes`).toBe(expected);
    expect(md5(data), `${size} bytes`).toBe(expected);
  }
});
