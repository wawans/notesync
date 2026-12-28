# Tasks

What still has to be done to reach the milestones of the [roadmap](ROADMAP.md). How to work on NoteSync, and what is easy to get wrong, is in the [handoff](HANDOFF.md).

As of 26 December 2026. Whoever finishes a task ticks it here, and in the roadmap too if that completes a line there.

Tasks marked **(owner)** need the accounts, the money or a decision of the person who runs NoteSync. All others are work on the code or the server.

| Milestone                        | State                 | What is left                                               |
| -------------------------------- | --------------------- | ---------------------------------------------------------- |
| [1. Trustworthy](#1-trustworthy) | Built                 | A week with two devices                                    |
| 2. Complete                      | Done                  | Nothing                                                    |
| [3. Product](#3-product)         | Built, but not online | A public copy, first with test money, then with real money |
| [4. Launch](#4-launch)           | Not started           | Preparations, a beta, Google's menu and Marketplace        |

**Where to start:**

- The owner: 3.1 to 3.4, because the rest of milestone 3 waits for them, and 1.1.
- On the code: 4.1 to 4.3. They wait for nothing.
- **One task has a deadline:** 3.10, between 11 January and the end of March 2027.

## 1. Trustworthy

Reached when two devices have synced for a week without losing anything.

- [ ] **1.1 Get an `https` address (owner).** Without one, Google's sign-in only works on the computer that runs NoteSync. The README knows [three ways](README.md#use-it-on-other-devices). Every address needs its redirect URI in the Google client. For the computer itself, that is `http://localhost:8080/api/auth/callback`. The public copy (3.5) has such an address as well, so the week can also begin there.
- [ ] **1.2 Use two devices for a week (owner).** Write on both, also without a connection. Rename, move and delete notes, and add pictures.
- [ ] **1.3 Compare them (owner).** Click on "Synced" at the bottom of the sidebar, first on one device, then on the other, then on the first again. Choose **Export everything** on both, unpack the two archives, and compare the folders with `diff -r`. There must be no difference. A note with "conflict" in its title is fine, if both devices had changed the same lines.

## 3. Product

Reached when a stranger can sign up, connect Drive and pay without help. The guide [Open NoteSync to the public](docs/hosting.md) explains the steps.

### Before it goes online

- [ ] **3.1 Get a domain and a server (owner).** Any machine with Docker will do, if the ports 80 and 443 are open and about 100 MB of memory are free.
- [ ] **3.2 Choose a name and addresses that everyone may see (owner).** The name and the e-mail address are shown on every public page, the postal address in the privacy policy and the terms. People write to the e-mail address when they want their money back, so someone has to read what arrives there.
- [ ] **3.3 Agree to the privacy policy and the terms (owner).** They are drafts that no lawyer has seen. [Step 3](docs/hosting.md#3-read-what-you-promise) of the guide lists what they promise in the owner's name, such as the money back within 14 days.
- [ ] **3.4 Create a Google project for the public copy (owner).** A client from "Personal mode" can't be used, because Google never opens it to other people. See [step 1](docs/hosting.md#1-create-a-google-client).

### Online, with test money

- [ ] **3.5 Start the public copy with the sandbox of Polar.** See the steps [2](docs/hosting.md#2-start-it) and [5](docs/hosting.md#5-sell-plans). Then try it with a Google account that is not the owner's:
  - The homepage, the privacy policy and the terms show the right name and addresses.
  - Connecting Drive, opening files from Drive and a second device work.
  - The owner sets the prices. The other account buys a plan with the test card, finds the invoice and cancels.
  - An announcement appears, and stays away once it was closed.
  - The token for Polar has only the six scopes that the guide names. That list comes from Polar's documentation and was never tried. If something is refused, correct the guide.
  - A service watches `/healthz` and reports when there is no answer.
- [ ] **3.6 Have Google check the name (owner).** See [step 4](docs/hosting.md#4-have-google-check-your-name).

### Real money

- [ ] **3.7 Pass Polar's review (owner).** Polar wants to see an identity document, a bank account, and a website that is online. See [step 5](docs/hosting.md#5-sell-plans).
- [ ] **3.8 Switch from the sandbox to the real Polar.** Set the prices once more. Then buy each plan once, with two Google accounts and a code for 100% off, because Polar [forbids](https://polar.sh/docs/merchant-of-record/account-reviews) test purchases with a real card.
- [ ] **3.9 Let a stranger try it (owner).** Someone who has never seen NoteSync signs up, connects Drive and gets a plan, and nobody explains anything. Write down where they hesitate.
- [ ] **3.10 Move to the next version of Polar's API, between 11 January and the end of March 2027.** NoteSync asks for the version `2026-10`, see `VERSION` in `server/polar.ts`. Polar brings out a new version every three months, and [keeps each one for six](https://polar.sh/docs/api-reference/versioning). `2027-01` [comes out on 11 January](https://polar.sh/docs/changelog/api), and `2026-10` ends in early April. From then on, nobody could buy a plan, and the prices could not be changed.
  - Change `VERSION`, and the comment above it, which says that old versions stay.
  - Try it in the sandbox. On 26 December, NoteSync worked with `2027-01` as it is: prices, the page to pay on, looking up purchases, and the page with the invoices. Not tried were a purchase, a new product and another currency.
  - Say in the guide that whoever sells plans has to update NoteSync in every quarter.
  - This comes back in every quarter. So make it harmless as well: for a version that is gone, Polar answers 404 without the header `polar-version`. NoteSync could then ask once more without naming a version, and gets the current one.

## 4. Launch

Reached when the beta is over and nobody has lost a note.

### Preparations

- [ ] **4.1 Add a page with help.** The app does not say whom to ask. Only the privacy policy and the terms have an e-mail address. A page `/help` could have it, together with answers to the most likely questions, and links to it from the settings and from all public pages. The beta needs that, and so does the listing in Google's Marketplace.
- [ ] **4.2 Limit how often someone can ask for their plan.** Every `GET /api/auth/plan` costs two requests to Polar, which accepts 500 a minute from all users together. One person who repeats it all the time could keep everyone else from buying. The place for this is `server/shop-routes.ts`. Two things to watch:
  - After a purchase, the app asks up to nine times within a minute, see `WAITS` in `src/app/plan.ts`.
  - The privacy policy says that the server forgets who has asked as soon as it has answered.
- [ ] **4.3 Hear about security holes.** GitHub can warn when a package has one, but this is switched off. The owner switches on **Dependabot alerts** and **Private vulnerability reporting** on GitHub, under **Settings → Advanced Security**. A file `SECURITY.md` tells others how to report a hole.
- [ ] **4.4 Give out the first version number.** So far there is only `latest`, which changes with every merge. For a tag such as `v1.0.0`, the workflow also publishes the image as `1.0.0` and `1.0`, so that a public copy can go back when something is wrong. That part of the workflow has never run.

### Beta

- [ ] **4.5 Find 20 to 50 people (owner).** They should cover what was [never tried](HANDOFF.md#never-tried): iPhones, a screen reader, a company with shared drives, a large collection from Obsidian.
- [ ] **4.6 Run the beta for two weeks.** Testers get a code for 100% off, see [Day to day](docs/hosting.md#day-to-day) in the guide. Every problem becomes an issue on GitHub, without names or text from notes. A lost note comes before everything else. At the end, ask the testers what they miss most.
- [ ] **4.7 Go through the list of what was never tried.** For each point, someone has tried it, or there is a decision to leave it.

### Google Drive and Marketplace

- [ ] **4.8 "Open with" NoteSync, the code.** When someone chooses NoteSync in the menu of Drive, Drive opens an address of NoteSync and adds `state`, a JSON text with the `ids` of the files ([Google's description](https://developers.google.com/workspace/drive/api/guides/integrate-open)). From there on, it is the same as with files from Google's own list, see `receivePicked` in `src/app/outside.ts`. What is missing:
  - `readRequest` in `src/main.tsx` has to understand `state`. The files must not get lost if someone has to sign in first.
  - If Drive and NoteSync are open with different Google accounts, NoteSync has to say so.
  - It takes the scope `drive.install` as well, see `server/google.ts`. Ask for it only in copies that are set up for this. Google then shows a checkbox for each scope, so NoteSync has to work without this one, and people who are connected already have to agree once more.
  - The privacy policy says that NoteSync asks for nothing but `drive.file`.
- [ ] **4.9 "Open with" NoteSync, the settings (owner).** In the Google Cloud console, open the Google Drive API and its tab **Drive UI integration**. Enter the address, the type `text/markdown`, the endings `md` and `markdown`, and the icons ([Google's guide](https://developers.google.com/workspace/drive/api/guides/enable-sdk)). Google does not accept `localhost` here, so this can only be tried with the public copy.
- [ ] **4.10 Get listed in the Google Workspace Marketplace (owner).** This needs 3.6, 4.1 and 4.9. Google wants [icons, a banner, pictures of the app, and links](https://developers.google.com/workspace/marketplace/create-listing) to the terms, the privacy policy and the help. Its reviewers want to try everything, so they need a code for a plan. They take several days. One of their [criteria](https://developers.google.com/workspace/marketplace/about-app-review) does not fit: signing out should withdraw the access, but "Disconnect" leaves it alone, because everything else would disconnect all devices of this person.

### Launch

- [ ] **4.11 Open it to everyone (owner).** Enter the homepage and a few topics on GitHub, and tell people.

## Ideas

Nobody has decided on these.

- Callouts, `==highlights==` and `%%comments%%` from Obsidian. So far they appear as ordinary text.
- Another storage instead of Google Drive, such as Dropbox or OneDrive, one at a time. The sync is built around Drive, for example around IDs that exist before the upload. And a plan belongs to the Google account that has bought it.
- People could use their own AI assistants with their notes. Google [demands](https://workspace.google.com/terms/ai-tools) that such programs use its own MCP server for Drive. AI features in the app itself are [not planned](ROADMAP.md#not-planned).
