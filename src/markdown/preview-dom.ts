import {
  createEmbed,
  markLink,
  NOWHERE,
  type NoteRenderer,
  refresh,
  type Surroundings,
  setSize,
} from './embeds.ts';
import { highlightElement } from './highlight.ts';
import { type Block, findSection, renderBlocks, sanitize } from './render.ts';
import { splitFrontMatter } from './source.ts';

/** DOMPurify puts this before every id, which keeps notes from shadowing anything in the page. */
const ID_PREFIX = 'user-content-';

interface ShownBlock extends Block {
  nodes: ChildNode[];
}

/** The text of a task without the tasks below it. */
function taskLabel(slot: HTMLElement): string {
  let text = '';
  for (let node = slot.nextSibling; node; node = node.nextSibling) {
    if (node.nodeName === 'UL' || node.nodeName === 'OL') break;
    text += node.textContent;
  }
  return text.trim().slice(0, 100) || 'Task';
}

/** Pictures and the like from the library. The sanitizer has put their address aside. */
function fillEmbeds(fragment: DocumentFragment, source: Surroundings, render: NoteRenderer | null) {
  for (const media of fragment.querySelectorAll('[data-src]')) {
    const [alt, width] = ['alt', 'width'].map((name) => media.getAttribute(name) ?? '');
    const address = media.getAttribute('data-src') ?? '';
    const text = /^\d+$/.test(width ?? '') ? `${alt}|${width}` : (alt ?? '');
    const place = media.localName === 'source' ? media.parentElement : media;
    place?.replaceWith(createEmbed({ address, text, source, render }));
  }
}

/** Turns inert HTML into something to click on. */
function enhance(fragment: DocumentFragment, source: Surroundings, isInner: boolean): void {
  for (const slot of fragment.querySelectorAll<HTMLElement>('[data-task]')) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'task-box';
    box.checked = slot.dataset.task === 'x';
    box.dataset.line = slot.dataset.line;
    box.setAttribute('aria-label', taskLabel(slot));
    slot.replaceWith(box);
  }
  for (const link of fragment.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    if (/^https?:/i.test(link.getAttribute('href') ?? '')) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    } else {
      markLink(link, source);
    }
  }
  for (const image of fragment.querySelectorAll('img:not([data-src])')) {
    if (!(image instanceof HTMLImageElement)) continue;
    setSize(image, image.alt);
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
  }
  for (const code of fragment.querySelectorAll<HTMLElement>('pre > code')) {
    const language = /(?:^|\s)language-(\S+)/.exec(code.className)?.[1];
    if (language) highlightElement(code, language);
    const pre = code.parentElement;
    if (!pre) continue;
    const frame = document.createElement('div');
    frame.className = 'code-frame';
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'code-copy';
    copy.textContent = 'Copy';
    pre.replaceWith(frame);
    frame.append(pre, copy);
  }
  fillEmbeds(fragment, source, isInner ? null : renderNote);
}

function build(html: string, source: Surroundings, isInner = false): ChildNode[] {
  const fragment = sanitize(html);
  enhance(fragment, source, isInner);
  return [...fragment.childNodes];
}

/** For small pieces outside the preview, such as tables in the visual editor. */
export function renderNodes(content: string, source = NOWHERE, isInner = false): ChildNode[] {
  const blocks = renderBlocks(content).map((block) => block.html);
  return build(blocks.join('\n'), source, isInner);
}

/** Shows a note inside of another one. */
export const renderNote: NoteRenderer = ({ content }, anchor, source) => {
  const section = anchor ? findSection(content, anchor) : null;
  const text = section
    ? content.split('\n').slice(section.line, section.end).join('\n')
    : splitFrontMatter(content).body;
  const root = document.createElement('div');
  root.append(...renderNodes(text, source, true));
  // Lines and names are only for finding something in the note around it.
  for (const marked of root.querySelectorAll('[data-line], [id]')) {
    marked.removeAttribute('data-line');
    marked.removeAttribute('id');
  }
  for (const box of root.querySelectorAll<HTMLInputElement>('.task-box')) box.disabled = true;
  return [...root.childNodes];
};

/**
 * Shows a rendered note inside `root`. An update only replaces the blocks that changed, so images
 * don't flicker, open <details> stay open, and typing in a long note stays fast.
 */
export class PreviewDom {
  readonly root: HTMLElement;
  readonly #source: Surroundings;
  #blocks: ShownBlock[] = [];
  #positions: { line: number; top: number }[] | null = null;
  /** The size of the preview when the positions were measured. */
  #size = '';
  #lineCount = 1;

  constructor(root: HTMLElement, source = NOWHERE) {
    this.root = root;
    this.#source = source;
  }

  /** Has to be called when something in the library has changed. */
  refresh(): void {
    refresh(this.root, this.#source);
  }

  update(content: string): void {
    const next = renderBlocks(content);
    const old = this.#blocks;
    const most = Math.min(old.length, next.length);
    let head = 0;
    while (head < most && old[head]?.html === next[head]?.html) head++;
    let tail = 0;
    while (tail < most - head && old.at(-1 - tail)?.html === next.at(-1 - tail)?.html) tail++;

    const following = old.slice(old.length - tail).find((block) => block.nodes[0])?.nodes[0];
    const loose = old.slice(head, old.length - tail);
    const fresh = document.createDocumentFragment();
    this.#blocks = next.map((block, index) => {
      if (index < head) return { ...block, nodes: old[index]?.nodes ?? [] };
      const fromEnd = next.length - index;
      if (fromEnd <= tail) return { ...block, nodes: old[old.length - fromEnd]?.nodes ?? [] };
      const known = loose.findIndex(({ html }) => html === block.html);
      const nodes =
        known >= 0 ? (loose.splice(known, 1)[0]?.nodes ?? []) : build(block.html, this.#source);
      fresh.append(...nodes);
      return { ...block, nodes };
    });
    for (const { nodes } of loose) for (const node of nodes) node.remove();
    this.root.insertBefore(fresh, following ?? null);
    this.#lineCount = content.split('\n').length;
    this.#positions = null;
  }

  /** The line in the note that an element was made from, or null. */
  lineOf(element: Element): number | null {
    const own = element.closest<HTMLElement>('[data-line]');
    if (!own || !this.root.contains(own)) return null;
    const block = this.#blocks.find(({ nodes }) => nodes.some((node) => node.contains(own)));
    return block ? block.line + Number(own.dataset.line) : null;
  }

  findAnchor(name: string): HTMLElement | null {
    const candidates = [...this.root.querySelectorAll<HTMLElement>('[id]')];
    return candidates.find(({ id }) => id === ID_PREFIX + name || id === name) ?? null;
  }

  /* Scrolling in step with the editor. Both directions use the same table of known positions. */

  #known(): { line: number; top: number }[] {
    const { top: origin, width, height } = this.root.getBoundingClientRect();
    // Another width, or an image that has loaded in the meantime, moves everything.
    const size = `${width}x${height}`;
    if (this.#positions && this.#size === size) return this.#positions;
    this.#size = size;
    const positions = [{ line: 0, top: 0 }];
    for (const { line, nodes } of this.#blocks) {
      for (const node of nodes) {
        if (!(node instanceof HTMLElement)) continue;
        const marked = [...node.querySelectorAll<HTMLElement>('[data-line]')];
        if (node.dataset.line !== undefined) marked.unshift(node);
        for (const element of marked) {
          const at = line + Number(element.dataset.line);
          const top = element.getBoundingClientRect().top - origin;
          const last = positions.at(-1);
          if (last && at > last.line && top >= last.top) positions.push({ line: at, top });
        }
      }
    }
    positions.push({
      line: Math.max(this.#lineCount, (positions.at(-1)?.line ?? 0) + 1),
      top: Math.max(this.root.scrollHeight, positions.at(-1)?.top ?? 0),
    });
    this.#positions = positions;
    return positions;
  }

  /** How far down a line is shown. Fractions of a line are fine. */
  topOfLine(line: number): number {
    return interpolate(this.#known(), line, 'line', 'top');
  }

  lineAtTop(top: number): number {
    return interpolate(this.#known(), top, 'top', 'line');
  }
}

type Position = { line: number; top: number };

function interpolate(known: Position[], value: number, from: keyof Position, to: keyof Position) {
  let low = 0;
  let high = known.length - 1;
  while (low < high - 1) {
    const middle = (low + high) >> 1;
    if ((known[middle]?.[from] ?? 0) <= value) low = middle;
    else high = middle;
  }
  const before = known[low];
  const after = known[high];
  if (!before || !after) return 0;
  const span = after[from] - before[from];
  const share = span > 0 ? Math.min(1, Math.max(0, (value - before[from]) / span)) : 0;
  return before[to] + share * (after[to] - before[to]);
}
