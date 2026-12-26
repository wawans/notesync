import { syntaxTree } from '@codemirror/language';
import { type EditorState, findColumn, type Line, type Text } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';
import { splitFrontMatter } from '@/markdown/source.ts';
import { columnAt } from './prefix.ts';

export type LineKind =
  'text' | 'code' | 'code-open' | 'code-close' | 'table' | 'html' | 'reference' | 'front-matter';

/** What a line is, according to the syntax tree. Positions are absolute. */
export interface Look {
  kind: LineKind;
  /** How many quotes and lists the line is nested in. */
  quote: number;
  depth: number;
  marker: { from: number; to: number; ordered: boolean } | null;
  task: { from: number; to: number; done: boolean } | null;
  /** 1 to 6, or 0. */
  heading: number;
  /** The number signs of a heading, with the space behind them. */
  hash: { from: number; to: number } | null;
  /**
   * Where the text starts. The visual editor draws everything before it by itself, and the cursor
   * does not go there.
   */
  start: number;
}

const frontMatterEnds = new WeakMap<Text, number>();

/** Where the front matter ends, or -1 if there is none. */
export function frontMatterEnd(doc: Text): number {
  let end = frontMatterEnds.get(doc);
  if (end === undefined) {
    const { lines } = splitFrontMatter(doc.sliceString(0, 20_000));
    end = lines ? doc.line(Math.min(lines, doc.lines)).to : -1;
    frontMatterEnds.set(doc, end);
  }
  return end;
}

const isSpace = (char: string) => char === ' ' || char === '\t';

function skipSpace(line: Line, pos: number): number {
  let at = pos;
  while (at < line.to && isSpace(line.text.charAt(at - line.from))) at++;
  return at;
}

/** The node that starts exactly here, if its name fits. */
function markAt(tree: Tree, pos: number, name: string): SyntaxNode | null {
  for (let node: SyntaxNode | null = tree.resolveInner(pos, 1); node; node = node.parent) {
    if (node.from !== pos) return null;
    if (node.name === name) return node;
  }
  return null;
}

const KINDS: Record<string, LineKind> = {
  FencedCode: 'code',
  CodeBlock: 'code',
  Table: 'table',
  HTMLBlock: 'html',
  CommentBlock: 'html',
  ProcessingInstructionBlock: 'html',
  LinkReference: 'reference',
};

/** The column in which the text of a list item starts, counted from the start of its line. */
function innerColumn(doc: Text, item: SyntaxNode): number {
  const mark = item.getChild('ListMark');
  if (!mark) return 0;
  const line = doc.lineAt(mark.from);
  const text = skipSpace(line, mark.to);
  // An empty item, or one that starts with code, counts as if it had a single space.
  const end = text === line.to || text - mark.to > 4 ? mark.to + 1 : text;
  return columnAt(line.text, Math.min(end - line.from, line.length)) + (end > line.to ? 1 : 0);
}

export function readLook(state: EditorState, line: Line): Look {
  const { doc } = state;
  const tree = syntaxTree(state);
  const look: Look = {
    kind: 'text',
    quote: 0,
    depth: 0,
    marker: null,
    task: null,
    heading: 0,
    hash: null,
    start: line.from,
  };
  if (line.to <= frontMatterEnd(doc)) return { ...look, kind: 'front-matter' };

  // Marks can be nested in any order, such as a list in a quote in a list.
  let pos = line.from;
  for (;;) {
    const at = skipSpace(line, pos);
    const quote = markAt(tree, at, 'QuoteMark');
    if (quote && at < line.to) {
      pos =
        quote.to < line.to && isSpace(doc.sliceString(quote.to, quote.to + 1))
          ? quote.to + 1
          : quote.to;
      look.start = pos;
      continue;
    }
    const marker = markAt(tree, at, 'ListMark');
    // Without a space it may still become something else, like bold text or a rule.
    if (marker && marker.to < line.to) {
      pos = skipSpace(line, marker.to);
      look.marker = {
        from: marker.from,
        to: marker.to,
        ordered: marker.parent?.parent?.name === 'OrderedList',
      };
      look.start = pos;
      continue;
    }
    break;
  }

  const text = skipSpace(line, pos);
  const task = look.marker && markAt(tree, text, 'TaskMarker');
  if (task) {
    look.task = {
      from: task.from,
      to: task.to,
      done: doc.sliceString(task.from + 1, task.from + 2) !== ' ',
    };
    look.start = skipSpace(line, task.to);
  }
  const hash = markAt(tree, text, 'HeaderMark');
  if (hash?.parent?.name.startsWith('ATX') && hash.to < line.to) {
    look.heading = Number(hash.parent.name.slice(-1));
    look.start = skipSpace(line, hash.to);
    look.hash = { from: hash.from, to: look.start };
  }

  if (look.marker && markAt(tree, text, 'FencedCode')) look.kind = 'code-open';
  let item: SyntaxNode | null = null;
  const inside = look.marker
    ? tree.resolveInner(look.marker.from, 1)
    : tree.resolveInner(text, text === line.to ? -1 : 1);
  for (let node: SyntaxNode | null = inside; node; node = node.parent) {
    if (node.name === 'Blockquote') look.quote++;
    if (node.name === 'BulletList' || node.name === 'OrderedList') look.depth++;
    if (node.name === 'ListItem') item ??= node;
    const kind = KINDS[node.name];
    if (kind && look.kind === 'text') look.kind = kind;
    if (node.name === 'FencedCode') {
      const isClosed = node.lastChild?.name === 'CodeMark' && node.lastChild.from > node.from;
      if (node.from >= line.from) look.kind = 'code-open';
      else if (isClosed && node.to <= line.to) look.kind = 'code-close';
    }
    const setext = /^SetextHeading(\d)$/.exec(node.name);
    if (setext) look.heading = Number(setext[1]);
  }

  // Further lines of an item are indented to belong to it. That is not part of their text.
  if (item && !look.marker && !look.task && text < line.to) {
    const column = Math.min(innerColumn(doc, item), columnAt(line.text, text - line.from));
    const start = line.from + findColumn(line.text, column, 4);
    if (start > look.start) look.start = start;
  }
  return look;
}
