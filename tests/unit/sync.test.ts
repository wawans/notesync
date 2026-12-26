import { describe, expect } from 'vitest';
import { isItemDirty, SEED_REV } from '../../src/library/types.ts';
import { OfflineError } from '../../src/sync/drive.ts';
import { RootMissingError } from '../../src/sync/engine.ts';
import type { Device } from '../support/device.ts';
import type { FakeDrive } from '../support/fake-drive.ts';
import { googleDocsFile } from '../support/google-docs.ts';
import { isReal, test } from '../support/sync-test.ts';

/** Puts one note on both devices. */
async function share(
  { laptop, phone }: { laptop: Device; phone: Device },
  title = 'Plan',
  content = 'one\n\ntwo\n\nthree\n',
) {
  laptop.library.createNote({ title, content });
  await laptop.sync();
  await phone.sync();
}

describe('uploading and downloading', () => {
  test('stores notes as Markdown files in folders that mirror the library', async ({
    drive,
    laptop,
  }) => {
    const work = laptop.library.createFolder('Work');
    const deep = laptop.library.createFolder('Clients', work.id);
    laptop.library.createNote({ title: 'Loose', content: 'top level' });
    laptop.library.createNote({ title: 'Acme', content: '# Acme', folderId: deep.id });
    await laptop.sync();

    expect(await drive.paths()).toEqual([
      'NoteSync/',
      'NoteSync/Loose.md',
      'NoteSync/Work/',
      'NoteSync/Work/Clients/',
      'NoteSync/Work/Clients/Acme.md',
    ]);
    expect(await drive.find('Acme.md')).toMatchObject({
      content: '# Acme',
      mimeType: 'text/markdown',
    });
    expect(laptop.engine.hasPendingChanges()).toBe(false);
  });

  test('brings a second device up to date', async ({ laptop, phone }) => {
    const folder = laptop.library.createFolder('Work');
    laptop.library.createNote({ title: 'A', content: 'text', folderId: folder.id, pinned: true });
    await laptop.sync();
    await phone.sync();
    expect(phone.outline()).toEqual(['Work/', 'Work/A * = text']);
    expect(phone.engine.hasPendingChanges()).toBe(false);
  });

  test('carries edits, renames, moves and pins across', async ({ drive, laptop, phone }) => {
    await share({ laptop, phone }, 'Plan', 'v1');
    const folder = phone.library.createFolder('Done');
    const { id } = phone.note('Plan');
    phone.library.setContent(id, 'v2');
    phone.library.setTitle(id, 'Final plan');
    phone.library.move(id, folder.id);
    phone.library.setPinned(id, true);
    await phone.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Done/', 'Done/Final plan * = v2']);
    expect(await drive.paths()).toEqual([
      'NoteSync/',
      'NoteSync/Done/',
      'NoteSync/Done/Final plan.md',
    ]);
  });

  test('syncs many notes at once', async ({ laptop, phone }) => {
    for (let i = 0; i < 60; i++) laptop.library.createNote({ title: `Note ${i}`, content: `${i}` });
    await laptop.sync();
    await phone.sync();
    expect(phone.outline()).toEqual(laptop.outline());
    expect(phone.live()).toHaveLength(60);
  });

  test('keeps odd titles and text intact', async ({ laptop, phone }) => {
    const content = '--notesync\r\n\n```\n--\n```\nemoji 🗒️, "quotes" & <tags>\n';
    laptop.library.createNote({ title: "Q3/Q4: what's next?", content });
    await laptop.sync();
    await phone.sync();
    expect(phone.live()[0]).toMatchObject({
      title: "Q3/Q4: what's next?",
      content: content.replace('\r\n', '\n'),
    });
  });

  test('leaves blank notes on the device until something is written', async ({ drive, laptop }) => {
    laptop.library.createNote();
    await laptop.sync();
    expect(await drive.paths()).toEqual(['NoteSync/']);
  });

  test('uploads an untitled note as Untitled.md without giving it a title here', async ({
    drive,
    laptop,
  }) => {
    const note = laptop.library.createNote({ content: 'text' });
    await laptop.sync();
    await laptop.sync({ full: true });
    expect(await drive.paths()).toContain('NoteSync/Untitled.md');
    expect(laptop.library.notes.get(note.id)?.title).toBe('');
  });

  test('only asks for the change log when nothing happened here', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone });
    await laptop.sync();
    await drive.add({ name: 'Outside.md' });
    drive.requests.length = 0;
    await laptop.sync();
    await laptop.sync();
    expect([...new Set(drive.requests.map(({ path }) => path))]).toEqual(['/drive/v3/changes']);
  });

  test('compares everything from time to time', async ({ drive, laptop, phone }) => {
    await share({ laptop, phone }, 'Plan', 'v1');
    await drive.write('Plan.md', 'v2');
    await drive.settled();
    const state = await laptop.engine.readState();
    const pageToken = await laptop.latestToken();
    if (!state) throw new Error('Not linked');
    // As if the change log had said nothing.
    await laptop.engine.writeState({ ...state, pageToken });
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Plan = v1']);
    const comparedAt = Date.now() - 2 * 60 * 60_000;
    await laptop.engine.writeState({ ...state, pageToken, comparedAt });
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Plan = v2']);
  });

  test('uploads what is typed while a sync is running', async ({ drive, laptop, phone }) => {
    await share({ laptop, phone }, 'Plan', 'v1');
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
    expect((await drive.find('Plan.md')).content).toBe('v3');
  });
});

describe('edits on two devices', () => {
  test('merges changes to different parts of a note', async ({ laptop, phone }) => {
    await share({ laptop, phone }, 'Plan', 'one\n\ntwo\n\nthree\n');
    laptop.library.setContent(laptop.note('Plan').id, 'ONE\n\ntwo\n\nthree\n');
    phone.library.setContent(phone.note('Plan').id, 'one\n\ntwo\n\nTHREE\n');
    await laptop.sync();
    const report = await phone.sync();
    await laptop.sync();
    expect(report.conflicts).toEqual([]);
    expect(laptop.outline()).toEqual(['Plan = ONE\n\ntwo\n\nTHREE\n']);
    expect(phone.outline()).toEqual(laptop.outline());
  });

  test('keeps both versions when the same words changed', async ({ laptop, phone }) => {
    await share({ laptop, phone }, 'Plan', 'Meet on Monday');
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

  test('combines a rename on one side with an edit on the other', async ({ laptop, phone }) => {
    await share({ laptop, phone }, 'Plan', 'v1');
    laptop.library.setTitle(laptop.note('Plan').id, 'Roadmap');
    phone.library.setContent(phone.note('Plan').id, 'v2');
    await laptop.sync();
    await phone.sync();
    await laptop.sync();
    expect(phone.outline()).toEqual(['Roadmap = v2']);
    expect(laptop.outline()).toEqual(['Roadmap = v2']);
  });

  test('does not miss an edit that lands just before our rename is sent', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone }, 'Plan', 'v1');
    laptop.library.setTitle(laptop.note('Plan').id, 'Roadmap');
    drive.onRequest = async ({ method }) => {
      if (method !== 'PATCH') return;
      drive.onRequest = () => {};
      await drive.write('Plan.md', 'v2 from elsewhere');
    };
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Roadmap = v2 from elsewhere']);
    expect((await drive.find('Roadmap.md')).content).toBe('v2 from elsewhere');
  });

  test('looks again right before overwriting text', async ({ drive, laptop, phone }) => {
    await share({ laptop, phone }, 'Plan', 'one\n\ntwo\n');
    await laptop.sync();
    const { id } = laptop.note('Plan');
    laptop.library.setContent(id, 'one\n\nTWO\n');
    let armed = true;
    drive.onRequest = async ({ method, path }) => {
      if (!armed || method !== 'GET' || !path.startsWith('/drive/v3/files/')) return;
      armed = false;
      await drive.write('Plan.md', 'ONE\n\ntwo\n');
    };
    await laptop.sync();
    expect((await drive.find('Plan.md')).content).toBe('ONE\n\nTWO\n');
    expect(laptop.note('Plan').content).toBe('ONE\n\nTWO\n');
  });

  test('waits when a note was moved to a folder this device has not seen', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone }, 'Plan', 'v1');
    await laptop.sync();
    laptop.library.setContent(laptop.note('Plan').id, 'v2');
    let armed = true;
    drive.onRequest = async ({ method, path }) => {
      if (!armed || method !== 'GET' || !path.startsWith('/drive/v3/files/')) return;
      armed = false;
      const folder = await drive.add({
        name: 'New place',
        mimeType: 'application/vnd.google-apps.folder',
        parent: (await drive.find('NoteSync')).id,
      });
      await drive.move('Plan.md', folder.id);
    };
    await laptop.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['New place/', 'New place/Plan = v2']);
    expect(await drive.paths()).toContain('NoteSync/New place/Plan.md');
  });

  test('joins folders with the same name created before connecting', async ({ laptop, phone }) => {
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

  test('does not duplicate notes that were imported on both devices', async ({
    drive,
    laptop,
    phone,
  }) => {
    laptop.library.createNote({ title: 'Same', content: 'same' });
    phone.library.createNote({ title: 'Same', content: 'same' });
    await laptop.sync();
    await phone.sync();
    expect(phone.outline()).toEqual(['Same = same']);
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/Same.md']);
  });

  test('drops the untouched welcome note on a device that joins existing notes', async ({
    laptop,
    phone,
  }) => {
    laptop.library.createNote({ title: 'Welcome', content: 'hi', rev: SEED_REV });
    await laptop.sync();
    laptop.library.setContent(laptop.note('Welcome').id, 'my own words');
    await laptop.sync();
    phone.library.createNote({ title: 'Welcome', content: 'hi', rev: SEED_REV });
    await phone.sync();
    expect(phone.outline()).toEqual(['Welcome = my own words']);
  });

  test('untangles two folders that were moved into each other', async ({ laptop, phone }) => {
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

describe('edits in Google Docs', () => {
  const before = googleDocsFile('typed-word.md');
  const after = googleDocsFile('typed-word.docs.md');
  const withWord = (text: string) =>
    text.replace('after this colon:', 'after this colon: NoteSync');

  test('brings the change to every device, but not the new layout', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone }, 'Plan', before);
    await drive.write('Plan.md', after);
    await laptop.sync();
    await phone.sync();
    expect(laptop.note('Plan').content).toBe(withWord(before));
    expect(phone.note('Plan').content).toBe(withWord(before));
    // Someone may still be typing in Docs, so the layout alone is no reason to write to Drive.
    expect(isItemDirty(laptop.note('Plan'))).toBe(false);
    expect((await drive.find('Plan.md')).content).toBe(after);

    laptop.library.setContent(laptop.note('Plan').id, `${withWord(before)}\nMore`);
    await laptop.sync();
    await phone.sync();
    expect((await drive.find('Plan.md')).content).toBe(`${withWord(before)}\nMore`);
    expect(phone.note('Plan').content).toBe(`${withWord(before)}\nMore`);
  });

  test('goes together with an edit made here at the same time', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone }, 'Plan', before);
    const own = before
      .replace('- dash two\n', '- dash two\n- dash three\n')
      .replace('|     1 |', '|     7 |')
      .replace('The last line', 'The very last line');
    laptop.library.setContent(laptop.note('Plan').id, own);
    await drive.write('Plan.md', after);
    expect((await laptop.sync()).conflicts).toEqual([]);
    await phone.sync();
    expect(laptop.note('Plan').content).toBe(withWord(own));
    expect(phone.note('Plan').content).toBe(withWord(own));
  });

  test('looks the same on a device that does not know the note yet', async ({
    drive,
    laptop,
    phone,
  }) => {
    laptop.library.createNote({ title: 'Plan', content: before });
    await laptop.sync();
    await drive.write('Plan.md', `${after}\n\n\\#idea`);
    await phone.sync();
    expect(phone.note('Plan').content).toBe(`${withWord(before)}\n\n#idea`);
  });

  test('keeps the lines that a device has not heard of before', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone }, 'Shopping', 'Milk\nBread');
    laptop.library.setContent(laptop.note('Shopping').id, 'Milk\nBread\n\nApples\nPears');
    await laptop.sync();
    await drive.write('Shopping.md', 'Milk Bread\n\nApples Plums Pears');
    await phone.sync();
    await laptop.sync();
    expect(phone.note('Shopping').content).toBe('Milk\nBread\n\nApples Plums\nPears');
    expect(laptop.note('Shopping').content).toBe(phone.note('Shopping').content);
  });

  test('goes by what this device knows when Drive has forgotten the earlier text', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone }, 'Shopping', 'Milk\nBread');
    laptop.library.setContent(laptop.note('Shopping').id, 'Milk\nBread\n\nApples\nPears');
    await laptop.sync();
    await drive.write('Shopping.md', 'Milk Bread\n\nApples Plums Pears');
    await drive.forgetEarlier('Shopping.md');
    await phone.sync();
    expect(phone.note('Shopping').content).toBe('Milk\nBread\n\nApples Plums Pears');
  });

  test('a layout that was changed on purpose on another device counts', async ({
    laptop,
    phone,
  }) => {
    await share({ laptop, phone }, 'Plan', 'Milk\nBread');
    phone.library.setContent(phone.note('Plan').id, 'Milk Bread');
    await phone.sync();
    await laptop.sync();
    expect(laptop.note('Plan').content).toBe('Milk Bread');
  });
});

describe('earlier versions', () => {
  const HOUR = 60 * 60_000;
  const long = 'All my thoughts. '.repeat(30);

  /** A note that was last changed some hours ago. */
  async function writeBefore(device: Device, hours: number, content: string) {
    const known = device.live().find(({ title }) => title === 'Plan');
    const updatedAt = Date.now() - hours * HOUR;
    if (known) device.library.setContent(known.id, content, updatedAt);
    else device.library.createNote({ title: 'Plan', content, updatedAt });
    await device.sync();
  }

  test('Drive keeps what was there before a break', async ({ drive, laptop, phone }) => {
    await writeBefore(laptop, 3, 'one');
    await writeBefore(laptop, 2, 'one two');
    await phone.sync();
    // A break is a break, no matter which device goes on after it.
    await writeBefore(phone, 0, 'one two three');
    await writeBefore(phone, 0, 'one two three four');
    expect(await drive.keptVersions('Plan.md')).toEqual(['one', 'one two']);
    expect((await drive.find('Plan.md')).content).toBe('one two three four');
    // The mark is no news for anybody.
    await laptop.sync();
    drive.requests.length = 0;
    await laptop.sync();
    await phone.sync();
    expect([...new Set(drive.requests.map(({ path }) => path))]).toEqual(['/drive/v3/changes']);
  });

  test('Drive keeps what is mostly gone', async ({ drive, laptop }) => {
    await writeBefore(laptop, 0, long);
    await writeBefore(laptop, 0, `${long} More.`);
    await writeBefore(laptop, 0, 'Oh no');
    expect(await drive.keptVersions('Plan.md')).toEqual([`${long} More.`]);
  });

  test('knows when each of them was written, and what it says', async ({
    drive,
    laptop,
    phone,
  }) => {
    await writeBefore(laptop, 2, 'one\r\ntwo');
    await writeBefore(laptop, 1, 'one\ntwo\nthree');
    await phone.sync();
    const { synced, updatedAt } = phone.note('Plan');
    const fileId = synced?.fileId ?? '';
    const [first, second] = await phone.client.revisions(fileId);
    expect(first).toMatchObject({ isKept: true, author: null, size: 8 });
    expect(second).toMatchObject({ isKept: false, author: null, size: 13, at: updatedAt });
    expect((updatedAt - (first?.at ?? 0)) / HOUR).toBeCloseTo(1, 2);
    expect(await phone.client.downloadRevision(fileId, first?.id ?? '')).toBe('one\ntwo');
    expect(await drive.versions(fileId)).toHaveLength(2);
  });

  test('syncs all the same when Drive refuses to keep something', async ({ drive, laptop }) => {
    await writeBefore(laptop, 2, 'one');
    const refusal = laptop.failWhen(({ path }) => path.includes('/revisions/'), 403, 'forbidden');
    laptop.library.setContent(laptop.note('Plan').id, 'one two');
    const report = await laptop.sync();
    refusal.stop();
    expect(report.issues).toEqual([]);
    expect(laptop.engine.hasPendingChanges()).toBe(false);
    expect((await drive.find('Plan.md')).content).toBe('one two');
    expect(await drive.keptVersions('Plan.md')).toEqual([]);
  });

  // It would take minutes to fill the real one.
  test.skipIf(isReal)('makes room when Drive has no more', async ({ drive, laptop }) => {
    (drive as FakeDrive).mostKept = 3;
    for (const hours of [100, 60, 59, 20, 10]) await writeBefore(laptop, hours, `${hours}`);
    await writeBefore(laptop, 0, 'now');
    // The first one always stays, and of two that are close to each other only one.
    expect(await drive.keptVersions('Plan.md')).toEqual(['100', '20', '10']);
  });

  test('this device keeps what a sync has replaced', async ({ laptop, phone }) => {
    await share({ laptop, phone }, 'Plan', 'one');
    phone.library.setContent(phone.note('Plan').id, 'two');
    await phone.sync();
    await laptop.sync();
    const { id, content } = laptop.note('Plan');
    expect(content).toBe('two');
    expect((await laptop.library.versions(id)).map((version) => version.content)).toEqual(['one']);
  });
});

describe('deleting and restoring', () => {
  test('moves a note to the trash everywhere, and back', async ({ drive, laptop, phone }) => {
    await share({ laptop, phone });
    const { id } = laptop.note('Plan');
    laptop.library.trash(id);
    await laptop.sync();
    expect((await drive.find('Plan.md')).explicitlyTrashed).toBe(true);
    await phone.sync();
    expect(phone.live()).toEqual([]);
    expect(phone.trash()).toHaveLength(1);

    phone.library.restore(phone.trash()[0]?.id ?? '');
    await phone.sync();
    await laptop.sync();
    expect(laptop.note('Plan').id).toBe(id);
    expect((await drive.find('Plan.md')).explicitlyTrashed).toBe(false);
  });

  test('an edit elsewhere beats a deletion', async ({ drive, laptop, phone }) => {
    await share({ laptop, phone }, 'Plan', 'v1');
    laptop.library.trash(laptop.note('Plan').id);
    phone.library.setContent(phone.note('Plan').id, 'v2');

    await phone.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Plan = v2']);
    expect((await drive.find('Plan.md')).explicitlyTrashed).toBe(false);
  });

  test('an unsynced edit here beats a deletion elsewhere', async ({ laptop, phone }) => {
    await share({ laptop, phone }, 'Plan', 'v1');
    laptop.library.trash(laptop.note('Plan').id);
    phone.library.setContent(phone.note('Plan').id, 'v2');

    await laptop.sync();
    await phone.sync();
    await laptop.sync();
    expect(phone.outline()).toEqual(['Plan = v2']);
    expect(laptop.outline()).toEqual(['Plan = v2']);
  });

  test('a file deleted for good in Drive ends up in the trash here', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone });
    await drive.remove('Plan.md');
    await laptop.sync();
    expect(laptop.live()).toEqual([]);
    expect(laptop.trash()).toHaveLength(1);
    // Restoring uploads it again.
    laptop.library.restore(laptop.trash()[0]?.id ?? '');
    await laptop.sync();
    expect(await drive.paths()).toContain('NoteSync/Plan.md');
  });

  test('a restored note stays, even if Drive has emptied its trash in the meantime', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone });
    const { id } = laptop.note('Plan');
    laptop.library.trash(id);
    await laptop.sync();
    await drive.remove('Plan.md');
    await laptop.sync();
    laptop.library.restore(id);
    await laptop.sync();
    await laptop.sync();
    expect(laptop.live()).toHaveLength(1);
    expect(await drive.paths()).toContain('NoteSync/Plan.md');
  });

  test('a file moved out of the NoteSync folder is no longer a note, but stays in Drive', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone });
    await drive.move('Plan.md', drive.rootId);
    await laptop.sync();
    expect(laptop.live()).toEqual([]);
    expect(await drive.paths()).toContain('Plan.md');
  });

  test('deleting a folder trashes its notes one by one', async ({ drive, laptop, phone }) => {
    const folder = laptop.library.createFolder('Work');
    const sub = laptop.library.createFolder('Deep', folder.id);
    laptop.library.createNote({ title: 'A', content: 'a', folderId: folder.id });
    laptop.library.createNote({ title: 'B', content: 'b', folderId: sub.id });
    await laptop.sync();
    await phone.sync();

    laptop.library.deleteFolder(folder.id);
    await laptop.sync();
    expect(await drive.paths()).toEqual(['NoteSync/']);
    for (const name of ['A.md', 'B.md', 'Work', 'Deep']) {
      expect((await drive.find(name)).explicitlyTrashed).toBe(true);
    }
    await phone.sync();
    expect(phone.outline()).toEqual([]);
    expect(phone.trash()).toHaveLength(2);
    expect(phone.library.folders.size).toBe(0);
  });

  test('restores one note of a deleted folder without the others', async ({
    drive,
    laptop,
    phone,
  }) => {
    const folder = laptop.library.createFolder('Work');
    const a = laptop.library.createNote({ title: 'A', content: 'a', folderId: folder.id });
    laptop.library.createNote({ title: 'B', content: 'b', folderId: folder.id });
    await laptop.sync();
    laptop.library.deleteFolder(folder.id);
    await laptop.sync();

    expect(laptop.library.restore(a.id)).toBe(false);
    await laptop.sync();
    await phone.sync();
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/A.md']);
    expect(phone.outline()).toEqual(['A = a']);
  });

  test('a folder trashed in the Drive interface takes its notes along, and brings them back', async ({
    drive,
    laptop,
  }) => {
    const folder = laptop.library.createFolder('Work');
    laptop.library.createNote({ title: 'A', content: 'a', folderId: folder.id });
    await laptop.sync();
    await drive.trash('Work');
    await laptop.sync();
    expect(laptop.outline()).toEqual([]);
    expect(laptop.trash()).toHaveLength(1);

    await drive.untrash('Work');
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Work/', 'Work/A = a']);
  });

  test('rescues an unsynced edit from a folder that was trashed elsewhere', async ({
    drive,
    laptop,
  }) => {
    const folder = laptop.library.createFolder('Work');
    const a = laptop.library.createNote({ title: 'A', content: 'v1', folderId: folder.id });
    laptop.library.createNote({ title: 'B', content: 'b', folderId: folder.id });
    await laptop.sync();
    await drive.trash('Work');
    laptop.library.setContent(a.id, 'v2');
    await laptop.sync();
    expect(laptop.outline()).toEqual(['A = v2']);
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/A.md']);
  });

  test('a folder survives its deletion when another device added a note to it', async ({
    laptop,
    phone,
  }) => {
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

  test('brings back every folder above something new, not just the closest one', async ({
    laptop,
    phone,
  }) => {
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

  test('deleting for good leaves the Drive copy in the Drive trash', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone });
    const { id } = laptop.note('Plan');
    laptop.library.trash(id);
    laptop.library.purge(id);
    expect(laptop.library.getSnapshot().notes).toEqual([]);
    await laptop.sync();
    expect(laptop.library.notes.size).toBe(0);
    expect((await drive.find('Plan.md')).explicitlyTrashed).toBe(true);
    await laptop.sync({ full: true });
    expect(laptop.library.notes.size).toBe(0);
  });

  test('brings back a note deleted for good here but edited elsewhere', async ({
    laptop,
    phone,
  }) => {
    await share({ laptop, phone }, 'Plan', 'v1');
    phone.library.setContent(phone.note('Plan').id, 'v2');
    await phone.sync();
    laptop.library.purge(laptop.note('Plan').id);
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Plan = v2']);
  });
});

/** Drive does many things a few seconds late. These tests don't wait for it. */
describe('while Drive is still busy with the last change', () => {
  test('a folder that has just been trashed takes its notes along', async ({ drive, laptop }) => {
    const folder = laptop.library.createFolder('Work');
    const deep = laptop.library.createFolder('Deep', folder.id);
    laptop.library.createNote({ title: 'A', content: 'a', folderId: folder.id });
    laptop.library.createNote({ title: 'B', content: 'b', folderId: deep.id });
    await laptop.sync();
    await drive.trash('Work');
    await laptop.engine.sync({ full: true });
    expect(laptop.outline()).toEqual([]);
    expect(laptop.trash()).toHaveLength(2);
    await laptop.sync({ full: true });
    expect(laptop.trash()).toHaveLength(2);
    expect(await drive.paths()).toEqual(['NoteSync/']);
  });

  test('a folder that has just been restored brings its notes back', async ({ drive, laptop }) => {
    const folder = laptop.library.createFolder('Work');
    const deep = laptop.library.createFolder('Deep', folder.id);
    laptop.library.createNote({ title: 'A', content: 'a', folderId: deep.id });
    await laptop.sync();
    await drive.trash('Work');
    await laptop.sync();
    await drive.untrash('Work');
    await laptop.engine.sync({ full: true });
    expect(laptop.outline()).toEqual(['Work/', 'Work/Deep/', 'Work/Deep/A = a']);
    await laptop.sync({ full: true });
    expect(laptop.outline()).toEqual(['Work/', 'Work/Deep/', 'Work/Deep/A = a']);
  });

  test('a restored note stays, even if its folder was trashed elsewhere', async ({
    drive,
    laptop,
  }) => {
    const folder = laptop.library.createFolder('Work');
    const note = laptop.library.createNote({ title: 'A', content: 'a', folderId: folder.id });
    laptop.library.trash(note.id);
    laptop.library.restore(note.id);
    await laptop.sync();
    laptop.library.trash(note.id);
    await laptop.sync();
    laptop.library.restore(note.id);
    // The device looks for news, finds none, and only then the folder disappears.
    let isArmed = true;
    drive.onRequest = async ({ method }) => {
      if (!isArmed || method !== 'PATCH') return;
      isArmed = false;
      await drive.trash('Work');
      await drive.settled();
    };
    await laptop.sync();
    await laptop.sync();
    await laptop.sync({ full: true });
    expect(laptop.outline()).toEqual(['A = a']);
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/A.md']);
  });

  test('what was moved out of a folder stays, even if the folder was trashed elsewhere', async ({
    drive,
    laptop,
  }) => {
    const folder = laptop.library.createFolder('Work');
    const deep = laptop.library.createFolder('Deep', folder.id);
    const a = laptop.library.createNote({ title: 'A', content: 'a', folderId: folder.id });
    laptop.library.createNote({ title: 'B', content: 'b', folderId: deep.id });
    await laptop.sync();
    laptop.library.move(a.id, null);
    laptop.library.moveFolder(deep.id, null);
    let isArmed = true;
    drive.onRequest = async ({ method }) => {
      if (!isArmed || method !== 'PATCH') return;
      isArmed = false;
      await drive.trash('Work');
      await drive.settled();
    };
    await laptop.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['A = a', 'Deep/', 'Deep/B = b']);
    expect(await drive.paths()).toEqual([
      'NoteSync/',
      'NoteSync/A.md',
      'NoteSync/Deep/',
      'NoteSync/Deep/B.md',
    ]);
  });

  test('an edit in a folder that was trashed and restored does not become a second note', async ({
    drive,
    laptop,
  }) => {
    const folder = laptop.library.createFolder('Work');
    const a = laptop.library.createNote({ title: 'A', content: 'v1', folderId: folder.id });
    await laptop.sync();
    laptop.library.setContent(a.id, 'v2');
    await drive.trash('Work');
    await drive.settled();
    await drive.untrash('Work');
    await laptop.engine.sync();
    await laptop.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Work/', 'Work/A = v2']);
    expect(await drive.entries()).toHaveLength(3);
    expect((await drive.find('A.md')).content).toBe('v2');
  });

  test('looks again when a listing misses what the change log mentions', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone }, 'Plan', 'v1');
    await laptop.sync();
    phone.library.createNote({ title: 'New', content: 'new' });
    await phone.sync();
    drive.unlisted.add((await drive.find('New.md')).id);
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Plan = v1']);
    drive.unlisted.clear();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['New = new', 'Plan = v1']);
  });

  test('hears about a change that the change log mentions late', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone }, 'Plan', 'v1');
    await laptop.sync();
    await drive.write('Plan.md', 'v2');
    await laptop.engine.sync();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Plan = v2']);
  });
});

describe('when things go wrong', () => {
  test('goes offline cleanly and catches up later', async ({ drive, laptop }) => {
    laptop.library.createNote({ title: 'A', content: 'a' });
    drive.fault = () => 'drop';
    await expect(laptop.sync()).rejects.toThrow(OfflineError);
    drive.fault = () => null;
    await laptop.sync();
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/A.md']);
  });

  test('does not create a second file when the answer to an upload is lost', async ({
    drive,
    laptop,
  }) => {
    laptop.library.createNote({ title: 'A', content: 'a' });
    drive.fault = ({ method, path }) =>
      method === 'POST' && path.startsWith('/upload') ? 'lose' : null;
    await expect(laptop.sync()).rejects.toThrow(OfflineError);
    drive.fault = () => null;
    laptop.library.setContent(laptop.note('A').id, 'a, edited');
    const report = await laptop.sync();
    await laptop.sync();
    expect(report.conflicts).toEqual([]);
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/A.md']);
    expect((await drive.find('A.md')).content).toBe('a, edited');
  });

  test('does not mistake its own lost upload for a conflict', async ({ drive, laptop, phone }) => {
    await share({ laptop, phone }, 'Plan', 'Meet on Monday');
    const { id } = laptop.note('Plan');
    laptop.library.setContent(id, 'Meet on Tuesday');
    drive.fault = ({ method }) => (method === 'PATCH' ? 'lose' : null);
    await expect(laptop.sync()).rejects.toThrow(OfflineError);
    drive.fault = () => null;
    laptop.library.setContent(id, 'Meet on Wednesday');
    const report = await laptop.sync();
    expect(report.conflicts).toEqual([]);
    expect(laptop.outline()).toEqual(['Plan = Meet on Wednesday']);
    expect((await drive.find('Plan.md')).content).toBe('Meet on Wednesday');
  });

  test('retries when Drive is busy', async ({ drive, laptop }) => {
    laptop.library.createNote({ title: 'A', content: 'a' });
    let failures = 0;
    drive.fault = ({ method }) => (method === 'POST' && failures++ % 3 !== 2 ? 429 : null);
    await laptop.sync();
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/A.md']);
  });

  test('does not take a file for deleted because a listing misses it', async ({
    drive,
    laptop,
  }) => {
    const folder = laptop.library.createFolder('Work');
    laptop.library.createNote({ title: 'A', content: 'a', folderId: folder.id });
    await laptop.sync();
    drive.unlisted.add((await drive.find('A.md')).id).add((await drive.find('Work')).id);
    await laptop.sync({ full: true });
    expect(laptop.outline()).toEqual(['Work/', 'Work/A = a']);
    expect(laptop.engine.hasPendingChanges()).toBe(false);
  });

  test('reports a file Drive refuses and syncs the rest', async ({ drive, laptop, phone }) => {
    await share({ laptop, phone }, 'Locked', 'v1');
    laptop.library.createNote({ title: 'Other', content: 'other' });
    laptop.library.setContent(laptop.note('Locked').id, 'v2');
    drive.readOnly.add((await drive.find('Locked.md')).id);
    const report = await laptop.sync();
    expect(report.issues.map((issue) => issue.title)).toEqual(['Locked']);
    expect(await drive.paths()).toContain('NoteSync/Other.md');
    expect(laptop.note('Locked').content).toBe('v2');
  });

  test('stops instead of emptying the library when the NoteSync folder is deleted', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone });
    await drive.trash('NoteSync');
    await expect(laptop.sync()).rejects.toThrow(RootMissingError);
    expect(laptop.live()).toHaveLength(1);

    await laptop.engine.unlink();
    await laptop.link();
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Plan = one\n\ntwo\n\nthree\n']);
    // The other device follows to the new folder without uploading everything twice.
    await phone.sync();
    expect(phone.outline()).toEqual(laptop.outline());
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/Plan.md']);
  });

  test('ends up with one NoteSync folder when two devices connect at the same time', async ({
    drive,
    laptop,
    phone,
  }) => {
    laptop.library.createNote({ title: 'A', content: 'a' });
    phone.library.createNote({ title: 'B', content: 'b' });
    await Promise.all([laptop.sync(), phone.sync()]);
    for (const device of [laptop, phone, laptop, phone]) await device.sync({ full: true });
    expect(laptop.outline()).toEqual(['A = a', 'B = b']);
    expect(phone.outline()).toEqual(laptop.outline());
    expect(await drive.paths()).toEqual(['NoteSync/', 'NoteSync/A.md', 'NoteSync/B.md']);
  });

  test('starts over when Drive no longer accepts the change token', async ({
    drive,
    laptop,
    phone,
  }) => {
    await share({ laptop, phone }, 'Plan', 'v1');
    const state = await laptop.engine.readState();
    if (state) await laptop.engine.writeState({ ...state, pageToken: 'expired' });
    await drive.write('Plan.md', 'v2');
    await laptop.sync();
    expect(laptop.outline()).toEqual(['Plan = v2']);
    drive.requests.length = 0;
    await laptop.sync();
    expect([...new Set(drive.requests.map(({ path }) => path))]).toEqual(['/drive/v3/changes']);
  });
});
