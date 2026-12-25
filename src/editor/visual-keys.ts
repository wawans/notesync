import { EditorSelection, type StateCommand } from '@codemirror/state';
import type { Command, EditorView, KeyBinding } from '@codemirror/view';
import { leaveEmptyItem, moveItems } from './lists.ts';
import { readLook } from './look.ts';
import { cellsOf } from './table-commands.ts';
import { tableBetween } from './tables.ts';

/** Removes the mark in front of the text: first a heading or list item, then the quote. */
export const deletePrefix: StateCommand = ({ state, dispatch }) => {
  const { main, ranges } = state.selection;
  if (!main.empty || ranges.length > 1) return false;
  const line = state.doc.lineAt(main.head);
  const look = readLook(state, line);
  if (main.head !== look.start || look.start === line.from) return false;
  if (look.marker && !look.hash) {
    if (look.depth > 1) return moveItems(-1)({ state, dispatch });
    // Whatever is typed here next would become more text of the item above.
    const next = line.number < state.doc.lines ? state.doc.line(line.number + 1).text : '';
    if (look.start === line.to && !next.trim()) return leaveEmptyItem({ state, dispatch });
  }

  let { from } = line;
  if (look.hash) ({ from } = look.hash);
  else if (look.marker) ({ from } = look.marker);
  else if (look.quote) from += line.text.slice(0, look.start - line.from).lastIndexOf('>');
  else from -= 1;
  dispatch(
    state.update({
      changes: { from, to: look.start },
      userEvent: 'delete.backward',
      scrollIntoView: true,
    }),
  );
  return true;
};

/** Joins the next line to this one without its marks. */
export const deleteBreak: StateCommand = ({ state, dispatch }) => {
  const { main, ranges } = state.selection;
  if (!main.empty || ranges.length > 1) return false;
  const line = state.doc.lineAt(main.head);
  if (main.head !== line.to || line.number === state.doc.lines || !line.text.trim()) return false;
  const next = state.doc.line(line.number + 1);
  const { start } = readLook(state, next);
  if (start === next.from) return false;
  dispatch(
    state.update({
      changes: { from: line.to, to: start },
      userEvent: 'delete.forward',
      scrollIntoView: true,
    }),
  );
  return true;
};

/** Enter right in front of a heading makes room above it. The heading stays a heading. */
export const breakBeforeHeading: StateCommand = ({ state, dispatch }) => {
  const { main } = state.selection;
  const line = state.doc.lineAt(main.head);
  const look = readLook(state, line);
  if (!main.empty || !look.hash || main.head !== look.start || look.start === line.to) return false;
  dispatch(
    state.update({
      changes: { from: look.hash.from, insert: state.lineBreak },
      userEvent: 'input',
      scrollIntoView: true,
    }),
  );
  return true;
};

const goToStart =
  (extend: boolean): Command =>
  (view) => {
    const { state } = view;
    const ranges = state.selection.ranges.map((range) => {
      const { head } = view.moveToLineBoundary(range, false);
      const { start } = readLook(state, state.doc.lineAt(range.head));
      const pos = range.head >= start ? Math.max(head, start) : head;
      return extend ? EditorSelection.range(range.anchor, pos) : EditorSelection.cursor(pos, 1);
    });
    view.dispatch({
      selection: EditorSelection.create(ranges, state.selection.mainIndex),
      userEvent: 'select',
      scrollIntoView: true,
    });
    return true;
  };

/** Whether there is no text above the cursor, not even another row of the same line. */
export function isInFirstRow(view: EditorView): boolean {
  const { main } = view.state.selection;
  if (main.head > view.state.doc.line(1).to) return false;
  const start = view.coordsAtPos(0, 1);
  const here = view.coordsAtPos(main.head, main.assoc || 1);
  return !start || !here || (here.top + here.bottom) / 2 < start.bottom;
}

/**
 * Up and down. The built-in commands pass by tables, and forget the column they started in as soon
 * as they come across a bullet.
 */
const moveRow =
  (forward: boolean): Command =>
  (view) => {
    const { state } = view;
    const { main, ranges } = state.selection;
    if (!main.empty || ranges.length > 1 || (!forward && isInFirstRow(view))) return false;
    const { head, assoc } = main;
    const coords = view.coordsAtPos(head, assoc || (forward ? 1 : -1));
    if (!coords) return false;
    const goal = main.goalColumn ?? coords.left - view.contentDOM.getBoundingClientRect().left;
    const moved = view.moveVertically(
      EditorSelection.cursor(head, assoc, undefined, goal),
      forward,
    );
    if (moved.head === head) return false;

    let pos = moved.head;
    const table = tableBetween(state, head, pos);
    if (table) {
      const row = state.doc.lineAt(forward ? table.from : table.to);
      pos = row.from + (cellsOf(row.text)[0]?.to ?? 0);
    }
    view.dispatch({
      selection: EditorSelection.create([
        EditorSelection.cursor(pos, moved.assoc, undefined, goal),
      ]),
      userEvent: 'select',
      scrollIntoView: true,
    });
    return true;
  };

export const visualKeys: readonly KeyBinding[] = [
  { key: 'ArrowUp', run: moveRow(false) },
  { key: 'ArrowDown', run: moveRow(true) },
  { key: 'Backspace', run: deletePrefix },
  { key: 'Delete', run: deleteBreak },
  { key: 'Enter', run: breakBeforeHeading },
  { key: 'Home', run: goToStart(false), shift: goToStart(true) },
  { mac: 'Cmd-ArrowLeft', run: goToStart(false), shift: goToStart(true) },
];
