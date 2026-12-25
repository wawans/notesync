import { syntaxTree } from '@codemirror/language';
import {
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  type Line,
  type StateCommand,
  type TransactionSpec,
} from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { applyOutline } from './lists.ts';
import { Outline } from './outline.ts';
import { type Prefix, readPrefix, selectedLines } from './prefix.ts';

/* ---------------------------------------------------------- inside a line */

export type InlineFormat = 'bold' | 'italic' | 'strike' | 'code';

const INLINE: Record<InlineFormat, { node: string; mark: string }> = {
  bold: { node: 'StrongEmphasis', mark: '**' },
  italic: { node: 'Emphasis', mark: '*' },
  strike: { node: 'Strikethrough', mark: '~~' },
  code: { node: 'InlineCode', mark: '`' },
};

/** The innermost node with one of the names that contains the whole range. */
export function findAround(
  state: EditorState,
  from: number,
  to: number,
  ...names: string[]
): SyntaxNode | null {
  const tree = syntaxTree(state);
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(side > 0 ? from : to, side);
    for (; node; node = node.parent) {
      if (names.includes(node.name) && node.from <= from && node.to >= to) return node;
    }
  }
  return null;
}

const removeMarks = (node: SyntaxNode): ChangeSpec[] =>
  [node.firstChild, node.lastChild].flatMap((mark) =>
    mark ? [{ from: mark.from, to: mark.to }] : [],
  );

/** An asterisk next to the cursor may also be half of a bold mark. */
function isEmptyPair(state: EditorState, pos: number, mark: string): boolean {
  const before = state.sliceDoc(Math.max(0, pos - 3), pos);
  const after = state.sliceDoc(pos, pos + 3);
  if (!before.endsWith(mark) || !after.startsWith(mark)) return false;
  if (mark !== '*') return true;
  return /\*+$/.exec(before)?.[0].length !== 2 && /^\*+/.exec(after)?.[0].length !== 2;
}

function toggleAtCursor(state: EditorState, pos: number, format: InlineFormat): TransactionSpec {
  const { node: name, mark } = INLINE[format];
  if (isEmptyPair(state, pos, mark)) {
    return { changes: { from: pos - mark.length, to: pos + mark.length } };
  }
  const node = findAround(state, pos, pos, name);
  const end = node?.lastChild;
  // Pressing the shortcut again after typing means "that was the bold part".
  if (node && end && pos === end.from) return { selection: { anchor: node.to } };
  if (node && end && pos > node.from && pos < node.to) return { changes: removeMarks(node) };

  const word = state.wordAt(pos);
  if (word && word.from < pos && word.to > pos) {
    return {
      changes: [
        { from: word.from, insert: mark },
        { from: word.to, insert: mark },
      ],
    };
  }
  return {
    changes: { from: pos, insert: mark + mark },
    selection: { anchor: pos + mark.length },
  };
}

/** The selected text without prefixes and outer spaces, one piece for every line. */
function selectedPieces(state: EditorState): { from: number; to: number }[] {
  return state.selection.ranges.flatMap((range) =>
    selectedLines(state).flatMap((line) => {
      const start = Math.max(range.from, line.from + readPrefix(line.text).content);
      const end = Math.min(range.to, line.to);
      const text = start < end ? state.sliceDoc(start, end) : '';
      const from = start + text.length - text.trimStart().length;
      return text.trim() ? [{ from, to: from + text.trim().length }] : [];
    }),
  );
}

export const toggleInline =
  (format: InlineFormat): StateCommand =>
  ({ state, dispatch }) => {
    const { node: name, mark } = INLINE[format];
    const { main } = state.selection;
    if (main.empty) {
      const spec = toggleAtCursor(state, main.head, format);
      dispatch(state.update(spec, { userEvent: 'input', scrollIntoView: true }));
      return true;
    }

    const pieces = selectedPieces(state);
    const around = pieces.map(({ from, to }) => findAround(state, from, to, name));
    let changes: ChangeSpec[];
    if (pieces.length && around.every(Boolean)) {
      const nodes = new Map(around.map((node) => [node?.from, node]));
      changes = [...nodes.values()].flatMap((node) => (node ? removeMarks(node) : []));
    } else {
      changes = pieces.flatMap(({ from, to }, index) => {
        if (around[index]) return [];
        const inner: ChangeSpec[] = [];
        // Text that is partly bold already becomes bold as a whole.
        syntaxTree(state).iterate({
          from,
          to,
          enter: (node) => {
            if (node.name === name && node.from >= from && node.to <= to) {
              inner.push(...removeMarks(node.node));
            }
          },
        });
        return [{ from, insert: mark }, ...inner, { from: to, insert: mark }];
      });
    }
    const set = state.changes(changes);
    // Keep the text selected, not the marks around it.
    const selection = EditorSelection.create(
      state.selection.ranges.map((range) =>
        EditorSelection.range(set.mapPos(range.from, 1), set.mapPos(range.to, -1)),
      ),
      state.selection.mainIndex,
    );
    dispatch(state.update({ changes: set, selection, userEvent: 'input', scrollIntoView: true }));
    return true;
  };

export const insertLink: StateCommand = ({ state, dispatch }) => {
  const { from, to } = state.selection.main;
  const existing = findAround(state, from, to, 'Link', 'Image');
  const address = existing?.getChild('URL');
  let spec: TransactionSpec;
  if (address) {
    spec = { selection: { anchor: address.from, head: address.to } };
  } else {
    const text = state.sliceDoc(from, to);
    const isAddress = /^(?:https?:\/\/|mailto:)\S+$/.test(text);
    const label = isAddress || !text ? 'link text' : text;
    const target = isAddress ? text : 'https://';
    const start = from + 1;
    spec = {
      changes: { from, to, insert: `[${label}](${target})` },
      selection:
        isAddress || !text
          ? { anchor: start, head: start + label.length }
          : { anchor: start + label.length + 2, head: start + label.length + 2 + target.length },
    };
  }
  dispatch(state.update(spec, { userEvent: 'input', scrollIntoView: true }));
  return true;
};

export const insertImage: StateCommand = ({ state, dispatch }) => {
  const { from, to } = state.selection.main;
  const text = state.sliceDoc(from, to);
  const isAddress = /^https?:\/\/\S+$/.test(text);
  const label = isAddress ? '' : text;
  const target = isAddress ? text : 'https://';
  const start = from + label.length + 4;
  const spec: TransactionSpec = {
    changes: { from, to, insert: `![${label}](${target})` },
    selection: isAddress ? { anchor: from + 2 } : { anchor: start, head: start + target.length },
  };
  dispatch(state.update(spec, { userEvent: 'input', scrollIntoView: true }));
  return true;
};

/* ------------------------------------------------------------ whole lines */

export type BlockFormat = 'bullet' | 'ordered' | 'task' | 'quote' | `h${1 | 2 | 3 | 4 | 5 | 6}`;

function blockOf(prefix: Prefix): BlockFormat | null {
  if (prefix.heading) return `h${prefix.heading as 1}`;
  if (prefix.task) return 'task';
  if (prefix.marker) return prefix.marker.number === null ? 'bullet' : 'ordered';
  return null;
}

function toggleQuote(lines: Line[]): ChangeSpec[] {
  const isQuoted = lines.every((line) => /^ {0,3}>/.test(line.text));
  return lines.map((line) =>
    isQuoted
      ? { from: line.from, to: line.from + (/^ {0,3}> ?/.exec(line.text)?.[0].length ?? 0) }
      : { from: line.from, insert: line.text ? '> ' : '>' },
  );
}

/** What is written in front of a list item. For numbers it is only the part behind them. */
const LIST_MARKS: Partial<Record<BlockFormat, string>> = {
  bullet: '- ',
  ordered: '. ',
  task: '- [ ] ',
};

/** Turns the selected lines into headings or list items, or back into text. */
export const toggleBlock =
  (format: BlockFormat): StateCommand =>
  ({ state, dispatch }) => {
    if (format === 'quote') {
      const changes = state.changes(toggleQuote(selectedLines(state)));
      const selection = state.selection.map(changes, 1);
      dispatch(state.update({ changes, selection, userEvent: 'input', scrollIntoView: true }));
      return true;
    }
    const outline = new Outline(state);
    const mark = LIST_MARKS[format];
    let lines = outline.selected;
    if (mark && lines.some((line) => line.width)) {
      // Further text of an item stays a part of it.
      lines = lines.filter((line) => line.width || !outline.isInside(line));
    }
    const others = lines.filter((line) => blockOf(line.prefix) !== format);
    if (!others.length) for (const line of lines) outline.setText(line, '');
    for (const line of others) {
      if (mark) outline.setItem(line, mark, format === 'ordered');
      else outline.setText(line, `${'#'.repeat(Number(format.slice(1)))} `, 0);
    }
    dispatch(applyOutline(state, outline, 'input'));
    return true;
  };

/** Back to plain text, whatever the lines were before. */
export const clearBlock: StateCommand = ({ state, dispatch }) => {
  const outline = new Outline(state);
  for (const line of outline.selected) {
    if (line.width) outline.setText(line, '', 0);
    else if (line.prefix.heading) outline.setText(line, '');
  }
  dispatch(applyOutline(state, outline, 'input'));
  return true;
};

/* ----------------------------------------------------------------- blocks */

/** Puts a block on lines of its own. `from` and `to` select a part of the new text. */
function insertBlock(state: EditorState, text: string, from: number, to = from): TransactionSpec {
  const { to: end } = state.selection.main;
  // Below a table, not in the middle of it.
  const line = state.doc.lineAt(findAround(state, end, end, 'Table')?.to ?? end);
  const isBlank = !line.text.trim();
  const above = line.number > 1 ? state.doc.line(line.number - 1).text.trim() : '';
  const below = line.number < state.doc.lines ? state.doc.line(line.number + 1).text.trim() : '';
  const lead = isBlank ? (above ? '\n' : '') : '\n\n';
  const tail = below ? '\n' : '';
  const start = isBlank ? line.from : line.to;
  return {
    changes: { from: start, to: line.to, insert: lead + text + tail },
    selection: { anchor: start + lead.length + from, head: start + lead.length + to },
    userEvent: 'input',
    scrollIntoView: true,
  };
}

export const insertTable: StateCommand = ({ state, dispatch }) => {
  const text = '| Column 1 | Column 2 |\n| -------- | -------- |\n|          |          |';
  dispatch(state.update(insertBlock(state, text, 2, 10)));
  return true;
};

export const insertRule: StateCommand = ({ state, dispatch }) => {
  dispatch(state.update(insertBlock(state, '---\n\n', 5)));
  return true;
};

/* ---------------------------------------------------------------- toolbar */

export type ActiveFormat = InlineFormat | BlockFormat | 'link' | 'codeblock';

/** What the cursor is in, for the pressed state of the toolbar. */
export function activeFormats(state: EditorState): Set<ActiveFormat> {
  const { from, to } = state.selection.main;
  const formats = new Set<ActiveFormat>();
  if (findAround(state, from, to, 'FencedCode')) return formats.add('codeblock');
  for (const format of Object.keys(INLINE) as InlineFormat[]) {
    if (findAround(state, from, to, INLINE[format].node)) formats.add(format);
  }
  if (findAround(state, from, to, 'Link')?.getChild('URL')) formats.add('link');
  const prefix = readPrefix(state.doc.lineAt(from).text);
  const block = blockOf(prefix);
  if (block) formats.add(block);
  if (prefix.quote) formats.add('quote');
  return formats;
}
