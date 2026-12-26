import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { Library } from '@/library/library.ts';
import type { Id } from '@/library/types.ts';

let library: Library;

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  library = await Library.open();
});

/** Creates the folders on the way as well. Everything but notes needs an ending. */
async function add(path: string): Promise<Id> {
  const names = path.split('/');
  const title = names.pop() ?? '';
  const folderId = folder(names.join('/'));
  if (!title.includes('.')) return library.createNote({ title, content: path, folderId }).id;
  const init = { title, type: 'image/png', data: new TextEncoder().encode(path).buffer, folderId };
  return (await library.addFiles([init]))[0]?.id ?? '';
}

function folder(path: string): Id | null {
  let parentId: Id | null = null;
  for (const name of path.split('/').filter(Boolean)) {
    const known = [...library.folders.values()].find(
      (each) => each.name === name && each.parentId === parentId,
    );
    parentId = (known ?? library.createFolder(name, parentId)).id;
  }
  return parentId;
}

/** The path of what a link leads to, seen from a folder. */
function find(path: string, from = ''): string | null {
  const place = library.places.locate(path, folder(from));
  const item = library.item(place?.id ?? '');
  return item ? library.places.pathOf(item) : null;
}

describe('finding notes and files', () => {
  it('follows paths from the folder of the note, or else from the top', async () => {
    for (const path of ['Todo', 'Work/Todo', 'Work/Plans/Next year', 'Work/cat.png'])
      await add(path);
    expect(find('Todo.md')).toBe('Todo.md');
    expect(find('Todo.md', 'Work')).toBe('Work/Todo.md');
    expect(find('../Todo.md', 'Work/Plans')).toBe('Work/Todo.md');
    expect(find('../../Todo.md', 'Work/Plans')).toBe('Todo.md');
    expect(find('/Work/Todo.md', 'Work/Plans')).toBe('Work/Todo.md');
    expect(find('/Todo.md', 'Work')).toBe('Todo.md');
    expect(find('Work/Plans/Next year', 'Work')).toBe('Work/Plans/Next year.md');
    expect(find('./work/plans/NEXT YEAR')).toBe('Work/Plans/Next year.md');
    expect(find('Work/cat.png')).toBe('Work/cat.png');
    expect(find('cat.png', 'Work')).toBe('Work/cat.png');
  });

  it('knows whether the path is exactly right', async () => {
    await add('Work/Todo');
    const isExact = (path: string, from: string) =>
      library.places.locate(path, folder(from))?.isExact;
    expect(isExact('Todo.md', 'Work')).toBe(true);
    expect(isExact('Work/Todo.md', '')).toBe(true);
    expect(isExact('Work/Todo.md', 'Work')).toBe(false);
    expect(isExact('Todo', '')).toBe(false);
    const isGuess = (path: string) => library.places.locate(path, null)?.isGuess;
    expect(['Todo', 'Work/Todo', 'Home/Todo'].map(isGuess)).toEqual([false, false, true]);
  });

  it('takes the closest one if there is only a name', async () => {
    for (const path of ['b/Plan', 'a/deep/Plan', 'a/x/Plan', 'a/x/y/z/Plan']) await add(path);
    expect(find('Plan')).toBe('b/Plan.md');
    expect(find('Plan', 'a')).toBe('a/deep/Plan.md');
    expect(find('Plan', 'a/x')).toBe('a/x/Plan.md');
    expect(find('Plan', 'a/x/y')).toBe('a/x/y/z/Plan.md');
    expect(find('Plan', 'c')).toBe('b/Plan.md');
    await add('Plan');
    expect(find('Plan', 'c')).toBe('Plan.md');
    expect(find('Plan', 'a/x')).toBe('a/x/Plan.md');
  });

  it('is content with the last part of a path', async () => {
    for (const path of ['Vault/Work/Plan', 'Vault/Home/Plan', 'Vault/pictures/cat.png'])
      await add(path);
    expect(find('Work/Plan', 'Vault/Home')).toBe('Vault/Work/Plan.md');
    expect(find('ork/Plan')).toBeNull();
    // The folder has another name now, but there is only one such picture.
    expect(find('../images/cat.png', 'Vault/Work')).toBe('Vault/pictures/cat.png');
    expect(find('Elsewhere/Plan')).toBeNull();
  });

  it('tells files from notes', async () => {
    for (const path of ['cat', 'cat.png', 'x/report', 'y/report.pdf']) await add(path);
    expect(find('cat')).toBe('cat.md');
    expect(find('cat.png')).toBe('cat.png');
    expect(find('CAT.PNG')).toBe('cat.png');
    expect(find('cat.jpg')).toBeNull();
    expect(find('report')).toBe('x/report.md');
    expect(find('report.pdf')).toBe('y/report.pdf');
    expect(find('report.markdown')).toBe('x/report.md');
  });

  it('copes with every name', async () => {
    library.createNote({ title: 'A/B: plans?' });
    library.createNote({ title: '100% sure' });
    library.createNote({ title: 'etc.' });
    library.createNote({ title: 'Cafe\u0301' });
    library.createNote({ title: '' });
    expect(find('A/B: plans?')).toBe('A-B: plans?.md');
    expect(find('A-B- plans-.md')).toBe('A-B: plans?.md');
    expect(find('100% sure')).toBe('100% sure.md');
    expect(find('etc..md')).toBe('etc..md');
    expect(find('etc.')).toBe('etc..md');
    expect(find('Café')).toBe('Cafe\u0301.md');
    expect(find('Untitled')).toBe('Untitled.md');
    for (const path of ['', '/', '.', '..', '../..', 'Untitled/', './'])
      expect(find(path)).toBeNull();
  });

  it('follows every change', async () => {
    const before = library.places;
    const plan = await add('Plan');
    expect(find('Plan')).toBe('Plan.md');
    const places = library.places;
    library.setContent(plan, 'text');
    expect(library.places).toBe(places);
    expect(library.places.get(plan)).toMatchObject({ title: 'Plan' });

    library.transact(() => {
      library.setTitle(plan, 'Idea');
      expect(find('Plan')).toBeNull();
      expect(find('Idea')).toBe('Idea.md');
    });
    library.trash(plan);
    expect(find('Idea')).toBeNull();
    library.restore(plan);
    const work = folder('Work');
    library.move(plan, work);
    expect(find('Work/Idea')).toBe('Work/Idea.md');
    library.renameFolder(work ?? '', 'Office');
    expect(find('Office/Idea')).toBe('Office/Idea.md');
    library.deleteFolder(work ?? '');
    expect(find('Idea')).toBeNull();

    // What was true before still is, for those who have kept it.
    expect(before.locate('Plan', null)).toBeNull();
    expect(places.locate('Plan', null)?.id).toBe(plan);
  });

  it('writes paths that other apps understand', async () => {
    const picture = library.files.get(await add('Attachments/cat.png'));
    const plan = library.notes.get(await add('Work/Plans/Next year'));
    if (!picture || !plan) throw new Error('Nothing there');
    const { places } = library;
    expect(places.relativePath(picture, null)).toBe('Attachments/cat.png');
    expect(places.relativePath(picture, folder('Work/Plans'))).toBe('../../Attachments/cat.png');
    expect(places.relativePath(picture, folder('Attachments'))).toBe('cat.png');
    expect(places.relativePath(plan, folder('Work'))).toBe('Plans/Next year.md');
    expect(places.relativePath(plan, folder('Work/Plans'))).toBe('Next year.md');
    expect(places.pathOf(plan)).toBe('Work/Plans/Next year.md');
  });

  it('is quick enough for every key that someone presses', async () => {
    library.transact(() => {
      const folders = Array.from({ length: 100 }, (_, i) => library.createFolder(`Folder ${i}`).id);
      for (let i = 0; i < 10_000; i++) {
        library.createNote({ title: `Note ${i}`, folderId: folders[i % 100] ?? null });
      }
    });
    const [id = ''] = library.notes.keys();
    void library.places;
    const start = performance.now();
    for (let i = 0; i < 20; i++) {
      library.setContent(id, `text ${i}`);
      void library.places;
    }
    const typing = (performance.now() - start) / 20;
    expect(typing).toBeLessThan(20);
  });
});
