import { html } from 'hono/html';
import type { Page } from './layout.ts';

/** For every address that does not exist. */
export const missing: Page = {
  path: null,
  title: 'Not found, NoteSync',
  description: 'There is nothing at this address.',
  body: html`
    <article class="text">
      <h1>There is nothing here</h1>
      <p class="lead">
        The address may have a typing error, or the page has moved. Your notes are not affected: they
        are in <a href="/app">NoteSync</a>. What NoteSync is, you can read on the
        <a href="/">homepage</a>.
      </p>
    </article>`,
};
