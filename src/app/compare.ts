import { type Difference, differences } from '@/sync/differences.ts';

/** A piece of a comparison. Everything but what was removed is in the new text. */
export type Part =
  | { type: 'same' | 'removed' | 'added'; text: string }
  /** Lines that are left out, because nothing near them is different. */
  | { type: 'gap'; lines: number };

/** How many lines without a difference are shown before and after one. */
const CONTEXT = 3;
/** Leaving out fewer would not save any space. */
const SMALLEST_GAP = 3;
/** Beyond that it would take too long to find out which lines belong together. */
const MOST_PAIRS = 100_000;

/** A line break that is missing at the very end is nothing to talk about. */
const splitLines = (text: string): string[] =>
  text.match(/[^\n]*\n|[^\n]+$/g)?.map((line) => (line.endsWith('\n') ? line : `${line}\n`)) ?? [];

const splitWords = (text: string): string[] =>
  text.match(/[\p{L}\p{M}\p{N}_]+|\s+|[^\p{L}\p{M}\p{N}_\s]/gu) ?? [];

/** What has to change in `before` to get `after`. Empty if they say the same. */
export function compareTexts(before: string, after: string): Part[] {
  const [old, now] = [splitLines(before), splitLines(after)];
  const found = differences(old, now);
  if (found.length === 0) return [];
  const parts: Part[] = [];
  const addSame = (lines: string[], head: number, tail: number) => {
    const gap = lines.length - head - tail;
    if (gap < SMALLEST_GAP) return parts.push({ type: 'same', text: lines.join('') });
    parts.push({ type: 'same', text: lines.slice(0, head).join('') });
    parts.push({ type: 'gap', lines: gap });
    parts.push({ type: 'same', text: lines.slice(head + gap).join('') });
  };

  let line = 0;
  for (const [index, each] of found.entries()) {
    addSame(now.slice(line, each.now), index === 0 ? 0 : CONTEXT, CONTEXT);
    line = each.now + each.added;
    parts.push(
      ...compareLines(old.slice(each.old, each.old + each.removed), now.slice(each.now, line)),
    );
  }
  addSame(now.slice(line), CONTEXT, 0);
  return parts.filter((part) => part.type === 'gap' || part.text);
}

/** Compares lines that belong together word by word. All others come and go as a whole. */
function compareLines(old: string[], now: string[]): Part[] {
  const parts: Part[] = [];
  let [from, to] = [0, 0];
  for (const [i, j] of [...pairUp(old, now), [old.length, now.length] as const]) {
    parts.push(
      { type: 'removed', text: old.slice(from, i).join('') },
      { type: 'added', text: now.slice(to, j).join('') },
    );
    if (i < old.length) parts.push(...compareWords(old[i] ?? '', now[j] ?? ''));
    [from, to] = [i + 1, j + 1];
  }
  return parts;
}

/** How often every word is in a line. */
function countWords(line: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const word of line.match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return counts;
}

const lengthOf = (words: Map<string, number>): number =>
  [...words].reduce((sum, [word, count]) => sum + word.length * count, 0);

/** Finds lines that are two versions of the same one. They have the same order on both sides. */
function pairUp(old: string[], now: string[]): [number, number][] {
  if (old.length * now.length > MOST_PAIRS) return [];
  const [ours, theirs] = [old, now].map((lines) =>
    lines.map((line) => {
      const words = countWords(line);
      return { words, length: lengthOf(words) };
    }),
  );
  /** The number of letters in words that both lines have, or 0 if that is not much. */
  const likeness = (i: number, j: number): number => {
    const [a, b] = [ours?.[i], theirs?.[j]];
    if (!a || !b) return 0;
    let common = 0;
    for (const [word, count] of a.words) {
      common += word.length * Math.min(count, b.words.get(word) ?? 0);
    }
    const [shorter, longer] = a.length < b.length ? [a.length, b.length] : [b.length, a.length];
    return common >= shorter * 0.4 && common >= longer * 0.2 ? common : 0;
  };

  // The most that all lines from here on can have in common.
  const best = Array.from({ length: old.length + 1 }, () =>
    new Array<number>(now.length + 1).fill(0),
  );
  const at = (i: number, j: number) => best[i]?.[j] ?? 0;
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = now.length - 1; j >= 0; j--) {
      const alike = likeness(i, j);
      const together = alike > 0 ? alike + at(i + 1, j + 1) : 0;
      (best[i] as number[])[j] = Math.max(together, at(i + 1, j), at(i, j + 1));
    }
  }
  const pairs: [number, number][] = [];
  let [i, j] = [0, 0];
  while (at(i, j) > 0) {
    if (at(i, j) === at(i + 1, j)) i++;
    else if (at(i, j) === at(i, j + 1)) j++;
    else pairs.push([i++, j++]);
  }
  return pairs;
}

function compareWords(before: string, after: string): Part[] {
  const [old, now] = [splitWords(before), splitWords(after)];
  const parts: Part[] = [];
  let word = 0;
  for (const each of joinNeighbours(differences(old, now), old, now)) {
    parts.push(
      { type: 'same', text: now.slice(word, each.now).join('') },
      { type: 'removed', text: old.slice(each.old, each.old + each.removed).join('') },
      { type: 'added', text: now.slice(each.now, each.now + each.added).join('') },
    );
    word = each.now + each.added;
  }
  return [...parts, { type: 'same', text: now.slice(word).join('') }];
}

/** Many small differences side by side are hard to read. One that is a bit larger is not. */
function joinNeighbours(found: Difference[], old: string[], now: string[]): Difference[] {
  const joined: Difference[] = [];
  const sizeOf = (each: Difference) =>
    Math.max(
      old.slice(each.old, each.old + each.removed).join('').length,
      now.slice(each.now, each.now + each.added).join('').length,
    );
  for (const next of found) {
    const last = joined.at(-1);
    const between = last ? now.slice(last.now + last.added, next.now).join('').length : 0;
    if (last && between <= Math.min(sizeOf(last), sizeOf(next))) {
      last.removed = next.old + next.removed - last.old;
      last.added = next.now + next.added - last.now;
    } else {
      joined.push({ ...next });
    }
  }
  return joined;
}
