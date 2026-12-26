import {
  acceptCompletion,
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  completionStatus,
  selectedCompletionIndex,
  setSelectedCompletion,
  startCompletion,
} from '@codemirror/autocomplete';
import { EditorSelection, type EditorState, type Extension } from '@codemirror/state';
import { type Command, EditorView, keymap } from '@codemirror/view';
import { languages } from '@/markdown/languages.ts';
import { FENCE } from '@/markdown/source.ts';
import { isInCode } from './code.ts';

/** Something to link to. */
export interface LinkOption {
  label: string;
  /** Tells apart what is called the same. */
  detail?: string;
  /** The link as a whole, brackets included. */
  text: string;
}

export interface SuggestionSource {
  /** All known tags. */
  tags(): string[];
  /** Notes and files, the most likely ones first. */
  targets(isEmbed: boolean): LinkOption[];
  /** The headings of the note that a path leads to. An empty one leads to this note. */
  headings(path: string, isEmbed: boolean): LinkOption[];
}

const suggestTags =
  (source: SuggestionSource) =>
  (context: CompletionContext): CompletionResult | null => {
    const word = context.matchBefore(/#[\p{L}\p{M}\p{N}_/-]*/u);
    if (!word || isInCode(context.state)) return null;
    const line = context.state.doc.lineAt(word.from);
    const before = line.text.slice(0, word.from - line.from);
    // At the start of a line a single number sign is more likely to become a heading.
    if (before ? !/\s$/.test(before) : word.text === '#') return null;
    const written = word.text.slice(1).toLowerCase();
    const options = source
      .tags()
      .filter((tag) => tag.toLowerCase() !== written)
      .map((tag) => ({ label: `#${tag}` }));
    return { from: word.from, options, validFor: /^#[\p{L}\p{M}\p{N}_/-]*$/u };
  };

/** Two brackets that are still open in front of the cursor. */
const OPEN_LINK = /!?\[\[(?:[^[\]\n|#]*#)?[^[\]\n|#]*$/;

const suggestLinks =
  (source: SuggestionSource) =>
  (context: CompletionContext): CompletionResult | null => {
    const open = context.matchBefore(OPEN_LINK);
    if (!open || isInCode(context.state)) return null;
    const isEmbed = open.text.startsWith('!');
    const start = open.from + (isEmbed ? 3 : 2);
    const hash = open.text.indexOf('#');
    const from = hash < 0 ? start : open.from + hash + 1;
    const found =
      hash < 0
        ? source.targets(isEmbed)
        : source.headings(context.state.sliceDoc(start, from - 1).trim(), isEmbed);
    const apply = (text: string) => (view: EditorView, _: Completion, __: number, to: number) => {
      const end = view.state.sliceDoc(to, to + 2) === ']]' ? to + 2 : to;
      view.dispatch({
        changes: { from: open.from, to: end, insert: text },
        selection: { anchor: open.from + text.length },
        userEvent: 'input.complete',
        scrollIntoView: true,
      });
    };
    // The order is kept. Otherwise they would be sorted by name.
    const options = found.map(({ label, detail, text }, i) => ({
      label,
      detail,
      apply: apply(text),
      sortText: String(i).padStart(6, '0'),
    }));
    return { from, options, validFor: /^[^[\]\n|#]*$/ };
  };

function suggestLanguages(context: CompletionContext): CompletionResult | null {
  const word = context.matchBefore(/^.*(?:`{3,}|~{3,})[\w+#-]*/);
  const fence = word && FENCE.exec(word.text);
  if (!fence) return null;
  const from = word.from + fence[0].length;
  if (from === context.pos && !context.explicit) return null;
  const options = languages.map(({ name }) => ({ label: name.toLowerCase() }));
  return { from, options, validFor: /^[\w+#-]*$/ };
}

const isInOpenLink = ({ doc, selection }: EditorState): boolean => {
  const { from, text } = doc.lineAt(selection.main.head);
  return OPEN_LINK.test(text.slice(0, selection.main.head - from));
};

/** Enter ends a line, so it takes a tag only if someone has chosen it. Nobody ends a line in "[[". */
const chooseFirstLink = EditorView.updateListener.of(({ state, view, docChanged }) => {
  if (completionStatus(state) !== 'active' || !isInOpenLink(state)) return;
  const index = selectedCompletionIndex(state);
  const isOutdated = index === null || (docChanged && index > 0);
  if (isOutdated) view.dispatch({ effects: setSelectedCompletion(0) });
});

export const suggestions = (source: SuggestionSource): Extension => [
  autocompletion({
    override: [suggestTags(source), suggestLinks(source), suggestLanguages],
    selectOnOpen: false,
    // Someone who types fast would get a line break or a tab instead of the first link.
    interactionDelay: 0,
    icons: false,
  }),
  chooseFirstLink,
  keymap.of([{ key: 'Tab', run: acceptCompletion }]),
];

/** Starts a link and shows what there is to link to. */
export const linkToNote: Command = (view) => {
  const { state } = view;
  const { from, to, empty } = state.selection.main;
  const text = state.sliceDoc(from, to);
  const insert = empty ? '[[' : `[[${text}]]`;
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(from + insert.length),
    userEvent: 'input',
    scrollIntoView: true,
  });
  // The toolbar gives the focus back only after this.
  if (empty) requestAnimationFrame(() => startCompletion(view));
  return true;
};
