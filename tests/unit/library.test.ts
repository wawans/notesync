import { openDB } from 'idb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { newId } from '../../src/library/ids.ts';
import { Library } from '../../src/library/library.ts';

let name: string;
let tab: Library;

beforeEach(async () => {
  name = `library-${newId()}`;
  tab = await Library.open(name);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const eventually = (check: () => void) => vi.waitFor(check, { timeout: 2000, interval: 5 });

describe('storage', () => {
  test('keeps notes and folders across sessions', async () => {
    const folder = tab.createFolder('  Work \n stuff ');
    const note = tab.createNote({ title: 'A', content: 'text', folderId: folder.id });
    await tab.flush();
    tab.close();
    const later = await Library.open(name);
    expect(later.notes.get(note.id)).toEqual(note);
    expect(later.folders.get(folder.id)?.name).toBe('Work stuff');
  });

  test('stores changes by itself shortly after the last edit', async () => {
    const { id } = tab.createNote({ content: 'typed' });
    const other = await Library.open(name);
    expect(other.notes.size).toBe(0);
    await eventually(() => expect(other.notes.get(id)?.content).toBe('typed'));
  });

  test('tells subscribers once per group of changes', () => {
    const listener = vi.fn();
    tab.subscribe(listener);
    tab.transact(() => {
      tab.createNote({ title: 'A' });
      tab.createNote({ title: 'B' });
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  test('reports a failed write, keeps the change, and recovers', async () => {
    const { id } = tab.createNote({ content: 'precious' });
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await expect(tab.flush()).rejects.toThrow('full');
    expect(tab.getSnapshot().saveError).toMatch(/out of storage/);
    expect(tab.notes.get(id)?.content).toBe('precious');

    put.mockRestore();
    await tab.flush();
    expect(tab.getSnapshot().saveError).toBeNull();
    const later = await Library.open(name);
    expect(later.notes.get(id)?.content).toBe('precious');
  });

  test('stores what it could not store before, without waiting for another edit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { id } = tab.createNote({ content: 'precious' });
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await expect(tab.flush()).rejects.toThrow('full');
    put.mockRestore();
    await vi.advanceTimersByTimeAsync(15_000);
    vi.useRealTimers();
    await eventually(() => expect(tab.getSnapshot().saveError).toBeNull());
    expect((await Library.open(name)).notes.get(id)?.content).toBe('precious');
  });

  describe('when the browser drops the connection, like iPhones do in the background', () => {
    /** Closes all connections behind the back of the library. */
    let drop: () => void;

    beforeEach(() => {
      const databases = new Set<IDBDatabase>();
      const { transaction } = IDBDatabase.prototype;
      vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
        this: IDBDatabase,
        ...args
      ) {
        databases.add(this);
        return transaction.apply(this, args);
      });
      drop = () => {
        for (const database of databases) database.close();
      };
    });

    test('goes on writing', async () => {
      tab.createNote({ title: 'Before' });
      await tab.flush();
      drop();
      const { id } = tab.createNote({ title: 'After' });
      await tab.flush();
      expect(tab.getSnapshot().saveError).toBeNull();
      expect((await Library.open(name)).notes.get(id)?.title).toBe('After');
    });

    test('goes on reading, also with several requests at once', async () => {
      const { id } = tab.createNote({ title: 'Before' });
      tab.putSyncedText({ id, agreed: 'text', uploading: null });
      await tab.flush();
      await tab.setMeta('key', 1);
      drop();
      const results = await Promise.all([
        tab.getMeta('key'),
        tab.syncedText(id),
        tab.setMeta('other', 2),
        tab.getMeta('key'),
      ]);
      expect(results).toEqual([1, { id, agreed: 'text', uploading: null }, undefined, 1]);
      drop();
      expect(await tab.getMeta('other')).toBe(2);
    });

    test('hears from other tabs', async () => {
      tab.createNote({ title: 'Before' });
      await tab.flush();
      const other = await Library.open(name);
      drop();
      const { id } = other.createNote({ title: 'After' });
      await other.flush();
      await eventually(() => expect(tab.notes.get(id)?.title).toBe('After'));
    });
  });

  test('clearing one tab empties the others', async () => {
    tab.createNote({ title: 'A' });
    await tab.flush();
    const other = await Library.open(name);
    await tab.clear();
    expect(tab.notes.size).toBe(0);
    await eventually(() => expect(other.notes.size).toBe(0));
    expect((await Library.open(name)).notes.size).toBe(0);
  });
});

describe('two tabs', () => {
  let other: Library;
  let id: string;

  beforeEach(async () => {
    ({ id } = tab.createNote({ title: 'Plan', content: 'one\ntwo\nthree\n' }));
    await tab.flush();
    other = await Library.open(name);
  });

  test('see each other’s changes', async () => {
    tab.setContent(id, 'changed');
    await tab.flush();
    await eventually(() => expect(other.notes.get(id)?.content).toBe('changed'));
    other.removeItem(id);
    await other.flush();
    await eventually(() => expect(tab.notes.has(id)).toBe(false));
  });

  test('merge edits made before either heard from the other', async () => {
    tab.setContent(id, 'ONE\ntwo\nthree\n');
    other.setContent(id, 'one\ntwo\nTHREE\n');
    other.setPinned(id, true);
    await Promise.all([tab.flush(), other.flush()]);
    await eventually(() => {
      for (const library of [tab, other]) {
        expect(library.notes.get(id)).toMatchObject({
          title: 'Plan',
          content: 'ONE\ntwo\nTHREE\n',
          pinned: true,
        });
      }
    });
  });

  test('do not lose what is typed while a write is running', async () => {
    other.setContent(id, 'one\ntwo\nTHREE\n');
    await other.flush();
    tab.setContent(id, 'ONE\ntwo\nthree\n');
    const writing = tab.flush();
    await Promise.resolve();
    tab.setTitle(id, 'New title');
    await writing;
    await tab.flush();
    await eventually(() => {
      for (const library of [tab, other]) {
        expect(library.notes.get(id)).toMatchObject({
          title: 'New title',
          content: 'ONE\ntwo\nTHREE\n',
        });
      }
    });
  });
});

describe('folders', () => {
  test('cannot be moved into themselves', () => {
    const a = tab.createFolder('A');
    const b = tab.createFolder('B', a.id);
    expect(tab.moveFolder(a.id, b.id)).toBe(false);
    expect(tab.moveFolder(a.id, a.id)).toBe(false);
    expect(tab.moveFolder(b.id, null)).toBe(true);
  });

  test('take their notes to the trash, and restored notes find a new home', () => {
    const a = tab.createFolder('A');
    const b = tab.createFolder('B', a.id);
    const inside = tab.createNote({ title: 'inside', folderId: b.id });
    const outside = tab.createNote({ title: 'outside' });
    expect(tab.deleteFolder(a.id)).toEqual([inside.id]);
    expect(tab.getSnapshot().folders).toEqual([]);
    expect(tab.notes.get(outside.id)?.trashedAt).toBeNull();
    expect(tab.restore(inside.id)).toBe(false);
    expect(tab.notes.get(inside.id)).toMatchObject({ trashedAt: null, folderId: null });
  });
});

test('blank notes can be discarded, others not', () => {
  const blank = tab.createNote();
  const titled = tab.createNote({ title: 'x' });
  expect(tab.discardIfBlank(blank.id)).toBe(true);
  expect(tab.discardIfBlank(titled.id)).toBe(false);
  expect([...tab.notes.keys()]).toEqual([titled.id]);
});

describe('files', () => {
  const picture = (title: string, content = title, folderId: string | null = null) => ({
    title,
    type: 'image/png',
    data: new TextEncoder().encode(content).buffer as ArrayBuffer,
    folderId,
  });
  const add = async (library: Library, ...args: Parameters<typeof picture>) => {
    const [file] = await library.addFiles([picture(...args)]);
    if (!file) throw new Error('Nothing was added');
    return file;
  };
  const textOf = (data: ArrayBuffer | null) => data && new TextDecoder().decode(data);
  /** The data there is, whether anyone knows about it or not. */
  const storedData = async () => {
    const db = await openDB(name);
    const keys = await db.getAllKeys('data');
    db.close();
    return keys;
  };

  test('are there in the next session, with what is in them', async () => {
    const file = await add(tab, ' Cafe\u0301 1.png ', 'pixels');
    expect(file).toMatchObject({ title: 'Café 1.png', size: 6, type: 'image/png' });
    tab.close();
    const later = await Library.open(name);
    expect(later.files.get(file.id)).toEqual(file);
    expect(later.hasData(file)).toBe(true);
    expect(textOf(await later.readData(file))).toBe('pixels');
  });

  test('are added completely or not at all', async () => {
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await expect(add(tab, 'a.png')).rejects.toThrow('full');
    put.mockRestore();
    expect(tab.getSnapshot()).toMatchObject({ files: [], saveError: null });
    expect((await Library.open(name)).files.size).toBe(0);
  });

  test('share their data, which goes when nobody needs it any more', async () => {
    const one = await add(tab, 'one.png', 'same');
    const two = await add(tab, 'two.png', 'same');
    expect(await storedData()).toEqual([one.md5]);
    tab.trash(one.id);
    tab.purge(one.id);
    await tab.flush();
    expect(await storedData()).toEqual([one.md5]);
    expect(tab.hasData(two)).toBe(true);
    tab.removeItem(two.id);
    await tab.flush();
    expect(await storedData()).toEqual([]);
    expect(tab.hasData(two)).toBe(false);
  });

  test('that were added in another tab at the same time keep their data', async () => {
    const other = await Library.open(name);
    const one = await add(tab, 'one.png', 'same');
    await eventually(() => expect(other.files.has(one.id)).toBe(true));
    const added = add(other, 'two.png', 'same');
    tab.removeItem(one.id);
    await tab.flush();
    const two = await added;
    expect(textOf(await other.readData(two))).toBe('same');
    expect(await storedData()).toEqual([two.md5]);
  });

  test('let go of their old data when they change', async () => {
    const file = await add(tab, 'one.png', 'old');
    const next = await add(tab, 'two.png', 'new');
    tab.putItem({ ...file, md5: next.md5 });
    await tab.flush();
    expect(await storedData()).toEqual([next.md5]);
  });

  test('can be known before their data is here', async () => {
    const file = await add(tab, 'one.png', 'old');
    const md5 = '0'.repeat(32);
    tab.putItem({ ...file, md5 });
    expect(tab.hasData({ ...file, md5 })).toBe(false);
    expect(await tab.readData({ ...file, md5 })).toBeNull();
    const other = await Library.open(name);
    const listener = vi.fn();
    other.subscribe(listener);

    await tab.storeData(md5, new TextEncoder().encode('new').buffer as ArrayBuffer);
    expect(tab.hasData({ ...file, md5 })).toBe(true);
    await eventually(() => expect(other.hasData({ ...file, md5 })).toBe(true));
    expect(listener).toHaveBeenCalled();

    // By the time something arrives, the file can be gone.
    await tab.storeData('1'.repeat(32), new ArrayBuffer(1));
    expect(await storedData()).toEqual([md5]);
  });

  test('notice when the browser has lost their data', async () => {
    const file = await add(tab, 'one.png');
    const db = await openDB(name);
    await db.clear('data');
    db.close();
    expect(tab.hasData(file)).toBe(true);
    expect(await tab.readData(file)).toBeNull();
    expect(tab.hasData(file)).toBe(false);
  });

  test('go to the trash with their folder and come back like notes', async () => {
    const folder = tab.createFolder('Trip');
    const file = await add(tab, 'one.png', 'x', folder.id);
    const { id } = tab.createNote({ title: 'A', folderId: folder.id });
    expect(tab.deleteFolder(folder.id).sort()).toEqual([file.id, id].sort());
    expect(tab.files.get(file.id)?.trashedAt).not.toBeNull();
    expect(tab.restore(file.id)).toBe(false);
    expect(tab.files.get(file.id)).toMatchObject({ trashedAt: null, folderId: null });
  });

  test('are forgotten together with everything else', async () => {
    const file = await add(tab, 'one.png');
    const other = await Library.open(name);
    await tab.clear();
    expect(await storedData()).toEqual([]);
    for (const library of [tab, other]) {
      await eventually(() => expect(library.files.size).toBe(0));
      expect(library.hasData(file)).toBe(false);
    }
  });
});

test('a library from before there were files is taken over', async () => {
  const old = `library-${newId()}`;
  const db = await openDB(old, 1, {
    upgrade(upgraded) {
      for (const store of ['notes', 'folders', 'texts']) {
        upgraded.createObjectStore(store, { keyPath: 'id' });
      }
      upgraded.createObjectStore('meta');
    },
  });
  const note = tab.createNote({ title: 'A', content: 'text' });
  await db.put('notes', { id: note.id, seq: 1, row: note });
  await db.put('meta', { rootId: 'x' }, 'drive');
  db.close();

  const library = await Library.open(old);
  expect(library.notes.get(note.id)).toEqual(note);
  expect(await library.getMeta('drive')).toEqual({ rootId: 'x' });
  const [file] = await library.addFiles([
    { title: 'a.png', type: 'image/png', data: new ArrayBuffer(3) },
  ]);
  expect(file && library.hasData(file)).toBe(true);
});
