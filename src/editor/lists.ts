import { insertNewlineContinueMarkupCommand } from '@codemirror/lang-markdown';
import type { ChangeSpec, EditorState, StateCommand, Transaction } from '@codemirror/state';
import { Outline, type OutlineLine } from './outline.ts';
import { readPrefix, selectedLines } from './prefix.ts';

/** Puts the changes of an outline into effect. The cursor stays with its text. */
export function applyOutline(state: EditorState, outline: Outline, userEvent: string): Transaction {
  const changes = state.changes(outline.changes());
  return state.update({
    changes,
    // Typing goes on behind a new marker, not in front of it.
    selection: state.selection.map(changes, 1),
    userEvent,
    scrollIntoView: true,
  });
}

/** Moves the selected items one level in or out. Returns false outside of lists. */
export const moveItems =
  (direction: 1 | -1): StateCommand =>
  ({ state, dispatch }) => {
    const outline = new Outline(state);
    if (!outline.selected.some((line) => line.width)) return false;
    outline.move(direction);
    dispatch(applyOutline(state, outline, direction > 0 ? 'input.indent' : 'delete.dedent'));
    return true;
  };

/** Checks or unchecks every task in the selection. Returns false if there is none. */
export const toggleTasks: StateCommand = ({ state, dispatch }) => {
  const tasks = selectedLines(state).flatMap((line) => {
    const { task } = readPrefix(line.text);
    return task ? [{ at: line.from + task.from + 1, done: task.done }] : [];
  });
  if (!tasks.length) return false;
  const insert = tasks.every((task) => task.done) ? ' ' : 'x';
  dispatch(
    state.update({
      changes: tasks.map(({ at }) => ({ from: at, to: at + 1, insert })),
      userEvent: 'input',
    }),
  );
  return true;
};

/** An empty item moves out by one level, and in the end out of the list. */
export const leaveEmptyItem: StateCommand = ({ state, dispatch }) => {
  const { main, ranges } = state.selection;
  const { from, text } = state.doc.lineAt(main.head);
  const { content } = readPrefix(text);
  if (!main.empty || ranges.length > 1 || text.slice(content).trim()) return false;
  if (main.head < from + content) return false;

  const outline = new Outline(state);
  const [line] = outline.selected;
  if (!line || (!line.width && !outline.isInside(line))) return false;
  if (line.width && outline.isInside(line)) outline.moveOut(line);
  else outline.setText(line, '', 0);
  dispatch(applyOutline(state, outline, 'input'));
  return true;
};

const continueMarkup = insertNewlineContinueMarkupCommand({ nonTightLists: false });

/** What the item after this one starts with. A checkbox is not checked there. */
function nextPrefix({ text, start }: OutlineLine, number: string): string {
  const marker = /^\d*([-+*.)])([ \t]*)(\[[ xX]\])?/.exec(text.slice(start));
  const [, sign = '-', space = ' ', box] = marker ?? [];
  const gap = space.length > 4 ? ' ' : space;
  return `${text.slice(0, start)}${number}${sign}${gap}${box ? '[ ] ' : ''}`;
}

/** Enter starts the next item, or ends the list if the item is still empty. */
export const enterInList: StateCommand = ({ state, dispatch }) => {
  if (leaveEmptyItem({ state, dispatch })) return true;
  const results: Transaction[] = [];
  if (!continueMarkup({ state, dispatch: (transaction) => results.push(transaction) })) {
    return false;
  }
  const [result] = results;
  if (!result) return true;

  // CodeMirror knows whether there is a new item. But it counts on even if there is none, gets the
  // indentation wrong with tabs, and lets go of what is inside of items if a number gets longer.
  const { main, ranges } = state.selection;
  const added: { from: number; to: number; insert: string }[] = [];
  result.changes.iterChanges((from, to, _newFrom, _newTo, text) => {
    if (from <= main.head && main.head <= to) added.push({ from, to, insert: text.toString() });
  });
  const [line] = added;
  const outline = new Outline(state);
  const [item] = outline.selected;
  const lastBreak = line?.insert.lastIndexOf('\n') ?? 0;
  const isNewItem = line !== undefined && /[^\s>]/.test(line.insert);
  // An item can be all the text of another one, as in "- 1. text". Only the inner one goes on then.
  const isSimple = item && item.width > 0 && !readPrefix(item.text.slice(item.content)).marker;
  const isInList = item && (item.width > 0 || outline.isInside(item));
  if (!line || !isInList || ranges.length > 1 || (isNewItem && !isSimple)) {
    dispatch(result);
    return true;
  }
  let others: ChangeSpec[] = [];
  if (isNewItem) {
    const second = outline.split(item);
    others = outline.changes();
    const prefix = nextPrefix(item, outline.numberOf(second));
    line.insert = line.insert.slice(0, lastBreak + 1) + prefix;
    // The marker keeps its space, even if all of the text moves to the next line.
    line.from = Math.max(line.from, Math.min(main.head, item.from + item.content));
  }
  dispatch(
    state.update({
      changes: [line, ...others],
      selection: { anchor: line.from + line.insert.length },
      userEvent: 'input',
      scrollIntoView: true,
    }),
  );
  return true;
};
