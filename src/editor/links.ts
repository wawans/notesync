import { syntaxTree } from '@codemirror/language';
import { type EditorState, StateField, type Text } from '@codemirror/state';
import { EditorView, showTooltip, type Tooltip } from '@codemirror/view';
import type { SyntaxNode, SyntaxNodeRef } from '@lezer/common';
import { decodeAddress, wikiAddress, wikiLinkAt } from '@/markdown/links.ts';
import { revealField } from './reveal.ts';

export type Target = { from: number; to: number } & ({ href: string } | { tag: string });

const definitions = new WeakMap<Text, Map<string, string>>();
const normalize = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase();

/** Addresses given further down in the note, as in "[label]: https://example.com". */
function findDefinition(doc: Text, label: string): string | undefined {
  let known = definitions.get(doc);
  if (!known) {
    known = new Map();
    for (const [, name = '', address = ''] of doc
      .toString()
      .matchAll(/^ {0,3}\[([^^\]][^\]]*)\]:[ \t]*(\S+)/gm)) {
      if (!known.has(normalize(name))) known.set(normalize(name), address);
    }
    definitions.set(doc, known);
  }
  return known.get(normalize(label));
}

function clean(address: string): string {
  const plain = address.replace(/^<|>$/g, '').replace(/\\([!-/:-@[-`{-~])/g, '$1');
  if (/^www\./i.test(plain)) return `https://${plain}`;
  if (/^[^\s:/@]+@[^\s:/@]+$/.test(plain)) return `mailto:${plain}`;
  return plain;
}

/** Where a link or an image points to. Null for text that merely stands in brackets. */
export function addressOf(state: EditorState, node: SyntaxNode): string | null {
  const url = node.getChild('URL');
  if (url) return clean(state.sliceDoc(url.from, url.to));
  const label = node.getChild('LinkLabel');
  const text = label
    ? state.sliceDoc(label.from + 1, label.to - 1)
    : state.sliceDoc(node.from, node.to).replace(/^!?\[|\]$/g, '');
  const address = text && !text.startsWith('^') ? findDefinition(state.doc, text) : undefined;
  return address === undefined ? null : clean(address);
}

/** A plain address in the text. Inside of links these are part of the link. */
export function plainAddress(state: EditorState, node: SyntaxNodeRef): string | null {
  const parent = node.node.parent?.name;
  if (parent === 'Link' || parent === 'Image' || parent === 'LinkReference') return null;
  return clean(state.sliceDoc(node.from, node.to));
}

/** The link, picture or tag at a position. */
export function targetAt(state: EditorState, pos: number): Target | null {
  for (const side of [-1, 1] as const) {
    let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side);
    for (; node; node = node.parent) {
      const { from, to } = node;
      if (node.name === 'Hashtag') return { from, to, tag: state.sliceDoc(from + 1, to) };
      let href: string | null = null;
      if (node.name === 'Link' || node.name === 'Image') href = addressOf(state, node);
      else if (node.name === 'URL') href = plainAddress(state, node);
      else if (node.name === 'WikiLink' || node.name === 'WikiEmbed') {
        const link = wikiLinkAt(state.sliceDoc(from, to), 0);
        href = link && wikiAddress(link);
      }
      if (href) return { from, to, href };
    }
  }
  return null;
}

export type OpenTarget = (target: Target) => void;

const shorten = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}…` : text);

function tooltipFor(state: EditorState, open: OpenTarget): Tooltip | null {
  const { focused, pressed } = state.field(revealField);
  const { main } = state.selection;
  if (!focused || pressed || !main.empty) return null;
  const target = targetAt(state, main.head);
  if (!target) return null;
  return {
    pos: target.from,
    above: false,
    create: () => {
      const dom = document.createElement('div');
      dom.className = 'cm-link-tip';
      const button = document.createElement('button');
      button.type = 'button';
      const name = 'tag' in target ? `Notes with #${target.tag}` : decodeAddress(target.href);
      button.textContent = shorten(name.replace(/^(?:https?:\/\/|\.\/)/, ''));
      button.setAttribute('aria-label', 'tag' in target ? name : `Open ${name}`);
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', () => open(target));
      dom.append(button);
      return { dom };
    },
  };
}

function sameTooltip(a: Tooltip | null, state: EditorState, open: OpenTarget): Tooltip | null {
  const next = tooltipFor(state, open);
  return a && next && a.pos === next.pos ? a : next;
}

/** A small button below the link at the cursor, and Ctrl+click (or Cmd+click) to go there. */
export function links(open: OpenTarget) {
  const field = StateField.define<Tooltip | null>({
    create: (state) => tooltipFor(state, open),
    update(value, transaction) {
      // The target may have changed along with the text, so only moves can keep the old one.
      if (transaction.docChanged) return tooltipFor(transaction.state, open);
      return sameTooltip(value, transaction.state, open);
    },
    provide: (self) => showTooltip.from(self),
  });
  return [
    field,
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0 || !(event.ctrlKey || event.metaKey)) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        const target = pos === null ? null : targetAt(view.state, pos);
        if (!target) return false;
        event.preventDefault();
        open(target);
        return true;
      },
    }),
  ];
}
