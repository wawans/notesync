import DOMPurify, { type Config } from 'dompurify';
import MarkdownIt, {
  type Env,
  type RendererRule,
  type StateCore,
  type StateInline,
  type Token,
} from 'markdown-it';
import footnote from 'markdown-it-footnote';
import { splitFrontMatter, tagAt } from './meta.ts';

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
  FORBID_ATTR: ['style'],
  SANITIZE_NAMED_PROPS: true,
  RETURN_DOM_FRAGMENT: true,
} satisfies Config;

const purify = DOMPurify(window);
// The app has classes of its own, and a note should not be able to borrow them.
purify.addHook('uponSanitizeAttribute', (_element, data) => {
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
