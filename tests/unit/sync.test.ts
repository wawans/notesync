import { beforeEach, describe, expect, test } from 'vitest';
import { SEED_REV } from '../../src/library/types.ts';
import { OfflineError } from '../../src/sync/drive.ts';
import { RootMissingError } from '../../src/sync/engine.ts';
import { Device } from '../support/device.ts';
import { FakeDrive } from '../support/fake-drive.ts';

let drive: FakeDrive;
let laptop: Device;
let phone: Device;

beforeEach(async () => {
  drive = new FakeDrive();
  [laptop, phone] = await Promise.all([Device.create(drive), Device.create(drive)]);
});

/** Puts one note on both devices. */
async function share(title = 'Plan', content = 'one\n\ntwo\n\nthree\n') {
  laptop.library.createNote({ title, content });
  await laptop.sync();
  await phone.sync();
}

describe('uploading and downloading', () => {
  test('stores notes as Markdown files in folders that mirror the library', async () => {
    const work = laptop.library.createFolder('Work');
    const deep = laptop.library.createFolder('Clients', work.id);
    laptop.library.createNote({ title: 'Loose', content: 'top level' });
    laptop.library.createNote({ title: 'Acme', content: '# Acme', folderId: deep.id });
    await laptop.sync();

    expect(drive.paths()).toEqual([
      'NoteSync/',
      'NoteSync/Loose.md',
      'NoteSync/Work/',
      'NoteSync/Work/Clients/',
      'NoteSync/Work/Clients/Acme.md',
    ]);
    expect(drive.find('Acme.md')).toMatchObject({ content: '# Acme', mimeType: 'text/markdown' });
    expect(laptop.engine.hasPendingChanges()).toBe(false);
  });

  test('brings a second device up to date', async () => {
    const folder = laptop.library.createFolder('Work');
    laptop.library.createNote({ title: 'A', content: 'text', folderId: folder.id, pinned: true });
    await laptop.sync();
    await phone.sync();
    expect(phone.outline()).toEqual(['Work/', 'Work/A * = text']);
    expect(phone.engine.hasPendingChanges()).toBe(false);
  });

  test('carries edits, renames, moves and pins across', async () => {
    await share('Plan', 'v1');
    const folder = phone.library.createFolder('Done');
    const { id } = phone.note('Plan');
    phone.library.setContent(id, 'v2');
    phone.library.setTitle(id, 'Final plan');
    phone.library.moveNote(id, folder.id);
    phone.library.setPinned(id, true);
    await phone.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Done/', 'Done/Final plan * = v2']);
    expect(drive.paths()).toEqual(['NoteSync/', 'NoteSync/Done/', 'NoteSync/Done/Final plan.md']);
  });

  test('syncs many notes at once', async () => {
    for (let i = 0; i < 60; i++) laptop.library.createNote({ title: `Note ${i}`, content: `${i}` });
    await laptop.sync();
    await phone.sync();
    expect(phone.outline()).toEqual(laptop.outline());
    expect(phone.live()).toHaveLength(60);
  });

  test('keeps odd titles and text intact', async () => {
    const content = '--notesync\r\n\n```\n--\n```\nemoji 🗒️, "quotes" & <tags>\n';
    laptop.library.createNote({ title: "Q3/Q4: what's next?", content });
    await laptop.sync();
    await phone.sync();
    expect(phone.live()[0]).toMatchObject({
      title: "Q3/Q4: what's next?",
      content: content.replace('\r\n', '\n'),
    });
  });

  test('leaves blank notes on the device until something is written', async () => {
    laptop.library.createNote();
    await laptop.sync();
    expect(drive.paths()).toEqual(['NoteSync/']);
  });

  test('uploads an untitled note as Untitled.md without giving it a title here', async () => {
    const note = laptop.library.createNote({ content: 'text' });
    await laptop.sync();
    await laptop.sync({ full: true });
    expect(drive.paths()).toContain('NoteSync/Untitled.md');
    expect(laptop.library.notes.get(note.id)?.title).toBe('');
  });

  test('only asks for the change log when nothing happened', async () => {
    await share();
    await laptop.sync();
    drive.requests.length = 0;
    await laptop.sync();
    expect(drive.requests).toEqual([{ method: 'GET', path: '/drive/v3/changes' }]);
  });

  test('uploads what is typed while a sync is running', async () => {
    await share('Plan', 'v1');
    const { id } = laptop.note('Plan');
    laptop.library.setContent(id, 'v2');
    drive.onRequest = ({ method }) => {
      if (method === 'PATCH') laptop.library.setContent(id, 'v3');
    };
    await laptop.sync();
    expect(laptop.note('Plan').content).toBe('v3');
    expect(laptop.engine.hasPendingChanges()).toBe(true);
    drive.onRequest = () => {};
    await laptop.sync();
    expect(drive.find('Plan.md').content).toBe('v3');
  });
});

describe('edits on two devices', () => {
  test('merges changes to different parts of a note', async () => {
    await share('Plan', 'one\n\ntwo\n\nthree\n');
    laptop.library.setContent(laptop.note('Plan').id, 'ONE\n\ntwo\n\nthree\n');
    phone.library.setContent(phone.note('Plan').id, 'one\n\ntwo\n\nTHREE\n');
    await laptop.sync();
    const report = await phone.sync();
    await laptop.sync();
    expect(report.conflicts).toEqual([]);
    expect(laptop.outline()).toEqual(['Plan = ONE\n\ntwo\n\nTHREE\n']);
    expect(phone.outline()).toEqual(laptop.outline());
  });

  test('keeps both versions when the same words changed', async () => {
    await share('Plan', 'Meet on Monday');
    laptop.library.setContent(laptop.note('Plan').id, 'Meet on Tuesday');
    phone.library.setContent(phone.note('Plan').id, 'Meet on Friday');
    await laptop.sync();
    const report = await phone.sync();
    await laptop.sync();
    expect(report.conflicts).toEqual(['Plan']);
    expect(phone.note('Plan').content).toBe('Meet on Friday');
    expect(phone.live()).toHaveLength(2);
    const copy = phone.live().find((note) => note.title !== 'Plan');
    expect(copy?.title).toMatch(/^Plan \(conflict \d{4}-\d\d-\d\d \d\d\.\d\d\)$/);
    expect(copy?.content).toBe('Meet on Tuesday');
    expect(laptop.outline()).toEqual(phone.outline());
  });

  test('combines a rename on one side with an edit on the other', async () => {
    await share('Plan', 'v1');
    laptop.library.setTitle(laptop.note('Plan').id, 'Roadmap');
    phone.library.setContent(phone.note('Plan').id, 'v2');
    await laptop.sync();
    await phone.sync();
    await laptop.sync();
    expect(phone.outline()).toEqual(['Roadmap = v2']);
    expect(laptop.outline()).toEqual(['Roadmap = v2']);
  });

  test('does not miss an edit that lands just before our rename is sent', async () => {
    await share('Plan', 'v1');
    laptop.library.setTitle(laptop.note('Plan').id, 'Roadmap');
    drive.onRequest = ({ method }) => {
      if (method !== 'PATCH') return;
      drive.onRequest = () => {};
      drive.write(drive.find('Plan.md').id, 'v2 from elsewhere');
    };
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Roadmap = v2 from elsewhere']);
    expect(drive.find('Roadmap.md').content).toBe('v2 from elsewhere');
  });

  test('looks again right before overwriting text', async () => {
    await share('Plan', 'one\n\ntwo\n');
    await laptop.sync();
    const { id } = laptop.note('Plan');
    laptop.library.setContent(id, 'one\n\nTWO\n');
    let armed = true;
    drive.onRequest = ({ method, path }) => {
      if (!armed || method !== 'GET' || !path.startsWith('/drive/v3/files/')) return;
      armed = false;
      drive.write(drive.find('Plan.md').id, 'ONE\n\ntwo\n');
    };
    await laptop.sync();
    expect(drive.find('Plan.md').content).toBe('ONE\n\nTWO\n');
    expect(laptop.note('Plan').content).toBe('ONE\n\nTWO\n');
  });

  test('waits when a note was moved to a folder this device has not seen', async () => {
    await share('Plan', 'v1');
    await laptop.sync();
    laptop.library.setContent(laptop.note('Plan').id, 'v2');
    let armed = true;
    drive.onRequest = ({ method, path }) => {
      if (!armed || method !== 'GET' || !path.startsWith('/drive/v3/files/')) return;
      armed = false;
      const folder = drive.add({
        name: 'New place',
        mimeType: 'application/vnd.google-apps.folder',
        parent: drive.find('NoteSync').id,
      });
      drive.move(drive.find('Plan.md').id, folder.id);
    };
    await laptop.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['New place/', 'New place/Plan = v2']);
    expect(drive.paths()).toContain('NoteSync/New place/Plan.md');
  });

  test('joins folders with the same name created before connecting', async () => {
    for (const [device, title] of [
      [laptop, 'A'],
      [phone, 'B'],
    ] as const) {
      const folder = device.library.createFolder('Work');
      device.library.createNote({ title, content: title, folderId: folder.id });
    }
    await laptop.sync();
    await phone.sync();
    await laptop.sync();
    expect(phone.outline()).toEqual(['Work/', 'Work/A = A', 'Work/B = B']);
    expect(laptop.outline()).toEqual(phone.outline());
  });

  test('does not duplicate notes that were imported on both devices', async () => {
    laptop.library.createNote({ title: 'Same', content: 'same' });
    phone.library.createNote({ title: 'Same', content: 'same' });
    await laptop.sync();
    await phone.sync();
    expect(phone.outline()).toEqual(['Same = same']);
    expect(drive.paths()).toEqual(['NoteSync/', 'NoteSync/Same.md']);
  });

  test('drops the untouched welcome note on a device that joins existing notes', async () => {
    laptop.library.createNote({ title: 'Welcome', content: 'hi', rev: SEED_REV });
    await laptop.sync();
    laptop.library.setContent(laptop.note('Welcome').id, 'my own words');
    await laptop.sync();
    phone.library.createNote({ title: 'Welcome', content: 'hi', rev: SEED_REV });
    await phone.sync();
    expect(phone.outline()).toEqual(['Welcome = my own words']);
  });

  test('untangles two folders that were moved into each other', async () => {
    laptop.library.createFolder('A');
    laptop.library.createFolder('B');
    await laptop.sync();
    await phone.sync();
    laptop.library.moveFolder(laptop.folder('A').id, laptop.folder('B').id);
    phone.library.moveFolder(phone.folder('B').id, phone.folder('A').id);
    await laptop.sync();
    await phone.sync();
    await laptop.sync();
    expect(phone.outline()).toEqual(['B/', 'B/A/']);
    expect(laptop.outline()).toEqual(phone.outline());
  });
});

describe('deleting and restoring', () => {
  test('moves a note to the trash everywhere, and back', async () => {
    await share();
    const { id } = laptop.note('Plan');
    laptop.library.trashNote(id);
    await laptop.sync();
    expect(drive.find('Plan.md').trashed).toBe(true);
    await phone.sync();
    expect(phone.live()).toEqual([]);
    expect(phone.trash()).toHaveLength(1);

    phone.library.restoreNote(phone.trash()[0]?.id ?? '');
    await phone.sync();
    await laptop.sync();
    expect(laptop.note('Plan').id).toBe(id);
    expect(drive.find('Plan.md').trashed).toBe(false);
  });

  test('an edit elsewhere beats a deletion', async () => {
    await share('Plan', 'v1');
    laptop.library.trashNote(laptop.note('Plan').id);
    phone.library.setContent(phone.note('Plan').id, 'v2');

    await phone.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Plan = v2']);
    expect(drive.find('Plan.md').trashed).toBe(false);
  });

  test('an unsynced edit here beats a deletion elsewhere', async () => {
    await share('Plan', 'v1');
    laptop.library.trashNote(laptop.note('Plan').id);
    phone.library.setContent(phone.note('Plan').id, 'v2');

    await laptop.sync();
    await phone.sync();
    await laptop.sync();
    expect(phone.outline()).toEqual(['Plan = v2']);
    expect(laptop.outline()).toEqual(['Plan = v2']);
  });

  test('a file deleted for good in Drive ends up in the trash here', async () => {
    await share();
    drive.remove(drive.find('Plan.md').id);
    await laptop.sync();
    expect(laptop.live()).toEqual([]);
    expect(laptop.trash()).toHaveLength(1);
    // Restoring uploads it again.
    laptop.library.restoreNote(laptop.trash()[0]?.id ?? '');
    await laptop.sync();
    expect(drive.paths()).toContain('NoteSync/Plan.md');
  });

  test('a file moved out of the NoteSync folder is no longer a note, but stays in Drive', async () => {
    await share();
    drive.move(drive.find('Plan.md').id, drive.rootId);
    await laptop.sync();
    expect(laptop.live()).toEqual([]);
    expect(drive.paths()).toContain('Plan.md');
  });

  test('deleting a folder trashes its notes one by one', async () => {
    const folder = laptop.library.createFolder('Work');
    const sub = laptop.library.createFolder('Deep', folder.id);
    laptop.library.createNote({ title: 'A', content: 'a', folderId: folder.id });
    laptop.library.createNote({ title: 'B', content: 'b', folderId: sub.id });
    await laptop.sync();
    await phone.sync();

    laptop.library.deleteFolder(folder.id);
    await laptop.sync();
    expect(drive.paths()).toEqual(['NoteSync/']);
    expect(['A.md', 'B.md', 'Work', 'Deep'].map((name) => drive.find(name).trashed)).toEqual(
      Array(4).fill(true),
    );
    await phone.sync();
    expect(phone.outline()).toEqual([]);
    expect(phone.trash()).toHaveLength(2);
    expect(phone.library.folders.size).toBe(0);
  });

  test('restores one note of a deleted folder without the others', async () => {
    const folder = laptop.library.createFolder('Work');
    const a = laptop.library.createNote({ title: 'A', content: 'a', folderId: folder.id });
    laptop.library.createNote({ title: 'B', content: 'b', folderId: folder.id });
    await laptop.sync();
    laptop.library.deleteFolder(folder.id);
    await laptop.sync();

    expect(laptop.library.restoreNote(a.id)).toBe(false);
    await laptop.sync();
    await phone.sync();
    expect(drive.paths()).toEqual(['NoteSync/', 'NoteSync/A.md']);
    expect(phone.outline()).toEqual(['A = a']);
  });

  test('a folder trashed in the Drive interface takes its notes along, and brings them back', async () => {
    const folder = laptop.library.createFolder('Work');
    laptop.library.createNote({ title: 'A', content: 'a', folderId: folder.id });
    await laptop.sync();
    drive.trash(drive.find('Work').id);
    await laptop.sync();
    expect(laptop.outline()).toEqual([]);
    expect(laptop.trash()).toHaveLength(1);

    drive.untrash(drive.find('Work').id);
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Work/', 'Work/A = a']);
  });

  test('rescues an unsynced edit from a folder that was trashed elsewhere', async () => {
    const folder = laptop.library.createFolder('Work');
    const a = laptop.library.createNote({ title: 'A', content: 'v1', folderId: folder.id });
    laptop.library.createNote({ title: 'B', content: 'b', folderId: folder.id });
    await laptop.sync();
    drive.trash(drive.find('Work').id);
    laptop.library.setContent(a.id, 'v2');
    await laptop.sync();
    expect(laptop.outline()).toEqual(['A = v2']);
    expect(drive.paths()).toEqual(['NoteSync/', 'NoteSync/A.md']);
  });

  test('a folder survives its deletion when another device added a note to it', async () => {
    const folder = laptop.library.createFolder('Work');
    laptop.library.createNote({ title: 'Old', content: 'old', folderId: folder.id });
    await laptop.sync();
    await phone.sync();
    laptop.library.deleteFolder(folder.id);
    phone.library.createNote({ title: 'New', content: 'new', folderId: phone.folder('Work').id });
    await phone.sync();
    await laptop.sync();
    await phone.sync();
    expect(laptop.outline()).toEqual(['Work/', 'Work/New = new']);
    expect(phone.outline()).toEqual(laptop.outline());
  });

  test('brings back every folder above something new, not just the closest one', async () => {
    const top = laptop.library.createFolder('Top');
    laptop.library.createFolder('Middle', top.id);
    await laptop.sync();
    await phone.sync();
    laptop.library.deleteFolder(top.id);
    phone.library.createFolder('New', phone.folder('Middle').id);
    await phone.sync();
    await laptop.sync();
    await phone.sync();
    expect(laptop.outline()).toEqual(['Top/', 'Top/Middle/', 'Top/Middle/New/']);
    expect(phone.outline()).toEqual(laptop.outline());
  });

  test('deleting for good leaves the Drive copy in the Drive trash', async () => {
    await share();
    const { id } = laptop.note('Plan');
    laptop.library.trashNote(id);
    laptop.library.purgeNote(id);
    expect(laptop.library.getSnapshot().notes).toEqual([]);
    await laptop.sync();
    expect(laptop.library.notes.size).toBe(0);
    expect(drive.find('Plan.md').trashed).toBe(true);
    await laptop.sync({ full: true });
    expect(laptop.library.notes.size).toBe(0);
  });

  test('brings back a note deleted for good here but edited elsewhere', async () => {
    await share('Plan', 'v1');
    phone.library.setContent(phone.note('Plan').id, 'v2');
    await phone.sync();
    laptop.library.purgeNote(laptop.note('Plan').id);
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Plan = v2']);
  });
});

describe('when things go wrong', () => {
  test('goes offline cleanly and catches up later', async () => {
    laptop.library.createNote({ title: 'A', content: 'a' });
    drive.fault = () => 'drop';
    await expect(laptop.sync()).rejects.toThrow(OfflineError);
    drive.fault = () => null;
    await laptop.sync();
    expect(drive.paths()).toEqual(['NoteSync/', 'NoteSync/A.md']);
  });

  test('does not create a second file when the answer to an upload is lost', async () => {
    laptop.library.createNote({ title: 'A', content: 'a' });
    drive.fault = ({ method, path }) =>
      method === 'POST' && path.startsWith('/upload') ? 'lose' : null;
    await expect(laptop.sync()).rejects.toThrow(OfflineError);
    drive.fault = () => null;
    laptop.library.setContent(laptop.note('A').id, 'a, edited');
    const report = await laptop.sync();
    await laptop.sync();
    expect(report.conflicts).toEqual([]);
    expect(drive.paths()).toEqual(['NoteSync/', 'NoteSync/A.md']);
    expect(drive.find('A.md').content).toBe('a, edited');
  });

  test('does not mistake its own lost upload for a conflict', async () => {
    await share('Plan', 'Meet on Monday');
    const { id } = laptop.note('Plan');
    laptop.library.setContent(id, 'Meet on Tuesday');
    drive.fault = ({ method }) => (method === 'PATCH' ? 'lose' : null);
    await expect(laptop.sync()).rejects.toThrow(OfflineError);
    drive.fault = () => null;
    laptop.library.setContent(id, 'Meet on Wednesday');
    const report = await laptop.sync();
    expect(report.conflicts).toEqual([]);
    expect(laptop.outline()).toEqual(['Plan = Meet on Wednesday']);
    expect(drive.find('Plan.md').content).toBe('Meet on Wednesday');
  });

  test('retries when Drive is busy', async () => {
    laptop.library.createNote({ title: 'A', content: 'a' });
    let failures = 0;
    drive.fault = ({ method }) => (method === 'POST' && failures++ % 3 !== 2 ? 429 : null);
    await laptop.sync();
    expect(drive.paths()).toEqual(['NoteSync/', 'NoteSync/A.md']);
  });

  test('does not take a file for deleted because a listing misses it', async () => {
    const folder = laptop.library.createFolder('Work');
    laptop.library.createNote({ title: 'A', content: 'a', folderId: folder.id });
    await laptop.sync();
    drive.unlisted.add(drive.find('A.md').id).add(drive.find('Work').id);
    await laptop.sync({ full: true });
    expect(laptop.outline()).toEqual(['Work/', 'Work/A = a']);
    expect(laptop.engine.hasPendingChanges()).toBe(false);
  });

  test('reports a file Drive refuses and syncs the rest', async () => {
    await share('Locked', 'v1');
    laptop.library.createNote({ title: 'Other', content: 'other' });
    laptop.library.setContent(laptop.note('Locked').id, 'v2');
    drive.readOnly.add(drive.find('Locked.md').id);
    const report = await laptop.sync();
    expect(report.issues.map((issue) => issue.title)).toEqual(['Locked']);
    expect(drive.paths()).toContain('NoteSync/Other.md');
    expect(laptop.note('Locked').content).toBe('v2');
  });

  test('stops instead of emptying the library when the NoteSync folder is deleted', async () => {
    await share();
    drive.trash(drive.find('NoteSync').id);
    await expect(laptop.sync()).rejects.toThrow(RootMissingError);
    expect(laptop.live()).toHaveLength(1);

    await laptop.engine.unlink();
    await laptop.link();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Plan = one\n\ntwo\n\nthree\n']);
    // The other device follows to the new folder without uploading everything twice.
    await phone.sync();
    expect(phone.outline()).toEqual(laptop.outline());
    expect(drive.paths()).toEqual(['NoteSync/', 'NoteSync/Plan.md']);
  });

  test('ends up with one NoteSync folder when two devices connect at the same time', async () => {
    laptop.library.createNote({ title: 'A', content: 'a' });
    phone.library.createNote({ title: 'B', content: 'b' });
    await Promise.all([laptop.sync(), phone.sync()]);
    for (const device of [laptop, phone, laptop, phone]) await device.sync({ full: true });
    expect(laptop.outline()).toEqual(['A = a', 'B = b']);
    expect(phone.outline()).toEqual(laptop.outline());
    expect(drive.paths()).toEqual(['NoteSync/', 'NoteSync/A.md', 'NoteSync/B.md']);
  });

  test('starts over when Drive no longer accepts the change token', async () => {
    await share('Plan', 'v1');
    const state = await laptop.engine.readState();
    if (state) await laptop.engine.writeState({ ...state, pageToken: '999999' });
    drive.write(drive.find('Plan.md').id, 'v2');
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Plan = v2']);
  });
});
