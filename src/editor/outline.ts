import { syntaxTree } from '@codemirror/language';
import type { ChangeSpec, EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { columnAt, type Prefix, readPrefix, selectedLines } from './prefix.ts';

/** A line in or next to a list. Columns are counted from the end of the quote marks. */
export interface OutlineLine {
  index: number;
  readonly from: number;
  readonly text: string;
  readonly prefix: Prefix;
  readonly quotes: number;
  readonly isSelected: boolean;
  /** Offset of the marker, or of the text in lines without one. */
  readonly start: number;
  /** Offset of the text. */
  content: number;
  /** There is no text, although there may be a marker. */
  isEmpty: boolean;
  /** Where the line started when it was read, as a column. */
  readonly column: number;
  wasItem: boolean;
  /** More of the text or the code above. It belongs to the same item, however far in it is. */
  isLazy: boolean;
  /** A line between fences, or one that is code because of its indentation. */
  isCode: boolean;
  isIndentedCode: boolean;

  /** The column where the line is going to start. */
  indent: number;
  /** Columns taken up by the marker and the space behind it. Zero for anything but list items. */
  width: number;
  /** The number of an ordered item, and to how many digits it is filled up with zeros. */
  order: number | null;
  readonly digits: number;
  /** What to write in front of the text, behind the number if there is one. */
  mark: string | null;
  /** The item is new in its list, so it has no number of its own yet. */
  isPlaced: boolean;
  /** The line used to be something else and is text now. */
  isFreed: boolean;
  /** The second part of a divided item. It is not in the note yet. */
  readonly isAdded: boolean;
}

/** The column where the text of an item starts. Whatever is inside of the item starts there too. */
const inner = (line: OutlineLine): number => line.indent + line.width;

const isBlank = (line: OutlineLine): boolean => line.isEmpty && !line.width;

const isHeading = ({ mark, prefix, isCode }: OutlineLine): boolean =>
  mark === null ? prefix.heading > 0 && !isCode : mark.startsWith('#');

/** Empty lines don't end an item, unless something is about to be written there. */
const goesOn = (line: OutlineLine): boolean => line.isLazy || (isBlank(line) && !line.isFreed);

/* ---------------------------------------------------------------- reading */

/** Where everything starts that a position is in, by the name of the node. */
function nodesAround(state: EditorState, pos: number): Map<string, number> {
  const nodes = new Map<string, number>();
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1);
  for (; node; node = node.parent) nodes.set(node.name, node.from);
  return nodes;
}

function markerWidth(line: string, { from, to }: { from: number; to: number }): number {
  const text = line.length - line.slice(to).trimStart().length;
  const space = columnAt(line, text) - columnAt(line, to);
  // An empty item, or one that starts with code, counts as if it had a single space.
  return to - from + (text === line.length || space > 4 ? 1 : space);
}

function readLine(state: EditorState, number: number, isSelected: boolean): OutlineLine {
  const { from, text } = state.doc.line(number);
  const prefix = readPrefix(text);
  const start = text.length - text.slice(prefix.quote).trimStart().length;
  const nodes = nodesAround(state, from + start);
  const fence = nodes.get('FencedCode');
  // Whatever looks like a marker in code is code.
  const marker = fence === undefined ? prefix.marker : null;
  const content = fence === undefined ? Math.max(start, prefix.content) : start;
  const isEmpty = !text.slice(content).trim();
  const isBelowText = number > 1 && /[^\s>]/.test(state.doc.line(number - 1).text);
  const isMore = !marker && !prefix.heading && !isEmpty && isBelowText;
  const column = columnAt(text, start) - columnAt(text, prefix.quote);
  const zeros = marker && text.charAt(marker.from) === '0';
  return {
    index: 0,
    from,
    text,
    prefix,
    quotes: text.slice(0, prefix.quote).split('>').length - 1,
    isSelected,
    start,
    content,
    isEmpty,
    column,
    wasItem: marker !== null,
    isLazy: nodes.has('ListItem') && (fence === undefined ? isMore : fence < from),
    isCode: fence !== undefined,
    isIndentedCode: false,
    indent: column,
    width: marker ? markerWidth(text, marker) : 0,
    order: marker?.number ?? null,
    digits: zeros ? marker.to - marker.from - 1 : 0,
    mark: null,
    isPlaced: false,
    isFreed: false,
    isAdded: false,
  };
}

/** Takes away everything that makes a line an item. */
function setCode(line: OutlineLine): void {
  line.content = line.start;
  line.isEmpty = !line.text.slice(line.start).trim();
  line.isCode = true;
  line.wasItem = false;
  line.width = 0;
  line.order = null;
}

/** The parser lets go of what is below an item without text, and then misses code blocks there. */
function findCode(lines: OutlineLine[]): void {
  let end = -1;
  for (const [index, line] of lines.entries()) {
    if (index <= end) {
      setCode(line);
      line.isLazy = true;
      continue;
    }
    const fence = line.isCode ? null : /^(`{3,}|~{3,})[^`]*$/.exec(line.text.slice(line.content));
    if (!fence) continue;
    const isEnd = ({ text, start }: OutlineLine) => text.slice(start).trim() === fence[1];
    end = lines.findIndex((below, at) => at > index && isEnd(below));
  }
}

/** The selected lines, and all others of the lists they are in or next to. */
function readRegion(state: EditorState): OutlineLine[] {
  const selected = selectedLines(state).map((line) => line.number);
  const first = selected[0] ?? 1;
  const last = selected.at(-1) ?? first;
  const chosen = new Set(selected);
  const isPart = (line: OutlineLine, next: OutlineLine | undefined) =>
    line.quotes === next?.quotes &&
    (line.wasItem || line.isLazy || line.column > 0 || isBlank(line));

  const above: OutlineLine[] = [];
  const lines: OutlineLine[] = [];
  for (let number = first; number <= last; number++) {
    lines.push(readLine(state, number, chosen.has(number)));
  }
  for (let number = first - 1; number >= 1; number--) {
    const line = readLine(state, number, false);
    if (!isPart(line, above.at(-1) ?? lines[0])) break;
    above.push(line);
  }
  // The line below the list is read as well, because it must not become a part of it.
  for (let number = last + 1; number <= state.doc.lines; number++) {
    const line = readLine(state, number, false);
    const isLast = !isPart(line, lines.at(-1));
    lines.push(line);
    if (isLast) break;
  }
  const region = [...above.reverse(), ...lines];
  findCode(region);
  return region;
}

/* ---------------------------------------------------------------- outline */

interface Origin {
  parent: OutlineLine | undefined;
  previous: OutlineLine | undefined;
  /** The number of the previous item. */
  number: number | null;
}

/**
 * The lists around the selection. In Markdown it depends on columns what is inside of an item, and
 * "10. " takes up two more of them than "- ". So whenever a marker changes, everything inside of
 * the item has to move along, or it would fall out of it.
 */
export class Outline {
  readonly #lines: OutlineLine[];
  readonly #origins = new Map<OutlineLine, Origin>();
  /** Some people number every item with 1 and let the renderer count. */
  #isAllOnes = false;

  constructor(state: EditorState) {
    this.#lines = readRegion(state);
    this.#count();
    this.#walk((line, parent, previous) => {
      if (line.indent >= (parent ? inner(parent) : 0) + 4) {
        setCode(line);
        line.isIndentedCode = true;
      }
      this.#origins.set(line, { parent, previous, number: previous?.order ?? null });
      if (line.order === 1 && previous?.order === 1) this.#isAllOnes = true;
    });
  }

  /** The selected lines. Empty ones and code only count if there is nothing else. */
  get selected(): OutlineLine[] {
    const lines = this.#lines.filter((line) => line.isSelected);
    const filled = lines.filter((line) => !isBlank(line) && !line.isCode);
    return filled.length ? filled : lines;
  }

  /** Whether a line is inside of another item. */
  isInside(line: OutlineLine): boolean {
    return line.isLazy || this.#parentOf(line) !== undefined;
  }

  /** The column where something has to start to be inside of the same item. */
  columnInside(line: OutlineLine): number {
    if (line.width) return inner(line);
    const item = line.isLazy ? this.#findAround(line) : this.#parentOf(line);
    return item ? inner(item) : 0;
  }

  /** Turns a line into a list item, or gives an item another marker. */
  setItem(line: OutlineLine, mark: string, isOrdered: boolean): void {
    const width = isOrdered ? 3 : 2;
    if (line.width) {
      this.#resize(line, width);
    } else {
      const parent = this.#parentOf(line);
      const indent = parent ? inner(parent) : 0;
      // Whatever is further in than the text above it was meant to be inside.
      const next = this.#lines.slice(line.index + 1).find((below) => !isBlank(below));
      if (next && next.quotes === line.quotes && next.indent > line.indent) {
        this.#shift(line, next.indent, indent + width - next.indent);
      }
      line.indent = indent;
      line.width = width;
    }
    line.order = isOrdered ? 1 : null;
    line.mark = mark;
    line.isPlaced = true;
    line.isLazy = false;
  }

  /** Turns a line into a heading or into plain text, and moves it to a column if there is one. */
  setText(line: OutlineLine, mark: string, column?: number): void {
    if (column !== undefined) {
      line.indent = column;
      this.#alignText(line, column);
    }
    line.width = 0;
    line.order = null;
    line.mark = mark;
    line.isFreed = true;
    line.isLazy = false;
  }

  /** Moves the selected items one level in or out, with everything inside of them. */
  move(direction: 1 | -1): void {
    for (let index = 0; index < this.#lines.length; index++) {
      const item = this.#lines[index];
      if (item?.isSelected && item.width) index = this.#moveItem(item, direction);
    }
  }

  /** Moves an empty item out by one level, where it becomes the next one of that list. */
  moveOut(item: OutlineLine): void {
    this.#moveItem(item, -1);
    const previous = this.#previousOf(item);
    if (previous) this.#imitate(item, previous, previous.prefix.task ? '[ ] ' : '');
  }

  /** Divides an item. Everything inside belongs to the second part, which is returned. */
  split(item: OutlineLine): OutlineLine {
    const second = { ...item, isPlaced: true, isAdded: true };
    this.#lines.splice(item.index + 1, 0, second);
    this.#count();
    this.#alignText(second, inner(second));
    return second;
  }

  /** The number of an item, the way it is written. */
  numberOf({ order, digits }: OutlineLine): string {
    return order === null ? '' : String(order).padStart(digits, '0');
  }

  /** What has to change in the note. */
  changes(): ChangeSpec[] {
    this.#settle();
    this.#renumber();
    return this.#lines.flatMap((line) => {
      if (line.isAdded) return [];
      const { from, text, prefix, start } = line;
      const changes: ChangeSpec[] = [];
      if (this.#needsGap(line)) {
        changes.push({ from, insert: `${text.slice(0, prefix.quote).trimEnd()}\n` });
      }
      if (line.indent !== line.column) {
        const insert = ' '.repeat(line.indent);
        changes.push({ from: from + prefix.quote, to: from + start, insert });
      }
      if (line.mark !== null) {
        const insert = this.numberOf(line) + line.mark;
        changes.push({ from: from + start, to: from + line.content, insert });
      } else if (line.width && prefix.marker && line.order !== prefix.marker.number) {
        const to = from + prefix.marker.to - 1;
        changes.push({ from: from + start, to, insert: this.numberOf(line) });
      }
      return changes;
    });
  }

  #count(): void {
    for (const [index, line] of this.#lines.entries()) line.index = index;
  }

  /** Visits every line with the item it is inside of, and with the item before it in its list. */
  #walk(
    visit: (
      line: OutlineLine,
      parent: OutlineLine | undefined,
      previous: OutlineLine | undefined,
    ) => void,
    skip = goesOn,
  ): void {
    let open: OutlineLine[] = [];
    let quotes = 0;
    for (const line of this.#lines) {
      if (line.quotes !== quotes) open = [];
      quotes = line.quotes;
      if (skip(line)) continue;
      // Whatever is not far enough in to be inside of an item is next to it, or further out.
      let parent = open.at(-1);
      let previous: OutlineLine | undefined;
      while (parent && line.indent < inner(parent)) {
        previous = open.pop();
        parent = open.at(-1);
      }
      visit(line, parent, line.width ? previous : undefined);
      if (line.width) open.push(line);
    }
  }

  /** Goes through the items a line could be inside of, outward, until one passes the test. */
  #findAround(
    line: OutlineLine,
    test: (item: OutlineLine) => boolean = () => true,
  ): OutlineLine | undefined {
    let room = Number.POSITIVE_INFINITY;
    for (let index = line.index - 1; index >= 0 && room > 1; index--) {
      const above = this.#lines[index];
      if (above?.quotes !== line.quotes) return undefined;
      if (goesOn(above)) continue;
      if (above.width && inner(above) <= room && test(above)) return above;
      room = Math.min(room, above.indent);
    }
    return undefined;
  }

  #parentOf(line: OutlineLine): OutlineLine | undefined {
    return this.#findAround(line, (item) => inner(item) <= line.indent);
  }

  /** The item before this one in the same list. */
  #previousOf(item: OutlineLine): OutlineLine | undefined {
    let previous: OutlineLine | undefined;
    this.#findAround(item, (above) => {
      if (inner(above) <= item.indent) return true;
      previous = above;
      return false;
    });
    return previous;
  }

  /** Lets the further lines of a text start at the same column. */
  #alignText(line: OutlineLine, column: number): void {
    for (const below of this.#lines.slice(line.index + 1)) {
      if (!below.isLazy || below.isCode) return;
      below.indent = column;
    }
  }

  /** Moves all lines below that start at a column or further in. Returns the index of the last. */
  #shift(line: OutlineLine, column: number, by: number): number {
    let last = line.index;
    for (const below of this.#lines.slice(line.index + 1)) {
      if (below.quotes !== line.quotes) break;
      if (isBlank(below)) continue;
      if (below.indent >= column) below.indent += by;
      else if (!below.isLazy) break;
      last = below.index;
    }
    return last;
  }

  #resize(item: OutlineLine, width: number): void {
    if (width !== item.width) this.#shift(item, inner(item), width - item.width);
    item.width = width;
  }

  /** Returns the index of the last line that has been dealt with. */
  #moveItem(item: OutlineLine, direction: 1 | -1): number {
    const limit = direction > 0 ? item.indent : item.indent - 1;
    const target = this.#findAround(item, (above) => above.indent <= limit);
    const column = direction > 0 ? target && inner(target) : target?.indent;
    const by = (column ?? 0) - item.indent;
    if (by * direction <= 0) return item.index;
    const last = this.#shift(item, item.indent + 1, by);
    item.indent += by;
    item.isPlaced = true;
    // In a numbered list it gets a number, and a bullet among bullets.
    const previous = this.#previousOf(item);
    if (previous && (previous.order === null) !== (item.order === null)) {
      const { marker, content } = item.prefix;
      const rest = item.text.slice(marker?.to ?? content, content).trimStart();
      this.#imitate(item, previous, rest);
    }
    return last;
  }

  /** Gives an item the same kind of marker as another one, followed by a checkbox or the like. */
  #imitate(item: OutlineLine, other: OutlineLine, rest: string): void {
    const { marker } = other.prefix;
    const mark = other.mark ?? (marker ? other.text.slice(marker.from, marker.to) : '-');
    // Only the last character counts: the digits in front of it are written anew.
    const sign = other.order === null ? mark.charAt(0) : (/[.)]/.exec(mark)?.[0] ?? '.');
    this.#resize(item, other.order === null ? 2 : 3);
    item.order = other.order === null ? null : 1;
    item.mark = `${sign} ${rest}`;
  }

  /**
   * Four columns more than necessary would turn an item into code, or into text of another one.
   * Those that come to be inside of another item start where its text does.
   */
  #settle(): void {
    this.#walk((line, parent) => {
      const origin = this.#origins.get(line);
      const base = parent ? inner(parent) : 0;
      if (!origin || origin.parent === parent || parent?.isAdded || line.isIndentedCode) return;
      if (line.indent < base + (parent?.isPlaced ? 1 : 4)) return;
      // Right below other text it is just more of that text.
      const above = this.#lines[line.index - 1];
      if (line.isFreed && above && !isBlank(above)) return;
      this.#shift(line, line.indent, base - line.indent);
      line.indent = base;
    });
  }

  /** Counts on where items were added, moved or taken away. All other numbers stay as they are. */
  #renumber(): void {
    // Text that used to be an item does not interrupt the count.
    const skip = (line: OutlineLine) => goesOn(line) || (line.isFreed && !isHeading(line));
    this.#walk((item, _parent, previous) => {
      if (item.order === null) return;
      const { length } = this.numberOf(item);
      item.order = this.#nextNumber(item, item.order, previous);
      this.#resize(item, item.width + this.numberOf(item).length - length);
    }, skip);
  }

  #nextNumber(item: OutlineLine, order: number, previous: OutlineLine | undefined): number {
    const origin = item.isPlaced ? undefined : this.#origins.get(item);
    const before = previous?.order ?? null;
    if (origin && origin.previous === previous && origin.number === before) return order;
    // A list may start with any number, and there can be a new one below other text.
    const wasFirst = origin !== undefined && origin.number === null;
    if (wasFirst && (before === null || this.#isDivided(item, previous))) return order;
    if (before === null || this.#isAllOnes) return 1;
    // Numbers someone left out on purpose stay left out.
    const isGap = origin && origin.number !== null && order > origin.number + 1;
    return isGap ? Math.max(order, before + 1) : before + 1;
  }

  /** Whether there is text between two items that used to be in a list. */
  #isDivided(item: OutlineLine, previous: OutlineLine | undefined): boolean {
    return this.#lines.slice(previous?.index ?? 0, item.index).some((line) => line.isFreed);
  }

  /** Whether there has to be an empty line above, because Markdown would mix the two lines up. */
  #needsGap(line: OutlineLine): boolean {
    const above = this.#lines[line.index - 1];
    if (above?.quotes !== line.quotes || isHeading(above)) return false;
    // Something is about to be written where an empty item was.
    if (isBlank(above)) return above.isFreed && line.width > 0;
    const isAtEnd = (item: OutlineLine | undefined) => item && line.indent < inner(item);
    if (line.width) {
      // Right below other text, only a list that starts with 1 is taken for a list.
      const isLater = line.order !== null && line.order !== 1;
      return isLater && this.#isBelowFreed(line) && !isAtEnd(this.#findAround(line));
    }
    // Text right below an item would become more text of that item.
    if (isHeading(line) || (isBlank(line) && !line.isFreed)) return false;
    const item = this.#findAround(line);
    return item !== undefined && line.indent < inner(item) && (line.isFreed || !item.wasItem);
  }

  /** Whether the text right above an item used to be in a list. */
  #isBelowFreed(line: OutlineLine): boolean {
    if (this.#origins.get(line)?.previous?.isFreed) return true;
    let above = this.#lines[line.index - 1];
    while (above && !above.isFreed && !above.isEmpty && !above.width) {
      above = this.#lines[above.index - 1];
    }
    return above?.isFreed === true;
  }
}
