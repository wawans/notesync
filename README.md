# NoteSync

Markdown notes in the browser, with a visual editor, a plain Markdown editor and a live preview. Notes are saved on your device and synced to your own Google Drive as ordinary `.md` files.

![The visual editor, next to the list of notes and the folders](docs/visual.png)

- **Four views of a note.** _Visual_ formats the text while you write and shows the Markdown marks only around the cursor. _Markdown_ shows the plain text, _Split_ adds a live preview, _Preview_ is for reading.
- **Organized** with folders, `#tags`, pinned notes, search in all notes, and a trash with a way back.
- **Linked.** Type `[[` to link to another note. The links stay right when you rename or move something.
- **Pictures and other files** can be pasted into a note or dropped on it.
- **Earlier versions** of every note, to compare and to bring back.
- **Synced** with Google Drive. Works offline, and merges what you changed on two devices.
- **Open.** Takes in a whole Obsidian vault, opens Markdown that is in your Drive already, and gives everything back as ordinary files.
- **Installable** on computers and phones, as an app of its own (PWA).
- **Self-hosted** with one small container. It has no database, and your notes never pass through it.

| Split view, dark                                                  | On the phone                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------------- |
| ![Markdown on the left, the preview on the right](docs/split.png) | ![The list of notes and a note on a phone](docs/phone.png) |

What is finished and what comes next is in the [roadmap](ROADMAP.md). To offer NoteSync to other people, with a homepage and paid plans, see [Open NoteSync to the public](docs/hosting.md). No machine for Docker? [Cloudflare Pages](docs/cloudflare.md) can run a private copy for free.

## Start it

With Docker, on a PC, a server or a Raspberry Pi with a 64-bit system. All it takes is the file [docker-compose.yml](docker-compose.yml) in a folder of its own:

```sh
curl -O https://raw.githubusercontent.com/wawans/notesync/main/docker-compose.yml
docker compose up -d
```

Or with the files of this repository and Node.js 22.18 or newer:

```sh
npm ci
npm run build
npm start
```

Then open <http://localhost:8080>. You can write right away. Until Google Drive is connected, the notes exist only in this browser.

To update, run `docker compose pull` and `docker compose up -d`. Open windows notice the new version and offer to reload. If you have changed the code, `docker compose up -d --build` starts your own version instead.

## Connect Google Drive

Google has to know your copy of NoteSync, so you create an "OAuth client" for it once. This is free. You need the **redirect URI** of your copy, which NoteSync shows in its settings:

- `http://localhost:8080/api/auth/callback` on this computer
- `https://notes.example.com/api/auth/callback` with an address of your own

### If only you use it

1. Open [Personal mode](https://console.cloud.google.com/auth/overview/personal) in the Google Cloud console. Choose **Web application** and enter the redirect URI.
2. Accept the terms and click **Continue**. Copy the client ID and the client secret, which is shown only this once.
3. Enable the [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com) and the [Google Picker API](https://console.cloud.google.com/apis/library/picker.googleapis.com) in the same project. The second one is only there to [open files that are in Drive already](#files-that-are-in-drive-already).

This works only for the Google account you do it with.

### If several people use it

1. [Create a project](https://console.cloud.google.com/projectcreate) and enable the [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com) and the [Google Picker API](https://console.cloud.google.com/apis/library/picker.googleapis.com) in it.
2. Open the [Google Auth Platform](https://console.cloud.google.com/auth/overview), click **Get started** and choose **External**.
3. Under **Audience**, click **Publish app**. As long as the status is "Testing", Google ends every connection after 7 days.
4. Under **Data Access**, click **Add or remove scopes** and add `https://www.googleapis.com/auth/drive.file`. It is not a sensitive scope, so Google does not have to verify your app.
5. Under **Clients**, click **Create client**, choose **Web application** and enter the redirect URI. Copy the client ID and the client secret, which is shown only this once.

### Then

1. Create a file named `.env` next to `docker-compose.yml`, with these two lines:

   ```sh
   GOOGLE_CLIENT_ID=the client ID
   GOOGLE_CLIENT_SECRET=the client secret
   ```

2. Run `docker compose up -d` or `npm start` again.
3. In NoteSync, open **Settings** and click **Connect Google Drive**. If Google shows a checkbox for access to Drive, tick it. Repeat this step on your other devices.

If Google reports `redirect_uri_mismatch`, the address differs from the one you entered. A new entry can take from five minutes to a few hours to work.

## Use it on other devices

Google sign-in and installing the app need an `https` address, everywhere except on `localhost`. There are three ways to get one:

- **You have a domain.** Point it to this machine, open the ports 80 and 443, and set `PUBLIC_URL=https://notes.example.com` in `.env`. Then run `docker compose --profile https up -d`. This starts [Caddy](https://caddyserver.com) too, which takes care of the certificate.
- **You have a reverse proxy.** Forward a domain or subdomain to port 8080 and set `PUBLIC_URL`. A path below another site does not work.
- **You don't want to open ports.** `tailscale serve --bg 8080` makes NoteSync available to your own devices with [Tailscale](https://tailscale.com/kb/1312/serve). A [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/get-started/) makes it available to everyone.

Every address needs its redirect URI in the Google client. People who find your address can use the app for notes of their own, but they can't see yours.

To install it, use the button in the settings or the menu of the browser: "Install app", or "Add to Home Screen" on iPhones and iPads.

## How the sync works

NoteSync creates a folder called "NoteSync" in your Drive. Folders, notes and files look the same there as in the app, and the title of a note is its file name.

- **When:** a few seconds after you stop typing, when you come back to the app, and every 30 seconds while it is visible. Ctrl+S or ⌘S syncs at once.
- **Pictures and other files** follow after the notes. Your other devices download them in the background, so that they are there without a connection. Files of more than 20 MB are downloaded when you open them, and so is everything on a mobile connection, if the browser can tell.
- **The same note changed on two devices:** changes in different places are merged. If both changed the same lines, both versions are kept, one of them as "Title (conflict 2026-12-25 14.30)".
- **Deleted notes** go to the trash, in NoteSync and in Drive, and are removed for good after 30 days. If another device has changed a note in the meantime, it comes back.
- **Changes made in Drive** arrive in NoteSync too: edited, renamed, moved and deleted files.

## Pictures, files and links

- Paste a picture into a note, drop files on it, or choose **Picture or file…** behind the `+` of the toolbar. New files go to a folder called "Attachments", with up to 250 MB each. You can move and rename them like notes.
- NoteSync understands ordinary Markdown links, such as `[Plan](../Work/Plan.md)`, and those of Obsidian, such as `[[Plan]]`, `[[Plan#Next week|next week]]` and `![[photo.jpg]]`.
- When you rename or move a note, a file or a folder in NoteSync, the links to it are corrected in all notes. That does not happen if you do it in Drive or with another program.
- The end of each note lists the notes that link to it.

## Earlier versions

**Earlier versions…** in the menu of a note shows what it said before and what is different now. You can restore it, or copy it into a new note.

- Your device keeps up to 50 versions of each note. The older they are, the further they are apart.
- Google Drive forgets most versions after 30 days. NoteSync has it keep up to 200 of each note for good, and shows you those of other people and programs as well. If there are more, NoteSync deletes one that has others close to it.

## Import and export

- **Import a folder…** in the settings brings in a folder with everything in it, such as an Obsidian vault: notes, pictures, subfolders and the links between them. You can also drop it on the window. A zip archive of the folder works too, and is the way to do it on a phone.
- What is there already is not imported again. Hidden files, such as the settings of Obsidian, are left out.
- **Export everything** saves all notes and files as a zip archive, in the same folders. What is in the trash stays there.

## Files that are in Drive already

**Open files from Drive…** in the settings shows Google's own list of your files. NoteSync gets access to the ones you choose there, and to no others.

- **Markdown, text and other files stay where they are** in Drive, and your changes are saved there. The view "Elsewhere in Drive" lists them.
- You can pin them and put them into folders of NoteSync. This has no effect on their place in Drive, and neither has the trash of NoteSync. If you remove such a file from NoteSync, it is still in Drive.
- Links from these files to other notes only work in NoteSync, because other programs can't know which folder you have put them into. To move a whole collection of notes, import it instead.
- Files that you are not allowed to change are copied, up to 100 MB each.
- **Google documents are copied** as Markdown, with their pictures. The document itself does not change, and later changes in it don't reach the copy. Google refuses documents that would give more than 10 MB of Markdown, pictures included.
- Files that you put into the NoteSync folder by hand are invisible to NoteSync until you choose them this way. Then they are ordinary notes.

## Good to know

- Some desktop editors replace a file when they save it. For NoteSync that is a deleted note and a file it can't see.
- Google Docs can open and edit the notes in your Drive. For one changed word, Docs writes the whole file in a layout of its own: it joins lines, adds backslashes and puts `&nbsp;` lines around code blocks. NoteSync takes over what was changed there and leaves the rest as you wrote it. The file itself gets its layout back with the next change in NoteSync.
- Safari deletes the data of websites that were not opened for 7 days. Connect Google Drive, or add NoteSync to the Home Screen, where this does not apply. As long as notes exist only in the browser, NoteSync points it out and offers a backup.
- Pictures from the web are shown in notes, but not saved with them. They are gone when the website removes them.
- The server keeps no data. The connection to Google is an encrypted cookie in each browser. "Disconnect" ends it for that browser. To withdraw the permission for all of them, open the [connections of your Google account](https://myaccount.google.com/connections).

## Settings

All of them are optional. They are read from `.env` or from the environment.

| Name                                       | Meaning                                                                                              |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | From the Google Cloud console. Without them there is no sync.                                        |
| `PUBLIC_URL`                               | The address in the browser, for example `https://notes.example.com`.                                 |
| `PORT`                                     | The port on this machine, `8080` by default.                                                         |
| `HOST`                                     | Without Docker: set it to `127.0.0.1` to keep other machines out.                                    |
| `SESSION_SECRET`                           | Encrypts the cookie. Derived from the client secret by default. Changing it signs out every browser. |

A copy that is open to the public has [a few more](docs/hosting.md): `OPERATOR_NAME`, `OPERATOR_EMAIL`, `OPERATOR_ADDRESS`, `POLAR_TOKEN`, `POLAR_SANDBOX`, `ADMIN_EMAIL` and `ANNOUNCEMENT`. Without them there is no homepage, no limit and no payment.

## Development

If you are new here, start with the [handoff](HANDOFF.md): it says where things stand, and what is easy to get wrong. What is left to do is in the [tasks](TASKS.md).

```sh
npm run dev        # http://localhost:5180, reads .env as well
npm test           # unit tests
npm run test:e2e   # browser tests, needs "npx playwright install chromium" once
npm run test:drive # the sync with a real Google Drive, see below
npm run typecheck
npm run lint       # npm run lint:fix also repairs and formats
```

To connect Google Drive during development, add `http://localhost:5180/api/auth/callback` to the redirect URIs.

Most tests don't need Google: `tests/support/fake-drive.ts` stands in for it, and is as slow and as odd as the real Drive in the places that matter. `npm run test:drive` proves that by running the same tests with a real one. It asks for access the first time and takes about two minutes. The tests stay in a folder of their own, "NoteSync check", and remove it at the end. Run it after changes in `src/sync/`.

GitHub runs everything else for every pull request, in Chromium, Firefox and WebKit. What ends up on `main` is published as a container image.

With `OPERATOR_NAME` and `OPERATOR_EMAIL` in `.env`, `npm run dev` shows the public pages as well. The pictures of the app on the homepage are made by `scripts/pictures.ts`, which says how to run it.

| Folder                        | Content                                                                            |
| ----------------------------- | ---------------------------------------------------------------------------------- |
| `server/`                     | Signs in with Google and serves the built app. Asks Polar what someone has bought. |
| `server/site/`, `src/site/`   | The homepage, the privacy policy and the terms.                                    |
| `src/library/`                | Notes, files and earlier versions in IndexedDB, shared between tabs.               |
| `src/sync/`                   | The Drive API, merging, and when to sync.                                          |
| `src/editor/`                 | The editor, built on CodeMirror. The visual view only changes how the text looks.  |
| `src/markdown/`               | Preview, links, tags and code highlighting. HTML in notes is sanitized here.       |
| `src/app/`, `src/components/` | The interface, built with React.                                                   |
| `src/demo/`                   | The notes in the demo on the homepage.                                             |

## Licence

NoteSync is free software under the [GNU Affero General Public License](LICENSE), version 3. You may use, change and share it. If you offer a changed version to others, also over the internet, they must be able to get its source code.
