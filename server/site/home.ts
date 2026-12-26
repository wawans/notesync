import { html } from 'hono/html';
import { repository } from '../about.ts';
import { formatPrice, type Offers } from '../offers.ts';
import { type Html, logo, type Page } from './layout.ts';

/** Null if everything is free. Undefined if nobody knows the prices right now. */
export type KnownOffers = Offers | null | undefined;

const count = (value: number): string => value.toLocaleString('en-US');

/** "$19 a year, or $39 once" */
function priceOf({ currency, yearly, once }: Offers): string {
  return [
    yearly !== null && `${formatPrice(yearly, currency)} a year`,
    once !== null && `${formatPrice(once, currency)} once`,
  ]
    .filter(Boolean)
    .join(', or ');
}

function prices(offers: KnownOffers): Html {
  if (offers === undefined) {
    return html`<p>The prices can’t be shown right now. You also find them in the settings of NoteSync.</p>`;
  }
  if (offers === null) {
    return html`<p>NoteSync is free of charge, for as many notes as you like.</p>`;
  }
  return html`
    <p>The two plans differ in one line. The free one has no end and leaves nothing out.</p>
    <table>
      <thead>
        <tr><td></td><th scope="col">Free</th><th scope="col">Unlimited</th></tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row">Notes</th>
          <td>Up to ${count(offers.freeNotes)}</td>
          <td>As many as you like</td>
        </tr>
        <tr><th scope="row">Everything else</th><td>Included</td><td>Included</td></tr>
        <tr>
          <th scope="row">Price</th>
          <td>${formatPrice(0, offers.currency)}</td>
          <td><strong>${priceOf(offers)}</strong></td>
        </tr>
      </tbody>
    </table>
    <p class="small">
      Sales tax can be added, depending on your country. You see the total before you pay. If you
      change your mind, you get your money back within 14 days.
    </p>`;
}

const answers = (offers: KnownOffers): Html => html`
  ${
    offers &&
    html`<div>
      <h3>What if I stop paying?</h3>
      <p>
        You keep everything. You can read, change, sync and export all your notes, however many
        there are. Only for new ones, you need a plan again or fewer than
        ${count(offers.freeNotes)} notes.
      </p>
    </div>`
  }
  <div>
    <h3>What if NoteSync disappears one day?</h3>
    <p>
      Your notes are Markdown files in your own Drive, so they stay where they are. The source code
      is public, and anyone may run a copy of it.
    </p>
  </div>
  <div>
    <h3>Can I run it myself?</h3>
    <p>
      Yes, for free and without a limit.
      <a href="${repository}#start-it">One small container</a> is all it takes.
    </p>
  </div>
  <div>
    <h3>Does it work on a phone?</h3>
    <p>
      Yes, in the browser. Add it to the Home Screen, and it opens like any other app, with or
      without a connection.
    </p>
  </div>
  <div>
    <h3>Do I need Google Drive?</h3>
    <p>
      No. Without it, your notes stay in this one browser. You can export them as files at any time.
    </p>
  </div>
  <div>
    <h3>Can several people write one note?</h3>
    <p>
      One after the other. Share the file in Google Drive, and the others open it with NoteSync from
      there. It is not made for typing in the same line at once.
    </p>
  </div>`;

export const home = (offers: KnownOffers): Page => ({
  path: '/',
  title: 'NoteSync: Markdown notes in your own Google Drive',
  description:
    'A Markdown editor for the browser, with a visual view and a live preview. Your notes are ordinary .md files in your own Google Drive, on all your devices.',
  body: html`
    <section class="hero">
      <h1>${logo}Markdown notes that live in your own Google Drive</h1>
      <p class="lead">
        NoteSync is a Markdown editor for the browser. What you write is saved as ordinary
        <code>.md</code> files in a folder of your Drive, and shows up on all your devices.
      </p>
      <p class="actions">
        <a class="button primary" href="/app">Start writing</a>
        <span class="small">
          ${offers && `Free for up to ${count(offers.freeNotes)} notes.`}
          ${offers === null && 'Free of charge.'}
          No account needed to try it.
        </span>
      </p>
      <fieldset class="switch">
        <legend>This page is Markdown as well. Show it as</legend>
        <label><input type="radio" name="view" id="as-visual" checked /><span>Visual</span></label>
        <label><input type="radio" name="view" id="as-markdown" /><span>Markdown</span></label>
      </fieldset>
    </section>

    <section class="stage" aria-label="Demo">
      <a class="window" id="demo" href="/demo">
        <span class="button primary">Try it right here</span>
        <span class="unseen">
          A picture of NoteSync: folders on the left, a list of notes, and an open note with a
          picture, a task list and a table.
        </span>
      </a>
    </section>

    <section class="pair">
      <div>
        <h2>Four ways to look at a note</h2>
        <ul>
          <li>
            <strong>Visual</strong> formats the text while you write. Marks show up only where your
            cursor is.
          </li>
          <li><strong>Markdown</strong> is the plain text with all its marks.</li>
          <li><strong>Split</strong> puts the text and the finished note side by side.</li>
          <li><strong>Preview</strong> is the finished note, for reading and printing.</li>
        </ul>
      </div>
      <figure class="specimen">
        <pre><b>##</b> <strong>Lisbon in May</strong>
<b>- [x]</b> Book the <b>**</b><strong>night train</strong><b>**</b>
<b>- [ ]</b> Ask <b>[[</b>Ana<b>]]</b> about <b>*</b><em>fado</em><b>*</b></pre>
        <div class="finished">
          <p class="like-h2">Lisbon in May</p>
          <p><span class="box done"></span>Book the <strong>night train</strong></p>
          <p>
            <span class="box"></span>Ask <span class="like-link">Ana</span> about <em>fado</em>
          </p>
        </div>
      </figure>
    </section>

    <section class="pair">
      <div>
        <h2>Your notes are files</h2>
        <p>
          Each note is a Markdown file in a folder called NoteSync in your Drive. Its title is the
          name of the file, and folders are folders. Pictures lie next to them.
        </p>
        <p>
          Any other program can open them. Changes you make there show up in NoteSync, too. And if you
          ever stop using it, there is nothing to export: the files are yours already.
        </p>
      </div>
      <figure class="specimen">
        <pre>NoteSync<b>/</b>
  Attachments<b>/</b>
    Route.png
  Recipes<b>/</b>
    Sourdough<b>.md</b>
  Trips<b>/</b>
    Hut to hut<b>.md</b>
    Packing list<b>.md</b>
  Ideas<b>.md</b></pre>
        <figcaption>The same folders and names, in Google Drive and in NoteSync</figcaption>
      </figure>
    </section>

    <section class="pair">
      <div>
        <h2>Write anywhere, merge later</h2>
        <p>
          Notes are saved on your device while you type, with or without a connection. As soon as there
          is one, NoteSync syncs them.
        </p>
        <p>
          If you have changed the same note on two devices, both changes are put together. When they
          contradict each other, you keep both versions. Earlier versions of every note are there as
          well.
        </p>
      </div>
      <figure class="specimen merge">
        <pre><span>On the phone</span>
<b>- [ ]</b> Flour
<b>- [ ]</b> Eggs
<mark><b>- [ ]</b> Milk</mark></pre>
        <pre><span>On the laptop</span>
<mark><b>- [x]</b> Flour</mark>
<b>- [ ]</b> Eggs
&nbsp;</pre>
        <pre><span>A moment later, on both</span>
<mark><b>- [x]</b> Flour</mark>
<b>- [ ]</b> Eggs
<mark><b>- [ ]</b> Milk</mark></pre>
      </figure>
    </section>

    <section class="pair">
      <div>
        <h2>Bring what you have</h2>
        <p>
          Import a folder with everything in it, such as an Obsidian vault: notes, pictures,
          subfolders, and the links between them. Or open Markdown files that are in your Drive
          already. They stay where they are.
        </p>
        <p>You can export everything as a zip archive at any time.</p>
      </div>
      <figure class="specimen">
        <pre><b>[[</b>Packing list<b>]]</b>
<b>[[</b>Hut to hut<b>#</b>The route<b>|</b>day two<b>]]</b>
<b>![[</b>Route.png<b>]]</b>
<b>[</b>Bread<b>](</b>../Recipes/Sourdough.md<b>)</b></pre>
        <figcaption>All of these work, and stay right when you rename or move something</figcaption>
      </figure>
    </section>

    <section class="pair">
      <div>
        <h2>What NoteSync can see</h2>
        <p>
          NoteSync asks Google for a single permission. With it, NoteSync gets to the files it has
          created itself and to those you open with it. The rest of your Drive is invisible to it.
        </p>
        <p>
          Your notes go straight from your browser to Google. They never pass through our server, so we
          can’t read them. The <a href="/privacy">privacy policy</a> has the details.
        </p>
      </div>
      <figure class="specimen">
        <blockquote>
          See, edit, create, and delete only the specific Google Drive files you use with this app
        </blockquote>
        <figcaption>What Google shows you before you agree</figcaption>
      </figure>
    </section>

    <section id="prices">
      <h2>Prices</h2>
      ${prices(offers)}
    </section>

    <section>
      <h2>Questions</h2>
      <div class="answers">${answers(offers)}</div>
    </section>

    <section class="last">
      <h2>It starts with an empty note</h2>
      <p class="actions"><a class="button primary" href="/app">Start writing</a></p>
    </section>`,
});
