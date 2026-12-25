import { commonmarkLanguage, markdown } from '@codemirror/lang-markdown';
import type { LanguageSupport } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { GFM, type MarkdownConfig } from '@lezer/markdown';
import { languages } from '@/markdown/languages.ts';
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

/** The same dialect as the preview: CommonMark with GitHub's additions and hashtags. */
export const noteLanguage: LanguageSupport = markdown({
  base: commonmarkLanguage,
  extensions: [GFM, Hashtag, EmptyItem],
  codeLanguages: languages,
  completeHTMLTags: false,
  addKeymap: false,
});
