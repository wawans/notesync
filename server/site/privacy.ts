import { html } from 'hono/html';
import { repository } from '../about.ts';
import type { Operator } from '../config.ts';
import { type Html, mailLink, type Page } from './layout.ts';

/** Change it together with the text. */
const LAST_CHANGE = '26 December 2026';

const payments = (): Html => html`
  <h2>If you buy a plan</h2>
  <p>
    Plans are sold by Polar Software, Inc., 3500 South DuPont Highway, Dover, DE 19901, USA. Polar is
    the seller, takes the payment, and is responsible for the data it asks you for. Its
    <a href="https://polar.sh/legal/privacy-policy">privacy policy</a> applies there.
  </p>
  <ul>
    <li>
      When you click on a price, our server gives Polar the e-mail address of your Google account, so
      that you don’t have to type it, your IP address, from which Polar works out the country and its
      tax, and a code that is calculated from the ID of your Google account. The code is how we
      recognize later that you have a plan. Nobody can tell from it who you are.
    </li>
    <li>
      Polar shows us who has bought which plan: name, e-mail address, country, date and amount. We use
      that to answer questions, to pay money back, and for our accounts. We never see the number of
      your card or bank account.
    </li>
    <li>
      To find out whether you have a plan, our server asks Google for the ID and the e-mail address of
      your account, and asks Polar for purchases with your code. This happens about once a day while
      you use NoteSync. The server forgets both as soon as it has answered.
    </li>
  </ul>
  <p>Polar keeps invoices for as long as tax law demands, even after you delete everything else.</p>`;

export const privacy = (operator: Operator, hasSales: boolean): Page => ({
  path: '/privacy',
  title: 'Privacy policy of NoteSync',
  description: 'Which data NoteSync works with, where it is stored, and who gets to see it.',
  body: html`
    <article class="text">
      <h1>Privacy policy</h1>
      <p class="lead">
        Your notes are stored on your devices and in your own Google Drive. They never pass through
        our server, and we can’t read them. There are no ads and no trackers in NoteSync, and nobody
        counts what you do.
      </p>
      <p class="small">Last change: ${LAST_CHANGE}</p>

      <h2>Who is responsible</h2>
      <p>
        ${operator.name}${operator.address && html`<br />${operator.address}`}<br />${mailLink(operator.email)}
      </p>
      <p>“We” in this text means the person or company named here.</p>

      <h2>Your notes and files</h2>
      <p>
        NoteSync stores your notes, files, earlier versions and settings in your browser, on the
        device you use. As long as you don’t connect Google Drive, they are nowhere else.
      </p>
      <p>
        Once you connect it, your browser saves them in your Google Drive as well, and gets from there
        what you have changed on other devices. It talks to Google directly. Google’s
        <a href="https://policies.google.com/privacy">privacy policy</a> applies to what is in your
        Drive.
      </p>
      <p>
        If a note contains a picture, a sound or a video from another website, your browser loads it
        from there when the note is shown. That website gets to know your IP address, but not where the
        request comes from.
      </p>

      <h2>What NoteSync gets from Google</h2>
      <p>
        When you connect Google Drive, Google asks whether NoteSync may “see, edit, create, and delete
        only the specific Google Drive files you use with this app” (<code>drive.file</code>). NoteSync
        asks for nothing else.
      </p>
      <ul>
        <li>
          <strong>Files that NoteSync has created</strong> and files that you open with it: their
          contents, names, folders, dates and earlier versions, and the names of the people who have
          changed them. This is needed to sync your notes and to show their earlier versions.
          NoteSync can’t see any other files.
        </li>
        <li>
          <strong>The e-mail address and the ID of your Google account.</strong> NoteSync shows you the
          address, and uses the ID to notice when you connect a different account, so that the notes of
          two people don’t get mixed up.
        </li>
        <li>
          <strong>A key</strong> that allows NoteSync to work with these files without asking you every
          time. It is kept in your browser, in an encrypted cookie. Our server can open the cookie, and
          does so only when your browser asks for access. It does not store the key.
        </li>
      </ul>
      <p>
        This data is used only for what you see in NoteSync. It is not sold, not used for ads, not used
        to train AI models, and not passed on to anyone${hasSales && ' except as described below for purchases'}.
        No person reads it.
      </p>
      <p>
        NoteSync’s use and transfer to any other app of information received from Google APIs will
        adhere to the
        <a href="https://developers.google.com/terms/api-services-user-data-policy"
          >Google API Services User Data Policy</a
        >, including the Limited Use requirements.
      </p>

      ${hasSales && payments()}

      <h2>Cookies</h2>
      <p>
        There are two, and NoteSync can’t work with Google Drive without them. Neither of them is used
        to follow you around.
      </p>
      <ul>
        <li>
          <code>notesync_session</code> contains the encrypted key described above. It is renewed while
          you use NoteSync, and expires after 400 days without a visit.
        </li>
        <li>
          <code>notesync_oauth_state</code> makes sure that a sign-in was started by you. It is deleted
          as soon as you come back from Google, and after an hour at the latest.
        </li>
      </ul>

      <h2>Our server</h2>
      <p>
        The server delivers NoteSync to your browser and arranges the access to Google. To answer your
        browser, it has to process your IP address, like every web server. It keeps no list of visits.
        When something fails, it writes down what went wrong, without your notes, your files and your
        key.
      </p>
      <p>
        The company whose computers the server runs on may see your IP address as well. It works on our
        behalf.
      </p>

      <h2>How your data is protected</h2>
      <p>
        All connections are encrypted (https). The key in the cookie is encrypted with AES-256, and
        scripts in the browser can’t read it. NoteSync loads no scripts from other websites, and
        removes scripts from notes before it shows them. Its
        <a href="${repository}">source code</a> is public, so anyone can check this.
      </p>

      <h2>How to delete your data</h2>
      <ul>
        <li>
          <strong>On this device:</strong> choose “Disconnect” in the settings of NoteSync and have the
          notes removed. Or delete the data of this website in the settings of your browser.
        </li>
        <li>
          <strong>In Google Drive:</strong> delete the folder NoteSync there, or single notes in
          NoteSync. Google keeps them in the trash for up to 30 days.
        </li>
        <li>
          <strong>The permission:</strong> withdraw it in the
          <a href="https://myaccount.google.com/connections">connections of your Google account</a>. All
          keys become useless at once.
        </li>
        ${
          hasSales &&
          html`<li>
          <strong>Data of a purchase:</strong> write to us. We delete what we don’t have to keep by law.
        </li>`
        }
      </ul>

      <h2>Your rights</h2>
      <p>
        You can ask us which data we have about you, and have it corrected, deleted or handed over. You
        can object to its use, and you can complain to the data protection authority of your country.
        An e-mail to ${mailLink(operator.email)} is enough.
      </p>
      <p>
        Where the law wants a reason for the use of data (in the EU, Article 6 of the GDPR), it is this:
        we need the data to provide what you have asked for, which is NoteSync${hasSales && ' and your plan'}.
        For the errors that the server writes down, it is our legitimate interest in a service that
        works.${hasSales && ' For invoices, it is the law.'}
      </p>

      <h2>Changes</h2>
      <p>
        When NoteSync changes, this text may have to change as well. The date at the top tells you when
        that happened last. If we ever want to use data in a new way, we ask you first.
      </p>
    </article>`,
});
