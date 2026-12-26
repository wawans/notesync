import {
  type Block,
  blank,
  depthOf,
  gapBefore,
  type ItemNumber,
  isTakenOut,
  LINE_START,
  marginOf,
  type Text,
} from './blocks.ts';

// Everyone writes lists differently: with this marker or that one, with tabs or spaces, with empty
// lines between the items or without. This makes what is new in a list look like the rest of it.

/** The start of an item. */
interface Start {
  margin: string;
  marker: string;
}

/** How an item is written. */
interface Style extends Start {
  /** The lines between it and the item in front, if they are known. */
  gap: string[] | undefined;
}

/** The margin of everything in an item but its first line. */
const insideOf = ({ margin, marker }: Start): string => blank(margin + marker);

/** Whether one margin is at least as wide as another. A tab goes to the next multiple of four. */
function reaches(margin: string, other: string): boolean {
  const widthOf = (text: string) =>
    [...text].reduce((width, char) => width + (char === '\t' ? 4 - (width % 4) : 1), 0);
  return widthOf(margin) >= widthOf(other);
}

const isNumber = (marker: string): boolean => /^\d/.test(marker);

/** Gives the first line another start, and moves the others along with it. */
function startWith({ margin, marker }: Start, lines: string[]): string[] {
  const [first = '', ...rest] = lines;
  const start = margin + marker;
  const own = marker ? (LINE_START.exec(first)?.[0] ?? '') : marginOf(first);
  if (own === start) return lines;
  const inside = insideOf({ margin, marker });
  return [start + first.slice(own.length), ...rest.map((line) => inside + line.trimStart())];
}

const writeNumber = (line: string, number: number): string =>
  line.replace(/^([\s>*+-]*)\d+(?=[.)])/, `$1${number}`);

/** Puts the numbers right. An item that gets a longer one takes everything in it along. */
export function recount(lines: readonly string[], numbers: readonly ItemNumber[]): string[] {
  const result = [...lines];
  for (const { line, end, shown } of numbers) {
    const [old = '', now = ''] = [result[line], writeNumber(result[line] ?? '', shown)];
    result[line] = now;
    const inside = blank(LINE_START.exec(now)?.[0] ?? '');
    const isTooShort = (text = '') => text.trim() !== '' && !reaches(marginOf(text), inside);
    if (now.length <= old.length || !result.slice(line + 1, end).some(isTooShort)) continue;
    for (let i = line + 1; i < end; i++) {
      if (result[i]) result[i] = ' '.repeat(now.length - old.length) + result[i];
    }
  }
  return result;
}

interface Fitted {
  lines: string[];
  /** The lines in front of it, if they are known. */
  gap?: string[] | undefined;
}

export class Lists {
  readonly #before: Text;
  readonly #after: Text;
  /** For every block of `after`, which one it was before. */
  readonly #olds: readonly (number | undefined)[];
  /**
   * The last item on every level of the list that is being written. One without a text of its own is
   * unknown.
   */
  readonly #levels: (Style | undefined)[] = [];
  /** Which list that was. */
  #group: number | undefined;
  /** Whether the last block is written as it was before. */
  #isAsBefore = true;
  /** The first number of every old list. */
  readonly #first = new Map<number, number>();

  constructor(before: Text, after: Text, olds: readonly (number | undefined)[]) {
    this.#before = before;
    this.#after = after;
    this.#olds = olds;
    for (const { list, written } of before.numbers) {
      if (!this.#first.has(list)) this.#first.set(list, written);
    }
  }

  /**
   * Has to be called for one block after the other. `lines` are written like the block `model` of
   * the old note, and the one in front of it like `previous`.
   */
  fit(now: number, lines: string[], model: number, previous: number): Fitted {
    const block = this.#after.blocks[now] as Block;
    const hasPlace = this.#before.blocks[model]?.place === block.place;
    const isOld =
      hasPlace && (model === this.#olds[now] || (previous === model - 1 && this.#isAsBefore));
    if (isTakenOut(block)) return this.#fitCode(now, lines, isOld ? model : undefined);

    const depth = depthOf(block);
    this.#levels.length = Math.min(this.#levels.length, depth);
    const above = this.#levels[depth - 1];
    const below = isOld ? undefined : this.#styleBelow(now, depth);
    // A list that someone has moved brings its own style along.
    this.#isAsBefore = isOld || (hasPlace && this.#levels.length === 0 && !below);
    if (this.#isAsBefore) return this.#keep(model, block, lines, previous);

    const [, margin = '', marker = ''] =
      LINE_START.exec(this.#after.lines[block.start] ?? '') ?? [];
    if (depth === 0 || !block.item || !marker) {
      return { lines: startWith({ margin: above ? insideOf(above) : margin, marker: '' }, lines) };
    }
    const parent = this.#levels[depth - 2];
    const alike = [above, below].filter((it) => it && isNumber(it.marker) === isNumber(marker));
    const style: Style = {
      margin: (above ?? below)?.margin ?? (parent ? insideOf(parent) : margin),
      marker: alike[0]?.marker ?? marker,
      gap: above && alike.find((it) => it?.gap)?.gap,
    };
    this.#levels[depth - 1] = style;
    const fitted = startWith(style, lines);
    this.#isAsBefore = hasPlace && fitted === lines;
    return { lines: fitted, gap: above ? style.gap : this.#gapOfList(previous, block) };
  }

  #keep(model: number, block: Block, lines: string[], previous: number): Fitted {
    const was = this.#before.blocks[model] as Block;
    this.#group = was.group;
    const depth = depthOf(was);
    if (depth === 0) return { lines };

    const isFirst = this.#levels[depth - 1] === undefined;
    const style = this.#styleOf(model);
    if (style) this.#levels[depth - 1] = style;
    const own = gapBefore(this.#before, model);
    if (!was.item || !style) return { lines, gap: own.length > 0 ? own : undefined };
    if (!isFirst) return { lines, gap: was.item.isFirst ? undefined : own };

    // Without the item that was the first one, another one takes over its place and its number.
    const gap = this.#gapOfList(previous, block);
    const [old, number] = [was.item.number, block.item?.number];
    if (was.item.isFirst || !number || old?.shown !== old?.written) return { lines, gap };
    return { lines: [writeNumber(lines[0] ?? '', number.shown), ...lines.slice(1)], gap };
  }

  /** What was in front of a list, if that comes after the same block as before. */
  #gapOfList(previous: number, { place }: Block): string[] | undefined {
    const first = this.#before.blocks[previous + 1];
    if (!first?.item?.isFirst || first.place !== place) return undefined;
    return gapBefore(this.#before, previous + 1);
  }

  /** The same for code and tables, which Docs has taken out of the list. */
  #fitCode(now: number, lines: string[], old: number | undefined): Fitted {
    this.#isAsBefore = old !== undefined;
    const margin = marginOf(lines[0] ?? '');
    if (old !== undefined) {
      const level = this.#levels.findLastIndex((it) => it && reaches(margin, insideOf(it)));
      this.#levels.length = level + 1;
      if (level >= 0) return { lines, gap: gapBefore(this.#before, old) };
      if (!this.#before.blocks[old]?.isFragile) return { lines };
    } else if (!this.#goesOn(now)) {
      this.#levels.length = 0;
    }
    const [last] = this.#levels.slice(-1);
    const inside = last ? insideOf(last) : '';
    const moved = lines.map((line) => {
      const rest = line.startsWith(margin) ? line.slice(margin.length) : line.trimStart();
      return rest && inside + rest;
    });
    return { lines: moved };
  }

  /** Whether the list goes on after the code. */
  #goesOn(now: number): boolean {
    const { blocks } = this.#after;
    if (blocks[now]?.isFragile) return true;
    const next = blocks.findIndex((block, i) => {
      return i > now && (this.#olds[i] !== undefined || block.kind === 'text');
    });
    const was = this.#before.blocks[this.#olds[next] ?? -1];
    return was !== undefined && was.group === this.#group && (depthOf(was) > 0 || was.isFragile);
  }

  #styleOf(old: number): Style | undefined {
    const { start = -1, item } = this.#before.blocks[old] ?? {};
    const [, margin = '', marker] = LINE_START.exec(this.#before.lines[start] ?? '') ?? [];
    if (!item || !marker) return undefined;
    const gap = gapBefore(this.#before, old);
    // Between two items can also be one without a text.
    const isKnown = !item.isFirst && gap.every((line) => !line.trim());
    return { margin, marker, gap: isKnown ? gap : undefined };
  }

  /** The style of the next item on this level that was there before, with the first number. */
  #styleBelow(now: number, depth: number): Style | undefined {
    for (let i = now + 1; depth > 0 && i < now + 100; i++) {
      const block = this.#after.blocks[i];
      if (!block) break;
      if (block.kind === 'definition' || block.kind === 'filler') continue;
      const old = this.#olds[i] ?? -1;
      const was = this.#before.blocks[old];
      if (isTakenOut(block) && (block.isFragile || was?.isFragile)) continue;
      if (depthOf(block) < depth) break;
      const isOld = was?.place === block.place;
      const style = isOld && depthOf(block) === depth ? this.#styleOf(old) : undefined;
      const number = this.#first.get(was?.item?.number?.list ?? -1);
      if (style && number !== undefined) style.marker = writeNumber(style.marker, number);
      if (style) return style;
    }
    return undefined;
  }
}
