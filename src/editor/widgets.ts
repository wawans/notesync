import { type EditorView, WidgetType } from '@codemirror/view';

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

export class ImageWidget extends WidgetType {
  readonly src: string;
  readonly alt: string;

  constructor(src: string, alt: string) {
    super();
    this.src = src;
    this.alt = alt;
  }

  override eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt;
  }

  toDOM(view: EditorView) {
    const dom = document.createElement('span');
    dom.className = 'cm-image';
    const fail = () => {
      dom.classList.add('cm-image-missing');
      dom.textContent = this.alt || this.src || 'Image';
      dom.title = `This image can't be loaded: ${this.src}`;
      view.requestMeasure();
    };
    // Only web addresses can be shown. Paths like "img/cat.png" lead nowhere here.
    if (!/^(?:https?:\/\/.|data:image\/)/i.test(this.src)) {
      fail();
      return dom;
    }
    const image = document.createElement('img');
    image.alt = this.alt;
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('load', () => view.requestMeasure());
    image.addEventListener('error', fail);
    image.src = this.src;
    dom.append(image);
    return dom;
  }

  override ignoreEvent() {
    return false;
  }
}
