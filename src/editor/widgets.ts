import { type EditorView, WidgetType } from '@codemirror/view';
import { createEmbed, type Surroundings, setSize } from '@/markdown/embeds.ts';
import { isLocal } from '@/markdown/links.ts';
import { renderNote } from '@/markdown/preview-dom.ts';

export class BulletWidget extends WidgetType {
  readonly depth: number;

  constructor(depth: number) {
    super();
    this.depth = depth;
  }

  override eq(other: BulletWidget) {
    return other.depth === this.depth;
  }

  toDOM() {
    const dom = document.createElement('span');
    dom.className = 'cm-bullet';
    dom.textContent = ['•', '◦', '▪'][(this.depth - 1) % 3] ?? '•';
    return dom;
  }

  override ignoreEvent() {
    return false;
  }
}

export class CheckboxWidget extends WidgetType {
  readonly done: boolean;

  constructor(done: boolean) {
    super();
    this.done = done;
  }

  override eq(other: CheckboxWidget) {
    return other.done === this.done;
  }

  toDOM(view: EditorView) {
    const slot = document.createElement('span');
    slot.className = 'cm-checkbox';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'task-box';
    box.checked = this.done;
    box.setAttribute('aria-label', this.done ? 'Done' : 'To do');
    // The cursor stays where it is, so a long list can be checked off without jumping around.
    box.addEventListener('mousedown', (event) => event.preventDefault());
    box.addEventListener('click', (event) => {
      event.preventDefault();
      const pos = view.posAtDOM(slot);
      const mark = view.state.sliceDoc(pos, pos + 3);
      if (!/^\[[ xX]\]$/.test(mark)) return;
      const insert = mark === '[ ]' ? 'x' : ' ';
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert }, userEvent: 'input' });
    });
    slot.append(box);
    return slot;
  }
}

export class RuleWidget extends WidgetType {
  override eq() {
    return true;
  }

  toDOM() {
    const dom = document.createElement('span');
    dom.className = 'cm-rule';
    dom.setAttribute('role', 'separator');
    return dom;
  }

  override ignoreEvent() {
    return false;
  }
}

/** A picture, a sound, a file or another note, at the place where the text names it. */
export class EmbedWidget extends WidgetType {
  readonly address: string;
  readonly text: string;
  readonly source: Surroundings;

  constructor(address: string, text: string, source: Surroundings) {
    super();
    this.address = address;
    this.text = text;
    this.source = source;
  }

  override eq({ address, text, source }: EmbedWidget) {
    return address === this.address && text === this.text && source === this.source;
  }

  toDOM(view: EditorView) {
    const { address, text, source } = this;
    const onResize = () => view.requestMeasure();
    const dom = document.createElement('span');
    dom.className = 'cm-embed';
    dom.append(
      isLocal(address)
        ? createEmbed({ address, text, source, render: renderNote, onResize })
        : createWebImage(address, text, onResize),
    );
    return dom;
  }

  /** Buttons and players work by themselves. Anywhere else a click puts the cursor there. */
  override ignoreEvent({ target }: Event) {
    return (
      target instanceof Element && target.closest('audio, video, button, .embed-note') !== null
    );
  }
}

function createWebImage(address: string, text: string, onResize: () => void): HTMLElement {
  const image = document.createElement('img');
  setSize(image, text);
  const fail = () => {
    const card = document.createElement('span');
    card.className = 'embed-card missing';
    card.textContent = image.alt || address || 'Image';
    card.title = `This image can't be loaded: ${address}`;
    image.replaceWith(card);
    onResize();
    return card;
  };
  // Anything else that has a scheme is not for pictures.
  if (!/^(?:https?:\/\/.|data:image\/)/i.test(address)) return fail();
  image.referrerPolicy = 'no-referrer';
  image.addEventListener('load', onResize);
  image.addEventListener('error', fail);
  image.src = address;
  return image;
}
