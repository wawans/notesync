import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newId } from '@/library/ids.ts';
import { Library } from '@/library/library.ts';

let name: string;
let open: Library[];

beforeEach(() => {
  name = `library-${newId()}`;
  open = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const library of open) library.close();
  localStorage.clear();
});

async function openLibrary(): Promise<Library> {
  const library = await Library.open(name, localStorage);
  open.push(library);
  return library;
}

/** Closes a page so quickly that IndexedDB gets nothing of what was last changed. */
function closeAbruptly(library: Library): void {
  const flush = vi.spyOn(library, 'flush').mockResolvedValue();
  library.flushBeforeClosing();
  flush.mockRestore();
  library.close();
  open = open.filter((one) => one !== library);
}

describe('changes made right before the page is closed', () => {
  it('are there the next time', async () => {
    const page = await openLibrary();
    const old = page.createNote({ title: 'Old', content: 'text' });
    const gone = page.createNote({ title: 'Gone' });
    await page.flush();
    page.setContent(old.id, 'text and more');
    page.removeItem(gone.id);
    const fresh = page.createNote({ title: 'New' });
    const folder = page.createFolder('Folder');
    const [file] = await page.addFiles([
      { title: 'a.png', type: 'image/png', data: new ArrayBuffer(3) },
    ]);
    page.setTitle(file?.id ?? '', 'b.png');
    page.putSyncedText({ id: old.id, agreed: 'agreed', uploading: null });
    closeAbruptly(page);

    const next = await openLibrary();
    expect(next.notes.get(old.id)?.content).toBe('text and more');
    expect(next.notes.has(gone.id)).toBe(false);
    expect(next.notes.get(fresh.id)?.title).toBe('New');
    expect(next.folders.get(folder.id)?.name).toBe('Folder');
    expect(next.files.get(file?.id ?? '')?.title).toBe('b.png');
    expect(await next.syncedText(old.id)).toMatchObject({ agreed: 'agreed' });
    expect(localStorage).toHaveLength(0);

    // They were not only read, but stored where they belong.
    const third = await openLibrary();
    expect(third.notes.get(old.id)?.content).toBe('text and more');
    expect(third.notes.has(gone.id)).toBe(false);
  });

  it('are merged with what other tabs have done since', async () => {
    const page = await openLibrary();
    const { id } = page.createNote({ title: 'A', content: 'one\n\ntwo\n\nthree' });
    await page.flush();
    const other = await openLibrary();
    page.setContent(id, 'one!\n\ntwo\n\nthree');
    closeAbruptly(page);
    other.setContent(id, 'one\n\ntwo\n\nthree!');
    closeAbruptly(other);
    expect(localStorage).toHaveLength(2);

    const next = await openLibrary();
    expect(next.notes.get(id)?.content).toBe('one!\n\ntwo\n\nthree!');
  });

  it('are not stored twice when the page lives on', async () => {
    const page = await openLibrary();
    const { id, rev } = page.createNote({ title: 'A', content: 'text' });
    page.flushBeforeClosing();
    expect(localStorage).toHaveLength(1);
    await page.flush();
    expect(localStorage).toHaveLength(0);

    // Another page may find them in the short time before that.
    page.setContent(id, 'more text');
    page.flushBeforeClosing();
    const next = await openLibrary();
    await page.flush();
    expect(next.notes.get(id)).toEqual(page.notes.get(id));
    expect(next.notes.get(id)?.rev).not.toBe(rev);
    const third = await openLibrary();
    expect(third.notes.get(id)).toEqual(page.notes.get(id));
  });

  it('do not come back after everything was removed', async () => {
    const page = await openLibrary();
    const other = await openLibrary();
    page.createNote({ title: 'A' });
    closeAbruptly(page);
    await other.clear();
    expect((await openLibrary()).notes.size).toBe(0);
  });

  it('survive when the browser refuses to store them', async () => {
    const page = await openLibrary();
    const { id } = page.createNote({ content: 'precious' });
    closeAbruptly(page);
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const next = await openLibrary();
    expect(next.getSnapshot().saveError).toMatch(/out of storage/);
    expect(next.notes.get(id)?.content).toBe('precious');
    expect(localStorage).toHaveLength(1);
  });

  it('ignores what it cannot read', async () => {
    localStorage.setItem(`${name}:unsaved:x`, '{"notes":');
    expect((await openLibrary()).notes.size).toBe(0);
    expect(localStorage).toHaveLength(0);
  });
});
