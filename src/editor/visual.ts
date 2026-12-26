import { syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, type Extension, Prec, type Range } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';
import type { SyntaxNodeRef } from '@lezer/common';
import { decodeAddress, wikiAddress, wikiLinkAt } from '@/markdown/links.ts';
import { addressOf, plainAddress } from './links.ts';
import { frontMatterEnd, type Look, readLook } from './look.ts';
import { isRevealed, revealField } from './reveal.ts';
import { isDead, libraryChanged, surroundings } from './surroundings.ts';
import { tables } from './tables.ts';
import { visualKeys } from './visual-keys.ts';
import { BulletWidget, CheckboxWidget, EmbedWidget, RuleWidget } from './widgets.ts';

const hidden = Decoration.replace({});

/** On a phone there is no room beside the text for the number signs of a heading. */
const compact = () => window.matchMedia?.('(max-width: 639px)').matches ?? false;

function kindClasses({ kind }: Look): string[] {
  if (kind === 'text') return [];
  return kind.startsWith('code-') ? ['cm-code', `cm-${kind}`] : [`cm-${kind}`];
}

function lineClasses(look: Look): string[] {
  const classes: string[] = [];
  if (look.heading) classes.push('cm-h', `cm-h${look.heading}`);
  classes.push(...kindClasses(look));
  if (look.quote) classes.push('cm-quote');
  if (look.depth) classes.push('cm-item');
  if (look.task?.done) classes.push('cm-done');
  return classes;
}

/** Bullets, checkboxes and the like, which replace everything in front of the text. */
function decorateLine(state: EditorState, look: Look, ranges: Range<Decoration>[]): void {
  const line = state.doc.lineAt(look.start);
  const { marker, task, hash } = look;
  let pos = line.from;
  const hide = (to: number) => {
    if (to > pos) ranges.push(hidden.range(pos, to));
    pos = Math.max(pos, to);
  };
  if (task) {
    hide(task.from);
    ranges.push(
      Decoration.replace({ widget: new CheckboxWidget(task.done) }).range(task.from, task.to),
    );
    pos = task.to;
  } else if (marker?.ordered) {
    hide(marker.from);
    ranges.push(Decoration.mark({ class: 'cm-number' }).range(marker.from, marker.to));
    pos = marker.to;
  } else if (marker) {
    hide(marker.from);
    ranges.push(
      Decoration.replace({ widget: new BulletWidget(look.depth) }).range(marker.from, marker.to),
    );
    pos = marker.to;
  }
  // In front of these there is a margin only outside of lists and quotes.
  if (hash && !look.depth && !look.quote && !compact()) {
    hide(hash.from);
    const attributes = { style: `--hash:${look.heading + 1}` };
    ranges.push(Decoration.mark({ class: 'cm-hash', attributes }).range(hash.from, hash.to));
    pos = hash.to;
  }
  hide(look.start);
}

function decorateInline(
  state: EditorState,
  from: number,
  to: number,
  ranges: Range<Decoration>[],
): void {
  const skipped = frontMatterEnd(state.doc);
  const source = state.facet(surroundings);
  const hide = (start: number, end: number) => {
    // Replacing a line break is not allowed here, and it would look odd anyway.
    if (end > start && state.doc.lineAt(start).to >= end) ranges.push(hidden.range(start, end));
  };
  const mark = (className: string, start: number, end: number, title?: string) => {
    if (end <= start) return;
    const attributes = title ? { title } : undefined;
    ranges.push(Decoration.mark({ class: className, attributes }).range(start, end));
  };
  const link = (address: string, start: number, end: number) => {
    const isMissing = isDead(address, source);
    const title = isMissing ? 'There is no such note or file' : decodeAddress(address);
    mark(isMissing ? 'cm-link missing' : 'cm-link', start, end, title);
  };
  const embed = (node: SyntaxNodeRef, address: string, text: string) => {
    const widget = new EmbedWidget(address, text, source);
    const isOnOneLine = state.doc.lineAt(node.from).to >= node.to;
    if (isShown(node) || !isOnOneLine) {
      ranges.push(Decoration.widget({ widget, side: 1 }).range(node.to));
    } else {
      ranges.push(Decoration.replace({ widget }).range(node.from, node.to));
    }
  };
  // Inside of something that shows its marks, everything does.
  let shownUntil = -1;
  const isShown = (node: SyntaxNodeRef) => {
    if (isRevealed(state, node.from, node.to)) shownUntil = Math.max(shownUntil, node.to);
    return node.to <= shownUntil;
  };

  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (node.to <= skipped) return false;
      switch (node.name) {
        case 'StrongEmphasis':
        case 'Emphasis':
        case 'Strikethrough':
        case 'InlineCode': {
          if (node.name === 'InlineCode') mark('cm-inline-code', node.from, node.to);
          if (isShown(node)) return;
          const { firstChild, lastChild } = node.node;
          if (firstChild) hide(firstChild.from, firstChild.to);
          if (lastChild) hide(lastChild.from, lastChild.to);
          return;
        }
        case 'Link': {
          const text = state.sliceDoc(node.from, node.to);
          if (text.startsWith('[^')) {
            const isDefinition = state.sliceDoc(node.to, node.to + 1) === ':';
            mark(isDefinition ? 'cm-footnote-label' : 'cm-footnote', node.from, node.to);
            if (!isDefinition && !isShown(node)) {
              hide(node.from, node.from + 2);
              hide(node.to - 1, node.to);
            }
            return;
          }
          const href = addressOf(state, node.node);
          if (href === null) return;
          const [open, close] = node.node.getChildren('LinkMark');
          if (!open || !close || open.to === close.from) return;
          link(href, open.to, close.from);
          if (isShown(node)) return;
          hide(open.from, open.to);
          hide(close.from, node.to);
          return;
        }
        case 'Image': {
          const href = addressOf(state, node.node);
          if (href === null) return;
          const alt = /^!\[([^\]]*)\]/.exec(state.sliceDoc(node.from, node.to))?.[1] ?? '';
          embed(node, href, alt.replace(/\\([!-/:-@[-`{-~])/g, '$1'));
          return false;
        }
        case 'WikiLink':
        case 'WikiEmbed': {
          const written = wikiLinkAt(state.sliceDoc(node.from, node.to), 0);
          if (!written) return false;
          const address = wikiAddress(written);
          if (written.isEmbed) embed(node, address, written.label ?? '');
          const text = node.node.getChild('WikiText') ?? node.node.getChild('WikiPath');
          if (!written.isEmbed && text) {
            link(address, text.from, text.to);
            if (!isShown(node)) {
              hide(node.from, text.from);
              hide(text.to, node.to);
            }
          }
          return false;
        }
        case 'Autolink': {
          const url = node.node.getChild('URL');
          if (url && !isShown(node)) {
            hide(node.from, url.from);
            hide(url.to, node.to);
          }
          return;
        }
        case 'URL': {
          const href = plainAddress(state, node);
          if (href) link(href, node.from, node.to);
          return;
        }
        case 'Escape':
          if (!isShown(node)) hide(node.from, node.from + 1);
          return;
        case 'HorizontalRule':
          if (!isRevealed(state, node.from, node.to)) {
            ranges.push(Decoration.replace({ widget: new RuleWidget() }).range(node.from, node.to));
          }
          return;
        case 'CodeInfo':
          mark('cm-code-info', node.from, node.to);
          return;
        case 'CodeMark':
          if (node.node.parent?.name === 'FencedCode') {
            const block = node.node.parent;
            if (!isRevealed(state, block.from, block.to)) hide(node.from, node.to);
          }
          return;
        case 'HTMLTag':
        case 'Comment':
          mark('cm-tag', node.from, node.to);
          return;
      }
    },
  });
}

interface Decorated {
  all: DecorationSet;
  /** The part of every line that belongs to the editor. The cursor jumps over it. */
  atomic: DecorationSet;
}

/** In the Markdown view only the font of code changes, but not the one of markers in front of it. */
const sourceClasses = (look: Look): string[] => (look.marker ? [] : kindClasses(look));

function decorate(view: EditorView, isVisual: boolean): Decorated {
  const { state } = view;
  const ranges: Range<Decoration>[] = [];
  const atomic: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      const look = readLook(state, line);
      const name = (isVisual ? lineClasses(look) : sourceClasses(look)).join(' ');
      if (name) {
        const style = isVisual ? `--quote:${look.quote};--depth:${look.depth}` : '';
        const attributes: Record<string, string> = style ? { style } : {};
        ranges.push(Decoration.line({ class: name, attributes }).range(line.from));
      }
      if (isVisual && look.start > line.from) {
        decorateLine(state, look, ranges);
        atomic.push(hidden.range(line.from, look.start));
      }
      pos = line.to + 1;
    }
    if (isVisual) decorateInline(state, from, to, ranges);
  }
  return { all: Decoration.set(ranges, true), atomic: Decoration.set(atomic, true) };
}

const plugin = (isVisual: boolean) =>
  ViewPlugin.fromClass(
    class {
      decorated: Decorated;

      constructor(view: EditorView) {
        this.decorated = decorate(view, isVisual);
      }

      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          syntaxTree(update.state) !== syntaxTree(update.startState) ||
          update.state.field(revealField, false) !== update.startState.field(revealField, false) ||
          update.transactions.some(({ effects }) => effects.some((it) => it.is(libraryChanged)))
        ) {
          this.decorated = decorate(update.view, isVisual);
        }
      }
    },
    {
      decorations: (self) => self.decorated.all,
      provide: (self) =>
        EditorView.atomicRanges.of(
          (view) => view.plugin(self)?.decorated.atomic ?? Decoration.none,
        ),
    },
  );

/**
 * Keeps the cursor out of bullets and other marks in front of the text. Coming from the right it
 * goes on to the line above, as if they were not there.
 */
const cursorGuard = EditorState.transactionFilter.of((transaction) => {
  const { selection, docChanged, startState } = transaction;
  if (!selection || docChanged) return transaction;
  let isMoved = false;
  const ranges = selection.ranges.map((range, index) => {
    if (!range.empty) return range;
    const line = startState.doc.lineAt(range.head);
    const { start } = readLook(startState, line);
    if (range.head >= start) return range;
    isMoved = true;
    const before = startState.selection.ranges[index];
    const comesFromRight = before?.empty && before.head === start && line.from > 0;
    const isStep = transaction.isUserEvent('select') && !transaction.isUserEvent('select.pointer');
    const pos = comesFromRight && isStep ? line.from - 1 : start;
    return EditorSelection.cursor(pos, range.assoc, range.bidiLevel ?? undefined, range.goalColumn);
  });
  if (!isMoved) return transaction;
  return [transaction, { selection: EditorSelection.create(ranges, selection.mainIndex) }];
});

/** Shows a note the way it will look, while its text stays plain Markdown. */
export const visualView: Extension = [
  plugin(true),
  tables,
  cursorGuard,
  Prec.high(keymap.of(visualKeys)),
];

/** Shows the Markdown itself. */
export const markdownView: Extension = plugin(false);
