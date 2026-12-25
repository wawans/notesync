import { diffIndices } from 'node-diff3';

export interface Change {
  from: number;
  to: number;
  insert: string;
}

/** Every line together with the line break before it, so that the pieces add up to the text. */
const pieces = (text: string): string[] => text.split(/(?=\n)/);

function offsets(parts: string[]): number[] {
  const result = [0];
  for (const part of parts) result.push((result.at(-1) ?? 0) + part.length);
  return result;
}

/**
 * The changes that turn one text into another, line by line. Small steps matter here: the cursor
 * and the undo history of an open note have to survive when a change comes in from another device.
 */
export function changesBetween(before: string, after: string): Change[] {
  if (before === after) return [];
  const [oldParts, newParts] = [pieces(before), pieces(after)];
  const [oldAt, newAt] = [offsets(oldParts), offsets(newParts)];
  return diffIndices(oldParts, newParts).map(({ buffer1, buffer2 }) => {
    let from = oldAt[buffer1[0]] ?? 0;
    let to = oldAt[buffer1[0] + buffer1[1]] ?? from;
    let start = newAt[buffer2[0]] ?? 0;
    let end = newAt[buffer2[0] + buffer2[1]] ?? start;
    while (from < to && start < end && before[from] === after[start]) {
      from++;
      start++;
    }
    while (to > from && end > start && before[to - 1] === after[end - 1]) {
      to--;
      end--;
    }
    return { from, to, insert: after.slice(start, end) };
  });
}
