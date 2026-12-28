# Roadmap

NoteSync works. Four milestones turn it into a product that strangers can rely on. Each one has a goal, and is done when that is reached and nothing on its list is open. The [tasks](TASKS.md) say step by step what is left, and who can do it.

| Milestone                        | Goal                                                         | State                                           |
| -------------------------------- | ------------------------------------------------------------ | ----------------------------------------------- |
| [1. Trustworthy](#1-trustworthy) | Two devices sync for a week without losing anything          | Built. The week with two devices is still open. |
| [2. Complete](#2-complete)       | An Obsidian collection with images comes in and out unharmed | Done                                            |
| [3. Product](#3-product)         | A stranger can sign up, connect Drive and pay without help   | Built, but not online yet                       |
| [4. Launch](#4-launch)           | Nobody loses a note in the beta                              | Not started                                     |

## 1. Trustworthy

Nobody has to worry about their notes. Built in [#1](https://github.com/wawans/notesync/pull/1).

- [x] The sync is tested with a real Google Drive, not only with a simulated one.
- [x] NoteSync takes over edits made in Google Docs and leaves the rest of the note as it was.
- [x] NoteSync points out notes that exist only in the browser, and offers a backup.
- [x] GitHub runs the tests for every pull request, in Chromium, Firefox and WebKit.
- [x] There is a ready-made container image.
- [ ] Someone uses NoteSync on two devices for a week, and nothing gets lost.

## 2. Complete

People can move in with the notes they have, and take them out again. Built in [#2](https://github.com/wawans/notesync/pull/2).

- [x] Pictures and other files in notes
- [x] Links between notes that stay right when something is renamed or moved
- [x] Earlier versions of a note, to compare and to bring back
- [x] Import and export of whole folders, such as an Obsidian vault. The public help vault of Obsidian, 2,206 files (157 MB), came out identical to the byte.
- [x] Opening files that are in Google Drive already
- [x] Someone has picked files from Google's own list, which automatic tests can't do.

## 3. Product

People can use NoteSync without setting anything up. [Open NoteSync to the public](docs/hosting.md) says how to run such a copy.

- [x] A licence for the code: the [AGPL](LICENSE)
- [x] A homepage with a demo
- [x] A privacy policy and terms
- [x] Payment. Whoever runs a copy sets the prices in the settings of NoteSync, or none at all. Private copies stay free and without a limit.
- [ ] A hosted version, so that nobody needs a server and a Google client of their own
- [ ] Google's brand verification, which needs that version to be online

## 4. Launch

First a few people use it, then everyone can.

- [ ] A beta of two weeks with 20 to 50 people. It covers what automatic tests can't: real iPhones, screen readers, and files shared by other people.
- [ ] "Open with" NoteSync in the menu of Google Drive
- [ ] A listing in the Google Workspace Marketplace
- [ ] The public launch

## Not planned

- **Separate apps for the app stores.** NoteSync can be installed from the browser, on computers and phones.
- **Several people typing in the same note at once.** Google Docs can do that with the same files.
- **AI features.** They would send notes to a third party.
