import { createHash } from 'node:crypto';
import { describe, expect } from 'vitest';
import { OfflineError } from '../../src/sync/drive.ts';
import { Device } from '../support/device.ts';
import type { FakeDrive } from '../support/fake-drive.ts';
import type { RealDrive } from '../support/real-drive.ts';
import { isReal, test } from '../support/sync-test.ts';

const FOLDER = 'application/vnd.google-apps.folder';
const md5 = (content: string) => createHash('md5').update(content).digest('hex');

/** A folder that NoteSync has nothing to do with, and a file in it. */
async function addProject(drive: FakeDrive | RealDrive, content = '# Read me\n') {
  const folder = await drive.add({ name: 'Project', mimeType: FOLDER });
  const file = await drive.add({ name: 'README.md', parent: folder.id, content });
  return { folder, file };
}

describe('a file from elsewhere in Drive', () => {
  test('can be opened, and stays where it is', async ({ drive, laptop, phone }) => {
    const { file } = await addProject(drive);
    const before = await drive.find('README.md');
    laptop.library.createNote({ title: 'Plan', content: 'here' });
    await laptop.sync();
    expect(laptop.live()).toHaveLength(1);

    const opened = await laptop.pick([file.id]);
    expect(opened).toMatchObject({ ids: [laptop.note('README').id], known: 0, failed: 0 });
    expect(laptop.outline()).toEqual(['Plan = here', 'README = # Read me\n']);
    expect(laptop.engine.hasPendingChanges()).toBe(false);
    expect(await drive.paths()).toEqual([
      'NoteSync/',
      'NoteSync/Plan.md',
      'Project/',
      'Project/README.md',
    ]);
    // Nobody has changed it, so it must not look as if someone had.
    expect((await drive.find('README.md')).modifiedTime).toBe(before.modifiedTime);
    expect(laptop.note('README').updatedAt).toBe(Date.parse(before.modifiedTime));

    await phone.sync();
    expect(phone.outline()).toEqual(laptop.outline());
  });

  test('gets what is written here, and the other way round', async ({ drive, laptop, phone }) => {
    const { file } = await addProject(drive);
    await laptop.pick([file.id]);
    await phone.sync();

    phone.library.setContent(phone.note('README').id, '# Read me\n\nFrom the phone\n');
    await phone.sync();
    expect(await drive.read(file.id)).toBe('# Read me\n\nFrom the phone\n');
    expect(await drive.paths()).toContain('Project/README.md');

    await drive.write(file.id, '# Read me\n\nFrom the phone\n\nFrom another program\n');
    laptop.library.setPinned(laptop.note('README').id, true);
    await laptop.sync();
    await phone.sync();
    expect(laptop.note('README').content).toBe(
      '# Read me\n\nFrom the phone\n\nFrom another program\n',
    );
    expect(phone.outline()).toEqual(laptop.outline());
    expect(phone.note('README').pinned).toBe(true);
    expect((await drive.find('README.md')).appProperties).not.toHaveProperty('pinned');
  });

  test('has a folder here that says nothing about its place in Drive', async ({
    drive,
    laptop,
    phone,
  }) => {
    const { file } = await addProject(drive);
    // This one is not in Drive yet.
    const work = laptop.library.createFolder('Work');
    await laptop.pick([file.id], work.id);
    expect(laptop.outline()).toEqual(['Work/', 'Work/README = # Read me\n']);
    await phone.sync();
    expect(phone.outline()).toEqual(laptop.outline());

    const { id } = phone.note('README');
    phone.library.move(id, phone.library.createFolder('Clients', phone.folder('Work').id).id);
    await phone.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual([
      'Work/',
      'Work/Clients/',
      'Work/Clients/README = # Read me\n',
    ]);
    laptop.library.move(laptop.note('README').id, null);
    await laptop.sync();
    await phone.sync();
    expect(phone.folderPath(phone.note('README').folderId)).toBe('');
    expect(await drive.paths()).toContain('Project/README.md');
    expect(await drive.paths()).not.toContain('NoteSync/README.md');
  });

  test('keeps its ending and its type when it gets another title', async ({
    drive,
    laptop,
    phone,
  }) => {
    const files = await Promise.all([
      drive.add({ name: 'todo.txt', mimeType: 'text/plain', content: 'milk' }),
      drive.add({ name: 'Guide.markdown', content: 'first' }),
      drive.add({ name: 'NOTES', mimeType: 'text/plain', content: 'all' }),
    ]);
    const { ids } = await laptop.pick(files.map(({ id }) => id));
    expect(ids.map((id) => laptop.library.item(id)?.title)).toEqual(['todo', 'Guide', 'NOTES']);
    for (const id of ids) {
      const { title, content } = laptop.library.notes.get(id) ?? { title: '', content: '' };
      laptop.library.setTitle(id, `My ${title}`);
      laptop.library.setContent(id, `${content}, eggs`);
    }
    await laptop.sync();
    expect(await drive.find('My todo.txt')).toMatchObject({
      content: 'milk, eggs',
      mimeType: 'text/plain',
    });
    expect(await drive.find('My Guide.markdown')).toMatchObject({ mimeType: 'text/markdown' });
    expect(await drive.find('My NOTES')).toMatchObject({ mimeType: 'text/plain' });
    await phone.sync();
    expect(phone.outline()).toEqual(laptop.outline());
    expect(phone.live()).toHaveLength(3);
  });

  test('is written the way it was, apart from the change', async ({ drive, laptop, phone }) => {
    const { file } = await addProject(drive, '\ufeffone\r\ntwo\r\n');
    await laptop.pick([file.id]);
    expect(laptop.note('README').content).toBe('one\ntwo\n');
    await phone.sync();
    phone.library.setContent(phone.note('README').id, 'one\n2\nthree\n');
    await phone.sync();
    const { content } = await drive.find('README.md');
    expect(Buffer.from(content ?? '').toString('latin1')).toContain('one\r\n2\r\nthree\r\n');
    await laptop.sync();
    expect(laptop.note('README').content).toBe('one\n2\nthree\n');
    // The laptop has not written it, but goes on in the same way.
    laptop.library.setContent(laptop.note('README').id, 'one\n2\n3\n');
    await laptop.sync();
    expect((await drive.find('README.md')).content).toContain('2\r\n3\r\n');

    // Another program may have ideas of its own.
    await drive.write(file.id, 'one\n2\n3\n4\n');
    await laptop.sync();
    laptop.library.setContent(laptop.note('README').id, 'one\n2\n3\n4\n5\n');
    await laptop.sync();
    expect(await drive.read(file.id)).toBe('one\n2\n3\n4\n5\n');
  });

  test('can be a picture', async ({ drive, laptop, phone }) => {
    const folder = await drive.add({ name: 'Project', mimeType: FOLDER });
    const content = new Uint8Array(Buffer.from('pixels'));
    const picture = { name: 'Logo.png', mimeType: 'image/png', parent: folder.id, content };
    const { id: fileId } = await drive.add(picture);
    const { ids } = await laptop.pick([fileId]);
    expect(ids).toEqual([laptop.file('Logo.png').id]);
    await phone.sync();
    expect(phone.outline()).toEqual([`Logo.png (${md5('pixels')})`]);
    const { id } = phone.file('Logo.png');
    phone.library.setTitle(id, 'Sign.png');
    phone.library.move(id, phone.library.createFolder('Art').id);
    await phone.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Art/', `Art/Sign.png (${md5('pixels')})`]);
    expect(await drive.paths()).toContain('Project/Sign.png');
  });
});

describe('what is deleted here', () => {
  test('stays in Drive', async ({ drive, laptop, phone }) => {
    const { file } = await addProject(drive);
    await laptop.pick([file.id]);
    await phone.sync();

    laptop.library.trash(laptop.note('README').id);
    await laptop.sync();
    await phone.sync();
    expect(phone.trash().map(({ title }) => title)).toEqual(['README']);
    expect(await drive.paths()).toContain('Project/README.md');

    phone.library.restore(phone.trash()[0]?.id ?? '');
    await phone.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['README = # Read me\n']);

    laptop.library.purge(laptop.note('README').id);
    await laptop.sync();
    await phone.sync();
    expect(laptop.library.items()).toEqual([]);
    expect(phone.live()).toEqual([]);
    await laptop.sync({ full: true });
    expect(laptop.library.items()).toEqual([]);
    expect(await drive.paths()).toContain('Project/README.md');

    // Whoever picks it again wants it back.
    await laptop.pick([file.id]);
    await phone.sync();
    expect(laptop.outline()).toEqual(['README = # Read me\n']);
    expect(phone.outline()).toEqual(laptop.outline());
  });

  test('stays in Drive when its folder is deleted', async ({ drive, laptop, phone }) => {
    const { file } = await addProject(drive);
    const work = laptop.library.createFolder('Work');
    laptop.library.createNote({ title: 'Plan', content: 'x', folderId: work.id });
    await laptop.pick([file.id], work.id);
    await phone.sync();
    phone.library.deleteFolder(phone.folder('Work').id);
    await phone.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual([]);
    expect(laptop.trash()).toHaveLength(2);
    expect(await drive.paths()).toEqual(['NoteSync/', 'Project/', 'Project/README.md']);

    laptop.library.restore(laptop.trash().find(({ title }) => title === 'README')?.id ?? '');
    await laptop.sync();
    await phone.sync();
    expect(phone.outline()).toEqual(['README = # Read me\n']);
  });

  test('goes to the trash here when its folder is trashed in Drive', async ({
    drive,
    laptop,
    phone,
  }) => {
    const { file } = await addProject(drive);
    const work = laptop.library.createFolder('Work');
    laptop.library.createNote({ title: 'Plan', content: 'x', folderId: work.id });
    await laptop.pick([file.id], work.id);
    await phone.sync();
    await drive.trash('Work');
    await laptop.sync();
    await phone.sync();
    for (const device of [laptop, phone]) {
      expect(device.outline()).toEqual([]);
      expect(device.trash()).toHaveLength(2);
    }
    // Nor does it come back once Drive has forgotten the folder.
    await drive.remove('Work');
    await laptop.sync();
    await phone.sync();
    expect(laptop.outline()).toEqual([]);
    expect(phone.outline()).toEqual([]);
    expect(await drive.paths()).toContain('Project/README.md');
  });

  test('an unsynced edit outlives the folder, in the same file', async ({
    drive,
    laptop,
    phone,
  }) => {
    const { file } = await addProject(drive);
    const work = laptop.library.createFolder('Work');
    await laptop.pick([file.id], work.id);
    await phone.sync();
    phone.library.setContent(phone.note('README').id, 'edited');
    await drive.trash('Work');
    await laptop.sync();
    await phone.sync();
    await laptop.sync();
    expect(phone.outline()).toEqual(['README = edited']);
    expect(laptop.outline()).toEqual(phone.outline());
    expect(await drive.read(file.id)).toBe('edited');
    expect(await drive.paths()).toEqual(['NoteSync/', 'Project/', 'Project/README.md']);
  });

  test('stays at the top when its folder is gone for good', async ({ drive, laptop, phone }) => {
    const { file } = await addProject(drive);
    const work = laptop.library.createFolder('Work');
    await laptop.pick([file.id], work.id);
    await phone.sync();
    // Nobody got to see it in the trash.
    await drive.remove('Work');
    await laptop.sync();
    await phone.sync();
    expect(laptop.outline()).toEqual(['README = # Read me\n']);
    expect(phone.outline()).toEqual(laptop.outline());
    const { requests } = drive;
    await laptop.sync();
    const count = requests.length;
    await laptop.sync();
    // That is no reason to compare everything again and again.
    expect(requests.length - count).toBeLessThan(3);
  });
});

describe('what happens to such a file in Drive', () => {
  test('deleting it takes it to the trash here, and restoring it brings it back', async ({
    drive,
    laptop,
    phone,
  }) => {
    const { file } = await addProject(drive);
    await laptop.pick([file.id]);
    await phone.sync();
    await drive.trash(file.id);
    await laptop.sync();
    await phone.sync();
    expect(laptop.outline()).toEqual([]);
    expect(phone.trash()).toHaveLength(1);

    phone.library.restore(phone.trash()[0]?.id ?? '');
    await phone.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['README = # Read me\n']);
    expect(await drive.paths()).toContain('Project/README.md');
  });

  test('another name is another title', async ({ drive, laptop, phone }) => {
    const { file, folder } = await addProject(drive);
    await laptop.pick([file.id]);
    await phone.sync();
    await drive.rename(file.id, 'Manual.md');
    await drive.move(file.id, (await drive.add({ name: 'Docs', mimeType: FOLDER })).id);
    await drive.remove(folder.id);
    await laptop.sync();
    await phone.sync();
    expect(laptop.outline()).toEqual(['Manual = # Read me\n']);
    expect(phone.outline()).toEqual(laptop.outline());
  });

  test('moved into the NoteSync folder, it is a note like all others', async ({
    drive,
    laptop,
    phone,
  }) => {
    const { file } = await addProject(drive);
    const work = laptop.library.createFolder('Work');
    await laptop.pick([file.id]);
    laptop.library.setPinned(laptop.note('README').id, true);
    await laptop.sync();
    await phone.sync();
    await drive.move(file.id, 'Work');
    await laptop.sync({ full: true });
    expect(laptop.outline()).toEqual(['Work/', 'Work/README * = # Read me\n']);
    await phone.sync();
    expect(phone.outline()).toEqual(laptop.outline());

    phone.library.move(phone.note('README').id, null);
    await phone.sync();
    expect(await drive.paths()).toContain('NoteSync/README.md');
    await laptop.sync();
    laptop.library.trash(laptop.note('README').id);
    await laptop.sync();
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/Work/', 'Project/']);
    expect(laptop.library.folders.get(work.id)?.name).toBe('Work');
  });

  test.skipIf(isReal)(
    'without access to it, the note goes to the trash',
    async ({ drive, laptop }) => {
      const { file } = await addProject(drive);
      await laptop.pick([file.id]);
      (drive as FakeDrive).hidden.add(file.id);
      await laptop.sync({ full: true });
      expect(laptop.outline()).toEqual([]);
      expect(laptop.trash()[0]).toMatchObject({ content: '# Read me\n', synced: null });
    },
  );
});

describe('picking', () => {
  test('finds what is here already', async ({ drive, laptop, phone }) => {
    const { file } = await addProject(drive);
    const [first, own] = [await laptop.pick([file.id]), await laptop.addFile('Map.png', 'pixels')];
    const plan = laptop.library.createNote({ title: 'Plan', content: 'x' });
    await laptop.sync();
    const ids = [await drive.find('Plan.md'), await drive.find('Map.png'), file].map(
      ({ id }) => id,
    );
    expect(await laptop.pick(ids)).toMatchObject({
      ids: [plan.id, own.id, first.ids[0]],
      known: 3,
    });
    expect(laptop.live()).toHaveLength(2);

    // Another device has not heard of it yet.
    expect(await phone.pick([file.id])).toMatchObject({ ids: [phone.note('README').id] });
    expect(phone.outline()).toEqual(laptop.outline());

    laptop.library.trash(plan.id);
    laptop.library.trash(first.ids[0] ?? '');
    await laptop.sync();
    await laptop.pick(ids);
    await phone.sync();
    expect(laptop.live()).toHaveLength(2);
    expect(phone.outline()).toEqual(laptop.outline());
    expect(await drive.paths()).toContain('NoteSync/Plan.md');
  });

  test.skipIf(isReal)(
    'shows what was put into the NoteSync folder by hand',
    async ({ drive, laptop, phone }) => {
      laptop.library.createFolder('Work');
      await laptop.sync();
      const parent = (await drive.find('Work')).id;
      const { id } = await drive.add({ name: 'By hand.md', parent, content: 'text' });
      (drive as FakeDrive).hidden.add(id);
      await laptop.sync({ full: true });
      expect(laptop.live()).toEqual([]);

      (drive as FakeDrive).hidden.delete(id);
      await laptop.pick([id]);
      await phone.sync({ full: true });
      expect(laptop.outline()).toEqual(['Work/', 'Work/By hand = text']);
      expect(phone.outline()).toEqual(laptop.outline());
      expect((await drive.find('By hand.md')).appProperties ?? {}).toEqual({});
    },
  );

  test('copies what only others may change', async ({ drive, laptop, phone }) => {
    const { file } = await addProject(drive);
    const content = new Uint8Array(Buffer.from('pixels'));
    const picture = await drive.add({ name: 'Logo.png', mimeType: 'image/png', content });
    for (const { id } of [file, picture]) drive.readOnly.add(id);
    const opened = await laptop.pick([file.id, picture.id]);
    expect(opened.copied.sort()).toEqual(['Logo.png', 'README.md']);
    expect(opened.ids).toEqual([laptop.note('README').id, laptop.file('Logo.png').id]);
    await laptop.sync();
    await phone.sync();
    expect(phone.outline()).toEqual([`Logo.png (${md5('pixels')})`, 'README = # Read me\n']);
    expect(await drive.paths()).toContain('NoteSync/README.md');

    laptop.library.setContent(laptop.note('README').id, 'mine');
    await laptop.sync();
    expect(await drive.read(file.id)).toBe('# Read me\n');
  });

  test('says what can’t be opened', async ({ drive, laptop }) => {
    const sheet = await drive.add({
      name: 'Budget',
      mimeType: 'application/vnd.google-apps.spreadsheet',
    });
    const content = 'x'.repeat(5_300_000);
    const log = await drive.add({ name: 'server.txt', mimeType: 'text/plain', content });
    const { file } = await addProject(drive);
    const opened = await laptop.pick([sheet.id, 'doesNotExist', file.id, log.id]);
    expect(opened).toEqual({
      ids: [laptop.note('README').id],
      known: 0,
      copied: [],
      tooLarge: ['server.txt'],
      unsupported: ['Budget'],
      failed: 1,
    });
    expect((await drive.find('server.txt')).appProperties ?? {}).toEqual({});
  });

  test('goes on after a lost answer, without doing anything twice', async ({
    drive,
    laptop,
    phone,
  }) => {
    const { file } = await addProject(drive);
    await laptop.sync();
    drive.fault = ({ method }) => (method === 'PATCH' ? 'lose' : null);
    await expect(laptop.pick([file.id])).rejects.toThrow(OfflineError);
    drive.fault = () => null;
    await laptop.pick([file.id]);
    await phone.sync();
    expect(laptop.outline()).toEqual(['README = # Read me\n']);
    expect(phone.outline()).toEqual(laptop.outline());
  });
});

describe('other people and other folders', () => {
  test('everyone has a place of their own for a shared file', async ({ drive, laptop }) => {
    const { file } = await addProject(drive);
    // To keep it simple, both use the same NoteSync folder. Only their accounts differ.
    const other = await Device.create(drive, 'account-2');
    await laptop.pick([file.id], laptop.library.createFolder('Work').id);
    laptop.library.setPinned(laptop.note('README').id, true);
    await laptop.sync();
    await other.sync();
    expect(other.outline()).toEqual(['Work/']);

    await other.pick([file.id]);
    expect(other.outline()).toEqual(['README = # Read me\n', 'Work/']);
    laptop.library.trash(laptop.note('README').id);
    await laptop.sync();
    other.library.setContent(other.note('README').id, 'shared');
    await other.sync();
    await laptop.sync();
    expect(other.outline()).toEqual(['README = shared', 'Work/']);
    expect(laptop.live()).toEqual([]);
    expect(await drive.read(file.id)).toBe('shared');
  });

  test('does not need the NoteSync folder', async ({ drive, laptop, phone }) => {
    const { file } = await addProject(drive);
    const work = laptop.library.createFolder('Work');
    await laptop.pick([file.id], work.id);
    laptop.library.createNote({ title: 'Plan', content: 'x', folderId: work.id });
    await laptop.sync();
    await phone.sync();
    await drive.trash('NoteSync');
    await expect(laptop.sync()).rejects.toThrow();

    // What "Create the folder again" does
    const state = await laptop.engine.readState();
    await laptop.engine.unlink({ isSameAccount: true });
    if (state) await laptop.engine.writeState({ ...state, rootId: null, pageToken: null });
    await laptop.sync();
    await phone.sync();
    await phone.sync();
    expect(laptop.outline()).toEqual(['Work/', 'Work/Plan = x', 'Work/README = # Read me\n']);
    expect(phone.outline()).toEqual(laptop.outline());
    const paths = await drive.paths();
    expect(paths).toEqual([
      'NoteSync/',
      'NoteSync/Work/',
      'NoteSync/Work/Plan.md',
      'Project/',
      'Project/README.md',
    ]);
    laptop.library.setContent(laptop.note('README').id, 'still the same file');
    await laptop.sync();
    expect(await drive.read(file.id)).toBe('still the same file');
  });
});
