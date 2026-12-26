import { IDBFactory } from 'fake-indexeddb';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { exportLibrary } from '@/app/export.ts';
import { LARGEST_FILE } from '@/app/files.ts';
import {
  type Collection,
  collectDropped,
  collectFiles,
  hasFolder,
  type Imported,
  importCollection,
  undoImport,
} from '@/app/import.ts';
import { Library } from '@/library/library.ts';
import { type Id, isAttachment } from '@/library/types.ts';

type Bytes = Uint8Array<ArrayBuffer>;

const bytes = (text: string) => strToU8(text) as Bytes;
const AT = new Date(2024, 4, 6, 7, 8, 11).getTime();

let library: Library;

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  library = await Library.open();
});

const fileAt = (path: string, content: string | Bytes = path, lastModified = AT) => {
  const file = new File([content], path.split('/').at(-1) ?? '', { lastModified });
  // Browsers only fill this in for files in a folder that was picked.
  Object.defineProperty(file, 'webkitRelativePath', { value: path.includes('/') ? path : '' });
  return file;
};

const zipOf = (files: Record<string, string | Bytes>) =>
  zipSync(
    Object.fromEntries(
      Object.entries(files).map(([path, content]) => [
        path,
        typeof content === 'string' ? bytes(content) : content,
      ]),
    ),
  ) as Bytes;

const collectionOf = (files: Record<string, string | Bytes>): Promise<Collection> =>
  collectFiles(Object.entries(files).map(([path, content]) => fileAt(path, content)));

const importAll = async (files: Record<string, string | Bytes>, into: Id | null = null) =>
  importCollection(library, await collectionOf(files), { into });

const loadHere = async (file: Parameters<Library['readData']>[0]) =>
  (await library.readData(file)) ?? Promise.reject(new Error('Only Drive has it'));

/** Everything outside the trash, by path. */
async function everything(): Promise<Record<string, string>> {
  const all: Record<string, string> = {};
  for (const item of library.items()) {
    if (item.trashedAt !== null) continue;
    const path = library.places.pathOf(item);
    expect(all[path]).toBeUndefined();
    all[path] = isAttachment(item) ? strFromU8(new Uint8Array(await loadHere(item))) : item.content;
  }
  return all;
}

const folderNames = () => library.getSnapshot().folders.map(({ name }) => name);

async function exported(): Promise<Record<string, string>> {
  const { archive } = await exportLibrary(library, loadHere);
  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  // Nothing may get lost here, not even the mark that some files start with.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  return Object.fromEntries(
    Object.entries(files).map(([path, data]) => [path, decoder.decode(data)]),
  );
}

describe('what someone picks', () => {
  const pathsOf = ({ files }: Collection) => files.map(({ path }) => path);

  it('can be files, folders and archives', async () => {
    const found = await collectFiles([
      fileAt('one.md'),
      fileAt('Vault/Sub/two.png'),
      fileAt('x.zip', zipOf({ 'three.md': 'zipped', 'Pictures/four.png': '', 'Empty/': '' })),
    ]);
    expect(pathsOf(found)).toEqual([
      'one.md',
      'Vault/Sub/two.png',
      'three.md',
      'Pictures/four.png',
    ]);
    expect(found.folders).toEqual(['Empty/']);
    expect(strFromU8((await found.files[2]?.read()) as Bytes)).toBe('zipped');
  });

  it('comes without what apps and systems keep for themselves', async () => {
    const hidden = ['.obsidian/app.json', '.trash/old.md', 'Sub/.git/x.md', '.DS_Store'];
    const others = ['desktop.ini', 'Sub/Thumbs.db', 'Icon\r'];
    const all = [...hidden, ...others].map((path) => `Vault/${path}`);
    const zip = zipOf({ '__MACOSX/Vault/._a.md': '', 'Vault/a.md': '', 'Vault/.obsidian/': '' });
    const found = await collectFiles([...all.map((path) => fileAt(path)), fileAt('x.zip', zip)]);
    expect(pathsOf(found)).toEqual(['Vault/a.md']);
    expect(found.folders).toEqual([]);
  });

  it('says which archives are broken, and leaves alone those in a folder', async () => {
    const found = await collectFiles([fileAt('broken.zip', 'x'), fileAt('Vault/data.zip', 'x')]);
    expect(found.unreadable).toEqual(['broken.zip']);
    expect(pathsOf(found)).toEqual(['Vault/data.zip']);
  });

  it('can be folders that were dropped, too', async () => {
    const entry = (path: string, inside?: unknown[]) => {
      let rest = inside ?? [];
      return {
        fullPath: `/${path}`,
        isDirectory: Boolean(inside),
        file: (done: (file: File) => void, fail: (error: Error) => void) =>
          path.includes('locked') ? fail(new Error('No')) : done(fileAt(path)),
        createReader: () => ({
          // Two at a time, as if there were hundreds.
          readEntries: (done: (some: unknown[]) => void) => {
            done(rest.slice(0, 2));
            rest = rest.slice(2);
          },
        }),
      };
    };
    const never = () => {
      throw new Error('Nobody has to look in there');
    };
    const vault = entry('Vault', [
      entry('Vault/a.md'),
      entry('Vault/locked.md'),
      entry('Vault/Empty', []),
      entry('Vault/Sub', [entry('Vault/Sub/b.png')]),
      { ...entry('Vault/.git', []), createReader: never },
    ]);
    const drop = (...entries: unknown[]) =>
      ({
        items: entries.map((each) => ({ webkitGetAsEntry: () => each })),
        files: [fileAt('loose.md')],
      }) as unknown as DataTransfer;

    expect(hasFolder(drop(vault))).toBe(true);
    const found = await collectDropped(drop(vault, null));
    expect(pathsOf(found)).toEqual(['Vault/a.md', 'Vault/Sub/b.png']);
    expect(found.folders).toEqual(['Vault', 'Vault/Empty', 'Vault/Sub']);
    expect(found.unreadable).toEqual(['Vault/locked.md']);

    const file = drop(entry('loose.md'), null);
    expect(hasFolder(file)).toBe(false);
    expect(pathsOf(await collectDropped(file))).toEqual(['loose.md']);
  });
});

describe('import', () => {
  it('brings in everything, in its place', async () => {
    const { home, added, ids } = await importAll({
      'Vault/Index.md': '# Index',
      'Vault/Work/Plan.markdown': 'plan',
      'Vault/Pictures/cat.png': 'cat',
      'Vault/licence.txt': 'free',
    });
    expect(await everything()).toEqual({
      'Vault/Index.md': '# Index',
      'Vault/Work/Plan.md': 'plan',
      'Vault/Pictures/cat.png': 'cat',
      'Vault/licence.txt': 'free',
    });
    expect(library.folders.get(home ?? '')?.name).toBe('Vault');
    expect(added).toHaveLength(4);
    expect(ids.map((id) => library.item(id ?? '')?.title)).toEqual([
      'Index',
      'Plan',
      'cat.png',
      'licence.txt',
    ]);
    for (const item of library.items()) {
      expect(item).toMatchObject({ createdAt: AT, updatedAt: AT });
    }
    expect([...library.files.values()].find(({ title }) => title === 'cat.png')).toMatchObject({
      type: 'image/png',
      size: 3,
    });
    // It is stored, not only in memory.
    const again = await Library.open();
    expect([again.notes.size, again.files.size, again.folders.size]).toEqual([2, 2, 3]);
  });

  it('takes text files for notes, unless they came with Markdown', async () => {
    const files = [
      fileAt('loose.txt'),
      fileAt('loose.md'),
      fileAt('Texts/a.txt'),
      fileAt('Vault/b.txt'),
      fileAt('Vault/b.md'),
      fileAt('x.zip', zipOf({ 'c.txt': 'c' })),
    ];
    await importCollection(library, await collectFiles(files));
    expect(Object.keys(await everything()).sort()).toEqual([
      'Texts/a.md',
      'Vault/b.md',
      'Vault/b.txt',
      'c.md',
      'loose (2).md',
      'loose.md',
    ]);
  });

  it('goes to the folder that is open, and uses folders that are there', async () => {
    const work = library.createFolder('Work').id;
    library.createFolder('PICTURES', work);
    const { home } = await importAll({ 'a.md': 'a', 'pictures/b.png': 'b' }, work);
    expect(Object.keys(await everything())).toEqual(['Work/a.md', 'Work/PICTURES/b.png']);
    expect(home).toBeNull();
    expect(folderNames()).toHaveLength(2);
  });

  it('understands every kind of text', async () => {
    const utf16 = (text: string, isBig: boolean) => {
      const data = new DataView(new ArrayBuffer(2 * text.length));
      for (let i = 0; i < text.length; i++) data.setUint16(2 * i, text.charCodeAt(i), !isBig);
      return new Uint8Array(data.buffer);
    };
    await importAll({
      'mark.md': '\uFEFFgrün',
      'lines.md': 'a\r\nb\rc\n',
      'little.md': utf16('\uFEFFgrün', false),
      'big.md': utf16('\uFEFFgrün', true),
      'windows.md': new Uint8Array([0x67, 0x72, 0xfc, 0x6e, 0x20, 0x80]),
      'empty.md': '',
    });
    // Node.js 22 takes this encoding for a similar one without this character. Browsers don't.
    const euro = new TextDecoder('windows-1252').decode(new Uint8Array([0x80]));
    expect(await everything()).toEqual({
      'mark.md': 'grün',
      'lines.md': 'a\nb\nc\n',
      'little.md': 'grün',
      'big.md': 'grün',
      'windows.md': `grün ${euro}`,
      'empty.md': '',
    });
  });

  it('understands file names from macOS', async () => {
    const screenshot = 'Screenshot 2024-05-06 at 7.08.11\u202fAM.png';
    await importAll({ 'Cafe\u0301.md': `![[${screenshot}]]`, [screenshot]: 'x' });
    expect(Object.keys(await everything()).sort()).toEqual(['Café.md', screenshot]);
    expect(library.places.locate(screenshot, null)?.isExact).toBe(true);
    expect(library.places.locate(screenshot.replace('\u202f', ' '), null)).not.toBeNull();
  });

  it('never brings in the same thing twice', async () => {
    const vault = { 'Vault/a.md': '[[b]]', 'Vault/b.md': 'b', 'Vault/Pictures/c.png': 'c' };
    await importAll(vault);
    const before = await everything();
    const { added, addedFolders, known, ids } = await importAll(vault);
    expect([added, addedFolders, known]).toEqual([[], [], 3]);
    expect(ids).not.toContain(null);
    expect(await everything()).toEqual(before);

    // Next to a note that has changed since, the old one is new again.
    const note = [...library.notes.values()].find(({ title }) => title === 'b');
    library.setContent(note?.id ?? '', 'better');
    expect((await importAll(vault)).added).toHaveLength(1);
    expect(await everything()).toEqual({
      ...before,
      'Vault/b.md': 'better',
      'Vault/b (2).md': 'b',
    });
  });

  it('keeps links right if something has to get another name', async () => {
    library.createNote({ title: 'Plan', content: 'another plan' });
    const [cat] = await library.addFiles([
      { title: 'cat.png', type: 'image/png', data: bytes('another cat').buffer },
    ]);
    await importAll({
      'Index.md':
        '[[Plan]], [[Plan|mine]], [x](Plan.md), ![](cat.png), ![[cat.png|100]], `[[Plan]]`',
      'Plan.md': 'back to [[Index]]',
      'cat.png': 'cat',
    });
    expect(await everything()).toEqual({
      'Plan.md': 'another plan',
      'cat.png': 'another cat',
      'Index.md':
        '[[Plan (2)]], [[Plan (2)|mine]], [x](Plan%20%282%29.md), ![](cat%20%282%29.png), ![[cat (2).png|100]], `[[Plan]]`',
      'Plan (2).md': 'back to [[Index]]',
      'cat (2).png': 'cat',
    });
    expect(cat?.title).toBe('cat.png');
  });

  it('keeps links inside of the collection', async () => {
    library.createNote({ title: 'Plan', content: 'another plan' });
    await importAll({
      'Vault/Index.md': '[[Plan]] and [[Work/Plan]] and [[Nothing]] and [x](Work/Plan.md)',
      'Vault/Work/Plan.md': 'the plan',
    });
    const index = [...library.notes.values()].find(({ title }) => title === 'Index');
    // Without a folder it would lead to the note at the top.
    expect(index?.content).toBe(
      '[[Vault/Work/Plan]] and [[Work/Plan]] and [[Nothing]] and [x](Work/Plan.md)',
    );
  });

  it('says what it had to leave out', async () => {
    const collection = await collectionOf({ 'a.md': 'a [[b]]', 'b.md': 'b', 'c.mp4': 'c' });
    const [, b, c] = collection.files;
    if (!b || !c) throw new Error('Nothing there');
    b.read = () => Promise.reject(new Error('In use by another program'));
    c.size = LARGEST_FILE + 1;
    const { ids, tooLarge, unreadable } = await importCollection(library, collection);
    expect(await everything()).toEqual({ 'a.md': 'a [[b]]' });
    expect([tooLarge, unreadable]).toEqual([['c.mp4'], ['b.md']]);
    expect(ids.map((id) => id !== null)).toEqual([true, false, false]);
  });

  it('leaves nothing behind when it is stopped or fails', async () => {
    const pictures = library.createFolder('Pictures').id;
    library.createNote({ title: 'Mine', folderId: pictures });
    const before = await everything();
    const vault = Object.fromEntries(
      Array.from({ length: 120 }, (_, i) => [`Pictures/${i % 7}/${i}.png`, `picture ${i}`]),
    );
    const controller = new AbortController();
    const shares: number[] = [];
    const report = (share: number) => {
      shares.push(share);
      expect(library.files.size).toBe(shares.length * 50);
      if (shares.length === 2) controller.abort();
    };
    const collection = await collectionOf({ ...vault, 'Pictures/note.md': 'text' });
    await expect(
      importCollection(library, collection, { report, signal: controller.signal }),
    ).rejects.toThrow();
    expect(shares).toHaveLength(2);
    expect(shares[1]).toBeCloseTo(100 / 121, 1);
    expect(await everything()).toEqual(before);
    expect(folderNames()).toEqual(['Pictures']);

    const { addFiles } = library;
    let calls = 0;
    library.addFiles = (files) =>
      ++calls < 2 ? addFiles.call(library, files) : Promise.reject(new Error('Disk full'));
    await expect(importCollection(library, collection)).rejects.toThrow('Disk full');
    library.addFiles = addFiles;
    expect(await everything()).toEqual(before);
    await library.flush();
    const again = await Library.open();
    expect([again.notes.size, again.files.size, again.folders.size]).toEqual([1, 0, 1]);
  });

  it('can be undone', async () => {
    const vault = { 'Vault/a.md': 'a', 'Vault/Deep/Er/b.png': 'b', 'Vault/Other/c.md': 'c' };
    const imported: Imported = await importAll(vault);
    const other = [...library.folders.values()].find(({ name }) => name === 'Other');
    library.createNote({ title: 'New', content: 'since then', folderId: other?.id ?? null });
    undoImport(library, imported);
    expect(await everything()).toEqual({ 'Vault/Other/New.md': 'since then' });
    expect(folderNames().sort()).toEqual(['Other', 'Vault']);
    expect(library.items().filter(({ trashedAt }) => trashedAt !== null)).toHaveLength(3);
  });

  it('is quick', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 5000 }, (_, i) => [
        `Vault/Folder ${i % 100}/Note ${i}.md`,
        `# Note ${i}\n\n[[Note ${(i * 7) % 5000}]] and [x](../Folder%20${(i + 1) % 100}/Note%20${i + 1}.md)`,
      ]),
    );
    const collection = await collectionOf(files);
    const start = performance.now();
    const { added } = await importCollection(library, collection);
    expect(added).toHaveLength(5000);
    expect(performance.now() - start).toBeLessThan(10_000);
    const texts = new Set([...library.notes.values()].map(({ content }) => content));
    expect(texts).toEqual(new Set(Object.values(files)));
  });
});

describe('export', () => {
  const addNote = (title: string, content: string, folderId: Id | null = null) =>
    library.createNote({ title, content, folderId });

  it('gives everything a file of its own', async () => {
    const plans = library.createFolder('A/B: plans').id;
    library.createFolder('Empty', plans);
    addNote('Same', '1', plans);
    addNote('same', '2', plans);
    addNote('', '3');
    addNote('Empty', '4', plans);
    library.trash(addNote('Trash', '5').id);
    const data = (text: string) => bytes(text).buffer;
    await library.addFiles([
      { title: 'cat.png', type: 'image/png', data: data('cat') },
      { title: 'CAT.png', type: 'image/png', data: data('another cat') },
      // Nothing can have the name of a folder that is next to it.
      { title: 'empty', type: '', data: data('6'), folderId: plans },
    ]);
    expect(await exported()).toEqual({
      'A-B- plans/Same.md': '1',
      'A-B- plans/same (2).md': '2',
      'A-B- plans/Empty.md': '4',
      'A-B- plans/empty (2)': '6',
      'A-B- plans/Empty/': '',
      'Untitled.md': '3',
      'cat.png': 'cat',
      'CAT (2).png': 'another cat',
    });
  });

  it('changes links only where names had to change', async () => {
    const folder = library.createFolder('Why?').id;
    addNote('What?', '[[Index]] ![](../cat.png)', folder);
    addNote(
      'Index',
      '[[What?]] [[Why?/What?#Then|so]] [x](./Why%3F/What%3F.md) [[Gone?]] [[Other]]',
    );
    addNote('Other', 'text  \n[[Index]]\t');
    expect(await exported()).toEqual({
      'Why-/What-.md': '[[Index]] ![](../cat.png)',
      'Index.md': '[[What-]] [[Why-/What-#Then|so]] [x](./Why-/What-.md) [[Gone?]] [[Other]]',
      'Other.md': 'text  \n[[Index]]\t',
    });
  });

  it('says what only Google Drive has', async () => {
    addNote('a', 'a');
    const [cat] = await library.addFiles([
      { title: 'cat.png', type: 'image/png', data: bytes('cat').buffer },
    ]);
    const { archive, missing } = await exportLibrary(library, () =>
      Promise.reject(new Error('Offline')),
    );
    expect(missing).toEqual([cat?.title]);
    expect(Object.keys(unzipSync(new Uint8Array(await archive.arrayBuffer())))).toEqual(['a.md']);
  });
});

it('brings a collection in and out unharmed', async () => {
  const vault = {
    'Vault/Index.md': [
      '---',
      'title: "Index"',
      'tags: [a, b]',
      'aliases:   [Start]',
      '---',
      '# Index\t ',
      '',
      '[[Projects/Plan]] [[Plan]] [[plan|small]] [[Projects/Plan#Next steps]] [[#Index]]',
      '[x](Projects/Plan.md) [x](<Projects/Plan.md>) [y](Projects/Plan.md#next-steps "title")',
      '![[cat 1.png]] ![[cat 1.png|300]] ![](Attachments/cat%201.png) ![](<Attachments/cat 1.png>)',
      '![[Screenshot at 7.08.11\u202fAM.png]] ![[report.pdf#page=3]]',
      '',
      '> [!note]- Callout',
      '> with ==marks== and %%a comment%% ^block-id',
      '',
      '    code [[Plan]]',
      '',
      '',
      '* list',
      '+ list',
    ].join('\n'),
    'Vault/Projects/Plan.md': 'Back to [[Index]] or [Index](../Index.md)\n\n\n',
    'Vault/Projects/Meine  Notiz.md': 'two spaces [[Meine  Notiz]]',
    'Vault/Projects/Drawing.excalidraw.md': '```json\n{"a": [1, 2]}\n```',
    'Vault/Projects/Version 1.2.md': '',
    'Vault/Projects/Überblick – 日本語 🎉.md': '[[Überblick – 日本語 🎉]]',
    'Vault/Attachments/cat 1.png': '\u0000\u0001binary',
    'Vault/Attachments/Screenshot at 7.08.11\u202fAM.png': 'x',
    'Vault/Attachments/report.pdf': 'pdf',
    'Vault/Attachments/list.csv': 'a,b\r\n1,2\r\n',
    'Vault/Attachments/words.txt': '\uFEFFwords\r\n',
    'Vault/Attachments/LICENSE': 'none',
    'Vault/Attachments/archive.zip': 'not even a zip',
    'Vault/Board.canvas': '{"nodes": []}',
    'Vault/Empty/': '',
  };
  library.createNote({ title: 'Mine', content: '[[Mine]]' });
  const { added } = await importCollection(
    library,
    await collectFiles([fileAt('v.zip', zipOf(vault))]),
  );
  expect(added).toHaveLength(Object.keys(vault).length - 1);
  expect(await exported()).toEqual({ ...vault, 'Mine.md': '[[Mine]]' });
});
