import { readFileSync } from 'node:fs';

/**
 * Real files, `name.md` before and `name.docs.md` after Google had them. One word was typed into
 * `typed-word` in Google Docs. The others were only converted to a Google document and back, which
 * shows all that Docs does to a Markdown file on its own.
 */
export const googleDocsFile = (name: string): string =>
  readFileSync(new URL(`google-docs/${name}`, import.meta.url), 'utf8');
