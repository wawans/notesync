import { type Block, hasNewLooks, LINE_START, read, signature, wordsOf } from './blocks.ts';
import { differences } from './differences.ts';

// There are many ways to write the same paragraph in Markdown, and Docs has its own: it joins lines,
// uses stars for everything, writes the address of a link twice, and puts a backslash in front of
// each character that could mean something. This brings back what someone has typed.

/** What a text says, no matter how it is written. With a margin, it could be taken for code. */
const says = (text: string): string => read(text.trimStart()).blocks.map(signature).join('\n');

/** Code, in which a backslash is nothing but that, or a character with a backslash in front. */
const ESCAPED = /(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|\\([!-/:-@[-`{-~])/g;

/** Without the backslashes in front of these characters, or in front of all of them. */
const unescaped = (text: string, characters?: string): string =>
  text.replace(ESCAPED, (all, _code, character?: string) =>
    character && (characters ?? character).includes(character) ? character : all,
  );

/** These only mean something together. */
const BRACKETS = ['[]()!', '<>'];

const LINK = /\[((?:[^[\]\\]|\\.)+)\]\(((?:[^\s()\\]|\\.)+)\)/g;

/** A link that shows nothing but its address. Without a scheme, only `before` tells that it is one. */
function shorten(shown: string, target: string, before: string): string | null {
  const [short, address] = [unescaped(shown), unescaped(target)];
  if (before.includes(`[${short}]`)) return null;
  const isComplete = /^https?:/.test(short) ? address === short : address === `mailto:${short}`;
  return isComplete || (address === `http://${short}` && before.includes(short)) ? short : null;
}

/**
 * Drops what only Docs puts into a text, as long as it still says the same. `before` is what the
 * text was like. The backslashes in front of `fixed` stay.
 */
export function tidy(text: string, before = '', fixed = ''): string {
  if (!/\\|\]\(/.test(text)) return text;
  const meaning = says(text);
  let result = text;
  const attempt = (next: string): boolean => {
    const isRight = next === result || says(next) === meaning;
    if (isRight) result = next;
    return isRight;
  };
  for (const [link, shown = '', target = ''] of text.matchAll(LINK)) {
    const short = shorten(shown, target, before);
    if (short) attempt(result.replace(link, () => short));
  }
  const found = [...result.matchAll(ESCAPED)].map(([, , character = '']) => character);
  const escaped = [...new Set(found)].filter((character) => character && character !== fixed);
  if (escaped.length === 0 || attempt(unescaped(result, escaped.join('')))) return result;
  // Some are needed.
  for (const character of escaped) {
    const group = BRACKETS.find((brackets) => brackets.includes(character));
    attempt(unescaped(result, group ?? character));
  }
  return result;
}

/** Stand for a break that counts, inside a paragraph and between two of them. */
const LINE_BREAK = '↵';
const PARAGRAPH_BREAK = '¶';

const WORD = /[\p{L}\p{M}\p{N}]+/u;

/** What stands between two words, without the line breaks and backslashes that change nothing. */
const plain = (gap: string): string =>
  gap
    .replace(/[ \t]*\n[ \t>]*\n[ \t>\n]*/g, PARAGRAPH_BREAK)
    .replace(/(?: {2,}|\\)\n[ \t>]*/g, LINE_BREAK)
    .replace(/[ \t]*\n[ \t>]*/g, ' ')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .replace(/[ \t]+/g, ' ');

/** The same for all ways to write addresses, and slanted, bold and crossed out text. */
const withAnyMarks = (gap: string): string =>
  plain(gap)
    .replaceAll('_', '*')
    .replaceAll('~~', '~')
    .replace(/(?<=\]\()<|>(?=\))/g, '');

const inTable = (gap: string): string => withAnyMarks(gap).replace(/ *\| */g, '|');

/** The marks at the end of the word in front of a gap, and those at the start of the next one. */
const MARKS_BEHIND = /^(?:[*_~]|>?\))+/;
const MARKS_BEFORE = /[*_~]+$/;

/** A line break that Docs takes for a space, and what stands at the start of the next line. */
const SOFT_BREAK = /(?<!\n| {2}|\\)\n(?![ \t>]*\n)[ \t>]*/;

type Form = (gap: string) => string;

/** Writes the marks at the start or at the end of a gap the way they were before. */
function withMarks(marks: RegExp, old: string, now: string, formOf: Form): string {
  const own = marks.exec(old)?.[0] ?? '';
  const isSame = formOf(own) === formOf(marks.exec(now)?.[0] ?? '');
  return isSame ? now.replace(marks, () => own) : now;
}

function mend(old: string, now: string, formOf: Form): string {
  if (formOf(old) === formOf(now)) return old;
  const lineBreak = SOFT_BREAK.exec(old)?.[0];
  const isOneSpace = now.split(' ').length === 2 && !now.includes('\n');
  const text = lineBreak && isOneSpace ? now.replace(' ', () => lineBreak) : now;
  return withMarks(MARKS_BEHIND, old, withMarks(MARKS_BEFORE, old, text, formOf), formOf);
}

/** The words of `after` with what stood between them before. */
function join(before: string, after: string, formOf: Form): string {
  const oldGaps = before.split(WORD);
  const gaps = after.split(WORD);
  const words = wordsOf(after);
  /** For every gap, the one that was there before. Each gap stands in front of the word it counts. */
  const partners: (number | undefined)[] = [];
  let next = 0;
  const same = (end: number) => {
    while (partners.length < end) partners.push(next++);
  };
  for (const { old, now, removed, added } of differences(wordsOf(before), words)) {
    same(now);
    if (!removed || !added) {
      // The words on both sides are still there, and so are their marks.
      const gap = withMarks(MARKS_BEHIND, oldGaps[old] ?? '', gaps[now] ?? '', formOf);
      gaps[now] = removed
        ? withMarks(MARKS_BEFORE, oldGaps[old + removed] ?? '', gap, formOf)
        : gap;
    }
    for (let i = 0; i < added; i++) {
      partners.push(removed === added || (removed && i === 0) ? next + i : undefined);
    }
    next = old + removed;
    if (removed && !added) {
      // Of all the gaps around the deleted words, the one with the line break stays.
      const around = Array.from({ length: removed + 1 }, (_, i) => old + i);
      partners.push(around.find((gap) => SOFT_BREAK.test(oldGaps[gap] ?? '')) ?? next);
      next++;
    }
  }
  same(words.length + 1);

  const mended = gaps.map((gap, i) => {
    const partner = oldGaps[partners[i] ?? -1];
    return (partner === undefined ? gap : mend(partner, gap, formOf)) + (words[i] ?? '');
  });
  return mended.join('');
}

/** What some headings have: a line below them, or marks at both ends. */
const HEADING_END = /\n[ \t]*(?:=+|-+)[ \t]*$|(?<=^#.*)[ \t]+#+[ \t]*$/;

/**
 * The same heading in the form of the old one. The title and the tags at the top of a note are one,
 * too: for Markdown, they are nothing but text with a line below.
 */
function withHeadingEnd(old: string, now: string): string {
  const end = HEADING_END.exec(old)?.[0];
  if (!end || !/^#+ /.test(now)) return now;
  return (end.startsWith('\n') ? now.replace(/^#+ /, '') : now) + end;
}

/**
 * A changed paragraph, with everything but the change as it was written before. If it is another
 * text altogether, that is only the margin and the marker of an item.
 */
export function restore(before: string, after: string, isOther = false): string {
  const [oldStart = '', , oldMarker] = LINE_START.exec(before) ?? [];
  const [newStart = '', , newMarker] = LINE_START.exec(after) ?? [];
  const [old, now] = [before.slice(oldStart.length), after.slice(newStart.length)];
  // An item that is none any more has lost its marker.
  const start = !oldMarker === !newMarker ? oldStart : newStart;
  if (isOther) return start + now;
  const meaning = says(now);
  const text = [withHeadingEnd(old, now), now]
    .flatMap((each) => [withAnyMarks, plain].map((formOf) => join(old, each, formOf)))
    .find((each) => says(each) === meaning);
  return start + (text ?? now);
}

/** What comes before the first cell: the margin, the marks of a quote, or the marker of an item. */
const ROW_START = /^[\s>]*(?:(?:[*+-]|\d{1,9}[.)])\s+)*/;

/** A changed table, with every row that says the same as it was written before. */
export function restoreTable(
  oldLines: string[],
  was: Block,
  newLines: string[],
  is: Block,
): string[] {
  const starts = oldLines.map((line) => ROW_START.exec(line)?.[0] ?? '');
  const own = oldLines.map((line, i) => line.slice(starts[i]?.length));
  const theirs = newLines.map((line) => line.trim());
  const rowsOf = ({ meaning }: Block) => meaning.split('<tr>').slice(1);
  const columnsIn = (row = '') => row.match(/<t[dh]>/g)?.length;
  /** The second line is no row. */
  const lineOf = (row: number) => (row === 0 ? 0 : row + 1);

  const rows: string[] = [];
  const oldRows = rowsOf(was);
  const newRows = rowsOf(is);
  const keep = (end: number) => {
    while (rows.length < end) rows.push(own[lineOf(next++)] ?? '');
  };
  let next = 0;
  for (const { old, now, removed, added } of differences(oldRows, newRows)) {
    keep(now);
    for (let i = 0; i < added; i++) {
      const row = theirs[lineOf(now + i)] ?? '';
      const before = own[lineOf(old + i)] ?? '';
      const isChanged =
        removed === added && columnsIn(oldRows[old + i]) === columnsIn(newRows[now + i]);
      rows.push(isChanged ? join(before, tidy(row, before, '|'), inTable) : tidy(row, '', '|'));
    }
    next = old + removed;
  }
  keep(newRows.length);
  const hasSameColumns = !hasNewLooks(was, is) && was.looks?.length === is.looks?.length;
  rows.splice(1, 0, (hasSameColumns ? own[1] : theirs[1]) ?? '');

  const isRight = says(rows.join('\n')) === says(theirs.join('\n'));
  return (isRight ? rows : theirs).map((line, i) => (starts[Math.min(i, 1)] ?? '') + line);
}
