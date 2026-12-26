import { IDBFactory } from 'fake-indexeddb';
import { strToU8 } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { addFiles, markdownFor } from '@/app/files.ts';
import {
  correctLinks,
  headingOptions,
  keepLinks,
  linkOptions,
  linkTo,
  notesWithLinkTo,
} from '@/app/links.ts';
import { surroundingsOf } from '@/app/media.ts';
import { provideServices } from '@/app/services.ts';
import { uniqueName } from '@/library/attachments.ts';
import { Library } from '@/library/library.ts';
import type { Attachment, Id, Item, Note, SyncedItem } from '@/library/types.ts';
import type { SyncController } from '@/sync/controller.ts';

let library: Library;

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  library = await Library.open();
  provideServices({ library, sync: {} as SyncController });
});

const add = (title: string, content = '', folderId: Id | null = null): Note =>
  library.createNote({ title, content, folderId, updatedAt: 1000 });
const addFile = async (title: string, folderId: Id | null = null): Promise<Attachment> => {
  const data = strToU8(title).buffer as ArrayBuffer;
  const [file] = await library.addFiles([{ title, type: '', data, folderId }]);
  if (!file) throw new Error('No file was added');
  return file;
};
const text = ({ id }: Note) => library.notes.get(id)?.content;

describe('links follow', () => {
  it('a new title, however they are written', () => {
    const plan = add('Plan');
    const other = add(
      'Other',
      [
        '[[Plan]], [[plan|the plan]], ![[Plan#A part]] and [[Plan.md]]',
        '[a](Plan.md), [b](./Plan.md#part "Title"), [c](<Plan.md>), [d](/Plan.md) and [e](Plan)',
        '<a href="Plan.md">f</a>',
        '',
        '[g]: Plan.md',
      ].join('\n'),
    );
    const change = keepLinks(() => library.setTitle(plan.id, 'New (& better) plan'));
    expect(text(other)).toBe(
      [
        '[[New (& better) plan]], [[New (& better) plan|the plan]], ![[New (& better) plan#A part]] and [[New (& better) plan.md]]',
        '[a](New%20%28&%20better%29%20plan.md), [b](./New%20%28&%20better%29%20plan.md#part "Title"), [c](<New (& better) plan.md>), [d](/New%20%28&%20better%29%20plan.md) and [e](New%20%28&%20better%29%20plan)',
        '<a href="New%20%28&amp;%20better%29%20plan.md">f</a>',
        '',
        '[g]: New%20%28&%20better%29%20plan.md',
      ].join('\n'),
    );
    expect(change).toContain('1 note');
    // Nobody has edited it.
    expect(library.notes.get(other.id)?.updatedAt).toBe(1000);
  });

  it('a note into another folder, and its own links as well', async () => {
    const work = library.createFolder('Work');
    const archive = library.createFolder('Archive');
    const cat = await addFile('cat.png', work.id);
    const plan = add('Plan', '![](cat.png) [other](Other.md) [[Other]]', work.id);
    const other = add('Other', '[plan](Plan.md) [[Plan]] [[Work/Plan]]', work.id);
    keepLinks(() => library.move(plan.id, archive.id));
    expect(text(plan)).toBe('![](../Work/cat.png) [other](../Work/Other.md) [[Other]]');
    expect(text(other)).toBe('[plan](../Archive/Plan.md) [[Plan]] [[Archive/Plan]]');
    keepLinks(() => library.move(cat.id, null));
    expect(text(plan)).toBe('![](../cat.png) [other](../Work/Other.md) [[Other]]');
  });

  it('a folder that gets another name or place', async () => {
    const work = library.createFolder('Work');
    const pictures = library.createFolder('Pictures', work.id);
    await addFile('cat.png', pictures.id);
    const inside = add('Inside', '![](Pictures/cat.png)', work.id);
    const outside = add('Outside', '![](Work/Pictures/cat.png) ![[cat.png]]');
    keepLinks(() => library.renameFolder(work.id, 'My work'));
    expect(text(inside)).toBe('![](Pictures/cat.png)');
    expect(text(outside)).toBe('![](My%20work/Pictures/cat.png) ![[cat.png]]');
    keepLinks(() => library.moveFolder(pictures.id, null));
    expect(text(inside)).toBe('![](../Pictures/cat.png)');
    expect(text(outside)).toBe('![](Pictures/cat.png) ![[cat.png]]');
  });

  it('nothing but what they lead to', () => {
    const plan = add('Plan');
    const before = [
      '`[[Plan]]` and \\[[Plan]] and [[Missing]] and [web](https://example.com/Plan.md)',
      '',
      '    [[Plan]] in indented code',
      '',
      '```',
      '[[Plan]]',
      '```',
      'Plan',
    ].join('\n');
    const other = add('Other', before);
    expect(keepLinks(() => library.setTitle(plan.id, 'Next'))).toBeNull();
    expect(text(other)).toBe(before);
  });

  it('the note itself when another one gets the same name', () => {
    const work = library.createFolder('Work');
    const old = library.createFolder('Old');
    const plan = add('Plan', '', old.id);
    const other = add('Other', '[[Plan]]', work.id);
    const second = add('Second', '', work.id);
    keepLinks(() => library.setTitle(second.id, 'Plan'));
    expect(text(other)).toBe('[[Old/Plan]]');
    expect([...notesWithLinkTo(plan.id)].map(({ title }) => title)).toEqual(['Other']);
    expect(notesWithLinkTo(second.id)).toEqual([]);
  });

  it('to names that can’t stand in double brackets', () => {
    const plan = add('Plan');
    const other = add('Other', '[[Plan]] [[Plan#Part|my plan]] ![[Plan]]');
    keepLinks(() => library.setTitle(plan.id, 'Plan [draft] #2'));
    expect(text(other)).toBe(
      '[Plan \\[draft\\] #2](Plan%20%5Bdraft%5D%20%232.md) [my plan](Plan%20%5Bdraft%5D%20%232.md#Part) ![](Plan%20%5Bdraft%5D%20%232.md)',
    );
    expect(notesWithLinkTo(plan.id).map(({ id }) => id)).toEqual([other.id]);
  });

  it('and come back when a change is undone', () => {
    const work = library.createFolder('Work');
    const plan = add('Plan', '[[Other]]');
    const before = '[a](Plan.md) [[Plan]] <img src="Plan.md">';
    const other = add('Other', before);
    keepLinks(() => library.move(plan.id, work.id));
    expect(text(other)).not.toBe(before);
    keepLinks(() => library.move(plan.id, null));
    expect(text(other)).toBe(before);
  });

  it('from notes outside the trash only', () => {
    const plan = add('Plan');
    const other = add('Other', '[[Plan]]');
    library.trash(other.id);
    const before = library.places;
    library.setTitle(plan.id, 'Next');
    expect(correctLinks(library, before)).toBe(0);
    expect(text(other)).toBe('[[Plan]]');
  });
});

describe('links in a file from elsewhere in Drive', () => {
  /** Only what matters here. */
  const putElsewhere = (item: Item) =>
    library.putItem({ ...item, synced: { isOutside: true } as SyncedItem });
  const content = [
    '![](../images/cat.png) [guide](docs/Guide.md#start) [[Guide]] [[docs/Guide|here]]',
    '[plain](./docs/Guide.txt) [missing](docs/Nothing.md)',
  ].join('\n');

  it('stay as the programs around it need them, wherever NoteSync shows things', async () => {
    const work = library.createFolder('Work');
    const cat = await addFile('cat.png', work.id);
    const guide = add('Guide', '', work.id);
    const readme = add('README', content, work.id);
    const own = add('Own', '[readme](README.md)', work.id);
    putElsewhere(readme);
    keepLinks(() => library.move(readme.id, null));
    keepLinks(() => library.move(guide.id, null));
    keepLinks(() => library.move(cat.id, null));
    keepLinks(() => library.renameFolder(work.id, 'Office'));
    expect(text(readme)).toBe(content);
    // This one is only read in here.
    expect(text(own)).toBe('[readme](../README.md)');
  });

  it('follow the new name of a file, because it gets that in Drive as well', async () => {
    const cat = await addFile('cat.png');
    const guide = add('Guide');
    const readme = add('README', content);
    for (const item of [cat, guide, readme]) putElsewhere(item);
    keepLinks(() => library.setTitle(cat.id, 'black cat.png'));
    keepLinks(() => library.setTitle(guide.id, 'First steps'));
    expect(text(readme)).toBe(
      [
        '![](../images/black%20cat.png) [guide](docs/First%20steps.md#start) [[First steps]] [[docs/First steps|here]]',
        '[plain](./docs/First%20steps.txt) [missing](docs/Nothing.md)',
      ].join('\n'),
    );
  });
});

describe('new links', () => {
  it('name the folder only if it takes one', () => {
    const [work, home] = [library.createFolder('Work'), library.createFolder('Home')];
    const plan = add('Plan', '', work.id);
    expect(linkTo(plan, null)).toBe('[[Plan]]');
    const twin = add('Plan', '', home.id);
    expect(linkTo(plan, work.id)).toBe('[[Plan]]');
    expect(linkTo(twin, work.id)).toBe('[[Home/Plan]]');
    expect(linkTo(twin, home.id, 'A part', true)).toBe('![[Plan#A part]]');
  });

  it('are ordinary ones for names that can’t stand in double brackets', () => {
    const work = library.createFolder('Work');
    const note = add('C# [1]', '', work.id);
    expect(linkTo(note, null)).toBe('[C# \\[1\\]](./Work/C%23%20%5B1%5D.md)');
    expect(linkTo(note, work.id)).toBe('[C# \\[1\\]](./C%23%20%5B1%5D.md)');
    expect(linkTo(add('a/b'), work.id)).toBe('[[a-b]]');
    expect(linkTo(add('What?'), null)).toBe('[[What?]]');
  });

  it('are offered for all notes and files, the latest first', async () => {
    const work = library.createFolder('Work');
    const from = add('From', '# My own [part]\n');
    library.putItem({ ...add('Old', '', work.id), updatedAt: 10 });
    library.putItem({ ...add('New', '## One\n\n### Two | three\n\n## One\n'), updatedAt: 20 });
    library.trash(add('Trash').id);
    add('');
    await addFile('cat.png');
    const labels = (isEmbed: boolean) => linkOptions(from.id, isEmbed).map(({ label }) => label);
    expect(labels(false)).toEqual(['New', 'Old', 'cat.png']);
    expect(labels(true)).toEqual(['cat.png', 'New', 'Old']);
    expect(linkOptions(from.id, false)[1]).toEqual({
      label: 'Old',
      detail: 'Work',
      text: '[[Old]]',
    });
    expect(headingOptions(from.id, 'new', false).map(({ text }) => text)).toEqual([
      '[[New#One]]',
      '[[New#Two  three]]',
    ]);
    expect(headingOptions(from.id, '', false)).toEqual([
      { label: 'My own part', text: '[[#My own part]]' },
    ]);
    expect(headingOptions(from.id, 'Nothing', false)).toEqual([]);
  });

  it('lead to what is in a note now, not to what was in it before', () => {
    const [from, target] = [add('From'), add('Target', 'old')];
    const { find } = surroundingsOf(from.id);
    expect(find('Target.md')).toMatchObject({ content: 'old' });
    library.setContent(target.id, '# New\n');
    expect(find('Target.md')).toMatchObject({ content: '# New\n' });
    expect(headingOptions(from.id, 'Target', false)).toHaveLength(1);
    library.trash(target.id);
    expect(find('Target.md')).toBeNull();
  });
});

describe('files that are added', () => {
  const file = (name: string, content = name, type = '') => new File([content], name, { type });

  it('go to one folder and keep their names apart', async () => {
    const [first] = await addFiles([file('cat.png')]);
    const [second, third] = await addFiles([file('cat.png', 'b'), file('CAT.png', 'c')]);
    const folder = library.folders.get(first?.folderId ?? '');
    expect(folder?.name).toBe('Attachments');
    expect([first, second, third].map((added) => added?.title)).toEqual([
      'cat.png',
      'cat (2).png',
      'CAT (3).png',
    ]);
    expect(second?.folderId).toBe(folder?.id);
    expect(library.folders.size).toBe(1);
  });

  it('are not stored twice', async () => {
    const [first] = await addFiles([file('cat.png')]);
    const [again] = await addFiles([file('copy.png', 'cat.png')]);
    expect(again?.id).toBe(first?.id);
    library.trash(first?.id ?? '');
    const [fresh] = await addFiles([file('cat.png')]);
    expect(fresh?.id).not.toBe(first?.id);
  });

  it('get a name if they have none, as with screenshots', async () => {
    const [shot] = await addFiles([file('image.png', 'x', 'image/png')]);
    expect(shot?.title).toMatch(/^image-\d{4}-\d\d-\d\d-\d{6}\.png$/);
    const [blob] = await addFiles([file('', 'y', 'image/jpeg')]);
    expect(blob?.title).toMatch(/\.jpg$/);
  });

  it('are shown in the text or linked, depending on what they are', async () => {
    const work = library.createFolder('Work');
    const [cat, song, plan] = await addFiles([
      file('my cat.png'),
      file('song.mp3'),
      file('plan [1].pdf'),
    ]);
    const show = (added: Attachment | undefined, from: Id | null = null) =>
      added && markdownFor(added, from);
    expect(show(cat)).toEqual({ text: '![](Attachments/my%20cat.png)', isShown: true });
    expect(show(song, work.id)).toEqual({ text: '![](../Attachments/song.mp3)', isShown: true });
    expect(show(plan)).toEqual({
      text: '[plan \\[1\\].pdf](./Attachments/plan%20%5B1%5D.pdf)',
      isShown: false,
    });
  });

  it('are numbered before the ending', () => {
    const taken = new Set(['a.tar.gz', 'b', 'c.txt', 'c (2).txt']);
    const next = (name: string) => uniqueName(name, (other) => taken.has(other));
    expect(next('a.tar.gz')).toBe('a.tar (2).gz');
    expect(next('b')).toBe('b (2)');
    expect(next('c.txt')).toBe('c (3).txt');
    expect(next('d.txt')).toBe('d.txt');
  });
});
