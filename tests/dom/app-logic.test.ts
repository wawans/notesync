import { IDBFactory } from 'fake-indexeddb';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { findTarget } from '@/app/media.ts';
import {
  buildFolderTree,
  countTags,
  formatDate,
  listItems,
  markHits,
  parseQuery,
  snippetOf,
  titleFromContent,
} from '@/app/notes.ts';
import { getPreferences, readPreferences, setPreferences } from '@/app/preferences.ts';
import { forgetsAfterAWeek, notesOnlyHere, remindLater } from '@/app/reminder.ts';
import { hrefOf, parseRoute, type Route } from '@/app/route.ts';
import { buildArchive, importNotes, readFiles } from '@/app/transfer.ts';
import { addWelcomeNote } from '@/app/welcome.ts';
import { type FileInit, Library } from '@/library/library.ts';
import { folderPath } from '@/library/places.ts';
import { isAttachment, type SyncedItem } from '@/library/types.ts';

let library: Library;

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  library = await Library.open();
});

const add = (title: string, content = '', rest: Parameters<Library['createNote']>[0] = {}) =>
  library.createNote({ title, content, ...rest });
const addFile = async (title: string, rest: Partial<FileInit> = {}) => {
  const data = strToU8(title).buffer as ArrayBuffer;
  const [file] = await library.addFiles([{ title, type: '', data, ...rest }]);
  if (!file) throw new Error('No file was added');
  return file;
};
const titles = (view: Parameters<typeof listItems>[1], query = '') => {
  const { notes, files } = library.getSnapshot();
  return listItems([...notes, ...files], view, 'title', parseQuery(query)).map(
    ({ title }) => title,
  );
};

describe('routes', () => {
  it.each<Route>([
    { view: { type: 'all' }, itemId: null },
    { view: { type: 'all' }, itemId: 'n1' },
    { view: { type: 'pinned' }, itemId: 'n1' },
    { view: { type: 'trash' }, itemId: null },
    { view: { type: 'files' }, itemId: 'f1' },
    { view: { type: 'folder', id: 'f1' }, itemId: 'n1' },
    { view: { type: 'tag', tag: 'work/größe' }, itemId: 'n1' },
    { view: { type: 'tag', tag: 'note' }, itemId: null },
    { view: { type: 'tag', tag: 'note' }, itemId: 'note' },
  ])('survive the address bar: %j', (route) => {
    expect(parseRoute(hrefOf(route))).toEqual(route);
  });

  it('fall back to all notes', () => {
    for (const hash of ['', '#', '#/', '#/nonsense', '#/folder', '#/tag/%E0%A4%A']) {
      expect(parseRoute(hash).itemId).toBeNull();
    }
    expect(parseRoute('#/nonsense').view).toEqual({ type: 'all' });
  });
});

describe('preferences', () => {
  it('ignore what they do not know', () => {
    const defaults = readPreferences(null);
    expect(
      readPreferences(
        '{"mode":"split","theme":"pink","sort":3,"closedFolders":["a",1],"remindAt":"soon"}',
      ),
    ).toEqual({
      ...defaults,
      mode: 'split',
      closedFolders: ['a'],
    });
    expect(readPreferences('broken')).toEqual(defaults);
    expect(readPreferences('null')).toEqual(defaults);
  });
});

describe('the warning about notes that are only in this browser', () => {
  const LONG = 'Something that took a while to write, and nobody wants to do that again. '.repeat(
    2,
  );
  const found = () => notesOnlyHere(library.getSnapshot().notes);
  /** As if the note had been uploaded. */
  const markSynced = (id: string) => {
    const note = library.notes.get(id);
    if (!note) throw new Error('No such note');
    const { title, folderId, pinned, rev } = note;
    const synced = { fileId: 'f', trashed: false, title, folderId, pinned, rev } as SyncedItem;
    library.putItem({ ...note, synced });
  };

  it('waits until there is something to lose', async () => {
    const welcome = await addWelcomeNote(library);
    expect(found()).toBeNull();
    // Someone checks off a task to see what happens.
    const { id = '', content = '' } = welcome ?? {};
    library.setContent(id, content.replace('- [ ]', '- [x]'));
    add('Test', 'abc');
    expect(found()).toBeNull();
    library.trash(add('Gone', LONG).id);
    expect(found()).toBeNull();
    library.setContent(id, `${content}\n${LONG}`);
    expect(found()).toEqual({ count: 2, isAll: true });
  });

  it('leaves out what is in Google Drive', () => {
    const { id } = add('Uploaded', LONG);
    markSynced(id);
    expect(found()).toBeNull();
    add('New', LONG);
    expect(found()).toEqual({ count: 1, isAll: false });
    library.setContent(id, `${LONG}, changed`);
    expect(found()).toEqual({ count: 2, isAll: true });
  });

  it('comes back after two weeks, and then hardly ever', () => {
    const DAY = 24 * 60 * 60 * 1000;
    setPreferences({ remindAt: 0 });
    remindLater(1000);
    expect(getPreferences().remindAt).toBe(1000 + 14 * DAY);
    remindLater(20 * DAY);
    expect(getPreferences().remindAt).toBe(110 * DAY);
  });

  it.each([
    ['Safari on a Mac', 'Macintosh; Intel Mac OS X 10_15_7', 'Version/26.1 Safari/605.1.15', true],
    ['Safari on an iPhone', 'iPhone; CPU iPhone OS 26_1', 'Version/26.1 Mobile Safari/604.1', true],
    ['Chrome on an iPhone', 'iPhone; CPU iPhone OS 26_1', 'CriOS/143.0 Safari/604.1', true],
    ['Chrome', 'X11; Linux x86_64', 'Chrome/143.0.0.0 Safari/537.36', false],
    ['Edge', 'Windows NT 10.0; Win64; x64', 'Chrome/143.0.0.0 Safari/537.36 Edg/143.0', false],
  ])('knows how long %s remembers', (_name, system, rest, forgets) => {
    const userAgent = `Mozilla/5.0 (${system}) AppleWebKit/605.1.15 (KHTML, like Gecko) ${rest}`;
    expect(forgetsAfterAWeek(userAgent, false)).toBe(forgets);
    expect(forgetsAfterAWeek(userAgent, true)).toBe(false);
  });
});

describe('lists', () => {
  it('show what belongs to a view, pinned notes first', () => {
    const folder = library.createFolder('Work');
    add('b', '#idea');
    add('c', '#idea/new', { folderId: folder.id, pinned: true });
    add('a', '#ideas');
    library.trash(add('gone', '#idea').id);
    expect(titles({ type: 'all' })).toEqual(['c', 'a', 'b']);
    expect(titles({ type: 'pinned' })).toEqual(['c']);
    expect(titles({ type: 'folder', id: folder.id })).toEqual(['c']);
    expect(titles({ type: 'tag', tag: 'Idea' })).toEqual(['c', 'b']);
    expect(titles({ type: 'trash' })).toEqual(['gone']);
  });

  it('build a tree of folders that nobody can get lost in', () => {
    const work = library.createFolder('Work');
    const clients = library.createFolder('Clients', work.id);
    library.createFolder('Lost', 'missing parent');
    add('n', '', { folderId: clients.id });
    const tree = buildFolderTree(library.getSnapshot().folders, library.getSnapshot().notes);
    expect(tree.map((node) => node.folder.name)).toEqual(['Lost', 'Work']);
    expect(tree[1]?.children[0]?.count).toBe(1);
    expect(folderPath(library.folders, clients.id)).toEqual(['Work', 'Clients']);
  });

  it('count tags once per note, whatever their spelling', () => {
    add('a', '#One #two');
    add('b', '#one #one');
    expect(countTags(library.getSnapshot().notes)).toEqual([
      { tag: 'One', count: 2 },
      { tag: 'two', count: 1 },
    ]);
  });
});

describe('files', () => {
  it('are listed below the notes of their folder, and in a view of their own', async () => {
    const folder = library.createFolder('Work');
    add('Zebra', '', { folderId: folder.id });
    await addFile('ant.png', { folderId: folder.id });
    await addFile('bee.pdf');
    expect(titles({ type: 'folder', id: folder.id })).toEqual(['Zebra', 'ant.png']);
    expect(titles({ type: 'files' })).toEqual(['ant.png', 'bee.pdf']);
    expect(titles({ type: 'all' })).toEqual(['Zebra']);
    const { folders, notes, files } = library.getSnapshot();
    expect(buildFolderTree(folders, [...notes, ...files])[0]?.count).toBe(2);
  });

  it('are found by their name when someone searches everywhere', async () => {
    add('A trip', 'with a photo');
    await addFile('photo.jpg');
    expect(titles({ type: 'all' }, 'photo')).toEqual(['A trip', 'photo.jpg']);
    expect(titles({ type: 'pinned' }, 'photo')).toEqual([]);
  });

  it('share the trash with the notes, what was deleted last at the top', async () => {
    const file = await addFile('photo.jpg');
    library.putItem({ ...file, trashedAt: 2 });
    library.putItem({ ...add('First'), trashedAt: 1 });
    library.putItem({ ...add('Last'), trashedAt: 3 });
    expect(titles({ type: 'trash' })).toEqual(['Last', 'photo.jpg', 'First']);
    expect(titles({ type: 'files' })).toEqual([]);
  });

  it('are sorted by when they were added, not by how old they are', async () => {
    await addFile('old.jpg', { createdAt: 30, updatedAt: 10 });
    await addFile('new.jpg', { createdAt: 20, updatedAt: 20 });
    const { files } = library.getSnapshot();
    const names = listItems(files, { type: 'files' }, 'updated').map(({ title }) => title);
    expect(names).toEqual(['old.jpg', 'new.jpg']);
  });
});

describe('search', () => {
  it('needs every word, in any order, and puts titles first', () => {
    add('Groceries', 'milk and bread');
    add('Bread recipe', 'flour, milk');
    add('Taxes', 'bread');
    expect(titles({ type: 'all' }, 'milk bread')).toEqual(['Bread recipe', 'Groceries']);
    expect(titles({ type: 'all' }, 'BREAD')).toEqual(['Bread recipe', 'Groceries', 'Taxes']);
    expect(titles({ type: 'all' }, 'nothing')).toEqual([]);
  });

  it('is not picky about accents and treats special characters literally', () => {
    add('Café', 'C++ (draft) a.b');
    for (const query of ['cafe', 'CAFÉ', 'c++', '(draft)', 'a.b']) {
      expect(titles({ type: 'all' }, query), query).toEqual(['Café']);
    }
    expect(titles({ type: 'all' }, 'axb')).toEqual([]);
  });

  it('takes every sign on the keyboard as it is', () => {
    for (const sign of '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~') {
      const title = `x${sign}y`;
      add(title);
      expect(titles({ type: 'all' }, title), title).toEqual([title]);
    }
  });

  it('knows that an accent can be a character of its own', () => {
    add('Re\u0301sume\u0301');
    add('İstanbul');
    for (const query of ['resume', 'résumé', 'RÉSUMÉ', 're\u0301sume\u0301']) {
      expect(titles({ type: 'all' }, query), query).toEqual(['Re\u0301sume\u0301']);
    }
    expect(titles({ type: 'all' }, 'istanbul')).toEqual(['İstanbul']);
    expect(titles({ type: 'all' }, 'İSTANBUL')).toEqual(['İstanbul']);
  });

  it('marks what it found', () => {
    expect(markHits('Milk and milkshake', parseQuery('milk shake'))).toEqual([
      { text: 'Milk', isHit: true },
      { text: ' and ', isHit: false },
      { text: 'milk', isHit: true },
      { text: 'shake', isHit: true },
    ]);
  });

  it('shows the place it found', () => {
    const note = add('Long', `${'filler words '.repeat(50)}the **needle** is here`);
    const snippet = snippetOf(note, parseQuery('needle'));
    expect(snippet).toMatch(/^….*needle is here$/);
    expect(snippetOf(note, null)).toMatch(/^filler/);
  });
});

describe('titles and dates', () => {
  it('come from the first line with text', () => {
    expect(titleFromContent('\n\n# Hello *you*\nmore')).toBe('Hello you');
    expect(titleFromContent('---\na: b\n---\n- [ ] Call mom')).toBe('Call mom');
    expect(titleFromContent('word '.repeat(40)).length).toBeLessThanOrEqual(81);
    expect(titleFromContent('\n \n')).toBe('');
  });

  it('get less precise with age', () => {
    const now = new Date(2026, 5, 15, 12, 0).getTime();
    expect(formatDate(now - 5_000, now)).toBe('Just now');
    expect(formatDate(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(formatDate(new Date(2026, 5, 14, 23, 0).getTime(), now)).toBe('Yesterday');
    expect(formatDate(new Date(2025, 0, 2).getTime(), now)).toContain('2025');
  });
});

describe('import and export', () => {
  const file = (path: string, content: string | Uint8Array<ArrayBuffer>, type = '') => {
    const result = new File([content], path.split('/').at(-1) ?? '', { type, lastModified: 1e12 });
    Object.defineProperty(result, 'webkitRelativePath', { value: path.includes('/') ? path : '' });
    // jsdom has no arrayBuffer() on files.
    result.arrayBuffer ??= async () => strToU8(String(content)).buffer as ArrayBuffer;
    return result;
  };

  it('reads files, folders and archives and skips the rest', async () => {
    const zip = zipSync({
      'Vault/note.md': strToU8('zipped'),
      'Vault/.obsidian/x.md': strToU8('no'),
      '__MACOSX/Vault/note.md': strToU8('no'),
      'Vault/image.png': strToU8('no'),
    }) as Uint8Array<ArrayBuffer>;
    const archive = file('a.zip', zip);
    archive.arrayBuffer = async () => zip.slice().buffer;
    const { files, skipped } = await readFiles([
      file('one.md', '\uFEFFtext\r\nmore'),
      file('Dir/Sub/two.txt', 'x'),
      file('photo.jpg', 'x'),
      file('.git/x.md', 'x'),
      archive,
    ]);
    expect(files.map(({ path }) => path)).toEqual(['one.md', 'Dir/Sub/two.txt', 'Vault/note.md']);
    expect(skipped).toBe(1);

    library.createFolder('dir');
    const ids = importNotes(library, files);
    const [one, two] = ids.map((id) => library.notes.get(id));
    expect(one).toMatchObject({
      title: 'one',
      content: 'text\nmore',
      folderId: null,
      updatedAt: 1e12,
    });
    expect(folderPath(library.folders, two?.folderId ?? null)).toEqual(['dir', 'Sub']);
  });

  it('understands file names from macOS', () => {
    const data = strToU8('text');
    const [id] = importNotes(library, [{ path: 'Cafe\u0301.md', data, modifiedAt: 1e12 }]);
    expect(library.notes.get(id ?? '')?.title).toBe('Café');
  });

  it('writes every note to a file of its own', async () => {
    const folder = library.createFolder('A/B: plans');
    add('Same', '1', { folderId: folder.id });
    add('same', '2', { folderId: folder.id });
    add('', '3');
    library.trash(add('Trash', '4').id);
    const { notes } = library.getSnapshot();
    const files = unzipSync(await buildArchive(notes, library.folders));
    expect(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strFromU8(v)]))).toEqual({
      'A-B- plans/Same.md': '1',
      'A-B- plans/same (2).md': '2',
      'Untitled.md': '3',
    });
  });

  it('brings everything back that was exported', async () => {
    const folder = library.createFolder('Travel');
    // Zip archives only know even seconds.
    const updatedAt = new Date(2024, 4, 6, 7, 8, 10).getTime();
    add('Kyoto', '# Kyoto\n\nüñí', { folderId: folder.id, updatedAt });
    const data = await buildArchive(library.getSnapshot().notes, library.folders);
    const archive = file('x.zip', data as Uint8Array<ArrayBuffer>);
    archive.arrayBuffer = async () => data.slice().buffer as ArrayBuffer;
    const { files } = await readFiles([archive]);
    const [id] = importNotes(library, files);
    expect(library.notes.get(id ?? '')).toMatchObject({
      title: 'Kyoto',
      content: '# Kyoto\n\nüñí',
      folderId: folder.id,
      updatedAt,
    });
  });
});

describe('links between notes', () => {
  const find = (path: string, from: string | null = null) => {
    const item = findTarget(library, path, from);
    return item && !isAttachment(item) ? item.content : undefined;
  };

  it('follows relative paths, like other Markdown apps', () => {
    const work = library.createFolder('Work');
    const plans = library.createFolder('Plans', work.id);
    add('Todo', 'top');
    add('Todo', 'work', { folderId: work.id });
    add('Next year', 'plans', { folderId: plans.id });
    expect(find('Todo.md')).toBe('top');
    expect(find('Todo.md', work.id)).toBe('work');
    expect(find('../Todo.md', plans.id)).toBe('work');
    expect(find('/Work/Todo.md', plans.id)).toBe('work');
    expect(find('Work/Plans/Next%20year.md')).toBe('plans');
    expect(find('./work/plans/next year')).toBe('plans');
    expect(find('Todo.md#part', work.id)).toBe('work');
  });

  it('finds a note that was moved, or the closest one with that name', () => {
    const work = library.createFolder('Work');
    const clients = library.createFolder('Clients', work.id);
    add('Unique', 'here', { folderId: work.id });
    expect(find('Unique.md')).toBe('here');
    add('Twice', 'a', { folderId: clients.id });
    add('Twice', 'b', { folderId: library.createFolder('Home').id });
    expect(find('Twice.md')).toBe('b');
    expect(find('Twice.md', work.id)).toBe('a');
  });

  it('ignores the trash and survives broken addresses', () => {
    library.trash(add('Gone', 'x').id);
    add('100% sure', 'y');
    expect(find('Gone.md')).toBeUndefined();
    expect(find('100% sure.md')).toBe('y');
    expect(find('')).toBeUndefined();
  });
});
