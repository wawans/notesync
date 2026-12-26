import {
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
  type TransactionSpec,
} from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { readLook } from './look.ts';

/** Markdown for something that comes from outside of the text. */
export interface Insertion {
  text: string;
  /** Whether it shows something, such as a picture. Links are a part of the text around them. */
  isShown: boolean;
}

/* ------------------------------------------------- places to come back to */

const setPlace = StateEffect.define<{ key: object; pos: number | null }>({
  map: ({ key, pos }, changes) => ({ key, pos: pos === null ? null : changes.mapPos(pos, 1) }),
});

/** Where something will be inserted as soon as it is ready. Moves along with the text. */
const placesField = StateField.define<ReadonlyMap<object, number>>({
  create: () => new Map(),
  update(value, { changes, effects }) {
    const set = effects.filter((effect) => effect.is(setPlace));
    if (value.size === 0 && set.length === 0) return value;
    const next = new Map([...value].map(([key, pos]) => [key, changes.mapPos(pos, 1)]));
    for (const { value: place } of set) {
      if (place.pos === null) next.delete(place.key);
      else next.set(place.key, place.pos);
    }
    return next;
  },
});

export const places: Extension = placesField;

export function markPlace(view: EditorView, pos: number): object {
  const key = {};
  view.dispatch({ effects: setPlace.of({ key, pos }) });
  return key;
}

/** Null if the text is another one by now. */
export function takePlace(view: EditorView, key: object): number | null {
  const pos = view.state.field(placesField).get(key) ?? null;
  if (pos !== null) view.dispatch({ effects: setPlace.of({ key, pos: null }) });
  return pos;
}

/* --------------------------------------------------------------- inserting */

/** What is shown gets a paragraph of its own, unless the place is in the middle of something. */
export function insertAt(
  state: EditorState,
  pos: number,
  insertions: readonly Insertion[],
): TransactionSpec {
  const texts = insertions.map(({ text }) => text);
  const line = state.doc.lineAt(pos);
  const look = readLook(state, line);
  const isBlank = !line.text.trim();
  const isPlain = look.kind === 'text' && !look.quote && !look.depth && !look.heading;
  const isBlock = insertions.some(({ isShown }) => isShown);
  const isAtCursor = state.selection.main.empty && state.selection.main.head === pos;
  const spec = (from: number, to: number, insert: string, end: number): TransactionSpec => ({
    changes: { from, to, insert },
    // Whoever has moved on in the meantime should not be called back.
    ...(isAtCursor ? { selection: { anchor: end }, scrollIntoView: true } : {}),
    userEvent: 'input.paste',
  });
  if (!isBlock || !isPlain || (!isBlank && pos < line.to)) {
    const insert = texts.join(isBlock ? ' ' : '\n');
    return spec(pos, pos, insert, pos + insert.length);
  }
  const isEmpty = (number: number) =>
    number > 0 && number <= state.doc.lines && state.doc.line(number).length === 0;
  const isFree = line.number === 1 || !state.doc.line(line.number - 1).text.trim();
  const lead = isBlank ? (isFree ? '' : '\n') : '\n\n';
  // The cursor goes on two lines below. Right below it would still be the same paragraph.
  let below = 0;
  while (below < 2 && isEmpty(line.number + below + 1)) below++;
  const insert = lead + texts.join('\n\n') + '\n'.repeat(2 - below);
  const from = isBlank ? line.from : line.to;
  return spec(from, line.to, insert, from + insert.length + below);
}
