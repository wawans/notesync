import { diff3Merge } from 'node-diff3';

export interface TextMerge {
  /** False when both sides rewrote the same words. `text` is then our side, unmerged. */
  clean: boolean;
  text: string;
}

const splitLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** Words, whitespace runs and single punctuation marks. */
const splitWords = (text: string): string[] =>
  text.match(/[\p{L}\p{M}\p{N}_]+|\s+|[^\p{L}\p{M}\p{N}_\s]/gu) ?? [];

/** Returns null when the two sides cannot be reconciled word by word. */
function mergeWords(ours: string, base: string, theirs: string): string | null {
  let text = '';
  for (const part of diff3Merge(splitWords(ours), splitWords(base), splitWords(theirs))) {
    if (!part.ok) return null;
    text += part.ok.join('');
  }
  return text;
}

/**
 * Three-way merge. Works on lines first, then on words within lines both sides touched: a Markdown
 * paragraph is usually one long line, so a line-only merge would conflict far too often.
 */
export function mergeText(base: string, ours: string, theirs: string): TextMerge {
  if (ours === theirs || theirs === base) return { clean: true, text: ours };
  if (ours === base) return { clean: true, text: theirs };

  let text = '';
  for (const part of diff3Merge(splitLines(ours), splitLines(base), splitLines(theirs))) {
    if (part.ok) {
      text += part.ok.join('');
      continue;
    }
    const { a, o, b } = part.conflict;
    const merged = mergeWords(a.join(''), o.join(''), b.join(''));
    if (merged === null) return { clean: false, text: ours };
    text += merged;
  }
  return { clean: true, text };
}
