import { IDBFactory } from 'fake-indexeddb';
import { strToU8 } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { canReceive, DRAG_TYPE, insertLate, receive } from '@/app/incoming.ts';
import { provideServices } from '@/app/services.ts';
import { Library } from '@/library/library.ts';
import type { Note } from '@/library/types.ts';
import type { SyncController } from '@/sync/controller.ts';

let library: Library;
let note: Note;

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  library = await Library.open();
  provideServices({ library, sync: {} as SyncController });
  const work = library.createFolder('Work');
  note = library.createNote({ title: 'Note', folderId: work.id });
});

const file = (name: string, type = '', content = name) => new File([content], name, { type });

/** What a browser hands over after a paste or a drop. */
function transfer(files: File[], data: Record<string, string> = {}): DataTransfer {
  const types = [...Object.keys(data), ...(files.length > 0 ? ['Files'] : [])];
  return { files, types, getData: (type: string) => data[type] ?? '' } as unknown as DataTransfer;
}

describe('what comes from outside', () => {
  it('is left to the editor if it is text', () => {
    expect(receive(transfer([], { 'text/plain': 'text' }), note.id)).toBeNull();
    // A table from an office app, together with a picture of it
    const table = transfer([file('image.png', 'image/png')], { 'text/plain': 'a\tb' });
    expect(receive(table, note.id)).toBeNull();
  });

  it('is stored and shown if it is a file', async () => {
    const names = '/home/me/cat.png\nC:\\Files\\plan.pdf';
    const both = transfer([file('cat.png'), file('plan.pdf')], { 'text/plain': names });
    expect(await receive(both, note.id)).toEqual([
      { text: '![](../Attachments/cat.png)', isShown: true },
      { text: '[plan.pdf](../Attachments/plan.pdf)', isShown: false },
    ]);
    expect([...library.files.values()].map(({ title }) => title)).toEqual(['cat.png', 'plan.pdf']);
  });

  it('becomes a note if it is one', async () => {
    const files = [file('b.png'), file('Plan.md', 'text/markdown', '# Plan'), file('log.txt')];
    expect((await receive(transfer(files), note.id))?.map(({ text }) => text)).toEqual([
      '![](../Attachments/b.png)',
      '[[Plan]]',
      '[log.txt](../Attachments/log.txt)',
    ]);
    const plan = [...library.notes.values()].find(({ title }) => title === 'Plan');
    expect(plan).toMatchObject({ content: '# Plan', folderId: note.folderId });
  });
});

describe('what is dragged out of a list', () => {
  it('becomes a link, or is shown', async () => {
    const other = library.createNote({ title: 'Other' });
    const data = strToU8('x').buffer as ArrayBuffer;
    const [cat] = await library.addFiles([
      { title: 'cat.png', type: 'image/png', data, folderId: null },
    ]);
    const drag = (id = '') => transfer([], { [DRAG_TYPE]: id, 'text/plain': 'Other' });
    expect(canReceive(drag())).toBe(true);
    expect(await receive(drag(other.id), note.id)).toEqual([{ text: '[[Other]]', isShown: false }]);
    expect(await receive(drag(cat?.id), note.id)).toEqual([
      { text: '![](../cat.png)', isShown: true },
    ]);
  });
});

it('finds its way into a note that is no longer open', () => {
  const insertions = [
    { text: '![](a.png)', isShown: true },
    { text: '[b](./b.pdf)', isShown: false },
  ];
  insertLate(note.id, insertions);
  expect(library.notes.get(note.id)?.content).toBe('![](a.png)\n\n[b](./b.pdf)\n');
  library.setContent(note.id, 'text\n\n\n');
  insertLate(note.id, insertions.slice(0, 1));
  expect(library.notes.get(note.id)?.content).toBe('text\n\n![](a.png)\n');
  insertLate('gone', insertions);
});
