import { countColumn, type EditorState, type Line } from '@codemirror/state';

/** What stands before the text of a line. All numbers are offsets into the line. */
export interface Prefix {
  /** End of the quote marks. */
  quote: number;
  /** Start and end of a list marker like "-" or "2.", without spaces. */
  marker: { from: number; to: number; number: number | null } | null;
  /** Start and end of "[ ]" or "[x]". */
  task: { from: number; to: number; done: boolean } | null;
  /** 1 to 6, or 0 if the line is not a heading. */
  heading: number;
  /** Where the text starts. */
  content: number;
}

const QUOTE = /^(?: {0,3}>[ \t]?)*/;
const LIST = /^([ \t]*)([-*+]|(\d{1,9})[.)])(?:[ \t]+|$)/;
const TASK = /^\[([ xX])\](?:[ \t]+|$)/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+|$)/;
const RULE = /^[ \t]*([-*_])[ \t]*(?:\1[ \t]*){2,}$/;

export function readPrefix(text: string): Prefix {
  const quote = QUOTE.exec(text)?.[0].length ?? 0;
  const prefix: Prefix = { quote, marker: null, task: null, heading: 0, content: quote };
  const rest = text.slice(quote);
  const list = RULE.test(rest) ? null : LIST.exec(rest);
  if (list) {
    const from = quote + (list[1]?.length ?? 0);
    const to = from + (list[2]?.length ?? 0);
    prefix.marker = { from, to, number: list[3] ? Number(list[3]) : null };
    prefix.content = quote + list[0].length;
    const task = TASK.exec(text.slice(prefix.content));
    if (task) {
      prefix.task = { from: prefix.content, to: prefix.content + 3, done: task[1] !== ' ' };
      prefix.content += task[0].length;
    }
  }
  const heading = HEADING.exec(text.slice(prefix.content));
  if (heading && !prefix.task) {
    prefix.heading = heading[1]?.length ?? 0;
    prefix.content += heading[0].length;
  }
  return prefix;
}

/** Width of the text before `end`, with tabs counted the way Markdown does. */
export const columnAt = (text: string, end: number): number => countColumn(text, 4, end);

/** Every line touched by the selection, each one once. */
export function selectedLines(state: EditorState): Line[] {
  const lines = new Map<number, Line>();
  for (const { from, to } of state.selection.ranges) {
    for (let pos = from; ; ) {
      const line = state.doc.lineAt(pos);
      // A selection that ends at the very start of a line does not include that line.
      if (line.from < to || line.from === from) lines.set(line.number, line);
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  }
  return [...lines.values()].sort((a, b) => a.number - b.number);
}
