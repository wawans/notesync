import {
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
  type Transaction,
} from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';

/**
 * The visual editor hides syntax marks like "**" except next to the cursor. This keeps track of
 * where that is.
 */
interface Reveal {
  focused: boolean;
  /** While the mouse button is down nothing may move, or the pointer would miss its target. */
  pressed: boolean;
  /** Both ends of every selected range. What lies between them stays as it is. */
  at: readonly number[];
}

export const setFocused = StateEffect.define<boolean>();
const setPressed = StateEffect.define<boolean>();

function endsOfSelection(state: EditorState): number[] {
  return state.selection.ranges.flatMap(({ anchor, head }) =>
    anchor === head ? [head] : [anchor, head],
  );
}

function update(value: Reveal, transaction: Transaction): Reveal {
  let { focused, pressed } = value;
  for (const effect of transaction.effects) {
    if (effect.is(setFocused)) focused = effect.value;
    if (effect.is(setPressed)) pressed = effect.value;
  }
  let at: readonly number[] = [];
  if (pressed) at = value.at.map((pos) => transaction.changes.mapPos(pos));
  else if (focused) at = endsOfSelection(transaction.state);
  const isSame =
    focused === value.focused &&
    pressed === value.pressed &&
    at.length === value.at.length &&
    at.every((pos, index) => pos === value.at[index]);
  return isSame ? value : { focused, pressed, at };
}

export const revealField = StateField.define<Reveal>({
  create: () => ({ focused: false, pressed: false, at: [] }),
  update,
});

export function isRevealed(state: EditorState, from: number, to: number): boolean {
  return state.field(revealField, false)?.at.some((pos) => pos >= from && pos <= to) ?? false;
}

const pressTracker = ViewPlugin.fromClass(
  class {
    readonly #view: EditorView;

    constructor(view: EditorView) {
      this.#view = view;
      window.addEventListener('mouseup', this.#release);
      window.addEventListener('dragend', this.#release);
      window.addEventListener('blur', this.#release);
    }

    #release = () => {
      if (this.#view.state.field(revealField).pressed) {
        this.#view.dispatch({ effects: setPressed.of(false) });
      }
    };

    destroy() {
      window.removeEventListener('mouseup', this.#release);
      window.removeEventListener('dragend', this.#release);
      window.removeEventListener('blur', this.#release);
    }
  },
  {
    eventObservers: {
      mousedown(event, view) {
        if (event.button === 0) view.dispatch({ effects: setPressed.of(true) });
      },
    },
  },
);

export const reveal: Extension = [
  revealField,
  pressTracker,
  EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing)),
];
