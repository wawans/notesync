import { expect, test } from 'vitest';
import type { Id } from '../../src/library/types.ts';
import { OfflineError } from '../../src/sync/drive.ts';
import type { Picked } from '../../src/sync/engine.ts';
import { md5 } from '../../src/sync/md5.ts';
import { Device } from '../support/device.ts';
import { FakeDrive, type Fault } from '../support/fake-drive.ts';
import { RealDrive } from '../support/real-drive.ts';
import { isReal } from '../support/sync-test.ts';

/** Small seeded generator (mulberry32), so that a failing run can be repeated. */
function randomizer(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (probability: number) => next() < probability,
    pick: <T>(items: readonly T[]): T | undefined => items[Math.floor(next() * items.length)],
    int: (max: number) => Math.floor(next() * max),
  };
}

type Random = ReturnType<typeof randomizer>;

const FOLDER = 'application/vnd.google-apps.folder';

/** Every edit adds a word nobody ever removes, so lost text is easy to spot. */
class Journal {
  readonly words: string[] = [];

  add(): string {
    const word = `w${this.words.length}`;
    this.words.push(word);
    return word;
  }
}

function edit(random: Random, content: string, word: string): string {
  const lines = content.split('\n');
  const at = random.int(lines.length);
  if (random.chance(0.4)) lines.splice(at, 0, word);
  else if (random.chance(0.2)) lines.splice(at, 0, '', word, '');
  else lines[at] = random.chance(0.5) ? `${lines[at]} ${word}` : `${word} ${lines[at]}`;
  return lines.join('\n');
}

/** What was in a file before someone replaced it in Drive. That is no loss, but what they wanted. */
const replacedIn = async (drive: FakeDrive | RealDrive, file: { id: string; name: string }) =>
  file.name.endsWith('.png') ? drive.versions(file.id) : [];

interface Properties {
  appProperties?: Record<string, string>;
}

/** NoteSync marks text files that were picked as notes. */
const isNoteFile = ({ name, appProperties }: Properties & { name: string }): boolean =>
  name.endsWith('.md') || appProperties?.kind === 'note';

/** Files that are somewhere else in Drive. People do with them what they want, NoteSync must not. */
class Elsewhere {
  readonly #drive: FakeDrive | RealDrive;
  readonly #folders: string[] = [];
  /** Where people have put each file. */
  readonly places = new Map<string, { folder: string; isTrashed: boolean }>();

  constructor(drive: FakeDrive | RealDrive) {
    this.#drive = drive;
  }

  async open(): Promise<void> {
    for (const name of ['E0', 'E1']) {
      this.#folders.push((await this.#drive.add({ name, mimeType: FOLDER })).id);
    }
  }

  async meddle(random: Random, journal: Journal): Promise<void> {
    const drive = this.#drive;
    const id = random.pick([...this.places.keys()]);
    const place = this.places.get(id ?? '');
    const at = random.int(2);
    if (!id || !place || random.chance(0.35)) {
      const [name, mimeType] = random.pick([
        [`O${random.int(4)}.md`, 'text/markdown'],
        [`O${random.int(4)}.txt`, 'text/plain'],
        [`Q${random.int(4)}.png`, 'image/png'],
      ]) ?? ['', ''];
      const content = mimeType.startsWith('text/')
        ? `${journal.add()}\r\n\r\n${journal.add()}`
        : new Uint8Array(Buffer.from(journal.add()));
      const parent = this.#folders[at] ?? '';
      const file = await drive.add({ name, mimeType, parent, content });
      this.places.set(file.id, { folder: `E${at}`, isTrashed: false });
      const isShared = random.chance(0.3);
      if (isShared && drive instanceof FakeDrive) drive.foreign.add(file.id);
      return;
    }
    const file = (await drive.entries()).find((each) => each.id === id);
    if (!file) return;
    const isNote = !file.name.endsWith('.png');
    switch (random.int(6)) {
      case 0:
        await drive.trash(id);
        place.isTrashed = true;
        return;
      case 1:
        await drive.untrash(id);
        place.isTrashed = false;
        return;
      case 2:
        await drive.rename(id, `${isNote ? 'N' : 'P'}${random.int(4)}${/\.\w+$/.exec(file.name)}`);
        return;
      case 3:
        await drive.move(id, this.#folders[at] ?? '');
        place.folder = `E${at}`;
        return;
      case 4: {
        const inside = (await drive.entries()).filter(
          ({ path, isTrashed, mimeType }) =>
            `${path}/`.startsWith('NoteSync/') && !isTrashed && mimeType === FOLDER,
        );
        const target = random.pick(inside);
        if (!target || file.isTrashed) return;
        await drive.move(id, target.id);
        // From now on NoteSync takes care of it.
        this.places.delete(id);
        return;
      }
      default: {
        if (!isNote) {
          await drive.write(id, new Uint8Array(Buffer.from(journal.add())));
          return;
        }
        const before = await drive.read(id);
        const text = edit(random, before.replaceAll('\r\n', '\n'), journal.add());
        const isWindows = before.includes('\r\n') && random.chance(0.8);
        await drive.write(id, isWindows ? text.replaceAll('\n', '\r\n') : text);
      }
    }
  }

  pick(random: Random, device: Device): Picked | null {
    const fileIds = [...this.places].filter(([, { isTrashed }]) => !isTrashed).map(([id]) => id);
    const some = fileIds.filter(() => random.chance(0.5));
    const folder = random.pick(device.library.getSnapshot().folders);
    return some.length > 0 ? { fileIds: some, folderId: folder?.id ?? null } : null;
  }
}

/** What Google Docs leaves of the layout: every paragraph is one line. */
const asDocs = (text: string): string =>
  text
    .trim()
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim().replace(/\s+/g, ' '))
    .join('\n\n');

/** The same for "title = text", where the title is no part of the first paragraph. */
const entryAsDocs = (entry: string): string => asDocs(entry.replace(' = ', '\n\n'));

async function act(random: Random, device: Device, journal: Journal): Promise<void> {
  const { library } = device;
  const { notes, folders, files } = library.getSnapshot();
  const live = notes.filter((note) => note.trashedAt === null);
  const note = random.pick(live);
  const folder = random.pick(folders);
  const folderId: Id | null = random.chance(0.3) ? null : (folder?.id ?? null);

  if (random.chance(0.25)) {
    const file = random.pick(files);
    const name = `P${random.int(4)}.png`;
    // Some are large enough to be sent in parts.
    const data = () => journal.add() + '.'.repeat(random.chance(0.1) ? 1_100_000 : 0);
    if (!file || random.chance(0.4)) await device.addFile(name, data(), folderId);
    else if (file.trashedAt !== null) library.restore(file.id);
    else if (random.chance(0.3)) library.setTitle(file.id, name);
    else if (random.chance(0.5)) library.move(file.id, folderId);
    else library.trash(file.id);
    return;
  }
  switch (random.int(12)) {
    case 0:
    case 1:
      library.createNote({ title: `N${random.int(6)}`, content: journal.add(), folderId });
      return;
    case 2:
      if (note) library.setTitle(note.id, `N${random.int(6)}`);
      return;
    case 3:
      if (note) library.move(note.id, folderId);
      return;
    case 4:
      if (note) library.setPinned(note.id, !note.pinned);
      return;
    case 5:
      if (note) library.trash(note.id);
      return;
    case 6: {
      const trashed = random.pick(notes.filter((each) => each.trashedAt !== null));
      if (trashed) library.restore(trashed.id);
      return;
    }
    case 7:
      library.createFolder(`F${random.int(4)}`, folderId);
      return;
    case 8:
      if (!folder) return;
      if (random.chance(0.5)) library.renameFolder(folder.id, `F${random.int(4)}`);
      else library.moveFolder(folder.id, folderId);
      return;
    case 9:
      if (folder && random.chance(0.4)) library.deleteFolder(folder.id);
      return;
    default:
      if (note) library.setContent(note.id, edit(random, note.content, journal.add()));
  }
}

/** What a person might do in the Drive web interface in the meantime. */
async function meddle(random: Random, drive: FakeDrive | RealDrive, journal: Journal) {
  const own = (await drive.entries()).filter((file) => file.path.startsWith('NoteSync/'));
  const live = own.filter((each) => !each.isTrashed);
  const file = random.pick(live);
  if (!file) return;
  const isNote = isNoteFile(file);
  const isPicture = file.name.endsWith('.png');
  switch (random.int(5)) {
    case 0:
      await drive.trash(file.id);
      return;
    case 1: {
      const name = isPicture ? `P${random.int(4)}.png` : `F${random.int(4)}`;
      await drive.rename(file.id, isNote ? `N${random.int(6)}.md` : name);
      return;
    }
    case 2: {
      const trashed = random.pick(own.filter((each) => each.explicitlyTrashed));
      if (trashed) await drive.untrash(trashed.id);
      return;
    }
    case 3: {
      const folders = live.filter(
        (each) => each.mimeType === FOLDER && !`${each.path}/`.startsWith(`${file.path}/`),
      );
      const target = random.pick(folders);
      if (target) await drive.move(file.id, target.id);
      return;
    }
    default: {
      if (isPicture) await drive.write(file.id, new Uint8Array(Buffer.from(journal.add())));
      if (!isNote) return;
      const text = edit(random, await drive.read(file.id), journal.add());
      await drive.write(file.id, random.chance(0.5) ? asDocs(text) : text);
    }
  }
}

async function run(seed: number): Promise<void> {
  const drive = isReal ? await RealDrive.open() : new FakeDrive();
  const devices = await Promise.all([1, 2, 3].map(() => Device.create(drive)));
  try {
    await play(randomizer(seed), drive, devices);
  } finally {
    for (const device of devices) device.library.close();
    if (drive instanceof RealDrive) await drive.close();
  }
}

async function play(random: Random, drive: FakeDrive | RealDrive, devices: Device[]) {
  const journal = new Journal();
  const elsewhere = new Elsewhere(drive);
  await elsewhere.open();
  const reliability = random.pick([1, 0.97, 0.9]) ?? 1;
  const faults: Fault[] = ['drop', 'lose', 429, 500];
  const slowness = random.pick([1, 4, 20]) ?? 1;
  if (drive instanceof FakeDrive) drive.lag = () => random.int(slowness);

  for (let step = 0; step < 60; step++) {
    const device = random.pick(devices) as Device;
    if (random.chance(0.06)) await meddle(random, drive, journal);
    if (random.chance(0.1)) await elsewhere.meddle(random, journal);
    if (random.chance(0.7)) {
      await act(random, device, journal);
      continue;
    }
    drive.fault = () => (random.chance(reliability) ? null : (random.pick(faults) ?? null));
    // Keep working while the sync runs.
    drive.onRequest = async () => {
      if (random.chance(0.05)) await act(random, device, journal);
    };
    const picked = random.chance(0.25) ? elsewhere.pick(random, device) : null;
    try {
      await device.engine.sync({ full: random.chance(0.1), picked });
    } catch (error) {
      if (!(error instanceof OfflineError) && !String(error).includes('500')) throw error;
    }
    drive.fault = () => null;
    drive.onRequest = () => {};
  }

  // Everyone needs a turn to publish, then another to hear about the rest.
  let rounds = 0;
  do {
    for (const device of devices) await device.sync();
    rounds++;
  } while (
    rounds < 12 &&
    (rounds < 3 || devices.some((device) => device.engine.hasPendingChanges()))
  );

  const [first, ...others] = devices.map((device) => device.outline());
  expect(devices.filter((device) => device.engine.hasPendingChanges())).toEqual([]);
  for (const other of others) expect(other).toEqual(first);

  // Drive holds the same thing.
  const files = await Promise.all(
    (await drive.entries()).map(async (file) => ({
      ...file,
      text: file.mimeType === FOLDER ? '' : await drive.read(file.id),
    })),
  );
  const isLive = ({ path, isTrashed }: { path: string; isTrashed: boolean }) =>
    !isTrashed && `${path}/`.startsWith('NoteSync/');
  const byId = new Map(files.map((file) => [file.id, file]));
  const inDrive = files.flatMap((file) => {
    const { path, name, mimeType, text, isTrashed, appProperties: marks = {} } = file;
    let inside = path.replace('NoteSync/', '');
    let isPinned = marks.pinned;
    if (marks['outside-account-1'] && !isTrashed && !marks['trashed-account-1']) {
      const folder = byId.get(marks['folder-account-1'] ?? '');
      inside = `${folder && isLive(folder) ? `${folder.path}/` : ''}${name}`.replace(
        /^NoteSync\//,
        '',
      );
      isPinned = marks['pinned-account-1'];
    } else if (!isLive(file) || path === 'NoteSync') return [];
    if (mimeType === FOLDER) return [`${inside}/`];
    if (!isNoteFile(file)) return [`${inside} (${md5(text)})`];
    const title = inside.replace(/\.(md|txt)$/, '');
    const entry = `${title}${isPinned ? ' *' : ''} = ${text.replaceAll('\r\n', '\n')}`;
    if (marks.written === md5(text)) return [entry];
    // Devices see through the layout of Google Docs, but leave it there.
    return [first?.find((shown) => entryAsDocs(shown) === entryAsDocs(entry)) ?? entry];
  });
  expect(inDrive.sort()).toEqual(first);

  // What was somewhere else still is. Someone may have restored it, but only people delete it.
  for (const [id, { folder, isTrashed }] of elsewhere.places) {
    const file = byId.get(id);
    expect(file?.path).toBe(`${folder}/${file?.name}`);
    expect(!isTrashed && file?.isTrashed).toBe(false);
  }

  // Nothing anyone wrote has vanished. It may be in a trash, but it is somewhere. What was deleted
  // before its first upload only exists in the trash of the device it was made on.
  const trash = devices.flatMap((device) => device.trash().map((note) => note.content));
  const data = devices.flatMap((device) =>
    device.library.getSnapshot().files.map((file) => device.read(file)),
  );
  const replaced = await Promise.all(files.map((file) => replacedIn(drive, file)));
  const written = new Set(
    [...files.map((file) => file.text), ...trash, ...(await Promise.all(data)), ...replaced.flat()]
      .map((text) => text ?? '')
      .flatMap((text) => text.split(/[\s.]+/)),
  );
  expect(journal.words.filter((word) => !written.has(word))).toEqual([]);
}

const RUNS = Number(process.env.FUZZ_RUNS ?? (isReal ? 6 : 150));
const FIRST_SEED = Number(process.env.FUZZ_SEED ?? 1);
const AT_ONCE = isReal ? 6 : 1;

test(`three devices agree and lose nothing in ${RUNS} random histories`, async () => {
  let next = FIRST_SEED;
  const worker = async () => {
    while (next < FIRST_SEED + RUNS) {
      const seed = next++;
      await run(seed).catch((error: Error) => {
        error.message = `[seed ${seed}] ${error.message}`;
        throw error;
      });
    }
  };
  // Those that are still at it have to clean up after themselves.
  const results = await Promise.allSettled(Array.from({ length: AT_ONCE }, worker));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
}, 300_000);
