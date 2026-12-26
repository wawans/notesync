const FRONT_MATTER = /^---[ \t]*\n([\s\S]*?\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/;
/** The first line of a code block, which can be behind the marks of quotes and lists. */
export const FENCE = /^(?:[ \t>]|(?:[-*+]|\d{1,9}[.)])[ \t])*(`{3,}(?=[^`\n]*$)|~{3,})/m;
const FENCE_END = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/;
/** HTML in which nothing is Markdown until one of these ends. */
const RAW = /^ {0,3}<(?:pre|script|style|textarea)(?=[\s>]|$)/i;
const RAW_END = /<\/(?:pre|script|style|textarea)>/i;

/** Splits off a YAML block at the very top. `lines` tells how many lines it took up. */
export function splitFrontMatter(content: string): { data: string; body: string; lines: number } {
  const match = FRONT_MATTER.exec(content);
  if (!match) return { data: '', body: content, lines: 0 };
  return {
    data: match[1] ?? '',
    body: content.slice(match[0].length),
    lines: match[0].split('\n').length - 1,
  };
}

/** The same number of characters without a meaning, so that everything else stays at its place. */
const blank = (text: string): string => text.replace(/[^\n]/g, '\0');

function withoutCodeBlocks(text: string): string {
  if (!/`{3}|~{3}|^ {0,3}<[pst]/im.test(text)) return text;
  let fence = '';
  let isRaw = false;
  return text
    .split('\n')
    .map((line) => {
      if (fence) {
        if (FENCE_END.exec(line)?.[1]?.startsWith(fence)) fence = '';
        return blank(line);
      }
      if (isRaw || RAW.test(line)) {
        isRaw = !RAW_END.test(line);
        return blank(line);
      }
      fence = FENCE.exec(line)?.[1] ?? '';
      return fence ? blank(line) : line;
    })
    .join('\n');
}

/** Leaves out everything between "<!--" and "-->". */
export function withoutComments(text: string): string {
  let result = '';
  let done = 0;
  for (let start = text.indexOf('<!--'); start >= 0; start = text.indexOf('<!--', done)) {
    const end = text.indexOf('-->', start + 4);
    if (end < 0) break;
    result += text.slice(done, start);
    done = end + 3;
  }
  return result + text.slice(done);
}

/** Finds the next `length` backticks, not more and not less. Returns the place behind them, or -1. */
function endOfCode(text: string, from: number, length: number, limit: number): number {
  const ticks = /`+/g;
  ticks.lastIndex = from;
  for (let run = ticks.exec(text); run && run.index < limit; run = ticks.exec(text)) {
    if (run[0].length === length) return ticks.lastIndex;
  }
  return -1;
}

function endOfParagraph(text: string, from: number): number {
  const emptyLine = /\n[ \t>]*\n/g;
  emptyLine.lastIndex = from;
  return emptyLine.exec(text)?.index ?? text.length;
}

/**
 * Blanks out what is no Markdown: code, comments, and characters with a backslash in front. A bar
 * with a backslash stays, because that is how links are written in tables.
 */
export function withoutCode(text: string): string {
  const source = withoutCodeBlocks(text);
  if (!/[`\\]|<!--/.test(source)) return source;
  const marks = /(`+)|\\[!-/:-@[-`{}~]|<!--/g;
  let result = '';
  let done = 0;
  let paragraphEnd = 0;
  /** Numbers of backticks that don't come up again in the paragraph. */
  let unpaired = new Set<number>();
  let hasComments = true;
  for (let mark = marks.exec(source); mark; mark = marks.exec(source)) {
    const { index, 0: text, 1: ticks } = mark;
    let end = index + text.length;
    if (ticks) {
      if (index >= paragraphEnd) {
        paragraphEnd = endOfParagraph(source, index);
        unpaired = new Set();
      }
      if (unpaired.has(ticks.length)) continue;
      end = endOfCode(source, end, ticks.length, paragraphEnd);
      if (end < 0) unpaired.add(ticks.length);
    } else if (text === '<!--') {
      end = hasComments ? source.indexOf('-->', end) : -1;
      if (end < 0) hasComments = false;
      else end += 3;
    }
    if (end < 0) continue;
    result += source.slice(done, index) + blank(source.slice(index, end));
    done = end;
    marks.lastIndex = end;
  }
  return result + source.slice(done);
}
