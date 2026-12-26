import { describeFile, kindOf } from '../library/media.ts';
import { displayTitle } from '../library/names.ts';
import { type Attachment, type Id, type Item, isAttachment, type Note } from '../library/types.ts';
import { decodeAddress, isLocal, splitAddress } from './links.ts';

/** What a note refers to, seen from its folder. */
export interface Surroundings {
  noteId: Id;
  /** Finds what an address leads to. */
  find(address: string): Item | null;
  /** Something that browsers can load. Rejects if the file is not here and Drive is out of reach. */
  load(file: Attachment): Promise<string>;
  /** The same if it was loaded before and is still there. */
  ready(file: Attachment): string | null;
  /** False if it would have to be downloaded first. */
  isHere(file: Attachment): boolean;
  /** The same for another note. */
  of(note: Note): Surroundings;
}

/** For previews of text that belongs to no note. */
export const NOWHERE: Surroundings = {
  noteId: '',
  find: () => null,
  load: () => Promise.reject(new Error('There are no files here')),
  ready: () => null,
  isHere: () => false,
  of: () => NOWHERE,
};

/** Shows a note, or the part of it that an anchor names. */
export type NoteRenderer = (note: Note, anchor: string, source: Surroundings) => Node[];

/** Larger ones are only downloaded when someone asks for them. */
export const LARGE = 20 * 1000 * 1000;
/** How far away something may be when it starts to load. */
const MARGIN = '900px';

/** "A cat|300x200" also says how large a picture should be, as in Obsidian. */
export function readSize(text: string): { alt: string; width?: number; height?: number } {
  const [all, before, width, height] =
    /^(?:(.*)\|)?\s*(\d{1,4})(?:x(\d{1,4}))?\s*$/s.exec(text) ?? [];
  if (!all || !Number(width)) return { alt: text };
  const size = { alt: before ?? '', width: Number(width) };
  return height ? { ...size, height: Number(height) } : size;
}

export function setSize(picture: HTMLImageElement, text: string): void {
  const { alt, width, height } = readSize(text);
  picture.alt = alt;
  if (width) picture.width = width;
  if (height) picture.style.height = `${height}px`;
}

/* ---------------------------------------------------------- when to load */

const waiting = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | undefined;

/** Runs `load` as soon as the element is on the screen or close to it. */
function whenNear(element: Element, load: () => void): void {
  if (typeof IntersectionObserver === 'undefined') {
    load();
    return;
  }
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) if (isIntersecting) start(target);
    },
    // The second one is for elements in something that scrolls. Not every browser knows it.
    { rootMargin: MARGIN, scrollMargin: MARGIN } as IntersectionObserverInit,
  );
  waiting.set(element, load);
  observer.observe(element);
}

function start(element: Element): void {
  observer?.unobserve(element);
  waiting.get(element)?.();
  waiting.delete(element);
}

/* --------------------------------------------------------------- embeds */

/** Once a picture was shown, its place has the right size from the start. */
const sizes = new Map<string, [number, number]>();
const embeds = new WeakMap<Element, Embed>();

function element<Name extends keyof HTMLElementTagNameMap>(
  name: Name,
  className: string,
  text = '',
): HTMLElementTagNameMap[Name] {
  const result = document.createElement(name);
  result.className = className;
  result.textContent = text;
  return result;
}

export interface EmbedOptions {
  address: string;
  /** What to say instead of a picture, and maybe its size. */
  text: string;
  source: Surroundings;
  /** Null shows only the name of other notes. */
  render: NoteRenderer | null;
  /** Called whenever it may need more or less space than before. */
  onResize?: (() => void) | undefined;
}

/** A place in a note that shows something else: a picture, a sound, or another note. */
class Embed {
  readonly dom = element('span', 'embed');
  /** Links inside of another note start from its folder. */
  inner: Surroundings | null = null;
  readonly #options: EmbedOptions;
  /** What is shown, or on its way. */
  #current: string | null = null;
  #work: Promise<void> | null = null;

  constructor(options: EmbedOptions) {
    this.#options = options;
    this.refresh();
  }

  /** Looks again at what the address leads to. */
  refresh(): void {
    const { source, address } = this.#options;
    const item = source.find(address);
    const version = item && (isAttachment(item) ? item.md5 : item.rev);
    const next = item ? [item.id, version, item.title].join() : '';
    if (next === this.#current) return;
    this.#current = next;
    if (!item) this.#showMissing();
    else if (!isAttachment(item)) this.#showNote(item);
    else if (['picture', 'sound', 'video'].includes(kindOf(item))) this.#showMedia(item, next);
    else this.#showCard(item);
  }

  /** Resolves when nothing is on its way any more. */
  async load(): Promise<void> {
    start(this.dom);
    await this.#work;
  }

  #fill(...nodes: Node[]): void {
    this.inner = null;
    this.dom.classList.remove('embed-wait');
    this.dom.replaceChildren(...nodes);
    this.#options.onResize?.();
  }

  #showMissing(): void {
    const { address, text } = this.#options;
    const name = decodeAddress(splitAddress(address).path) || address;
    const card = this.#card(readSize(text).alt || name, 'Not found');
    card.classList.add('missing');
    card.title = `There is nothing at “${name}”`;
    this.#fill(card);
  }

  #card(name: string, details: string): HTMLButtonElement {
    const card = element('button', 'embed-card');
    card.type = 'button';
    card.dataset.open = this.#options.address;
    card.append(element('span', 'embed-name', name), element('span', 'embed-details', details));
    return card;
  }

  #showCard(file: Attachment, details = describeFile(file)): void {
    this.#fill(this.#card(displayTitle(file.title), details));
  }

  #showNote(note: Note): void {
    const { address, source, render } = this.#options;
    if (!render) {
      this.#fill(this.#card(displayTitle(note.title), 'Note'));
      return;
    }
    const title = element('button', 'embed-title', displayTitle(note.title));
    title.type = 'button';
    title.dataset.open = address;
    const text = element('div', 'embed-text prose');
    const box = element('div', 'embed-note');
    box.append(title, text);
    this.#fill(box);
    this.inner = source.of(note);
    text.append(...render(note, splitAddress(address).anchor, this.inner));
  }

  #showMedia(file: Attachment, version: string): void {
    const { source } = this.#options;
    const url = source.ready(file);
    if (url) {
      this.#work = this.#place(file, url);
      return;
    }
    const begin = () => {
      this.#work = this.#loadMedia(file).catch((error) => {
        if (this.#current !== version) return;
        console.warn(`Could not show ${file.title}`, error);
        this.#showCard(file, 'Can’t be loaded right now');
        // The next look at it is another try.
        this.#current = null;
      });
    };
    if (file.size > LARGE && !source.isHere(file)) {
      const card = this.#card(displayTitle(file.title), `${describeFile(file)}. Load it`);
      card.dataset.load = '';
      this.#fill(card);
      waiting.set(this.dom, begin);
      return;
    }
    if (!this.dom.firstChild) this.dom.classList.add('embed-wait');
    whenNear(this.dom, begin);
  }

  async #loadMedia(file: Attachment): Promise<void> {
    const version = this.#current;
    const url = await this.#options.source.load(file);
    if (this.#current === version) await this.#place(file, url);
  }

  /** Resolves when the browser knows how large it is. */
  #place(file: Attachment, url: string): Promise<void> {
    const { address, text } = this.#options;
    const version = this.#current;
    const kind = kindOf(file);
    const media = document.createElement(
      kind === 'picture' ? 'img' : kind === 'sound' ? 'audio' : 'video',
    );
    return new Promise((resolve) => {
      const finish = (isRight: boolean) => {
        resolve();
        if (this.#current !== version) return;
        if (isRight) this.#options.onResize?.();
        else this.#showCard(file, `${describeFile(file)}. This browser can’t show it`);
      };
      media.addEventListener('error', () => finish(false), { once: true });
      if (media instanceof HTMLImageElement) {
        const size = sizes.get(file.md5);
        if (size) [media.width, media.height] = size;
        setSize(media, text);
        media.alt ||= displayTitle(file.title);
        media.dataset.open = address;
        media.addEventListener('load', () => {
          sizes.set(file.md5, [media.naturalWidth, media.naturalHeight]);
          finish(true);
        });
      } else {
        const { alt, width } = readSize(text);
        media.controls = true;
        media.preload = 'metadata';
        media.setAttribute('aria-label', alt || file.title);
        if (media instanceof HTMLVideoElement) {
          media.playsInline = true;
          if (width) media.width = width;
        }
        media.addEventListener('loadedmetadata', () => finish(true), { once: true });
      }
      media.src = url;
      this.#fill(media);
    });
  }
}

/** Puts what an address leads to into a note. */
export function createEmbed(options: EmbedOptions): HTMLElement {
  const embed = new Embed(options);
  embeds.set(embed.dom, embed);
  return embed.dom;
}

const embedsIn = (root: ParentNode): Embed[] =>
  [...root.querySelectorAll('.embed')].flatMap((dom) => embeds.get(dom) ?? []);

/** Finds out what has changed for all links and embeds in a note. */
export function refresh(root: HTMLElement, source: Surroundings): void {
  for (const embed of embedsIn(root)) embed.refresh();
  for (const link of root.querySelectorAll('a[href]')) markLink(link, surroundingsAt(link, source));
}

/** Loads everything at once, so that it is there on paper. */
export async function loadAll(root: ParentNode): Promise<void> {
  const wanted = embedsIn(root).filter(({ dom }) => !dom.querySelector(':scope > [data-load]'));
  await Promise.all(wanted.map((embed) => embed.load()));
}

/** Where the links around an element start: in the note itself, or in one that is embedded there. */
export function surroundingsAt(element: Element, source: Surroundings): Surroundings {
  const embed = element.parentElement?.closest('.embed');
  if (!embed) return source;
  return embeds.get(embed)?.inner ?? surroundingsAt(embed, source);
}

/** Links to notes that don't exist look different. */
export function markLink(link: Element, source: Surroundings): void {
  const address = link.getAttribute('href') ?? '';
  if (!isLocal(address) || address.startsWith('#')) return;
  link.classList.toggle('missing', !source.find(address));
}

/** Handles a click on an embed that has yet to be loaded. Returns false if it was none. */
export function loadOnClick(target: Element): boolean {
  const card = target.closest('[data-load]');
  const embed = card && embeds.get(card.closest('.embed') ?? card);
  if (!embed) return false;
  void embed.load();
  return true;
}
