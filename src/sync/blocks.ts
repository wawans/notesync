import MarkdownIt, { type Env, type Token } from 'markdown-it';
import footnote from 'markdown-it-footnote';

// Reads what a note says, no matter how that is written in Markdown. Two texts are the same here if
// they only differ in what Google Docs does to every Markdown file that someone edits there.

const md = new MarkdownIt({ html: true, linkify: true }).use(footnote);
// Docs makes a link of everything that looks like one, and shows the address as it is.
md.linkify.set({ fuzzyLink: true });
// The parser finds no link behind a character with a backslash in front of it, and Docs puts one in
// front of all of these. So there must not be one without the backslash either, as in "[[Plan.md]]".
const findLinks = md.linkify.match.bind(md.linkify);
md.linkify.match = (text) =>
  findLinks(text)?.filter(({ index }) => !/[[\]|#!~=+*_<>`\\]/.test(text[index - 1] ?? '')) ?? null;
md.normalizeLinkText = (address) => address;
// Footnotes stay where they were written.
md.core.ruler.disable('footnote_tail');

/** The number of a list item. */
export interface ItemNumber {
  /** The lines of the item, without the one at `end`. */
  line: number;
  end: number;
  /** What a reader sees, and what the text says. */
  shown: number;
  written: number;
  /** The same for all items of a list. */
  list: number;
}

export interface Block {
  /** Its lines in the text, without the one at `end`. */
  start: number;
  end: number;
  /** What it is, and what it is inside of. */
  place: string;
  meaning: string;
  /**
   * `text` can be compared word by word, everything else only as a whole. A `filler` is a paragraph
   * with nothing in it. A `definition` is the address of a link or the text of a footnote, and can
   * stand anywhere: Docs drops the first and moves the second to the end.
   */
  kind: 'text' | 'whole' | 'filler' | 'definition';
  /** The name of a definition. Those of footnotes start with "^". */
  label?: string;
  /** The language of code, or the alignment of every column in a table. */
  looks?: string[];
  /** If a list item starts here: whether it is the first one of its list, and its number. */
  item?: { isFirst: boolean; number?: ItemNumber | undefined } | undefined;
  /** The same for everything in a list, a quote and so on, up to the top level. */
  group: number;
  /** True for everything in a list or a quote with code or a table in it. Docs takes those out. */
  isFragile: boolean;
}

export interface Text {
  lines: string[];
  blocks: Block[];
  numbers: ItemNumber[];
  /** How many things are written in a way that Docs never does. */
  unlikeDocs: number;
  /** The names of all footnotes that the text refers to, once for every time. */
  references: string[];
}

/** What the footnote parser leaves behind. */
interface Notes extends Env {
  /** Those without a label are written right in the text. */
  footnotes?: { list?: { label?: string; content?: string }[] };
}
const noteOf = (token: Token): { label?: string; id?: number } => token.meta ?? {};

/** Stands for a line break that counts. */
const LINE_BREAK = '↵';
const EMPTY_TASK = /^\[[ x]\]$/i;

function meaningOf(tokens: readonly Token[], env: Notes): string {
  /** What the text is part of, such as bold text or a link. Docs has an order of its own for them. */
  const marks: string[] = [];
  const marked = (text: string) => {
    if (marks.length === 0) return text;
    const all = [...marks].sort().join('');
    return text.replace(/\S+/g, (part) => `${part}{${all}}`);
  };
  const text = tokens.map((token) => {
    if (token.nesting === 1) marks.push(String(token.attrGet('href') ?? token.tag));
    else if (token.nesting === -1) marks.pop();
    if (token.nesting !== 0) return '';
    switch (token.type) {
      case 'softbreak':
        return ' ';
      case 'hardbreak':
        return LINE_BREAK;
      case 'code_inline':
        return marked(`\`${token.content}\``);
      case 'image': {
        const shown = md.renderer.renderInlineAsText(token.children ?? [], md.options, env);
        return marked(`![${shown}](${token.attrGet('src')})`);
      }
      case 'html_inline':
        return marked(`⟨${token.content}⟩`);
      case 'footnote_ref': {
        const { label, id = -1 } = noteOf(token);
        return label ? `⟨^${label}⟩` : `^[${env.footnotes?.list?.[id]?.content}]`;
      }
      default:
        return marked(token.content);
    }
  });
  return (
    text
      .join('')
      // One is enough for Docs to cross something out.
      .replace(/(?<!~)~([^\s~]|[^\s~][^~]*[^\s~])~(?!~)/g, (_, inside: string) =>
        inside.replace(/\S+/g, (part) => `${part}{s}`),
      )
      .replace(/[ \t]+/g, ' ')
      .replace(/ ?↵ ?/g, LINE_BREAK)
      .replace(/^ | $/g, '')
      .replace(/^\[X\](?= )/, '[x]')
  );
}

/** The same for everything that says the same in the same kind of place. */
export const signature = ({ place, meaning }: Block): string => `${place}:${meaning}`;

export const wordsOf = (text: string): string[] => text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/** The start of a line: the margin, and the marker if a list item starts there. */
export const LINE_START = /^([ \t]*)((?:[*+-]|\d{1,9}[.)])[ \t]+)?/;

export const marginOf = (line: string): string => /^[ \t]*/.exec(line)?.[0] ?? '';

/** The same width without anything to see, for the lines that follow in an item. */
export const blank = (text: string): string => text.replace(/[^\t]/g, ' ');

/** How many lists there are around a block, up to the first quote. */
export const depthOf = ({ place }: Block): number =>
  (/^(?:[uo]l\/li\/)*/.exec(place)?.[0].length ?? 0) / 6;

/** Docs takes these out of a list or a quote. */
export const isTakenOut = ({ place }: Block): boolean => place === 'code' || place === 'table';

/** What Docs calls the languages it knows. It forgets about all others. */
const LANGUAGES = new Map([
  ['bash', 'sh'],
  ['c++', 'c'],
  ['cpp', 'c'],
  ['csharp', 'c#'],
  ['golang', 'go'],
  ['javascript', 'js'],
  ['kt', 'kotlin'],
  ['protobuf', 'proto'],
  ['python', 'py'],
  ['rs', 'rust'],
  ['shell', 'sh'],
  ['typescript', 'ts'],
  ['zsh', 'sh'],
]);

function languageOf({ info }: Token): string {
  const [language = ''] = info.trim().toLowerCase().split(/\s/);
  return LANGUAGES.get(language) ?? language;
}

const alignmentOf = (token: Token): string =>
  /\w+$/.exec(String(token.attrGet('style') ?? ''))?.[0] ?? '';

/**
 * Whether someone has given code another language, or a column another alignment. If there is none,
 * Docs may just have forgotten about it.
 */
export const hasNewLooks = (was: Block, is: Block): boolean =>
  is.looks?.some((look, i) => look !== '' && look !== (was.looks?.[i] || 'left')) ?? false;

/** Docs has one way to write everything. This tells whether something is written in another one. */
function isUnlikeDocs({ type, markup }: Token): boolean {
  switch (type) {
    case 'softbreak':
      return true;
    case 'em_open':
    case 'strong_open':
      return markup.startsWith('_');
    case 'heading_open':
      return !markup.startsWith('#');
    case 'fence':
      return markup.startsWith('~');
    case 'hr':
      return markup !== '---';
    default:
      return false;
  }
}

/** The line below the head of a table, as Docs writes it. */
const HEAD_END = /^\s*\|(?: (?::----|:---:|----:|-----) \|)+$/;

/** The lines between a block and the one in front of it: empty ones, or the marks of a quote. */
export const gapBefore = ({ lines, blocks }: Text, i: number): string[] =>
  lines.slice(blocks[i - 1]?.end ?? 0, blocks[i]?.start);

/**
 * Undoes what makes a note from Docs say something else. Docs writes code and tables at the margin
 * of the page, even those in a list. What follows is no longer part of that list then, or becomes
 * code as well. This puts them back wherever the margin of the next line shows that the list goes
 * on. Docs also drops the empty line in front of HTML, which then belongs to the text above it.
 * `before` is the note as it was.
 */
export function mendBlocks(source: string, before: Text): string {
  const lines = source.split('\n');
  /** How the code or the HTML in the note starts. */
  const startsOf = (type: string) =>
    new Set(
      before.blocks.flatMap(({ place, start }) => {
        return place.endsWith(type) ? [before.lines[start]?.trim()] : [];
      }),
    );
  /** It is no list item, even if it looks like one. */
  const code = startsOf('code');
  const html = startsOf('html_block');
  /** The margin of everything in the last item but its first line. */
  let inside = '';
  /** The lines of the code and the tables after it. */
  let taken: number[] = [];
  let fence = '';
  lines.forEach((line, i) => {
    const [marks = ''] = /^(?:`{3,}|\|)/.exec(line) ?? [];
    if (fence || marks) {
      taken.push(i);
      if (fence && line.startsWith(fence) && !line.replaceAll('`', '').trim()) fence = '';
      else if (!fence && marks !== '|') fence = marks;
    } else if (line.trim()) {
      const [start, margin] = LINE_START.exec(line) ?? [''];
      if (margin && !code.has(line.trim())) {
        for (const k of taken) if (lines[k]) lines[k] = inside + lines[k];
      }
      taken = [];
      inside = blank(start);
      if (html.has(line.trim()) && lines[i - 1]?.trim()) lines[i] = `\n${line}`;
    }
  });
  return lines.join('\n');
}

/** Without the spaces that all lines have in front. Docs adds some to code in lists. */
export function withoutMargin(code: string): string {
  const lines = code.split('\n');
  const margin = lines.reduce((least, line) => {
    return line.trim() ? Math.min(least, marginOf(line).length) : least;
  }, Number.POSITIVE_INFINITY);
  return lines.map((line) => line.slice(margin)).join('\n');
}

export function read(source: string): Text {
  const lines = source.split('\n');
  const blocks: Block[] = [];
  const numbers: ItemNumber[] = [];
  const references: string[] = [];
  const path: string[] = [];
  const env: Notes = {};
  let unlikeDocs = 0;
  let group = 0;
  const fragile = new Set<number>();
  /** For every list around, the number of its next item, if it has numbers. */
  const lists: { id: number; next: number | null }[] = [];
  let item: Block['item'];
  /** A table or a footnote, which is taken as one block. */
  let whole: Omit<Block, 'group' | 'isFragile'> | null = null;

  const add = (block: Omit<Block, 'group' | 'isFragile'>) => {
    // The address of a link or a picture leaves no trace but its line.
    for (let line = blocks.at(-1)?.end ?? 0; line < block.start; line++) {
      const [, label, meaning = ''] = /^ {0,3}\[([^\]]+)\]:(.*)/.exec(lines[line] ?? '') ?? [];
      if (!label) continue;
      const address = { start: line, end: line + 1, place: 'address', meaning, label, group };
      blocks.push({ ...address, kind: 'definition', isFragile: false });
    }
    // Docs puts an empty line between any two, or two spaces at the end of an item.
    const previous = blocks.at(-1);
    if (previous?.kind === 'text' && block.kind === 'text' && previous.end === block.start) {
      if (!lines[block.start - 1]?.endsWith('  ')) unlikeDocs++;
    }
    if (path.length > 0 && (block.place === 'code' || block.place === 'table')) fragile.add(group);
    blocks.push({ ...block, group, item, isFragile: false });
    item = undefined;
  };

  const tokens = md.parse(source, env);
  for (const [i, token] of tokens.entries()) {
    const [start, end] = token.map ?? [-1, -1];
    unlikeDocs += [token, ...(token.children ?? [])].filter(isUnlikeDocs).length;
    for (const child of token.children ?? []) {
      const { label } = noteOf(child);
      if (child.type === 'footnote_ref' && label) references.push(`^${label}`);
    }
    if (token.level === 0 && token.nesting >= 0) group++;

    if (token.type === 'table_open' && !whole) {
      whole = { start, end, place: 'table', meaning: '', kind: 'whole', looks: [] };
      if (!HEAD_END.test(lines[start + 1] ?? '')) unlikeDocs++;
    } else if (token.type === 'footnote_reference_open') {
      const label = `^${noteOf(token).label}`;
      whole = { start, end, place: label, meaning: '', kind: 'definition', label };
    }
    if (whole) {
      if (whole.start < 0) whole.start = start;
      whole.end = Math.max(whole.end, end);
      if (token.nesting === 1) whole.meaning += `<${token.tag}>`;
      else whole.meaning += token.children ? meaningOf(token.children, env) : token.content;
      if (token.type === 'th_open') whole.looks?.push(alignmentOf(token));
      if (token.type === 'th_close') whole.meaning = whole.meaning.replaceAll('{strong}', '');
      const isLast =
        whole.kind === 'definition'
          ? token.type === 'footnote_reference_close'
          : token.type === 'table_close';
      if (!isLast) continue;
      if (whole.start >= 0) add(whole);
      whole = null;
    } else if (token.nesting === 1) {
      path.push(token.tag);
      if (token.tag === 'ul') lists.push({ id: i, next: null });
      if (token.tag === 'ol') lists.push({ id: i, next: Number(token.attrGet('start') ?? 1) });
      const list = lists.at(-1);
      if (token.tag === 'li' && list) {
        item = { isFirst: tokens[i - 1]?.tag !== 'li' };
        if (list.next !== null) {
          const shown = list.next++;
          item.number = { line: start, end, shown, written: Number(token.info), list: list.id };
          numbers.push(item.number);
        }
      }
    } else if (token.nesting === -1) {
      path.pop();
      if (token.tag === 'li') item = undefined;
      if (token.tag === 'ul' || token.tag === 'ol') lists.pop();
    } else if (token.type === 'inline') {
      // Headings of the sixth level are always slanted in Docs.
      const isSlanted = path.at(-1) === 'h6';
      const children = (token.children ?? []).filter(({ tag }) => !isSlanted || tag !== 'em');
      const text = meaningOf(children, env);
      const isInItem = path.at(-2) === 'li';
      // Docs drops tasks without a text.
      if (isInItem && EMPTY_TASK.test(text)) continue;
      // It has no numbered tasks.
      const isTask = isInItem && /^\[[ x]\] /.test(text);
      const place = (isTask ? [...path.slice(0, -3), 'ul', 'li', 'p'] : path).join('/');
      // Docs writes formulas with more braces and fewer spaces.
      const meaning = /^\$\$[^$]+\$\$$/.test(text) ? text.replace(/[{}\s]+/g, '') : text;
      // Together with the line below a heading, if it has one.
      const [first, last] = tokens[i - 1]?.map ?? [start, end];
      const kind = text === '\u00a0' ? 'filler' : 'text';
      add({ start: first, end: last, place, meaning, kind });
    } else if (token.type === 'fence' || token.type === 'code_block') {
      const looks = [languageOf(token)];
      add({ start, end, place: 'code', meaning: token.content.trimEnd(), kind: 'whole', looks });
    } else {
      const place = [...path, token.type].join('/');
      add({ start, end, place, meaning: token.content.replace(/\s+/g, ' ').trim(), kind: 'whole' });
    }
  }
  const end = lines.length;
  group++;
  add({ start: end, end, place: 'end', meaning: '', kind: 'whole' });
  for (const block of blocks) block.isFragile = fragile.has(block.group);
  return { lines, blocks, numbers, unlikeDocs, references };
}
