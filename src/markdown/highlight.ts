import type { LanguageSupport } from '@codemirror/language';
import { classHighlighter, highlightCode } from '@lezer/highlight';
import { findLanguage } from './languages.ts';

function colored(code: string, support: LanguageSupport): DocumentFragment {
  const fragment = document.createDocumentFragment();
  highlightCode(
    code,
    support.language.parser.parse(code),
    classHighlighter,
    (text, classes) => {
      if (!classes) return fragment.append(text);
      const span = document.createElement('span');
      span.className = classes;
      span.textContent = text;
      fragment.append(span);
    },
    () => fragment.append('\n'),
  );
  return fragment;
}

/** Colors code in place: right away if the language is loaded, otherwise once it is. */
export function highlightElement(element: HTMLElement, info: string): void {
  const language = findLanguage(info);
  if (!language) return;
  const code = element.textContent ?? '';
  const paint = (support: LanguageSupport) => element.replaceChildren(colored(code, support));
  if (language.support) paint(language.support);
  // Without a connection the language may be missing. Plain code is fine then.
  else language.load().then(paint, () => {});
}
