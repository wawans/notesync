import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState, type StateCommand } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { noteLanguage } from '@/editor/language.ts';
import {
  addColumn,
  addRow,
  cellsOf,
  cycleAlign,
  deleteColumn,
  deleteRow,
  enterInTable,
  nextCell,
  previousCell,
} from '@/editor/table-commands.ts';

/** "¦" is the cursor. */
function run(marked: string, ...commands: StateCommand[]): string {
  const anchor = marked.indexOf('¦');
  const doc = marked.replace('¦', '');
  let state = EditorState.create({ doc, selection: { anchor }, extensions: noteLanguage });
  for (const command of commands) {
    ensureSyntaxTree(state, state.doc.length, 1000);
    const isDone = command({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    });
    if (!isDone) return 'not in a table';
  }
  const { from, to } = state.selection.main;
  const text = state.doc.toString();
  return from === to
    ? `${text.slice(0, from)}¦${text.slice(from)}`
    : `${text.slice(0, from)}‹${text.slice(from, to)}›${text.slice(to)}`;
}

const table = '| a¦ | b |\n|---|:-:|\n| long text | 2 |';

describe('table cells', () => {
  it('are found with and without outer bars', () => {
    const read = (text: string) => cellsOf(text).map(({ from, to }) => text.slice(from, to));
    expect(read('| a | b |')).toEqual(['a', 'b']);
    expect(read('a|b')).toEqual(['a', 'b']);
    expect(read('| a \\| b | |')).toEqual(['a \\| b', '']);
    expect(read('||')).toEqual(['']);
  });
});

describe('moving through a table', () => {
  it('goes from cell to cell and straightens the columns', () => {
    expect(run(table, nextCell)).toBe(
      '| a         | ‹b›  |\n| --------- | :-: |\n| long text |  2  |'.replace('‹b›  |', ' ‹b›  |'),
    );
    expect(run(table, nextCell, nextCell)).toContain('| ‹long text› |');
    expect(run(table, nextCell, previousCell)).toContain('| ‹a› ');
  });

  it('adds a row behind the last cell', () => {
    expect(run('| a | b |\n|---|---|\n| 1 | 2¦ |', nextCell)).toBe(
      '| a   | b   |\n| --- | --- |\n| 1   | 2   |\n| ¦    |     |',
    );
  });

  it('goes down with enter, and leaves from an empty last row', () => {
    expect(run(table, enterInTable)).toContain('| ‹long text› |');
    const grown = run('| a |\n|---|\n| 1¦ |', enterInTable);
    expect(grown).toBe('| a   |\n| --- |\n| 1   |\n| ¦    |');
    expect(run(grown, enterInTable)).toBe('| a   |\n| --- |\n| 1   |\n\n¦');
  });

  it('counts wide characters twice', () => {
    expect(run('| 日本 | b |\n|---|---|\n| 1¦ | 2 |', nextCell)).toBe(
      '| 日本 | b   |\n| ---- | --- |\n| 1    | ‹2›   |',
    );
  });

  it('is only for tables', () => {
    expect(run('te¦xt', nextCell)).toBe('not in a table');
    expect(run('- | a¦ | b |\n  |---|---|', nextCell)).toBe('not in a table');
  });
});

describe('changing a table', () => {
  const small = '| a   | b   |\n| --- | --- |\n| 1   | ¦2   |';

  it.each([
    ['adds a row', addRow, '| a   | b   |\n| --- | --- |\n| 1   | 2   |\n|     | ¦    |'],
    ['deletes a row', deleteRow, '| a   | ‹b›   |\n| --- | --- |'],
    ['adds a column', addColumn, '| a   | b   |     |\n| --- | --- | --- |\n| 1   | 2   | ¦    |'],
    ['deletes a column', deleteColumn, '| a   |\n| --- |\n| ‹1›   |'],
    ['aligns a column', cycleAlign, '| a   | b   |\n| --- | :-- |\n| 1   | ‹2›   |'],
  ])('%s', (_name, command, after) => {
    expect(run(small, command)).toBe(after);
  });

  it('keeps the header and the last column', () => {
    const one = '| a¦ |\n| --- |';
    expect(run(one, deleteRow)).toBe(one);
    expect(run(one, deleteColumn)).toBe(one);
  });
});
