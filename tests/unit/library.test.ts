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
    other.removeNote(id);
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
    expect(tab.restoreNote(inside.id)).toBe(false);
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
