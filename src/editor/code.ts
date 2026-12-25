import { insertNewlineAndIndent, insertTab } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import {
  type ChangeSpec,
  EditorState,
  type Extension,
  findColumn,
  type Line,
  type StateCommand,
  type TransactionSpec,
} from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { findAround } from './format.ts';
import { Outline } from './outline.ts';
import { columnAt, readPrefix, selectedLines } from './prefix.ts';

function codeAround(state: EditorState): SyntaxNode | null {
  const { from, to } = state.selection.main;
  return findAround(state, from, to, 'FencedCode', 'CodeBlock');
}

export const isInCode = (state: EditorState): boolean => codeAround(state) !== null;

export const outsideCode =
  (command: StateCommand): StateCommand =>
  (target) =>
    !isInCode(target.state) && command(target);

const width = (text: string): number => columnAt(text, text.length);

/** What every line of a code block starts with: quote marks, and as much space as items need. */
function outsideOf(state: EditorState, code: SyntaxNode): string {
  const first = state.doc.lineAt(code.from);
  // Only the first line of an item has the marker.
  return first.text.slice(0, code.from - first.from).replace(/[^\s>]/g, ' ');
}

/** The quote marks and all the space at the start of a line. Other quote marks are code. */
function leadOf(text: string, outside: string): string {
  const quotes = outside.split('>').length - 1;
  return new RegExp(`^(?:[ \\t]*>){${quotes}}[ \\t]*`).exec(text)?.[0] ?? '';
}

/** Where the code starts in a line. It may start with space of its own. */
const codeStart = (text: string, outside: string): number =>
  Math.min(leadOf(text, outside).length, findColumn(text, width(outside), 4));

/** The last line of a code block, if it is closed. */
function closingLine(state: EditorState, code: SyntaxNode): Line | null {
  const mark = code.lastChild;
  return mark?.name === 'CodeMark' && mark.from > code.from ? state.doc.lineAt(mark.from) : null;
}

/* ----------------------------------------------------------------- typing */

/** Enter in a code block. The next line stays inside of the same quotes and list items. */
export const enterInCode: StateCommand = (target) => {
  const { state, dispatch } = target;
  const { main, ranges } = state.selection;
  const code = codeAround(state);
  if (!code) return false;
  const line = state.doc.lineAt(main.from);
  const outside = outsideOf(state, code);
  const own = leadOf(line.text, outside);
  const isShort = width(own) < width(outside);
  // The usual command knows how to indent programs, but nothing about quotes and markers.
  if (ranges.length > 1 || (!outside.includes('>') && !isShort && line.text.trim())) {
    return insertNewlineAndIndent(target);
  }
  const from = Math.max(main.from, line.from + own.length);
  const insert = state.lineBreak + (isShort ? outside : own);
  dispatch(
    state.update({
      changes: { from, to: Math.max(from, main.to), insert },
      selection: { anchor: from + insert.length },
      userEvent: 'input',
      scrollIntoView: true,
    }),
  );
  return true;
};

/** Tab in a code block. Only the code moves, not what makes it a part of a quote or an item. */
export const indentCode =
  (direction: 1 | -1): StateCommand =>
  (target) => {
    const { state, dispatch } = target;
    const { from, to, empty } = state.selection.main;
    const code = findAround(state, from, to, 'FencedCode');
    if (!code) return false;
    if (direction > 0 && empty) return insertTab(target);
    const outside = outsideOf(state, code);
    const end = closingLine(state, code);
    const changes = selectedLines(state).flatMap((line): ChangeSpec[] => {
      const start = codeStart(line.text, outside);
      const text = line.text.slice(start);
      if (line.from <= code.from || line.from === end?.from || !text.trim()) return [];
      const at = line.from + start;
      if (direction > 0) return [{ from: at, insert: state.facet(indentUnit) }];
      return [{ from: at, to: at + (/^(?:\t| {1,2})/.exec(text)?.[0].length ?? 0) }];
    });
    const userEvent = direction > 0 ? 'input.indent' : 'delete.dedent';
    dispatch(state.update({ changes, userEvent, scrollIntoView: true }));
    return true;
  };

/** Many programs take away spaces at the end of lines, and so all of them in an empty line. */
const fillEmptyLine = EditorState.transactionFilter.of((transaction) => {
  const { startState: state } = transaction;
  const { main, ranges } = state.selection;
  if (!transaction.docChanged || !main.empty || ranges.length > 1) return transaction;
  // Input methods lose track of an unfinished word when something else changes next to it.
  const isUnfinished = transaction.isUserEvent('input.type.compose');
  if (isUnfinished || !transaction.isUserEvent('input')) return transaction;
  const { text } = state.doc.lineAt(main.head);
  const code = text.trim() ? null : codeAround(state);
  const missing = code ? width(outsideOf(state, code)) - width(text) : 0;
  let isText = false;
  transaction.changes.iterChanges((from, _to, _newFrom, _newTo, inserted) => {
    if (from === main.head && inserted.line(1).length) isText = true;
  });
  if (missing <= 0 || !isText) return transaction;
  return [{ changes: { from: main.head, insert: ' '.repeat(missing) } }, transaction];
});

/** Copied code comes without what is in front of its lines. */
const cleanCopy = EditorView.clipboardOutputFilter.of((text, state) => {
  const { from, to, empty } = state.selection.main;
  const code = codeAround(state);
  const outside = code ? outsideOf(state, code) : '';
  if (!outside || empty || state.selection.ranges.length > 1) return text;
  const lines: string[] = [];
  for (let pos = from; pos <= to; ) {
    const line = state.doc.lineAt(pos);
    const start = line.from + codeStart(line.text, outside);
    const end = Math.min(line.to, to);
    lines.push(state.sliceDoc(Math.min(end, Math.max(start, from)), end));
    pos = line.to + 1;
  }
  return lines.join(state.lineBreak);
});

/** Pasted lines become a part of the code block, wherever it is. */
const fittingPaste = EditorView.clipboardInputFilter.of((text, state) => {
  const code = codeAround(state);
  const outside = code ? outsideOf(state, code) : '';
  if (!outside) return text;
  return text
    .split(/\r\n?|\n/)
    .map((line, index, { length }) => {
      if (!index) return line;
      return line || index === length - 1 ? outside + line : outside.trimEnd();
    })
    .join('\n');
});

/** Keeps the lines of a code block together, also inside of quotes and list items. */
export const codeInPlace: Extension = [fillEmptyLine, cleanCopy, fittingPaste];

/* ------------------------------------------------------------- the button */

const FENCE = '```';

const hasText = (state: EditorState, number: number): boolean =>
  number >= 1 && number <= state.doc.lines && /[^\s>]/.test(state.doc.line(number).text);

/** An empty code block. In a list it becomes a part of the item, as in "1. Do this:". */
function insertCode(state: EditorState): TransactionSpec {
  const { head } = state.selection.main;
  // Below a table, not in the middle of it.
  const line = state.doc.lineAt(findAround(state, head, head, 'Table')?.to ?? head);
  const outline = new Outline(state);
  const selected = outline.selected.find(({ from }) => from === line.from);
  const quote = line.text.slice(0, readPrefix(line.text).quote);
  const column = selected ? outline.columnInside(selected) : 0;
  const start = quote + ' '.repeat(column);

  let { from } = line;
  let lead: string;
  if (!selected?.isEmpty || selected.prefix.task) {
    from = line.to;
    lead = `${column ? '' : `\n${quote.trimEnd()}`}\n${start}`;
  } else if (selected.prefix.marker) {
    // The code can start right behind the marker.
    from += selected.prefix.marker.to;
    lead = ' ';
  } else {
    lead = !column && hasText(state, line.number - 1) ? `${quote.trimEnd()}\n${start}` : start;
  }
  const tail = !column && hasText(state, line.number + 1) ? `\n${quote.trimEnd()}` : '';
  const upToCursor = `${lead}${FENCE}\n${start}`;
  return {
    changes: { from, to: line.to, insert: `${upToCursor}\n${start}${FENCE}${tail}` },
    selection: { anchor: from + upToCursor.length },
    userEvent: 'input',
  };
}

function wrapCode(state: EditorState): TransactionSpec {
  const outline = new Outline(state);
  const { selected } = outline;
  const lines = selectedLines(state);
  const [item, ...others] = selected;
  const [first, last] = [lines[0], lines.at(-1)];
  if (!item || !first || !last) return {};

  // Rows of backticks in the text must not end the block.
  const rows = state.sliceDoc(first.from, last.to).match(/`{3,}/g) ?? [];
  const fence = '`'.repeat(Math.max(3, ...rows.map((row) => row.length + 1)));
  const isSameQuote = others.every(({ quotes }) => quotes === item.quotes);
  const quote = isSameQuote ? first.text.slice(0, item.prefix.quote) : '';
  const column = outline.columnInside(item);
  const isOneItem = others.every((line) => !line.width && line.indent >= column);

  let { from } = first;
  let start: string;
  let opening: string;
  if (item.width && !item.prefix.task && isSameQuote && isOneItem) {
    // The item keeps its marker, and its text becomes code.
    from = item.from + item.content;
    start = quote + ' '.repeat(column);
    opening = `${fence}\n${start}`;
  } else {
    const columns = selected.map((line) =>
      line.width ? line.indent : Math.min(line.indent, outline.columnInside(line)),
    );
    start = quote + ' '.repeat(isSameQuote ? Math.min(...columns) : 0);
    opening = `${start}${fence}\n`;
  }
  const changes = [
    { from, insert: opening },
    { from: last.to, insert: `\n${start}${fence}` },
  ];
  return { changes, userEvent: 'input' };
}

function unwrapCode(state: EditorState, code: SyntaxNode): TransactionSpec {
  const first = state.doc.lineAt(code.from);
  const end = closingLine(state, code);
  const second = first.number < state.doc.lines ? state.doc.line(first.number + 1) : null;
  const changes = [{ from: first.from, to: second ? second.from : first.to }];
  if (/[^\s>]/.test(first.text.slice(0, code.from - first.from))) {
    // The marker of the item stays, and the first line of the code moves up to it.
    const isCode = second && second.from !== end?.from && second.from <= code.to;
    const start = isCode
      ? second.from + leadOf(second.text, outsideOf(state, code)).length
      : first.to;
    changes[0] = { from: code.from, to: start };
  }
  if (end) changes.push({ from: end.from - 1, to: end.to });
  return { changes, userEvent: 'delete' };
}

/** Turns the selected lines into a code block and back, or starts an empty one. */
export const toggleCodeBlock: StateCommand = ({ state, dispatch }) => {
  const { from, to, empty } = state.selection.main;
  const code = findAround(state, from, to, 'FencedCode');
  let spec: TransactionSpec;
  if (code) spec = unwrapCode(state, code);
  else spec = empty ? insertCode(state) : wrapCode(state);
  dispatch(state.update(spec, { scrollIntoView: true }));
  return true;
};
