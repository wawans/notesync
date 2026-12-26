import { syntaxTree } from '@codemirror/language';
import {
  type EditorState,
  type Extension,
  type Range,
  StateField,
  type Transaction,
} from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import type { Surroundings } from '@/markdown/embeds.ts';
import { renderNodes } from '@/markdown/preview-dom.ts';
import { frontMatterEnd } from './look.ts';
import { isRevealed, revealField } from './reveal.ts';
import { surroundings } from './surroundings.ts';
import { cellsOf } from './table-commands.ts';

class TableWidget extends WidgetType {
  readonly source: string;
  readonly surroundings: Surroundings;

  constructor(source: string, around: Surroundings) {
    super();
    this.source = source;
    this.surroundings = around;
  }

  override eq(other: TableWidget) {
    return other.source === this.source && other.surroundings === this.surroundings;
  }

  toDOM(view: EditorView) {
    const dom = document.createElement('div');
    dom.className = 'cm-table-widget prose';
    dom.append(...renderNodes(this.source, this.surroundings));
    dom.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      view.focus();
      view.dispatch({ selection: { anchor: this.#posOf(event.target, view.posAtDOM(dom)) } });
    });
    // Links inside of the table would leave the app. The cursor goes there instead.
    dom.addEventListener('click', (event) => {
      if (!event.ctrlKey && !event.metaKey) event.preventDefault();
    });
    return dom;
  }

  /** The end of the text in the cell that was clicked. */
  #posOf(target: EventTarget | null, start: number): number {
    const cell = target instanceof Element ? target.closest('th, td') : null;
    const row = cell?.parentElement;
    const table = cell?.closest('table');
    if (!cell || !row || !table) return start;
    const rowIndex = [...table.querySelectorAll('tr')].indexOf(row as HTMLTableRowElement);
    // The second line of the source is the ruler below the header.
    const lineIndex = rowIndex > 0 ? rowIndex + 1 : 0;
    const lines = this.source.split('\n');
    const offset = lines.slice(0, lineIndex).join('\n').length + (lineIndex ? 1 : 0);
    const inLine = cellsOf(lines[lineIndex] ?? '')[[...row.children].indexOf(cell)];
    return start + offset + (inLine?.to ?? 0);
  }

  override get estimatedHeight() {
    return (this.source.split('\n').length - 1) * 38;
  }
}

/** Tables turn into source as long as the cursor is in them. */
function decorate(state: EditorState): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const skipped = frontMatterEnd(state.doc);
  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== 'Table' || node.to <= skipped) continue;
    const from = state.doc.lineAt(node.from).from;
    const { to } = state.doc.lineAt(node.to);
    if (isRevealed(state, from, to)) continue;
    const widget = new TableWidget(state.sliceDoc(from, to), state.facet(surroundings));
    ranges.push(Decoration.replace({ widget, block: true }).range(from, to));
  }
  return Decoration.set(ranges);
}

const field = StateField.define<DecorationSet>({
  create: decorate,
  update(value, transaction: Transaction) {
    const { state, startState } = transaction;
    const isSame =
      !transaction.docChanged &&
      syntaxTree(state) === syntaxTree(startState) &&
      state.field(revealField) === startState.field(revealField);
    return isSame ? value : decorate(state);
  },
  provide: (self) => EditorView.decorations.from(self),
});

/** The rendered table someone would pass on the way from one position to another. */
export function tableBetween(
  state: EditorState,
  from: number,
  to: number,
): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null;
  state.field(field, false)?.between(Math.min(from, to), Math.max(from, to), (start, end) => {
    found = { from: start, to: end };
    // Going down the first one counts, going up the last one.
    return from < to ? false : undefined;
  });
  return found;
}

export const tables: Extension = field;
