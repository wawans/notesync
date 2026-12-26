import DOMPurify, { type Config } from 'dompurify';
import MarkdownIt, {
  type Env,
  type RendererRule,
  type StateCore,
  type StateInline,
  type Token,
} from 'markdown-it';
import footnote from 'markdown-it-footnote';
import { isLocal, wikiAddress, wikiLinkAt, wikiLinkText } from './links.ts';
import { tagAt } from './meta.ts';
import { splitFrontMatter } from './source.ts';

const md = new MarkdownIt({ html: true, linkify: true, breaks: true });
// Only complete addresses become links. Otherwise "README.md" would point to a site in Moldova.
md.linkify.set({ fuzzyLink: false });
md.use(footnote);

const { escapeHtml } = md.utils;

/** The address of the page that lists all notes with a tag. */
export const tagHref = (tag: string): string => `#/tag/${encodeURIComponent(tag)}`;

/* -------------------------------------------------------------- hashtags */

function hashtag(state: StateInline, silent: boolean): boolean {
  if (state.src.charCodeAt(state.pos) !== 0x23 || state.linkLevel > 0) return false;
  const tag = tagAt(state.src, state.pos);
  if (!tag) return false;
  if (!silent) state.push('hashtag', '', 0).content = tag;
  state.pos += tag.length + 1;
  return true;
}

md.inline.ruler.after('escape', 'hashtag', hashtag);
md.renderer.rules.hashtag = (tokens, index) => {
  const tag = tokens[index]?.content ?? '';
  return `<a class="tag" href="${escapeHtml(tagHref(tag))}">#${escapeHtml(tag)}</a>`;
};

/* ------------------------------------------------------------ [[links]] */

/** They become ordinary links and pictures, so that nothing else has to know about them. */
function wikiLink(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state;
  const link = /[![]/.test(src.charAt(pos)) ? wikiLinkAt(src, pos) : null;
  if (!link || link.to > state.posMax || (state.linkLevel > 0 && !link.isEmbed)) return false;
  if (!silent) {
    const address = md.normalizeLink(wikiAddress(link));
    const text = new state.Token('text', '', 0);
    text.content = link.isEmbed ? (link.label ?? '') : wikiLinkText(link);
    if (link.isEmbed) {
      const image = state.push('image', 'img', 0);
      image.attrs = [
        ['src', address],
        ['alt', ''],
      ];
      image.content = text.content;
      image.children = [text];
    } else {
      state.push('link_open', 'a', 1).attrs = [['href', address]];
      state.push('text', '', 0).content = text.content;
      state.push('link_close', 'a', -1);
    }
  }
  state.pos = link.to;
  return true;
}

md.inline.ruler.before('link', 'wiki_link', wikiLink);

/* ------------------------------------------------------------ checkboxes */

/** The box itself is put in after sanitizing, so that notes can't bring form fields of their own. */
function taskItems(state: StateCore): void {
  const lists: Token[] = [];
  state.tokens.forEach((token, index) => {
    if (token.type.endsWith('_list_open')) lists.push(token);
    else if (token.type.endsWith('_list_close')) lists.pop();
    if (token.type !== 'inline') return;
    const item = state.tokens[index - 2];
    const text = token.children?.[0];
    const mark = text?.type === 'text' ? /^\[([ xX])\](?:\s+|$)/.exec(text.content) : null;
    if (item?.type !== 'list_item_open' || !text || !mark) return;

    const done = mark[1] !== ' ';
    text.content = text.content.slice(mark[0].length);
    const box = new state.Token('task_box', '', 0);
    box.meta = { done };
    box.map = token.map;
    token.children?.unshift(box);
    item.attrJoin('class', done ? 'task-item task-done' : 'task-item');
    const list = lists.at(-1);
    if (list && !list.attrGet('class')) list.attrJoin('class', 'task-list');
  });
}

md.core.ruler.push('task_items', taskItems);
md.renderer.rules.task_box = (tokens, index) => {
  const box = tokens[index];
  return `<span data-task="${box?.meta?.done ? 'x' : ''}" data-line="${box?.attrGet('data-line') ?? ''}"></span>`;
};

/* -------------------------------------------------------------- headings */

/** A single dash below text is the start of a list, not the line below a heading. As in the editor. */
function loneDashes(state: StateCore): void {
  let lines: string[] | undefined;
  state.tokens.forEach((token, index) => {
    const end = state.tokens[index + 2];
    if (token.type !== 'heading_open' || token.markup !== '-' || !token.map || !end) return;
    lines ??= state.src.split('\n');
    if (!/^[\s>]*-\s*$/.test(lines[token.map[1] - 1] ?? '')) return;
    token.type = 'paragraph_open';
    end.type = 'paragraph_close';
    token.tag = 'p';
    end.tag = 'p';
  });
}

md.core.ruler.after('block', 'lone_dashes', loneDashes);

const textOf = (tokens: Token[]): string =>
  tokens.map((token) => (token.children ? textOf(token.children) : token.content)).join('');

/** The same scheme as GitHub, so that links to headings keep working elsewhere. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

function headingIds(state: StateCore): void {
  const used = new Map<string, number>();
  state.tokens.forEach((token, index) => {
    if (token.type !== 'heading_open') return;
    const slug = slugify(textOf(state.tokens[index + 1]?.children ?? []));
    if (!slug) return;
    const count = used.get(slug) ?? 0;
    used.set(slug, count + 1);
    token.attrSet('id', count ? `${slug}-${count}` : slug);
  });
}

md.core.ruler.push('heading_ids', headingIds);

/** "Some text ^name" gives a paragraph or an item a name, as in Obsidian. */
const BLOCK_NAME = /(?:^|\s+)\^((?=.{3})[\p{L}\p{N}-]*\p{L}[\p{L}\p{N}-]*|\d{6})$/u;

/** Such names are there for links and nothing to read. */
function blockNames(state: StateCore): void {
  for (const { type, children } of state.tokens) {
    const last = type === 'inline' ? children?.at(-1) : undefined;
    if (last?.type === 'text') last.content = last.content.replace(BLOCK_NAME, '');
  }
}

md.core.ruler.push('block_names', blockNames);

/** Whether a place in a text is in code that is only code because it is indented. */
export function isCodeAt(content: string, position: number): boolean {
  const { body, lines } = splitFrontMatter(content);
  const line = content.slice(0, position).split('\n').length - 1 - lines;
  return md.parse(body, {}).some(({ type, map }) => {
    return type === 'code_block' && map !== null && map[0] <= line && line < map[1];
  });
}

/** The text of every heading, as a link can name it. */
export function headingsOf(content: string): string[] {
  const tokens = md.parse(splitFrontMatter(content).body, {});
  return tokens.flatMap(({ type }, i) => {
    if (type !== 'heading_open') return [];
    // A link can't contain these, and they are not needed to find the heading.
    const text = textOf(tokens[i + 1]?.children ?? []).replace(/[[\]|#^]/g, '');
    return text.trim() ? [text.trim()] : [];
  });
}

export interface Section {
  /** Counted from zero. `end` is the line behind it. */
  line: number;
  end: number;
}

/** Finds the part of a note that a link with "#Heading" or "#^name" leads to. */
export function findSection(content: string, anchor: string): Section | null {
  const { body, lines } = splitFrontMatter(content);
  const tokens = md.parse(body, {});
  const name = /#?\^([^#]+)$/.exec(anchor)?.[1]?.toLowerCase();
  if (name) return findBlock(body, tokens, name, lines);

  const headings = tokens.flatMap(({ type, tag, map }, i) => {
    if (type !== 'heading_open' || !map) return [];
    const slug = slugify(textOf(tokens[i + 1]?.children ?? []));
    return [{ slug, id: tokens[i]?.attrGet('id'), level: Number(tag.slice(1)), line: map[0] }];
  });
  let found = -1;
  // "Part#Chapter" is the chapter with this name in that part.
  for (const part of anchor.split('#').map(slugify).filter(Boolean)) {
    const isNext = ({ slug, id }: (typeof headings)[number], i: number) =>
      i > found && (slug === part || id === part);
    const next = headings.findIndex(isNext);
    if (next >= 0) found = next;
  }
  const heading = headings[found];
  if (!heading) return null;
  const next = headings.find(({ level }, i) => i > found && level <= heading.level);
  const end = next?.line ?? body.split('\n').length;
  return { line: heading.line + lines, end: end + lines };
}

function findBlock(body: string, tokens: Token[], name: string, offset: number): Section | null {
  const line = body.split('\n').findIndex((text) => {
    return BLOCK_NAME.exec(text.trimEnd())?.[1]?.toLowerCase() === name;
  });
  if (line < 0) return null;
  const isAlone = BLOCK_NAME.exec((body.split('\n')[line] ?? '').trim())?.index === 0;
  let block: [number, number] | null = null;
  for (const { map, type } of tokens) {
    if (!map || type === 'inline') continue;
    // On a line of its own it is the name of what stands above.
    const isMatch = isAlone ? map[1] <= line : map[0] <= line && line < map[1];
    if (isMatch && (!isAlone || !block || map[1] > block[1])) block = map;
  }
  const [start, end] = block ?? [line, line + 1];
  return { line: start + offset, end: end + offset };
}

/* ------------------------------------------------------ tables and code */

md.renderer.rules.table_open = (tokens, index, options, _env, self) =>
  `<div class="table-wrap">${self.renderToken(tokens, index, options)}`;
md.renderer.rules.table_close = () => '</table></div>\n';

/** Inline styles are not allowed in notes, so alignment becomes a class. */
const alignedCell: RendererRule = (tokens, index, options, _env, self) => {
  const cell = tokens[index];
  const align = /text-align:\s*(left|center|right)/.exec(String(cell?.attrGet('style') ?? ''))?.[1];
  if (cell && align) cell.attrs = [['class', `align-${align}`]];
  return self.renderToken(tokens, index, options);
};
md.renderer.rules.th_open = alignedCell;
md.renderer.rules.td_open = alignedCell;

const codeBlock: RendererRule = (tokens, index, _options, _env, self) => {
  const token = tokens[index];
  if (!token) return '';
  const language = /^[^\s{,]+/.exec(token.info.trim())?.[0];
  const className = language ? ` class="language-${escapeHtml(language)}"` : '';
  return `<pre${self.renderAttrs(token)}><code${className}>${escapeHtml(token.content)}</code></pre>\n`;
};
md.renderer.rules.fence = codeBlock;
md.renderer.rules.code_block = codeBlock;

/* ---------------------------------------------------------------- blocks */

export interface Block {
  /** Not sanitized yet. Line numbers inside count from `line`. */
  html: string;
  /** Where the block starts in the note, counted from zero. */
  line: number;
}

const VOID_TAGS = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;

/** How many elements a piece of HTML leaves open (or closes, if negative). */
function unclosed(html: string): number {
  let open = 0;
  for (const [, slash, name = '', end] of html
    .replace(/<!--[\s\S]*?-->/g, '')
    .matchAll(/<(\/?)([a-z][a-z0-9-]*)(?:\s[^>]*?)?(\/?)>/gi)) {
    if (end || VOID_TAGS.test(name.toLowerCase())) continue;
    open += slash ? -1 : 1;
  }
  return open;
}

/** Notes the source line on everything that has one, counted from the start of the block. */
function markLines(tokens: Token[], base: number): void {
  for (const token of tokens) {
    if (token.map && token.nesting >= 0 && token.type !== 'inline') {
      token.attrSet('data-line', String(token.map[0] - base));
    }
    if (token.children) markLines(token.children, base);
  }
}

/**
 * Renders a note as a list of independent pieces, so that the preview only has to touch the ones
 * that changed. HTML that spans several blocks, such as <details>, stays in one piece.
 */
export function renderBlocks(content: string): Block[] {
  const { data, body, lines } = splitFrontMatter(content);
  const env: Env = {};
  const tokens = md.parse(body, env);
  const blocks: Block[] = [];
  if (data.trim()) {
    const html = `<details class="front-matter"><summary>Properties</summary><pre>${escapeHtml(data.trimEnd())}</pre></details>`;
    blocks.push({ html, line: 0 });
  }

  let start = 0;
  let nesting = 0;
  let open = 0;
  let line = lines;
  tokens.forEach((token, index) => {
    nesting += token.nesting;
    if (token.type === 'html_block' && token.level === 0) {
      open = Math.max(0, open + unclosed(token.content));
    }
    if (index < tokens.length - 1 && (nesting > 0 || open > 0)) return;
    const part = tokens.slice(start, index + 1);
    start = index + 1;
    // Footnotes are written anywhere but shown last, so their lines would only confuse.
    if (part[0]?.type !== 'footnote_block_open') {
      const base = part.find((entry) => entry.map)?.map?.[0] ?? 0;
      markLines(part, base);
      line = base + lines;
    }
    blocks.push({ html: md.renderer.render(part, md.options, env).trim(), line });
  });
  return blocks;
}

/* ------------------------------------------------------------ sanitizing */

const OWN_CLASS =
  /^(?:language-[^\s"]+|footnote[\w-]*|footnotes[\w-]*|task-[\w-]+|tag|front-matter|table-wrap|align-(?:left|center|right))$/;

const SANITIZE = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'dialog'],
  // The last three load pictures as well. What they say is hardly ever missed.
  FORBID_ATTR: ['style', 'srcset', 'poster', 'background'],
  SANITIZE_NAMED_PROPS: true,
  RETURN_DOM_FRAGMENT: true,
} satisfies Config;

const purify = DOMPurify(window);
// The app has classes of its own, and a note should not be able to borrow them.
purify.addHook('uponSanitizeAttribute', (element, data) => {
  if (data.attrName === 'src' && isLocal(data.attrValue)) {
    // The browser would ask our own server for it.
    data.keepAttr = false;
    element.setAttribute('data-src', data.attrValue);
  }
  if (data.attrName !== 'class') return;
  data.attrValue = data.attrValue
    .split(/\s+/)
    .filter((name) => OWN_CLASS.test(name))
    .join(' ');
  if (!data.attrValue) data.keepAttr = false;
});

/** Everything that ends up on screen goes through here: notes may contain HTML from anywhere. */
export const sanitize = (html: string): DocumentFragment =>
  purify.sanitize(html, SANITIZE) ?? document.createDocumentFragment();
