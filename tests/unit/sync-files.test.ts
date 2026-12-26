import { createHash, randomBytes } from 'node:crypto';
import { describe, expect } from 'vitest';
import type { Library } from '../../src/library/library.ts';
import { OfflineError } from '../../src/sync/drive.ts';
import { SyncEngine } from '../../src/sync/engine.ts';
import type { Device } from '../support/device.ts';
import type { FakeDrive } from '../support/fake-drive.ts';
import { isReal, test } from '../support/sync-test.ts';

const md5 = (content: string | Uint8Array) => createHash('md5').update(content).digest('hex');
const bytes = (size: number) => new Uint8Array(randomBytes(size));
const files = (library: Library) =>
  library.getSnapshot().files.map(({ title, trashedAt }) => (trashedAt ? `~${title}` : title));

/** Puts one picture on both devices. */
async function share({ laptop, phone }: { laptop: Device; phone: Device }, content = 'pixels') {
  await laptop.addFile('Map.png', content);
  await laptop.sync();
  await phone.sync();
}

describe('files that are not notes', () => {
  test('keep their name, type, date and place', async ({ drive, laptop, phone }) => {
    const folder = laptop.library.createFolder('Trip');
    const data = bytes(1000);
    const [file] = await laptop.library.addFiles([
      {
        title: 'Map of "Öland" 1:50.png',
        type: 'image/png',
        data: data.buffer,
        folderId: folder.id,
        createdAt: 1_600_000_000_000,
        updatedAt: 1_700_000_000_000,
      },
    ]);
    await laptop.sync();
    expect(laptop.engine.hasPendingChanges()).toBe(false);
    expect((await drive.find('Map of "Öland" 1:50.png')).mimeType).toBe('image/png');
    expect(await drive.paths()).toContain('NoteSync/Trip/Map of "Öland" 1:50.png');

    await phone.sync();
    expect(phone.outline()).toEqual(laptop.outline());
    expect(phone.file('Map of "Öland" 1:50.png')).toMatchObject({
      type: 'image/png',
      size: 1000,
      md5: md5(data),
      createdAt: file?.createdAt,
      updatedAt: file?.updatedAt,
    });
    expect(phone.engine.hasPendingChanges()).toBe(false);
  });

  test('do not become notes, whatever they are called', async ({ drive, laptop, phone }) => {
    await laptop.addFile('list.txt', 'text');
    await laptop.addFile('Makefile', 'all:');
    await laptop.addFile('picture.md.png', 'x');
    await laptop.sync();
    await phone.sync();
    expect(files(phone.library).sort()).toEqual(['Makefile', 'list.txt', 'picture.md.png']);
    expect(phone.live()).toEqual([]);

    const parent = (await drive.find('NoteSync')).id;
    await drive.add({ name: 'Uploaded.md', mimeType: 'text/plain', parent, content: 'by hand' });
    await phone.sync();
    expect(phone.note('Uploaded').content).toBe('by hand');
  });

  test('come without their data, which is large', async ({ laptop, phone }) => {
    await share({ laptop, phone });
    expect(laptop.library.hasData(laptop.file('Map.png'))).toBe(true);
    expect(phone.library.hasData(phone.file('Map.png'))).toBe(false);
    expect(await phone.read(phone.file('Map.png'))).toBeNull();
  });

  test('can be empty', async ({ laptop, phone }) => {
    await share({ laptop, phone }, '');
    expect(phone.file('Map.png')).toMatchObject({ size: 0, md5: md5('') });
  });

  test('are renamed, moved, deleted and restored like notes', async ({ drive, laptop, phone }) => {
    await share({ laptop, phone });
    const { id } = phone.file('Map.png');
    phone.library.setTitle(id, 'Island.png');
    phone.library.move(id, phone.library.createFolder('Trip').id);
    await phone.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Trip/', `Trip/Island.png (${md5('pixels')})`]);
    expect(await drive.paths()).toEqual([
      'NoteSync/',
      'NoteSync/Trip/',
      'NoteSync/Trip/Island.png',
    ]);
    expect(await laptop.read(laptop.file('Island.png'))).toBe('pixels');

    laptop.library.trash(laptop.file('Island.png').id);
    await laptop.sync();
    await phone.sync();
    expect(files(phone.library)).toEqual(['~Island.png']);
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/Trip/']);

    phone.library.restore(id);
    await phone.sync();
    await laptop.sync();
    expect(files(laptop.library)).toEqual(['Island.png']);
    expect(await laptop.read(laptop.file('Island.png'))).toBe('pixels');
  });

  test('go to the trash together with their folder', async ({ drive, laptop, phone }) => {
    const folder = laptop.library.createFolder('Trip');
    await laptop.addFile('Map.png', 'pixels', folder.id);
    laptop.library.createNote({ title: 'Plan', content: 'text', folderId: folder.id });
    await laptop.sync();
    await phone.sync();
    phone.library.deleteFolder(phone.folder('Trip').id);
    await phone.sync();
    await laptop.sync();
    expect(files(laptop.library)).toEqual(['~Map.png']);
    expect(laptop.outline()).toEqual([]);
    expect(await drive.paths()).toEqual(['NoteSync/']);
  });

  test('keep a folder that was deleted on another device', async ({ laptop, phone }) => {
    laptop.library.createFolder('Trip');
    await laptop.sync();
    await phone.sync();
    laptop.library.deleteFolder(laptop.folder('Trip').id);
    await phone.addFile('Map.png', 'pixels', phone.folder('Trip').id);
    await phone.sync();
    await laptop.sync();
    await phone.sync();
    expect(laptop.outline()).toEqual(['Trip/', `Trip/Map.png (${md5('pixels')})`]);
    expect(phone.outline()).toEqual(laptop.outline());
  });

  test('follow when they are replaced in Drive', async ({ drive, laptop, phone }) => {
    await share({ laptop, phone });
    await drive.write('Map.png', new Uint8Array([1, 2, 3]));
    await laptop.sync();
    const file = laptop.file('Map.png');
    expect(file).toMatchObject({ size: 3, md5: md5(new Uint8Array([1, 2, 3])) });
    expect(laptop.library.hasData(file)).toBe(false);
    expect(laptop.engine.hasPendingChanges()).toBe(false);
    // What was in it before takes up no space any more.
    expect(await laptop.library.readData({ ...file, md5: md5('pixels') })).toBeNull();
  });

  test('come back when they are replaced after they were deleted here', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone });
    laptop.library.trash(laptop.file('Map.png').id);
    await drive.write('Map.png', new Uint8Array([1, 2, 3]));
    await laptop.sync();
    await phone.sync();
    expect(files(laptop.library)).toEqual(['Map.png']);
    expect(files(phone.library)).toEqual(['Map.png']);
  });

  test('are not uploaded twice when both devices had them', async ({ drive, laptop, phone }) => {
    await laptop.addFile('Map.png', 'pixels');
    await phone.addFile('Map.png', 'pixels');
    await phone.addFile('Other.png', 'pixels');
    await laptop.sync();
    await phone.sync();
    expect(files(phone.library)).toEqual(['Map.png', 'Other.png']);
    expect(await phone.read(phone.file('Map.png'))).toBe('pixels');
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/Map.png', 'NoteSync/Other.png']);
  });

  test('that are gone from Drive stay in the trash of devices that have them', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone });
    await drive.remove('Map.png');
    await laptop.sync();
    await phone.sync();
    expect(files(laptop.library)).toEqual(['~Map.png']);
    // There is nothing left that this device could show or upload.
    expect(files(phone.library)).toEqual([]);

    laptop.library.restore(laptop.library.getSnapshot().files[0]?.id ?? '');
    await laptop.sync();
    await phone.sync();
    expect(files(phone.library)).toEqual(['Map.png']);
  });

  test('disappear from Drive when they are deleted for good', async ({ drive, laptop, phone }) => {
    await share({ laptop, phone });
    const { id } = phone.file('Map.png');
    phone.library.trash(id);
    phone.library.purge(id);
    expect(files(phone.library)).toEqual([]);
    await phone.sync();
    expect(phone.library.files.size).toBe(0);
    expect(await drive.paths()).toEqual(['NoteSync/']);
  });

  test('are only uploaded again to another account if they are here', async ({ laptop, phone }) => {
    await share({ laptop, phone });
    await phone.addFile('Here.png', 'x');
    await phone.sync();
    await phone.engine.unlink();
    expect(files(phone.library)).toEqual(['Here.png']);
    expect(phone.file('Here.png').synced).toBeNull();
  });

  test('ignores documents of Google Docs', async ({ drive, laptop }) => {
    await laptop.sync();
    const parent = (await drive.find('NoteSync')).id;
    await drive.add({ name: 'Doc', mimeType: 'application/vnd.google-apps.document', parent });
    await laptop.sync();
    expect(laptop.outline()).toEqual([]);
    expect(files(laptop.library)).toEqual([]);
  });
});

describe('large files', () => {
  const large = bytes(3 * 2 ** 20 + 123);
  const uploads = (drive: { requests: { method: string; path: string }[] }) =>
    drive.requests.filter(({ path }) => path.startsWith('/upload/')).map(({ method }) => method);

  test('are sent in parts', async ({ drive, laptop, phone }) => {
    await laptop.sync();
    drive.requests.length = 0;
    await laptop.addFile('Film.mp4', large);
    await laptop.sync();
    expect(uploads(drive).length).toBeGreaterThanOrEqual(3);
    expect(uploads(drive)[0]).toBe('POST');
    expect(laptop.file('Film.mp4')).toMatchObject({ uploadAddress: null, draftFileId: null });
    await phone.sync();
    expect(phone.file('Film.mp4')).toMatchObject({ size: large.length, md5: md5(large) });
  });

  test('continue where they were interrupted', async ({ drive, laptop }) => {
    await laptop.sync();
    await laptop.addFile('Film.mp4', large);
    let parts = 0;
    drive.fault = ({ method }) => (method === 'PUT' && ++parts > 1 ? 'drop' : null);
    await expect(laptop.sync()).rejects.toThrow(OfflineError);
    expect(laptop.file('Film.mp4').uploadAddress).toContain('upload_id=');

    drive.fault = () => null;
    drive.requests.length = 0;
    await laptop.sync();
    // The first one asks for the position.
    expect(uploads(drive).slice(0, 2)).toEqual(['PUT', 'PUT']);
    expect(uploads(drive)).not.toContain('POST');
    expect(laptop.engine.hasPendingChanges()).toBe(false);
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/Film.mp4']);
  });

  test('can be renamed and moved while they are under way', async ({ drive, laptop, phone }) => {
    laptop.library.createFolder('Trip');
    await laptop.sync();
    const { id } = await laptop.addFile('Film.mp4', large);
    let parts = 0;
    drive.fault = ({ method }) => (method === 'PUT' && ++parts > 1 ? 'drop' : null);
    await expect(laptop.sync()).rejects.toThrow(OfflineError);
    laptop.library.setTitle(id, 'Sunset.mp4');
    laptop.library.move(id, laptop.folder('Trip').id);

    // Drive goes by what it was told when the upload began.
    drive.fault = () => null;
    await laptop.sync();
    await laptop.sync();
    await phone.sync();
    expect(await drive.paths()).toEqual([
      'NoteSync/',
      'NoteSync/Trip/',
      'NoteSync/Trip/Sunset.mp4',
    ]);
    expect(phone.outline()).toEqual(laptop.outline());
    expect(laptop.engine.hasPendingChanges()).toBe(false);
  });

  test('leave a folder that is deleted meanwhile', async ({ drive, laptop, phone }) => {
    const folder = laptop.library.createFolder('Trip');
    await laptop.sync();
    const { id } = await laptop.addFile('Film.mp4', large, folder.id);
    let parts = 0;
    drive.fault = ({ method }) => (method === 'PUT' && ++parts > 1 ? 'drop' : null);
    await expect(laptop.sync()).rejects.toThrow(OfflineError);
    laptop.library.move(id, null);
    laptop.library.deleteFolder(folder.id);

    drive.fault = () => null;
    await laptop.sync();
    await laptop.sync();
    await phone.sync();
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/Film.mp4']);
    expect(phone.outline()).toEqual(laptop.outline());
    expect(laptop.engine.hasPendingChanges()).toBe(false);
  });

  test('arrive once, even when the last answer gets lost', async ({ drive, laptop, phone }) => {
    await laptop.sync();
    await laptop.addFile('Film.mp4', large);
    let parts = 0;
    drive.fault = ({ method }) => (method === 'PUT' && ++parts > 1 ? 'lose' : null);
    await expect(laptop.sync()).rejects.toThrow(OfflineError);
    drive.fault = () => null;
    await laptop.sync();
    await phone.sync();
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/Film.mp4']);
    expect(phone.file('Film.mp4').md5).toBe(md5(large));
    expect(laptop.engine.hasPendingChanges()).toBe(false);
  });

  test('go on when Drive has a hiccup in between', async ({ drive, laptop, phone }) => {
    await laptop.sync();
    await laptop.addFile('Film.mp4', large);
    let requests = 0;
    drive.fault = ({ method }) => (method === 'PUT' && ++requests % 3 === 1 ? 500 : null);
    await laptop.sync();
    drive.fault = () => null;
    await phone.sync();
    expect(phone.file('Film.mp4').md5).toBe(md5(large));
  });

  test('can be deleted while they are being uploaded', async ({ drive, laptop, phone }) => {
    await laptop.sync();
    const { id } = await laptop.addFile('Film.mp4', large);
    drive.onRequest = ({ method }) => {
      if (method === 'PUT') laptop.library.trash(id);
    };
    await laptop.sync();
    drive.onRequest = () => {};
    await laptop.sync();
    await phone.sync();
    expect(laptop.engine.hasPendingChanges()).toBe(false);
    expect(await drive.paths()).toEqual(['NoteSync/']);
    expect(files(phone.library)).toEqual([]);
  });
});

describe.skipIf(isReal)('uploads that Drive or the clock gets in the way of', () => {
  const large = bytes(3 * 2 ** 20 + 123);
  const setup = async ({ drive, laptop }: { drive: unknown; laptop: Device }) => {
    await laptop.sync();
    return drive as FakeDrive;
  };

  test('start again when Drive has forgotten the parts', async ({ drive, laptop, phone }) => {
    const fake = await setup({ drive, laptop });
    await laptop.addFile('Film.mp4', large);
    let parts = 0;
    fake.fault = ({ method }) => (method === 'PUT' && ++parts > 1 ? 'drop' : null);
    await expect(laptop.sync()).rejects.toThrow(OfflineError);
    fake.fault = () => null;
    fake.uploads.clear();
    await laptop.sync();
    await phone.sync();
    expect(phone.file('Film.mp4').md5).toBe(md5(large));
  });

  test('take turns with notes', async ({ drive, laptop }) => {
    const fake = await setup({ drive, laptop });
    const { library } = laptop;
    for (let i = 0; i < 9; i++) await laptop.addFile(`P${i}.png`, `picture ${i}`);
    await laptop.addFile('Film.mp4', large);
    library.createNote({ title: 'Plan', content: 'text' });
    const engine = new SyncEngine(library, laptop.client, { timeForFiles: 0 });

    expect((await engine.sync()).hasMoreFiles).toBe(true);
    // The note does not have to wait for the files.
    expect(fake.paths()).toContain('NoteSync/Plan.md');
    expect(fake.paths()).not.toContain('NoteSync/Film.mp4');

    let rounds = 1;
    while ((await engine.sync()).hasMoreFiles) rounds++;
    expect(rounds).toBeGreaterThan(2);
    expect(engine.hasPendingChanges()).toBe(false);
    expect(fake.paths()).toHaveLength(12);
    expect(fake.find('Film.mp4').content).toEqual(large);
  });

  test('stop when Drive is full, after all notes are through', async ({ drive, laptop }) => {
    const fake = await setup({ drive, laptop });
    laptop.library.createNote({ title: 'Plan', content: 'text' });
    await laptop.addFile('Film.mp4', large);
    const refuse = laptop.failWhen(({ method }) => method === 'PUT', 403, 'storageQuotaExceeded');
    const report = await laptop.sync();
    expect(report.issues).toMatchObject([
      { title: 'Film.mp4', message: 'Your Google Drive is full.' },
    ]);
    expect(report.hasMoreFiles).toBe(false);
    expect(fake.paths()).toEqual(['NoteSync/', 'NoteSync/Plan.md']);

    // Nobody asks again every few seconds, but it stays on the list.
    fake.requests.length = 0;
    expect((await laptop.sync()).issues).toHaveLength(1);
    expect(fake.requests.filter(({ path }) => path.startsWith('/upload/'))).toEqual([]);

    refuse.stop();
    expect((await laptop.sync({ full: true })).issues).toEqual([]);
    expect(fake.paths()).toContain('NoteSync/Film.mp4');
  });

  test('find a new place when their folder is gone by then', async ({ drive, laptop }) => {
    const fake = await setup({ drive, laptop });
    const folder = laptop.library.createFolder('Trip');
    await laptop.sync();
    await laptop.addFile('Film.mp4', large, folder.id);
    let isGone = false;
    fake.onRequest = ({ method }) => {
      if (method !== 'PUT' || isGone) return;
      isGone = true;
      fake.remove('Trip');
    };
    await laptop.sync();
    await laptop.sync();
    expect(laptop.engine.hasPendingChanges()).toBe(false);
    expect(fake.paths()).toContain('NoteSync/Film.mp4');
  });

  test('report a file whose data got lost on this device', async ({ drive, laptop }) => {
    const fake = await setup({ drive, laptop });
    const file = await laptop.addFile('Map.png', 'pixels');
    laptop.library.putItem({ ...file, md5: md5('something else') });
    laptop.library.createNote({ title: 'Plan', content: 'text' });
    const { issues } = await laptop.sync();
    expect(issues).toMatchObject([{ itemId: file.id, title: 'Map.png' }]);
    expect(fake.paths()).toEqual(['NoteSync/', 'NoteSync/Plan.md']);
  });
});
