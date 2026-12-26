import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { newId } from '../../src/library/ids.ts';
import { Library } from '../../src/library/library.ts';
import { pickSuperfluous, roomFor } from '../../src/library/versions.ts';

const MINUTE = 60_000;
const START = Date.parse('2026-03-01T10:00:00Z');

let name: string;
let library: Library;

/** Changes the note as if the given minutes had passed since the start. */
function writeAt(minutes: number, id: string, content: string): void {
  vi.setSystemTime(START + minutes * MINUTE);
  library.setContent(id, content);
}

const kept = async (id: string, from = library) =>
  (await from.versions(id)).map(({ at, content }) => [(at - START) / MINUTE, content]);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  name = `versions-${newId()}`;
  library = await Library.open(name);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('what a note said before', () => {
  test('is kept when someone goes on after a break', async () => {
    const { id } = library.createNote();
    writeAt(1, id, 'One');
    writeAt(2, id, 'One two');
    expect(await kept(id)).toEqual([]);
    writeAt(30, id, 'One two three');
    writeAt(31, id, 'One two three four');
    expect(await kept(id)).toEqual([[2, 'One two']]);
    writeAt(300, id, 'Five');
    expect(await kept(id)).toEqual([
      [31, 'One two three four'],
      [2, 'One two'],
    ]);
  });

  test('is kept every half an hour without a break', async () => {
    const { id } = library.createNote();
    for (let minute = 0; minute <= 100; minute += 5) writeAt(minute, id, `Minute ${minute}`);
    expect((await kept(id)).map(([at]) => at)).toEqual([65, 30]);
  });

  test('is kept when the app was closed in between', async () => {
    const { id } = library.createNote();
    writeAt(1, id, 'One');
    await library.flush();
    library.close();
    library = await Library.open(name);
    writeAt(2, id, 'One two');
    writeAt(3, id, 'One two three');
    expect(await kept(id)).toEqual([[1, 'One']]);
  });

  test('is kept when somebody renames the note first', async () => {
    const { id } = library.createNote();
    writeAt(0, id, 'One');
    vi.setSystemTime(START + 60 * MINUTE);
    library.setTitle(id, 'Title');
    writeAt(61, id, 'Two');
    expect(await kept(id)).toEqual([[60, 'One']]);
  });

  test('is kept when most of it disappears at once', async () => {
    const { id } = library.createNote();
    const text = 'All my thoughts. '.repeat(30);
    writeAt(0, id, 'All');
    writeAt(1, id, text);
    writeAt(2, id, '');
    writeAt(3, id, 'New');
    expect(await kept(id)).toEqual([[1, text]]);
  });

  test('is kept when most of it disappears letter by letter', async () => {
    const { id } = library.createNote();
    const text = 'All my thoughts. '.repeat(30);
    writeAt(1, id, 'A');
    writeAt(2, id, text);
    for (let length = text.length - 1; length >= 0; length--) {
      writeAt(3, id, text.slice(0, length));
    }
    expect(await kept(id)).toEqual([[2, text]]);
    writeAt(4, id, text);
    writeAt(5, id, 'New');
    expect(await kept(id)).toEqual([
      [4, text],
      [2, text],
    ]);
  });

  test('is not worth keeping when there was nothing', async () => {
    const { id } = library.createNote({ content: ' \n' });
    writeAt(20, id, 'One');
    writeAt(40, id, '');
    writeAt(60, id, 'Two');
    expect(await kept(id)).toEqual([[20, 'One']]);
  });

  test('does not count when only the place of a note changes', async () => {
    const { id } = library.createNote({ content: 'Text' });
    const folder = library.createFolder('Work');
    vi.setSystemTime(START + 60 * MINUTE);
    library.move(id, folder.id);
    library.setPinned(id, true);
    library.setTitle(id, 'Title');
    library.trash(id);
    library.restore(id);
    expect(await kept(id)).toEqual([]);
  });

  test('comes back, and what was there instead can come back as well', async () => {
    const { id } = library.createNote();
    writeAt(0, id, 'First');
    writeAt(60, id, 'Second');
    writeAt(61, id, 'Second, longer');
    vi.setSystemTime(START + 62 * MINUTE);
    library.setVersion(id, 'First');
    expect(library.notes.get(id)).toMatchObject({
      content: 'First',
      updatedAt: START + 62 * MINUTE,
    });
    expect(await kept(id)).toEqual([
      [61, 'Second, longer'],
      [0, 'First'],
    ]);
  });
});

describe('storage', () => {
  test('goes to other tabs and later sessions', async () => {
    const { id } = library.createNote({ content: 'One' });
    writeAt(60, id, 'Two');
    await library.flush();
    expect(await kept(id, await Library.open(name))).toEqual([[0, 'One']]);
  });

  test('forgets everything together with the note', async () => {
    const stays = library.createNote({ content: 'Stays' }).id;
    const goes = library.createNote({ content: 'Goes' }).id;
    const goesLater = library.createNote({ content: 'Goes later' });
    library.putItem({ ...goesLater, draftFileId: 'file' });
    for (const id of [stays, goes, goesLater.id]) writeAt(60, id, 'New');
    expect(await kept(goes)).toHaveLength(1);
    for (const id of [stays, goes, goesLater.id]) writeAt(120, id, 'Newer');
    library.purge(goes);
    library.purge(goesLater.id);
    // Drive still has to hear about it.
    expect(library.notes.get(goesLater.id)).toMatchObject({ purged: true, content: '' });
    expect(await kept(stays)).toHaveLength(2);
    expect(await kept(goes)).toEqual([]);
    expect(await kept(goesLater.id)).toEqual([]);
  });

  test('keeps the note when there is no space for what it said before', async () => {
    const { id } = library.createNote({ content: 'One' });
    await library.flush();
    const { put } = IDBObjectStore.prototype;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      if (this.name === 'versions') throw new DOMException('full', 'QuotaExceededError');
      return put.apply(this, args);
    });
    writeAt(60, id, 'Two');
    await library.flush();
    expect(library.getSnapshot().saveError).toBeNull();
    expect((await Library.open(name)).notes.get(id)?.content).toBe('Two');
    expect(await kept(id)).toEqual([]);
  });

  test('tries again when something else went wrong', async () => {
    const { id } = library.createNote({ content: 'One' });
    await library.flush();
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('gone', 'UnknownError');
    });
    writeAt(60, id, 'Two');
    await expect(library.flush()).rejects.toThrow('gone');
    put.mockRestore();
    expect(await kept(id)).toEqual([[0, 'One']]);
  });

  test('keeps only so many of them', async () => {
    const { id } = library.createNote();
    for (let day = 0; day < 80; day++) writeAt(day * 24 * 60, id, `Day ${day}`);
    const versions = await kept(id);
    expect(versions).toHaveLength(50);
    expect(versions[0]).toEqual([78 * 24 * 60, 'Day 78']);
    expect(versions.at(-1)).toEqual([0, 'Day 0']);
  });
});

describe('thinning out', () => {
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  test('gives up nothing as long as there is room', () => {
    expect(pickSuperfluous([1, 2, 3], 3, 10)).toEqual([]);
    expect(pickSuperfluous([], 3, 10)).toEqual([]);
  });

  test('leaves more of the recent ones, and always the first and the last', () => {
    const now = 1000 * DAY;
    // Three versions a day for a year.
    const times = Array.from({ length: 365 * 3 }, (_, i) => now - 365 * DAY + i * 8 * HOUR);
    const gone = new Set(pickSuperfluous(times, 50, now));
    const left = times.filter((time) => !gone.has(time));
    expect(left).toHaveLength(50);
    expect([left[0], left.at(-1)]).toEqual([times[0], times.at(-1)]);
    const within = (days: number) => left.filter((time) => now - time <= days * DAY).length;
    expect(within(2)).toBeGreaterThanOrEqual(5);
    expect(within(7)).toBeGreaterThanOrEqual(12);
    expect(within(30)).toBeGreaterThanOrEqual(20);
    // Nothing leaves a large hole.
    const gaps = left.slice(1).map((time, i) => (time - (left[i] as number)) / (now - time + DAY));
    expect(Math.max(...gaps)).toBeLessThan(0.35);
  });

  test('gives the same result whether it happens at once or little by little', () => {
    let left: number[] = [];
    for (let i = 0; i < 400; i++) {
      const now = i * HOUR;
      left.push(now);
      const gone = new Set(pickSuperfluous(left, 50, now));
      left = left.filter((time) => !gone.has(time));
    }
    const now = 400 * HOUR;
    expect(left).toHaveLength(50);
    expect(left.filter((time) => now - time <= DAY).length).toBeGreaterThanOrEqual(10);
    expect(left.filter((time) => now - time > 10 * DAY).length).toBeGreaterThanOrEqual(3);
  });

  test('has room for fewer versions of long notes', () => {
    expect([0, 1000, 80_000, 400_000, 50_000_000].map(roomFor)).toEqual([50, 50, 50, 10, 3]);
  });
});
