import type { Library } from '@/library/library.ts';
import type { Id } from '@/library/types.ts';
import routeUrl from './route.png';

const HOUR = 60 * 60 * 1000;

const HUTS = `Five days from hut to hut, **mid July**. The snow on the pass is gone by then, and the huts are not full yet. #travel/alps

![The route over the pass](../Attachments/Route.png)

## Before we go

- [x] Reserve the huts
- [x] Check the *bus timetable*
- [ ] Buy a map, 1:25 000
- [ ] Pack the bags, see [[Packing list]]

## The route

| Day | From     | To           | Hours |
| --- | -------- | ------------ | ----: |
| 1   | Valley   | Lake hut     |     4 |
| 2   | Lake hut | Pass, summit |     6 |
| 3   | Summit   | East hut     |     5 |

> Leave the huts before seven. Thunderstorms come in the afternoon.
`;

const SNIPPETS = `Small things I keep looking up. #work/tools

## Find large files

\`\`\`sh
du -ah . | sort -rh | head -n 20
\`\`\`

## Group a list in JavaScript

\`Object.groupBy\` works in every current browser:

\`\`\`js
const notes = [{ title: 'Bread', tag: 'food' }];
// One list for each tag
const byTag = Object.groupBy(notes, (note) => note.tag);
console.log(byTag.food.length); // 1
\`\`\`
`;

/** Folder, title, text, and how many hours ago it was written. The first one is shown. */
const NOTES: readonly (readonly [string | null, string, string, number])[] = [
  ['Trips', 'Hut to hut', HUTS, 0.2],
  ['Work', 'Snippets', SNIPPETS, 5],
  [
    'Work',
    'Meeting notes',
    '## Tuesday\n\nThe launch moves to the 14th. Ada writes the announcement. #work\n\n- [ ] Ask Ada for a first draft\n- [ ] Move the reminder for the team',
    26,
  ],
  [
    'Recipes',
    'Lentil soup',
    'Red lentils, one onion, cumin and lemon. Ready in **25 minutes**. #food\n\n1. Fry the onion with the cumin.\n2. Add the lentils and a litre of water.\n3. Cook for 20 minutes. The lemon comes last.\n\nGoes well with [[Sourdough]].',
    31,
  ],
  [
    'Recipes',
    'Sourdough',
    '500 g flour, 350 g water, 100 g starter, 10 g salt. Fold every half hour. #food/baking',
    52,
  ],
  [
    'Trips',
    'Packing list',
    'For [[Hut to hut]]. #travel\n\n- [ ] Rain jacket\n- [ ] Two pairs of socks\n- [ ] Stove and gas\n- [x] First aid kit',
    76,
  ],
  [
    null,
    'Books to read',
    '- [x] The Mountain in the Sea\n- [ ] A Psalm for the Wild-Built\n- [ ] Piranesi\n\n#reading',
    99,
  ],
  [null, 'Ideas', 'A shelf made from the old door. A garden for bees on the balcony. #home', 150],
];

/** Replaces everything in the library with a few examples. Returns the note to begin with. */
export async function fillDemo(library: Library): Promise<Id> {
  await library.clear();
  const picture = await (await fetch(routeUrl)).arrayBuffer();
  const now = Date.now();
  const folders = new Map<string, Id>();
  for (const name of ['Attachments', 'Recipes', 'Trips', 'Work']) {
    folders.set(name, library.createFolder(name).id);
  }
  await library.addFiles([
    {
      title: 'Route.png',
      type: 'image/png',
      data: picture,
      folderId: folders.get('Attachments') ?? null,
      createdAt: now - HOUR,
    },
  ]);
  const notes = NOTES.map(([folder, title, content, hours]) =>
    library.createNote({
      title,
      content,
      folderId: folders.get(folder ?? '') ?? null,
      createdAt: now - (hours + 1) * HOUR,
      updatedAt: now - hours * HOUR,
    }),
  );
  return notes[0]?.id ?? '';
}
