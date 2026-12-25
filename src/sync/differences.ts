import { diffIndices } from 'node-diff3';

export interface Difference {
  /** Where it starts, before and after. */
  old: number;
  now: number;
  removed: number;
  added: number;
}

export function differences(before: readonly string[], after: readonly string[]): Difference[] {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  let end = 0;
  while (end < shorter - start && before.at(-1 - end) === after.at(-1 - end)) end++;
  const old = before.slice(start, before.length - end);
  const now = after.slice(start, after.length - end);
  if (old.length * now.length > 25_000_000) {
    return [{ old: start, now: start, removed: old.length, added: now.length }];
  }
  return diffIndices(old, now).map(({ buffer1, buffer2 }) => ({
    old: start + buffer1[0],
    now: start + buffer2[0],
    removed: buffer1[1],
    added: buffer2[1],
  }));
}
