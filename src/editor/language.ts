import { commonmarkLanguage, markdown } from '@codemirror/lang-markdown';
import type { LanguageSupport } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { GFM, type MarkdownConfig } from '@lezer/markdown';
import { languages } from '@/markdown/languages.ts';
import { wikiLinkAt } from '@/markdown/links.ts';
import { tagAt } from '@/markdown/meta.ts';

const Hashtag: MarkdownConfig = {
  defineNodes: [{ name: 'Hashtag', style: tags.tagName }],
  parseInline: [
    {
      name: 'Hashtag',
      after: 'Escape',
      parse(cx, next, pos) {
        if (next !== 0x23) return -1;
        const tag = tagAt(cx.slice(cx.offset, cx.end), pos - cx.offset);
        return tag ? cx.addElement(cx.elt('Hashtag', pos, pos + 1 + tag.length)) : -1;
      },
    },
  ],
};

/** "[[Note|text]]" and "![[picture.png]]". The marks around path and text are parts of their own. */
const WikiLink: MarkdownConfig = {
  defineNodes: [
    'WikiLink',
    'WikiEmbed',
    { name: 'WikiMark', style: tags.processingInstruction },
    { name: 'WikiPath', style: tags.url },
    { name: 'WikiText', style: tags.labelName },
  ],
  parseInline: [
    {
      name: 'WikiLink',
      before: 'Link',
      parse(cx, next, pos) {
        if (next !== 0x5b && next !== 0x21) return -1;
        const text = cx.slice(cx.offset, cx.end);
        const link = wikiLinkAt(text, pos - cx.offset);
        if (!link) return -1;
        const from = cx.offset + link.pathFrom;
        const to = cx.offset + link.to;
        const bar = text.slice(link.pathFrom, link.to - 2).search(/\\?\|/);
        const pathEnd = bar < 0 ? to - 2 : from + bar;
        const parts = [cx.elt('WikiMark', pos, from), cx.elt('WikiPath', from, pathEnd)];
        if (bar >= 0) {
          const start = cx.offset + text.indexOf('|', link.pathFrom) + 1;
          parts.push(cx.elt('WikiMark', pathEnd, start));
          if (start < to - 2) parts.push(cx.elt('WikiText', start, to - 2));
        }
        parts.push(cx.elt('WikiMark', to - 2, to));
        return cx.addElement(cx.elt(link.isEmbed ? 'WikiEmbed' : 'WikiLink', pos, to, parts));
      },
    },
  ],
};

/**
 * Right below text, a marker without text of its own does not start a list yet, and a dash even
 * turns the text above into a heading. Whoever writes one is about to start a list, though, and
 * should not see everything jump until the first letter is there.
 */
const EmptyItem: MarkdownConfig = {
  parseBlock: [
    {
      name: 'EmptyItem',
      endLeaf: (_cx, line) => /^(?:-|[-+*][ \t]+|1[.)][ \t]+)$/.test(line.text.slice(line.pos)),
    },
  ],
};

/** The same dialect as the preview: CommonMark with GitHub's additions, hashtags and [[links]]. */
export const noteLanguage: LanguageSupport = markdown({
  base: commonmarkLanguage,
  extensions: [GFM, Hashtag, WikiLink, EmptyItem],
  codeLanguages: languages,
  completeHTMLTags: false,
  addKeymap: false,
});
