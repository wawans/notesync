import {
  defaultKeymap,
  history,
  historyField,
  historyKeymap,
  indentLess,
  indentMore,
  insertTab,
} from '@codemirror/commands';
import { indentUnit, languageDataProp, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { openSearchPanel, search, searchKeymap } from '@codemirror/search';
import {
  Compartment,
  EditorSelection,
  EditorState,
  type Extension,
  type StateCommand,
  Transaction,
} from '@codemirror/state';
import {
  type Command,
  drawSelection,
  dropCursor,
  EditorView,
  type KeyBinding,
  keymap,
  placeholder,
  rectangularSelection,
} from '@codemirror/view';
import type { NodeType } from '@lezer/common';
import { classHighlighter, tagHighlighter, tags } from '@lezer/highlight';
import type { Surroundings } from '@/markdown/embeds.ts';
import { refresh } from '@/markdown/embeds.ts';
import { changesBetween } from './changes.ts';
import { codeInPlace, enterInCode, indentCode, outsideCode } from './code.ts';
import {
  type ActiveFormat,
  activeFormats,
  clearBlock,
  insertLink,
  toggleBlock,
  toggleInline,
} from './format.ts';
import { type Insertion, insertAt, markPlace, places, takePlace } from './insert.ts';
import { noteLanguage } from './language.ts';
import { links, type Target, targetAt } from './links.ts';
import { enterInList, moveItems, toggleTasks } from './lists.ts';
import { reveal, setFocused } from './reveal.ts';
import { settle } from './settle.ts';
import { type SuggestionSource, suggestions } from './suggest.ts';
import { libraryChanged, surroundings } from './surroundings.ts';
import { enterInTable, isInTable, nextCell, previousCell } from './table-commands.ts';
import { markdownView, visualView } from './visual.ts';
import { isInFirstRow } from './visual-keys.ts';

export type EditorMode = 'visual' | 'markdown';

export interface EditorEvents extends SuggestionSource {
  /** The text was changed by the user, not by `setText`. */
  onChange(text: string): void;
  onOpen(target: Target): void;
  onContext(context: EditorContext): void;
  /** The cursor wants to go further up than the first line. */
  onLeaveTop?(): void;
  /** What a note refers to. */
  surroundingsOf(id: string): Surroundings;
  /** Whether something that is dragged over the text can be dropped there. */
  canReceive(data: DataTransfer): boolean;
  /** Turns what was pasted or dropped into Markdown. Null leaves it to the editor. */
  onReceive(data: DataTransfer): Promise<Insertion[]> | null;
  /** Something is ready to be inserted, but by now the editor shows another note. */
  onLate(id: string, insertions: Insertion[]): void;
}

/** What the cursor is in. */
export interface EditorContext {
  formats: ReadonlySet<ActiveFormat>;
  inTable: boolean;
}

/* -------------------------------------------------------------- appearance */

const isMarkdown = (node: NodeType) => node.prop(languageDataProp) === noteLanguage.language.data;

/** Markdown gets names of its own, so that styles for code never affect the text around it. */
const markdownClasses = tagHighlighter(
  [
    { tag: tags.heading, class: 'md-heading' },
    { tag: tags.strong, class: 'md-strong' },
    { tag: tags.emphasis, class: 'md-emphasis' },
    { tag: tags.strikethrough, class: 'md-strike' },
    { tag: tags.monospace, class: 'md-code' },
    { tag: tags.url, class: 'md-url' },
    { tag: tags.comment, class: 'md-comment' },
    { tag: tags.tagName, class: 'md-hashtag' },
    { tag: [tags.processingInstruction, tags.contentSeparator, tags.escape], class: 'md-mark' },
    { tag: [tags.labelName, tags.string, tags.atom], class: 'md-label' },
  ],
  { scope: isMarkdown },
);

const codeClasses = { ...classHighlighter, scope: (node: NodeType) => !isMarkdown(node) };

/* --------------------------------------------------------------- behaviour */

const first =
  (...commands: StateCommand[]): StateCommand =>
  (target) =>
    commands.some((command) => command(target));

const followLink =
  (open: (target: Target) => void): Command =>
  ({ state }) => {
    const target = targetAt(state, state.selection.main.head);
    if (target) open(target);
    return target !== null;
  };

const leaveTop =
  (events: EditorEvents): Command =>
  (view) => {
    if (!events.onLeaveTop || !view.state.selection.main.empty || !isInFirstRow(view)) return false;
    events.onLeaveTop();
    return true;
  };

const noteKeys = (events: EditorEvents): readonly KeyBinding[] => [
  { key: 'Mod-b', run: toggleInline('bold') },
  { key: 'Mod-i', run: toggleInline('italic') },
  { key: 'Mod-Shift-x', run: toggleInline('strike') },
  { key: 'Mod-Shift-e', run: toggleInline('code') },
  { key: 'Mod-k', run: insertLink },
  { key: 'Mod-Alt-0', run: clearBlock },
  { key: 'Mod-Alt-1', run: toggleBlock('h1') },
  { key: 'Mod-Alt-2', run: toggleBlock('h2') },
  { key: 'Mod-Alt-3', run: toggleBlock('h3') },
  { key: 'Mod-Shift-7', run: toggleBlock('ordered') },
  { key: 'Mod-Shift-8', run: toggleBlock('bullet') },
  { key: 'Mod-Shift-9', run: toggleBlock('task') },
  { key: 'ArrowUp', run: leaveTop(events) },
  { key: 'Mod-Enter', run: outsideCode(toggleTasks) },
  { key: 'Mod-Enter', run: followLink((target) => events.onOpen(target)) },
  {
    key: 'Tab',
    run: first(nextCell, indentCode(1), outsideCode(moveItems(1)), (target) =>
      target.state.selection.main.empty ? insertTab(target) : indentMore(target),
    ),
    shift: first(previousCell, indentCode(-1), outsideCode(moveItems(-1)), indentLess),
  },
  { key: 'Enter', run: first(enterInTable, enterInCode, enterInList) },
];

const PAIRS: Record<string, string> = {
  '*': '*',
  _: '_',
  '`': '`',
  '~': '~',
  '"': '"',
  '(': ')',
  '[': ']',
  '{': '}',
};

/** Typing a mark with text selected puts it around the text instead of replacing it. */
const wrapSelection = EditorView.inputHandler.of((view, _from, _to, text) => {
  const close = PAIRS[text];
  const { state } = view;
  if (!close || state.readOnly || state.selection.ranges.some((range) => range.empty)) return false;
  const change = state.changeByRange((range) => ({
    changes: [
      { from: range.from, insert: text },
      { from: range.to, insert: close },
    ],
    range: EditorSelection.range(range.anchor + 1, range.head + 1),
  }));
  view.dispatch(state.update(change, { userEvent: 'input.type', scrollIntoView: true }));
  return true;
});

/** Files and the like, which the editor itself would insert as text or not at all. */
const receive = (events: EditorEvents, insert: NoteEditor['insert']): Extension =>
  EditorView.domEventHandlers({
    paste({ clipboardData }, { state }) {
      const ready = clipboardData && !state.readOnly && events.onReceive(clipboardData);
      if (ready) insert(ready);
      return Boolean(ready);
    },
    dragover(event) {
      if (!event.dataTransfer || !events.canReceive(event.dataTransfer)) return false;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      return true;
    },
    drop({ dataTransfer, clientX: x, clientY: y }, view) {
      const ready = dataTransfer && !view.state.readOnly && events.onReceive(dataTransfer);
      if (!ready) return false;
      const anchor = view.posAtCoords({ x, y }, false);
      view.dispatch({ selection: { anchor }, userEvent: 'select.pointer' });
      view.focus();
      insert(ready);
      return true;
    },
  });

const isFinePointer = window.matchMedia?.('(pointer: fine)').matches ?? true;

function behaviour(events: EditorEvents): Extension {
  return [
    history(),
    noteLanguage,
    indentUnit.of('  '),
    EditorState.tabSize.of(4),
    EditorView.lineWrapping,
    // On touch screens the selection and its handles come from the system.
    isFinePointer
      ? [EditorState.allowMultipleSelections.of(true), drawSelection(), rectangularSelection()]
      : [],
    dropCursor(),
    wrapSelection,
    codeInPlace,
    placeholder('Start writing…'),
    search({ top: true, scrollToMatch: (hit) => EditorView.scrollIntoView(hit, { y: 'center' }) }),
    // The line being written keeps some distance from the edges.
    EditorView.scrollMargins.of(() => ({ top: 16, bottom: 56 })),
    EditorState.phrases.of({
      next: 'Next',
      previous: 'Previous',
      'match case': 'Match case',
      regexp: 'Regexp',
      'by word': 'Whole words',
      replace: 'Replace',
      'replace all': 'Replace all',
      close: 'Close',
    }),
    suggestions(events),
    reveal,
    places,
    links((target) => events.onOpen(target)),
    syntaxHighlighting(markdownClasses),
    syntaxHighlighting(codeClasses),
    keymap.of([...noteKeys(events), ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
    EditorView.contentAttributes.of({
      'aria-label': 'Note text',
      spellcheck: 'true',
      autocorrect: 'on',
      autocapitalize: 'sentences',
    }),
  ];
}

/* ------------------------------------------------------------------ editor */

interface Opened {
  owner: NoteEditor;
  state: EditorState;
  scrollTop: number;
  line: number;
}

const MAX_REMEMBERED = 30;
/** Of all editors, so that the next one goes on where the last one was closed. */
const remembered = new Map<string, Opened>();

/** What can be moved to another editor, besides the text and the cursor. */
const FIELDS = { history: historyField };

/** The text editor for notes. Every note keeps its own cursor, scroll position and undo history. */
export class NoteEditor {
  readonly view: EditorView;
  /** The element that scrolls. It also contains the title above the text. */
  readonly #scroller: HTMLElement;
  readonly #events: EditorEvents;
  readonly #modeSlot = new Compartment();
  readonly #extensions: Extension;
  #mode: EditorMode;
  #id: string | null = null;
  #contextKey = '';

  constructor(parent: HTMLElement, scroller: HTMLElement, mode: EditorMode, events: EditorEvents) {
    this.#scroller = scroller;
    this.#events = events;
    this.#mode = mode;
    this.#extensions = [
      receive(events, this.insert),
      behaviour(events),
      EditorView.updateListener.of((update) => {
        const isOwn = update.transactions.some(
          (transaction) => transaction.docChanged && !transaction.annotation(Transaction.remote),
        );
        if (isOwn) events.onChange(update.state.doc.toString());
        if (
          update.docChanged ||
          update.selectionSet ||
          syntaxTree(update.state) !== syntaxTree(update.startState)
        ) {
          this.#reportContext();
        }
      }),
    ];
    this.view = new EditorView({ parent, state: this.#createState(null, '') });
  }

  #viewOf(mode: EditorMode): Extension {
    return mode === 'visual' ? visualView : markdownView;
  }

  #createState(id: string | null, doc: string, former?: EditorState): EditorState {
    const extensions = [
      id === null ? [] : surroundings.of(this.#events.surroundingsOf(id)),
      this.#modeSlot.of(this.#viewOf(this.#mode)),
      this.#extensions,
    ];
    if (!former) return EditorState.create({ doc, extensions });
    return EditorState.fromJSON(former.toJSON(FIELDS), { extensions }, FIELDS);
  }

  #reportContext(): void {
    const { state } = this.view;
    const formats = activeFormats(state);
    const inTable = isInTable(state);
    const key = `${[...formats].join()}|${inTable}`;
    if (key === this.#contextKey) return;
    this.#contextKey = key;
    this.#events.onContext({ formats, inTable });
  }

  open(id: string, text: string): void {
    if (id !== this.#id) {
      this.#remember();
      this.#id = id;
      const opened = remembered.get(id);
      const isOwn = opened?.owner === this;
      this.view.setState(isOwn ? opened.state : this.#createState(id, text, opened?.state));
      this.view.dispatch({
        effects: [
          this.#modeSlot.reconfigure(this.#viewOf(this.#mode)),
          setFocused.of(this.view.hasFocus),
        ],
      });
      this.#scroller.scrollTop = opened?.scrollTop ?? 0;
      if (opened && opened.line > 0) {
        settle(() => {
          if (this.#id === id) this.scrollToLine(opened.line);
        });
      }
      this.#contextKey = '';
      this.#reportContext();
    }
    this.setText(text);
  }

  #remember(): void {
    if (this.#id === null) return;
    remembered.delete(this.#id);
    remembered.set(this.#id, {
      owner: this,
      state: this.view.state,
      scrollTop: this.#scroller.scrollTop,
      line: this.topLine,
    });
    const oldest = remembered.keys().next().value;
    if (remembered.size > MAX_REMEMBERED && oldest) remembered.delete(oldest);
  }

  /** Takes over a change from outside. The cursor stays where it is and undo ignores it. */
  setText(text: string): void {
    const { doc } = this.view.state;
    if (doc.length === text.length && doc.toString() === text) return;
    this.view.dispatch({
      changes: changesBetween(doc.toString(), text),
      annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
    });
  }

  setMode(mode: EditorMode): void {
    if (mode === this.#mode) return;
    this.#mode = mode;
    this.view.dispatch({ effects: this.#modeSlot.reconfigure(this.#viewOf(mode)) });
  }

  /** Looks again at everything the note refers to. */
  refresh(): void {
    const { state, contentDOM } = this.view;
    refresh(contentDOM, state.facet(surroundings));
    this.view.dispatch({ effects: libraryChanged.of(null) });
  }

  run(command: Command): void {
    command(this.view);
    this.view.focus();
  }

  /** Takes the place of what is selected as soon as it is ready, or goes to the end of the note. */
  readonly insert = async (ready: Promise<Insertion[]>, isAtEnd = false): Promise<void> => {
    const { view } = this;
    const id = this.#id;
    if (!isAtEnd && !view.state.selection.main.empty) {
      view.dispatch(view.state.replaceSelection(''), { userEvent: 'delete' });
    }
    const { state } = view;
    const place = markPlace(view, isAtEnd ? state.doc.length : state.selection.main.head);
    // Whoever has promised it also says what went wrong.
    const insertions = await ready.catch(() => []);
    if (this.#id !== id) {
      if (id !== null && insertions.length > 0) this.#events.onLate(id, insertions);
      return;
    }
    const pos = takePlace(view, place);
    if (pos !== null && insertions.length > 0) view.dispatch(insertAt(view.state, pos, insertions));
  };

  find(): void {
    openSearchPanel(this.view);
  }

  focus(): void {
    this.view.focus();
  }

  /** Puts the cursor in front of the text, or behind it. */
  focusAt(place: 'start' | 'end'): void {
    const anchor = place === 'start' ? 0 : this.view.state.doc.length;
    this.view.dispatch({ selection: { anchor }, scrollIntoView: true });
    this.view.focus();
  }

  /** Where the upper edge of the scroller is, measured from the start of the text. */
  get #edge(): number {
    return this.#scroller.getBoundingClientRect().top - this.view.documentTop;
  }

  /** The line at the upper edge, counted from zero, with a fraction for the part scrolled by. */
  get topLine(): number {
    const { view } = this;
    const edge = this.#edge;
    if (edge <= 0) return 0;
    const block = view.lineBlockAtHeight(edge);
    const line = view.state.doc.lineAt(block.from).number - 1;
    const count = view.state.doc.lineAt(block.to).number - line;
    const share = block.height ? Math.min(1, Math.max(0, (edge - block.top) / block.height)) : 0;
    return line + share * count;
  }

  scrollToLine(line: number): void {
    const { view } = this;
    const { doc } = view.state;
    const whole = Math.min(doc.lines - 1, Math.max(0, Math.floor(line)));
    const block = view.lineBlockAt(doc.line(whole + 1).from);
    // A table in the visual view is one block of several lines.
    const first = doc.lineAt(block.from).number - 1;
    const count = doc.lineAt(block.to).number - first;
    const top = block.top + Math.min(1, Math.max(0, (line - first) / count)) * block.height;
    this.#scroller.scrollTop += top - this.#edge;
  }

  destroy(): void {
    this.#remember();
    this.#id = null;
    this.view.destroy();
  }
}
