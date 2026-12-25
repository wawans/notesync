import type { Library } from '@/library/library.ts';
import { type Note, SEED_REV } from '@/library/types.ts';
import { keyLabel } from './platform.ts';

const TITLE = 'Welcome to NoteSync';

const TEXT = `This is a note. Change it as you like, or move it to the trash when you are done with it.

## Four ways to look at a note

The buttons at the top switch between them.

- **Visual** formats the text while you write. Marks like \`**\` only show up next to the cursor.
- **Markdown** is the plain text with all its marks.
- **Split** puts the Markdown and the finished note side by side.
- **Preview** is the finished note, for reading and printing.

## Things to try

- [x] Open NoteSync
- [ ] Check off this task
- [ ] Add a #tag to a note, and find it again in the sidebar
- [ ] Drag a note into a folder
- [ ] Press ${keyLabel('Mod-/')} to see all keyboard shortcuts

## A little Markdown

| You write | You get |
| --- | --- |
| \`**bold**\` | **bold** |
| \`*italic*\` | *italic* |
| \`[a link](https://commonmark.org/help/)\` | [a link](https://commonmark.org/help/) |

> A line that starts with \`>\` is a quote.

\`\`\`js
const code = 'gets colors, if you name the language';
\`\`\`

## Where your notes are

Notes are saved on this device while you type, with or without a connection. Once you connect Google Drive in the settings, each note is also a Markdown file in a folder called *NoteSync* there, and shows up on all your devices.
`;

/** The very first start in this browser. Someone with notes already doesn't need an introduction. */
export async function addWelcomeNote(library: Library): Promise<Note | null> {
  if (await library.getMeta<boolean>('welcomed')) return null;
  await library.setMeta('welcomed', true);
  if (library.notes.size > 0) return null;
  return library.createNote({ title: TITLE, content: TEXT, rev: SEED_REV });
}

/** How much someone has written. Trying things out in the welcome note hardly counts. */
export function countOwnLetters({ title, content }: Note): number {
  return title === TITLE ? Math.abs(content.length - TEXT.length) : title.length + content.length;
}
