import { html, raw } from 'hono/html';
import { repository } from '../about.ts';
import { splitAtLinks } from '../announcement.ts';
import type { Operator } from '../config.ts';

export type Html = ReturnType<typeof html>;

export interface Page {
  /** Null if the same page is at many addresses. */
  path: string | null;
  title: string;
  description: string;
  body: Html;
}

/** A number sign whose two level strokes are arrows. The same as in the app (see Logo.tsx). */
export const logo = raw(
  '<svg class="logo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.6 3.5 7.4 20.5M16.6 3.5l-2.2 17"/><path d="M3.5 9h17.5M18.4 6.2 21.2 9l-2.8 2.8"/><path d="M20.5 15.5H3M5.6 12.7 2.8 15.5l2.8 2.8"/></svg>',
);

export const mailLink = (email: string): Html => html`<a href="mailto:${email}">${email}</a>`;

const announce = (text: string): Html => html`
    <aside class="announcement" aria-label="Announcement">
      <div class="bar">
        <p>
          ${splitAtLinks(text).map((part, index) =>
            index % 2 === 0 ? part : html`<a href="${part}">${part}</a>`,
          )}
        </p>
      </div>
    </aside>`;

/** What goes into the head of site.html. */
export const headOf = ({ path, title, description }: Page, origin: string): Html => html`
    <title>${title}</title>
    <meta name="description" content="${description}" />
    ${
      path &&
      html`<link rel="canonical" href="${origin}${path}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="NoteSync" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:url" content="${origin}${path}" />
    <meta property="og:image" content="${origin}/share.png" />
    <meta name="twitter:card" content="summary_large_image" />`
    }`;

/** What goes into the body of site.html. */
export const bodyOf = (
  { path, body }: Page,
  operator: Operator,
  announcement: string | null,
): Html => html`
    <a class="skip" href="#main">Skip to the text</a>
    <header class="bar">
      <a class="brand" href="/"${path === '/' && raw(' aria-current="page"')}>${logo}NoteSync</a>
      <nav aria-label="Main">
        <a href="/#prices">Prices</a>
        <a class="wide-only" href="${repository}">Source code</a>
        <a class="button" href="/app">Open NoteSync</a>
      </nav>
    </header>
    ${announcement && announce(announcement)}
    <main id="main">${body}</main>
    <footer class="foot">
      <p>
        NoteSync is offered by ${operator.name}. Questions and problems:
        ${mailLink(operator.email)}
      </p>
      <nav aria-label="Fine print">
        <a href="/privacy">Privacy policy</a>
        <a href="/terms">Terms</a>
        <a href="${repository}">Source code</a>
        <a href="/licenses.txt">Licences</a>
      </nav>
    </footer>`;
