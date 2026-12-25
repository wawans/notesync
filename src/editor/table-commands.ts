import { EditorSelection, type EditorState, type StateCommand } from '@codemirror/state';
import { findAround } from './format.ts';

/** Start and end of the text in every cell of a table row, as offsets into the line. */
export function cellsOf(text: string): { from: number; to: number }[] {
  const cells: { from: number; to: number }[] = [];
  const bars = [...text.matchAll(/\\.|\|/g)].filter(([bar]) => bar === '|').map((bar) => bar.index);
  const first = text.trimStart().startsWith('|') ? bars.shift() : undefined;
  let start = first === undefined ? 0 : first + 1;
  for (const end of [...bars, text.length]) {
    const cell = text.slice(start, end);
    // Behind the last bar there is usually nothing.
    if (end === text.length && !cell.trim()) break;
    const from =
      start + (cell.trim() ? cell.length - cell.trimStart().length : Math.min(1, cell.length));
    cells.push({ from, to: from + cell.trim().length });
    start = end + 1;
  }
  return cells;
}

export type Align = 'left' | 'center' | 'right' | null;

interface Table {
  from: number;
  to: number;
  /** The header is the first row. The ruler below it is not among them. */
  rows: string[][];
  aligns: Align[];
  row: number;
  column: number;
}

const readAlign = (cell: string): Align => {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  return left ? 'left' : null;
};

/** The table around the cursor. Tables inside of lists and quotes are left alone. */
function readTable(state: EditorState): Table | null {
  const { head } = state.selection.main;
  const node = findAround(state, head, head, 'Table');
  if (!node || node.parent?.parent) return null;
  const first = state.doc.lineAt(node.from);
  const last = state.doc.lineAt(node.to);
  const lines: string[] = [];
  for (let number = first.number; number <= last.number; number++) {
    lines.push(state.doc.line(number).text);
  }
  const read = (text: string) => cellsOf(text).map(({ from, to }) => text.slice(from, to));
  const [header = '', ruler = '', ...body] = lines;
  const width = read(header).length;
  const padded = (cells: string[]) =>
    Array.from({ length: width }, (_, index) => cells[index] ?? '');
  const line = state.doc.lineAt(head);
  const cells = cellsOf(line.text);
  const found = cells.findLastIndex(({ from }) => from <= head - line.from);
  return {
    from: first.from,
    to: last.to,
    rows: [header, ...body].map((text) => padded(read(text))),
    aligns: padded(read(ruler)).map(readAlign),
    row: Math.max(0, line.number - first.number - 1),
    column: Math.min(width - 1, Math.max(0, found)),
  };
}

const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Emoji_Presentation}]/u;

/** In a monospaced font, Chinese characters and emoji are twice as wide. */
const widthOf = (text: string): number =>
  [...text].reduce((sum, char) => sum + (WIDE.test(char) ? 2 : 1), 0);

function pad(text: string, width: number, align: Align): string {
  const space = Math.max(0, width - widthOf(text));
  const before = align === 'right' ? space : align === 'center' ? space >> 1 : 0;
  return ' '.repeat(before) + text + ' '.repeat(space - before);
}

const ruler = (width: number, align: Align): string =>
  (align === 'left' || align === 'center' ? ':' : '-') +
  '-'.repeat(width - 2) +
  (align === 'right' || align === 'center' ? ':' : '-');

/** Writes the table with straight columns and selects the text of one cell. */
function writeTable(state: EditorState, { from, to, rows, aligns, row, column }: Table) {
  const widths = aligns.map((_, index) =>
    Math.max(3, ...rows.map((cells) => widthOf(cells[index] ?? ''))),
  );
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  const lines = rows.map((cells) =>
    line(widths.map((width, index) => pad(cells[index] ?? '', width, aligns[index] ?? null))),
  );
  lines.splice(1, 0, line(widths.map((width, index) => ruler(width, aligns[index] ?? null))));
  const lineIndex = row ? row + 1 : 0;
  const lineStart = lines.slice(0, lineIndex).reduce((sum, text) => sum + text.length + 1, from);
  const cell = cellsOf(lines[lineIndex] ?? '')[column] ?? { from: 0, to: 0 };
  return state.update({
    changes: { from, to, insert: lines.join('\n') },
    selection: EditorSelection.single(lineStart + cell.from, lineStart + cell.to),
    userEvent: 'input',
    scrollIntoView: true,
  });
}

/** Runs only with the cursor in a table. The change may return null to do nothing. */
const inTable =
  (change: (table: Table) => Table | null): StateCommand =>
  ({ state, dispatch }) => {
    const table = readTable(state);
    if (!table) return false;
    const next = change(table);
    if (next) dispatch(writeTable(state, next));
    return true;
  };

const emptyRow = (table: Table) => table.aligns.map(() => '');

export const nextCell = inTable((table) => {
  const { rows, row, column, aligns } = table;
  if (column < aligns.length - 1) return { ...table, column: column + 1 };
  const isLast = row === rows.length - 1;
  return { ...table, rows: isLast ? [...rows, emptyRow(table)] : rows, row: row + 1, column: 0 };
});

export const previousCell = inTable((table) => {
  const { row, column, aligns } = table;
  if (column > 0) return { ...table, column: column - 1 };
  return row > 0 ? { ...table, row: row - 1, column: aligns.length - 1 } : null;
});

export const addRow = inTable((table) => ({
  ...table,
  rows: table.rows.toSpliced(table.row + 1, 0, emptyRow(table)),
  row: table.row + 1,
}));

export const deleteRow = inTable((table) =>
  // Without its header it would not be a table.
  table.row === 0
    ? null
    : {
        ...table,
        rows: table.rows.toSpliced(table.row, 1),
        row: Math.min(table.row, table.rows.length - 2),
      },
);

export const addColumn = inTable((table) => ({
  ...table,
  rows: table.rows.map((cells) => cells.toSpliced(table.column + 1, 0, '')),
  aligns: table.aligns.toSpliced(table.column + 1, 0, null),
  column: table.column + 1,
}));

export const deleteColumn = inTable((table) =>
  table.aligns.length === 1
    ? null
    : {
        ...table,
        rows: table.rows.map((cells) => cells.toSpliced(table.column, 1)),
        aligns: table.aligns.toSpliced(table.column, 1),
        column: Math.min(table.column, table.aligns.length - 2),
      },
);

const NEXT_ALIGN = { left: 'center', center: 'right', right: null } as const;

export const cycleAlign = inTable((table) => {
  const align = table.aligns[table.column] ?? null;
  return { ...table, aligns: table.aligns.with(table.column, align ? NEXT_ALIGN[align] : 'left') };
});

/** Enter goes down one row, adds one at the bottom, and leaves the table from an empty one. */
export const enterInTable: StateCommand = ({ state, dispatch }) => {
  const table = readTable(state);
  if (!table) return false;
  const { rows, row, to } = table;
  if (row < rows.length - 1) {
    dispatch(writeTable(state, { ...table, row: row + 1 }));
  } else if (row > 0 && rows[row]?.every((cell) => !cell)) {
    const start = state.doc.lineAt(to).from;
    const isEnd = to === state.doc.length;
    dispatch(
      state.update({
        changes: { from: start, to, insert: isEnd ? '\n' : '' },
        selection: { anchor: isEnd ? start + 1 : start },
        userEvent: 'input',
        scrollIntoView: true,
      }),
    );
  } else {
    dispatch(writeTable(state, { ...table, rows: [...rows, emptyRow(table)], row: row + 1 }));
  }
  return true;
};

export const isInTable = (state: EditorState): boolean => readTable(state) !== null;
