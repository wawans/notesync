import type { Id, Note } from '../library/types.ts';

const FRONT_MATTER = /^---[ \t]*\n([\s\S]*?\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/;
const TAG = /#([\p{L}\p{N}_](?:[\p{L}\p{M}\p{N}_/-]*[\p{L}\p{M}\p{N}_])?)/uy;
/** The first line of a code block, which can be behind the marks of quotes and lists. */
export const FENCE = /^(?:[ \t>]|(?:[-*+]|\d{1,9}[.)])[ \t])*(`{3,}(?=[^`\n]*$)|~{3,})/m;
const FENCE_END = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/;
const FENCES = new RegExp(`${FENCE.source}.*$`, 'gm');
export const TASK_LINE = /^(\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])\s+\[)([ xX])(\](?=\s|$))/;

export interface NoteMeta {
  /** In the spelling used first, without the number sign. */
  tags: string[];
  /** Plain text for the note list. */
  snippet: string;
}

/** Splits off a YAML block at the very top. `lines` tells how many lines it took up. */
export function splitFrontMatter(content: string): { data: string; body: string; lines: number } {
  const match = FRONT_MATTER.exec(content);
  if (!match) return { data: '', body: content, lines: 0 };
  return {
    data: match[1] ?? '',
    body: content.slice(match[0].length),
    lines: match[0].split('\n').length - 1,
  };
}

/** Understands `tags: a, b`, `tags: [a, b]` and a list with one tag per line. */
function frontMatterTags(data: string): string[] {
  const match = /^tags?:[ \t]*(.*)\n((?:[ \t]*-[ \t]+.*\n?)*)/im.exec(`${data}\n`);
  if (!match) return [];
  const [, inline = '', list = ''] = match;
  const items = inline.trim()
    ? inline.replace(/^\[|\]\s*$/g, '').split(',')
    : list.split('\n').map((line) => line.replace(/^[ \t]*-[ \t]+/, ''));
  return items
    .map((item) =>
      item
        .trim()
        .replace(/^(['"])(.*)\1$/, '$2')
        .replace(/^#/, '')
        .trim()
        .replace(/\s+/g, '-'),
    )
    .filter(Boolean);
}

/**
 * The tag that starts with the number sign at `pos`, or null. It has to stand at the start of a
 * word and needs at least one letter, so that "C#" and "#1" stay what they are.
 */
export function tagAt(text: string, pos: number): string | null {
  if (pos > 0 && !/\s/.test(text.charAt(pos - 1))) return null;
  TAG.lastIndex = pos;
  const tag = TAG.exec(text)?.[1];
  return tag && /[^\d/_-]/.test(tag) ? tag : null;
}

function inlineTags(body: string): string[] {
  const tags: string[] = [];
  let fence = '';
  for (const line of body.split('\n')) {
    if (fence) {
      if (FENCE_END.exec(line)?.[1]?.startsWith(fence)) fence = '';
      continue;
    }
    fence = FENCE.exec(line)?.[1] ?? '';
    if (fence || !line.includes('#')) continue;
    const text = line.replace(/(`{1,20}).*?\1/g, ' ');
    for (let pos = text.indexOf('#'); pos >= 0; pos = text.indexOf('#', pos + 1)) {
      const tag = tagAt(text, pos);
      if (tag) tags.push(tag);
    }
  }
  return tags;
}

/** Tags are compared without regard to case. */
export const tagKey = (tag: string): string => tag.toLowerCase();

function unique(tags: string[]): string[] {
  const seen = new Map<string, string>();
  for (const tag of tags) if (!seen.has(tagKey(tag))) seen.set(tagKey(tag), tag);
  return [...seen.values()];
}

/**
 * Rough on purpose: this only has to look right in two lines of preview text. The patterns never
 * look at the same characters again and again, or a long line of dashes could stop the app.
 */
export function plainText(markdown: string): string {
  return markdown
    .replace(FENCES, '')
    .replace(/<\/?[a-z][^<>]*>|<!--[\s\S]{0,2000}?-->/gi, '')
    .replace(/!\[([^[\]]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, '$1')
    .replace(/\[([^[\]]+)\](?:\((?:[^()\n]|\([^()\n]*\))*\)|\[[^[\]]*\])/g, '$1')
    .replace(/^(?=[^\n-]*-)[ \t:|-]+$/gm, '')
    .replace(
      /^[ \t]*(?:#{1,6}(?:[ \t]+|$)|>[ \t]*|(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)+/gm,
      '',
    )
    .replace(/(\*\*|__|~~|\*|`)(?=\S)(.+?)\1/g, '$2')
    .replace(/[\s|]+/g, ' ')
    .replace(/\\([\\`*_{}[\]()#+.!~|>-])/g, '$1')
    .trim();
}

function readMeta(title: string, content: string): NoteMeta {
  const { data, body } = splitFrontMatter(content);
  // Many files open with their own title. No need to show it twice.
  const start = body.trimStart();
  const [first = ''] = start.split('\n', 1);
  const heading = /^#[ \t]/.test(first) ? first.slice(1).trim() : null;
  const isTitle = heading?.replace(/[ \t]#{1,9}$/, '').trim() === title.trim();
  const text = isTitle ? start.slice(first.length) : body;
  return {
    tags: unique([...frontMatterTags(data), ...inlineTags(body)]),
    snippet: plainText(text.slice(0, 1200)).slice(0, 220),
  };
}

const cache = new Map<Id, { title: string; content: string; meta: NoteMeta }>();

export function noteMeta({ id, title, content }: Pick<Note, 'id' | 'title' | 'content'>): NoteMeta {
  const cached = cache.get(id);
  if (cached && cached.content === content && cached.title === title) return cached.meta;
  const meta = readMeta(title, content);
  cache.set(id, { title, content, meta });
  return meta;
}

export interface TextStats {
  words: number;
  characters: number;
  minutes: number;
}

export function textStats(content: string): TextStats {
  const text = plainText(splitFrontMatter(content).body);
  // Scripts without spaces between words are counted by character.
  const words =
    text.match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{M}\p{N}]+(?:['’.,-][\p{L}\p{M}\p{N}]+)*/gu,
    )?.length ?? 0;
  return { words, characters: [...text].length, minutes: Math.max(1, Math.round(words / 230)) };
}

/** Flips the checkbox on a line (counted from zero). Returns null when there is none. */
export function toggleTask(content: string, line: number): string | null {
  const lines = content.split('\n');
  const text = lines[line];
  if (text === undefined || !TASK_LINE.test(text)) return null;
  lines[line] = text.replace(
    TASK_LINE,
    (_, before: string, mark: string, after: string) => before + (mark === ' ' ? 'x' : ' ') + after,
  );
  return lines.join('\n');
}
