# Handoff

For whoever continues the work on NoteSync, a person or an AI agent. It has what the other files leave out: where things stand, what was decided, and what is easy to get wrong.

As of 26 December 2026, commit `aa5fa8e` on `main`. If something here is no longer true, correct it.

| You want to know                                         | Read                                                                                                                                                                                              |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What NoteSync can do, how to start it, where the code is | [README](README.md)                                                                                                                                                                               |
| Which milestones there are, and what is finished         | [Roadmap](ROADMAP.md)                                                                                                                                                                             |
| What to do next                                          | [Tasks](TASKS.md)                                                                                                                                                                                 |
| How to offer NoteSync to other people                    | [Open NoteSync to the public](docs/hosting.md)                                                                                                                                                    |
| Why something is the way it is                           | The comments in the code, and the pull requests [1](https://github.com/wawans/notesync/pull/1), [2](https://github.com/wawans/notesync/pull/2) and [3](https://github.com/wawans/notesync/pull/3) |

The "owner" in these files is the person who runs NoteSync and has the accounts.

## Where things stand

- The code for the first three milestones is finished and merged. What is on `main` is published as `ghcr.io/wawans/notesync`.
- Two of the three are not reached yet. The first needs a week with two devices, and the third a public copy.
- There is no public copy so far. Nobody has bought a plan, except with test money in the sandbox of Polar.
- All tests pass. Those that need no access data also pass in a fresh copy of the repository.
- Nothing is half done. There is no open pull request, no open issue, and no branch with something that `main` does not have.

## How to work on it

With Node.js 22.18 or newer, `npm ci` and `npm run dev` are enough to begin. Before a pull request, run the tests:

| Command                             | What it does                                        | Time       | When                                   |
| ----------------------------------- | --------------------------------------------------- | ---------- | -------------------------------------- |
| `npm run typecheck`, `npm run lint` | Types and style                                     | Seconds    | Always                                 |
| `npm test`                          | 759 unit tests                                      | 25 seconds | Always                                 |
| `npm run test:e2e`                  | Builds NoteSync and runs 94 tests in Chromium       | 2 minutes  | After changes in the app or the server |
| `npm run test:drive`                | Runs the tests of the sync with a real Google Drive | 2 minutes  | After changes in `src/sync/`           |

GitHub runs all of them except the last one for every pull request, with Firefox and WebKit as well. It also tests the container, and the oldest Node.js that is supported. All of that takes about five minutes.

**Merging means publishing.** Whatever ends up on `main` becomes the new image as soon as the tests have passed. So work in a branch, open a pull request, and let the owner decide when to merge. GitHub would not stop a push to `main`.

**The repository is public.** Access data, business plans, and anything about people do not belong in it.

Commit messages begin with `feat:`, `fix:`, `docs:` or `test:`, and say what is different for the people who use NoteSync. Texts in the app, on the pages and in the documentation have plain words and short sentences.

### Access data

Three files are only on the owner's computer. Git ignores them. Never print them, commit them or send them anywhere.

| File         | What is in it                                                              |
| ------------ | -------------------------------------------------------------------------- |
| `.env`       | The Google client. The README says how to get one.                         |
| `.env.live`  | The key to the Google Drive that `npm run test:drive` works with           |
| `.env.polar` | A token for the sandbox of Polar, to try things by hand. No test needs it. |

Treat the Drive behind `.env.live` as what it is, the Drive of a person. Touch only what the tests have made, which is in folders named "NoteSync check", and don't print the names or the contents of anything else. Don't withdraw the key at Google either, because that would disconnect all browsers of this person.

### What belongs together

| If you change                             | Then also                                                                                                                                                                                 |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A setting in `.env`                       | `server/config.ts`, `docker-compose.yml`, `.env.example`, and the README or the guide. What is missing in `docker-compose.yml` never arrives in the container.                            |
| Which data is used, or who gets it        | The privacy policy in `server/site/privacy.ts`                                                                                                                                            |
| The privacy policy or the terms           | The date at the top of the file. Once there is a public copy, the terms also demand an announcement 30 days before, see `ANNOUNCEMENT` in the [guide](docs/hosting.md#6-keep-it-running). |
| The stores of the database in the browser | Its version in `src/library/db.ts`, with a step for everyone who has the old one                                                                                                          |
| How the app looks                         | The pictures on the homepage, which `scripts/pictures.ts` makes, and the three in `docs/`                                                                                                 |

## What is stored where

| Place                             | What                                                                                                                                               |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| The browser, IndexedDB `notesync` | All notes, folders and files, their earlier versions, and the text that this device and Drive have last agreed on                                  |
| The browser, `localStorage`       | The settings of the app, the last answer about the plan, and what was typed in the last moment before a page was closed                            |
| The cookie `notesync_session`     | The key to the Drive, encrypted. Browsers send it only to addresses below `/api/auth`, so everything that has to know who is asking belongs there. |
| Google Drive                      | The folder "NoteSync", and invisible marks on the files, see `appProperties` in `src/sync/drive.ts`                                                |
| Polar                             | The prices, the number of free notes, and who has bought what. A buyer is a code that is calculated from the ID of the Google account.             |
| The server                        | Nothing. It remembers the prices for five minutes, and writes errors to its log.                                                                   |

Notes go from the browser straight to Google, and never through the server. The server trades the cookie for a key that is valid for an hour, delivers the app and the public pages, and talks to Polar.

## Where to look

| Topic                                             | Files                                                                                                        |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Sign-in, cookies, security headers, all addresses | `server/app.ts`, `server/google.ts`                                                                          |
| Prices, plans, purchases                          | `server/shop.ts`, `server/polar.ts`, `server/offers.ts`, `src/app/plan.ts`, `src/components/PlanDialogs.tsx` |
| Homepage, privacy policy, terms                   | `server/site/`, `src/site/`, `site.html`                                                                     |
| When to sync, and what the app says about it      | `src/sync/controller.ts`                                                                                     |
| What happens in a sync                            | `src/sync/engine.ts`, `src/sync/merge.ts`, and `src/sync/drive.ts` for the requests to Google                |
| Notes that were edited in Google Docs             | `src/sync/layout.ts` and what it imports                                                                     |
| Saving in the browser, several windows            | `src/library/library.ts`, `src/library/db.ts`                                                                |
| Links that stay right                             | `src/app/links.ts`, `src/library/places.ts`, `src/markdown/links.ts`                                         |
| The visual view                                   | `src/editor/visual.ts`, `src/editor/look.ts`                                                                 |
| Import and export                                 | `src/app/import.ts`, `src/app/export.ts`, `src/app/zip.ts`                                                   |
| Installing, working offline, updates              | `vite.config.ts`, `src/main.tsx`                                                                             |

## What was decided

Change these only together with the owner.

- **NoteSync asks Google for `drive.file` and nothing else.** Google does not have to check an app for that. In return, NoteSync only sees files that it has made, or that someone has picked for it. The access belongs to the project in the Google Cloud console: a copy with another project does not see the notes of the first one.
- **There is no database and no account at NoteSync.** If something new has to be stored, see first whether Drive or Polar can keep it.
- **The admin sets the prices in the app, and Polar keeps them.** None of them is in the code. `FIRST_OFFERS` in `server/offers.ts` is only what the form contains the first time.
- **The free plan only limits how many notes someone can add one by one.** Reading, changing, syncing, importing and exporting always work. The app does the counting, because the server never sees a note. Someone who knows how can get around it.
- **Private copies have no limit, no homepage, and no contact with Polar.**
- **"Disconnect" does not withdraw the permission at Google.** That would disconnect all devices of this person.
- **A note is its Markdown text and nothing else.** The visual view only changes how this text looks. Nothing is converted, so nothing gets lost that way.
- **Files that were in Drive already stay where they are.** NoteSync does not move them, and never puts them into the trash of Drive.
- **In doubt, both versions of a note are kept.**
- Settled as well: the name, the AGPL, Polar as the seller, and what is [not planned](ROADMAP.md#not-planned).

## Rules that the sync depends on

1. What came out of a merge is saved on the device before anything in Drive is overwritten.
2. Drive has no "only if nothing has changed since". So the sync looks at a file once more, right before it writes to it.
3. A new file gets its ID before the upload, and the device remembers it. If the answer gets lost, the upload can be repeated without making a second file.
4. A file that is missing in a list is not necessarily gone. The sync asks Drive for it by its ID before it believes that.
5. Before every sync, the app makes sure that the key is for the account that the notes belong to. All windows share one sign-in, and someone can change the account in any of them. Without this check, the notes of one person could end up in the Drive of another.
6. Only one window syncs at a time. The others are told what has changed, see `Library` in `src/library/library.ts`.
7. If the sync is not sure that it has seen everything, it remembers that in `#incomplete`, and the next one compares everything.
8. Not every device gets a new version of NoteSync on the same day. So the marks on the files in Drive have to keep their meaning.

## What is easy to get wrong

**Google Drive**

- Drive answers before it is done. Files follow their folder into the trash a few seconds later, a file gets another version number by itself after an upload, and the list of changes is up to five seconds behind. The simulated Drive in `tests/support/fake-drive.ts` does the same.
- A search for marks finds only files that the person owns. Those of other people have to be listed, see `listOutside` in `src/sync/drive.ts`.
- Google allows 325,000 units a minute for one person. `npm run test:drive` comes close to that, so don't run it twice at the same time.

**Google Docs**

- Google Docs can edit `.md` files since October 2026. For one changed word, it writes the whole file in a layout of its own. `src/sync/layout.ts` finds out what someone has really changed, and leaves the rest as it was.
- Before you add a new notation, find out what Docs makes of it. Nobody has to open Docs for that: upload a text as `text/markdown` with the target type `application/vnd.google-apps.document`, export the document as `text/markdown`, and delete it. This gives the same as an edit by hand, except that HTML and comments are gone and pictures are embedded. Most of the pairs of files in `tests/support/google-docs/` were made this way.

**Polar**

- Polar brings out a new version of its API every three months, and keeps each one for six. So NoteSync has to move on in every quarter, see task 3.10 in the [tasks](TASKS.md#3-product).
- Everything that is for sale needs a price in the currency of the organization. So a new currency takes several requests in the right order, see `#apply` in `server/shop.ts`.
- Someone who comes back to `/app?plan=bought` has not necessarily paid. Only an order or a subscription in Polar counts.
- Polar accepts 500 requests a minute from all users together, and the sandbox 100.

**The server and the browsers**

- The security headers in `server/app.ts` only allow connections to this server and to `www.googleapis.com`. They also forbid workers from `blob:` addresses, which many libraries use. That is why there is `src/app/zip.ts`: with the usual library, large archives hung without a message.
- These headers have to be registered before the public pages. Otherwise the pages go without them.
- Node.js runs the `.ts` files of the server as they are, so there can be no JSX. `server/offers.ts` and `server/announcement.ts` are part of the app as well, and must not use anything from Node.js.
- Browsers close the connection to the database now and then, and iPhones do it regularly. `Connection` in `src/library/db.ts` opens a new one.

**Tests**

- The simulated Drive and the simulated Polar are only as good as what is known about the real ones. If the real one surprises you, teach the simulation first, so that a test fails. Then change NoteSync.
- The browser tests run against `dist/`. `npm run test:e2e` builds it, `npx playwright test` does not.
- For a single file, write `npx playwright test --project=chromium tests/e2e/sync.spec.ts`, with the equals sign. Without it, Playwright takes the file for a second browser.
- When a page has loaded, the app is not there yet. `open()` in `tests/e2e/fixtures.ts` waits for it.
- The tests with random histories say which number has failed. `FUZZ_SEED=1238 FUZZ_RUNS=1 npx vitest run --project node tests/unit/sync-fuzz.test.ts` repeats that one.
- No formatter may touch the files in `tests/support/google-docs/`. They have to stay exactly as Google has written them.
- When a browser test fails on GitHub, a recording of it is attached to the run.

## Never tried

If one of these makes trouble, it is a first contact with the real thing, and not something that has worked before.

- A public copy: a real domain with a real certificate, and a Google client that is open to everyone. The `https` part of `docker-compose.yml` was only tried on one computer.
- Real iPhones and iPads: typing, touch, the Home Screen, and coming back after a week. Only WebKit on a computer was tested.
- Screen readers. The automatic check finds nothing, but that is not the same.
- The import on a real phone, and zip archives that macOS has made.
- Shared drives of Google Workspace.
- Google Docs: typing there in the very second in which NoteSync uploads the same note, and an edit by hand in a note with front matter, HTML comments, or `<br>` in a table.
- Polar: real money, a yearly payment that fails, someone in the USA, where the tax is added to the price, and a token with only the six scopes that the guide names.
- An image with a version number, see task 4.4.

## Known limits

What people should know about is in the README, under [Good to know](README.md#good-to-know). These are rarer:

- A note comes back once if it is restored, deleted again and then deleted for good, all in the second in which the restored note is uploaded.
- Drive forgets what was in a file after 30 days or 100 newer versions, apart from the versions that NoteSync has it keep. If the text that NoteSync wrote last is gone, a device that has never seen the note takes over the layout of Google Docs.
- Code that someone adds in Google Docs at the end of a list item can end up outside of the list. The file does not say where it belongs.
- In a paragraph that was changed in Google Docs, reference links become ordinary links, and the titles of links are lost.
