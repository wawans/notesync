import { html } from 'hono/html';
import { repository } from '../about.ts';
import type { Operator } from '../config.ts';
import { type Html, mailLink, type Page } from './layout.ts';

/** Change it together with the text. */
const LAST_CHANGE = '26 December 2026';

const plans = (operator: Operator): Html => html`
  <h2>Plans and payment</h2>
  <ul>
    <li>
      <strong>The free plan</strong> has no end. It is limited to the number of notes that the
      <a href="/#prices">homepage</a> and the settings of NoteSync show. If you have more, you can
      still read, change, sync and export all of them, but not add new ones.
    </li>
    <li>
      <strong>The yearly plan</strong> has no limit. It renews itself every year until you cancel it.
      You can do that at any time, in the settings of NoteSync. It then ends with the year you have
      paid for. As long as you don’t cancel, the price stays the one you have signed up for.
    </li>
    <li>
      <strong>The plan that you pay once</strong> has no limit either. It is valid for as long as we
      offer NoteSync.
    </li>
  </ul>
  <p>
    A plan belongs to the Google account it was bought with, and works on all devices that this account
    is connected to.
  </p>
  <p>
    You buy plans from Polar Software, Inc., USA, which sells them on our behalf, takes care of the
    tax in your country and sends you the invoice. Polar’s
    <a href="https://polar.sh/legal/checkout-buyer-terms">terms for buyers</a> apply to the payment, and
    these terms to the use of NoteSync.
  </p>

  <h2>Your money back</h2>
  <p>
    If you change your mind within 14 days after buying a plan, you get all of your money back. You
    don’t have to give a reason. Write to ${mailLink(operator.email)} from the address that you have
    used for the purchase. Rights that the law of your country gives you in addition are not affected.
  </p>`;

export const terms = (operator: Operator, hasSales: boolean): Page => ({
  path: '/terms',
  title: 'Terms of NoteSync',
  description: 'What you can expect from NoteSync, and what we expect from you.',
  body: html`
    <article class="text">
      <h1>Terms</h1>
      <p class="lead">
        What you can expect from NoteSync, and what we expect from you. By using it, you agree to these
        terms.
      </p>
      <p class="small">Last change: ${LAST_CHANGE}</p>

      <h2>Who offers NoteSync here</h2>
      <p>
        ${operator.name}${operator.address && html`<br />${operator.address}`}<br />${mailLink(operator.email)}
      </p>

      <h2>What you get</h2>
      <p>
        NoteSync is an editor for Markdown notes that runs in your browser and can save them in your
        Google Drive. For that you need a Google account, and Google’s terms apply to it.
      </p>
      <p>
        The program is free software under the
        <a href="${repository}/blob/main/LICENSE">GNU Affero General Public License</a>. You may get its
        <a href="${repository}">source code</a>, change it, and run your own copy. Nothing in these terms
        limits the rights that this licence gives you. The terms are about the copy that we run here.
      </p>

      ${hasSales && plans(operator)}

      <h2>Your notes</h2>
      <p>
        Your notes and files belong to you. We have no access to them, and claim no rights to them. You
        are responsible for what you write, and for what you share with others in Google Drive.
      </p>
      <p>
        Please don’t use NoteSync for anything illegal, and don’t try to disturb the service or to get to
        the data of others. If you do, we can end your access.
      </p>

      <h2>When something goes wrong</h2>
      <p>
        We do our best to keep NoteSync running and your notes safe. We can’t promise that it always
        works, because it also depends on your device, your browser, your connection and Google. For notes
        that matter to you, make a backup from time to time: “Export everything” in the settings saves
        them all.
      </p>
      <p>
        We are liable without a limit for damage that we cause on purpose or by gross negligence, for harm
        to life and health, and wherever the law does not allow a limit. For everything else, our
        liability is limited to what you have paid for NoteSync in the twelve months before the damage.
        For the loss of data, it is limited to what it would have cost to restore it from a regular
        backup.
      </p>

      <h2>If we stop offering NoteSync</h2>
      <p>
        We tell you at least three months in advance, here and in NoteSync.${hasSales && ' If you pay every year, you get the money back for the time that is left.'}
        Your notes stay in your Google Drive and on your devices, and you can go on with a copy of your own.
      </p>

      <h2>Changes to these terms</h2>
      <p>
        When we change something that matters to you, we say so in NoteSync at least 30 days before it takes
        effect. If you don’t agree, you can stop using it.${hasSales && ' If you pay every year, you get the money back for the time that is left.'}
      </p>

      <h2>Which law applies</h2>
      <p>
        The law of the country in which we are based. If you use NoteSync as a private person, you keep the
        protection that the law of your own country gives you, and you can go to the courts there.
      </p>
    </article>`,
});
