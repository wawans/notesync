import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newId } from '@/library/ids.ts';
import { Library } from '@/library/library.ts';
import { SyncController, type SyncPhase } from '@/sync/controller.ts';
import { SignedOutError } from '@/sync/drive.ts';
import type { Opened } from '@/sync/engine.ts';
import type { Session } from '@/sync/session.ts';
import { FakeDrive } from '../support/fake-drive.ts';

const SECOND = 1000;
const CONNECTED: Session = { configured: true, connected: true, redirectUri: 'http://x/callback' };

let drive: FakeDrive;
let library: Library;
let controller: SyncController;
let session: () => Promise<Session>;
let isSignedOut: boolean;
let token: string;
let conflicts: string[][];
let opened: Opened[];

/** Lets requests and database work finish, which don't depend on the clock. */
async function settle(): Promise<void> {
  for (let round = 0; round < 60; round++) await new Promise((resolve) => setImmediate(resolve));
}

async function pass(ms: number): Promise<void> {
  // In steps, so that work started by one timer can set the next one.
  for (let left = ms; left > 0; left -= 500) {
    await vi.advanceTimersByTimeAsync(Math.min(500, left));
    await settle();
  }
}

const phase = (): SyncPhase => controller.getSnapshot().phase;
const uploads = () =>
  drive.requests.filter(({ method, path }) => method !== 'GET' && path.startsWith('/upload'))
    .length;

function show(state: 'visible' | 'hidden'): void {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  drive = new FakeDrive();
  session = async () => CONNECTED;
  isSignedOut = false;
  token = 'token';
  conflicts = [];
  opened = [];
  library = await Library.open(`test-${newId()}`);
  controller = new SyncController({
    library,
    onConflicts: (titles) => conflicts.push(titles),
    onOpened: (files) => opened.push(files),
    getSession: () => session(),
    fetcher: drive.fetch as typeof fetch,
    tokens: {
      get: async () => {
        if (isSignedOut) throw new SignedOutError('over');
        return token;
      },
      invalidate: () => {},
    },
  });
  show('visible');
});

afterEach(() => {
  controller.stop();
  library.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function start(picked: Parameters<SyncController['start']>[0] = null): Promise<void> {
  await controller.start(picked);
  await settle();
}

describe('before there is a connection', () => {
  it('says so when the server has no Google credentials', async () => {
    session = async () => ({ ...CONNECTED, configured: false, connected: false });
    await start();
    expect(phase()).toBe('unavailable');
  });

  it('notices when the server was set up in the meantime', async () => {
    session = async () => ({ ...CONNECTED, configured: false, connected: false });
    await start();
    session = async () => ({ ...CONNECTED, connected: false });
    show('visible');
    await settle();
    expect(phase()).toBe('disconnected');
    session = async () => Promise.reject(new Error('offline'));
    show('visible');
    await settle();
    expect(phase()).toBe('disconnected');
  });

  it('leaves Drive alone until someone signs in', async () => {
    session = async () => ({ ...CONNECTED, connected: false });
    await start();
    library.createNote({ title: 'a' });
    await pass(60 * SECOND);
    expect(phase()).toBe('disconnected');
    expect(drive.requests).toEqual([]);
  });

  it('keeps asking for the server when it is out of reach at the start', async () => {
    const answer = vi.fn<() => Promise<Session>>().mockRejectedValue(new Error('offline'));
    session = answer;
    await start();
    expect(phase()).toBe('offline');
    answer.mockResolvedValue(CONNECTED);
    await pass(4 * SECOND);
    expect(phase()).toBe('idle');
  });
});

describe('news from the server', () => {
  const DAY = 24 * 60 * 60 * SECOND;

  it('arrive once a day in a window that stays open', async () => {
    const answer = vi.fn(async () => CONNECTED);
    session = answer;
    await start();
    expect(controller.getSnapshot().announcement).toBeNull();
    await pass(60 * SECOND);
    show('visible');
    await settle();
    expect(answer).toHaveBeenCalledTimes(1);
    answer.mockResolvedValue({ ...CONNECTED, announcement: 'We are moving' });
    vi.setSystemTime(Date.now() + DAY);
    await pass(60 * SECOND);
    expect(controller.getSnapshot()).toMatchObject({
      announcement: 'We are moving',
      phase: 'idle',
    });
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('are nothing that the sync has to wait for', async () => {
    await start();
    session = async () => Promise.reject(new Error('out of reach'));
    vi.setSystemTime(Date.now() + DAY);
    drive.requests.length = 0;
    show('visible');
    await settle();
    expect(phase()).toBe('idle');
    expect(drive.requests).not.toEqual([]);
  });
});

describe('when to sync', () => {
  it('waits for a pause in typing', async () => {
    await start();
    expect(phase()).toBe('idle');
    const note = library.createNote({ title: 'a' });
    await pass(2 * SECOND);
    library.setContent(note.id, 'more');
    await pass(2 * SECOND);
    expect(uploads()).toBe(0);
    await pass(SECOND);
    expect(drive.find('a.md').content).toBe('more');
    expect(uploads()).toBe(1);
  });

  it('does not wait forever for someone who never stops typing', async () => {
    await start();
    const note = library.createNote({ title: 'a' });
    for (let second = 1; second <= 16; second++) {
      library.setContent(note.id, `text ${second}`);
      await pass(SECOND);
    }
    expect(uploads()).toBeGreaterThan(0);
  });

  it('looks for changes from other devices every half minute', async () => {
    await start();
    const root = drive.find('NoteSync').id;
    drive.add({ name: 'New.md', content: 'hello', parent: root });
    await pass(29 * SECOND);
    expect(library.notes.size).toBe(0);
    await pass(2 * SECOND);
    expect([...library.notes.values()].map(({ title }) => title)).toEqual(['New']);
  });

  it('rests while the page is hidden, after sending what was left', async () => {
    await start();
    library.createNote({ title: 'a' });
    show('hidden');
    await settle();
    expect(uploads()).toBe(1);
    const { length } = drive.requests;
    await pass(5 * 60 * SECOND);
    expect(drive.requests).toHaveLength(length);
    show('visible');
    await settle();
    expect(drive.requests.length).toBeGreaterThan(length);
  });
});

describe('files', () => {
  const data = (size: number) => new Uint8Array(size).fill(7).buffer;
  const add = (size: number, title = 'Map.png') => {
    const parent = drive.find('NoteSync').id;
    return drive.add({ name: title, mimeType: 'image/png', content: new Uint8Array(size), parent });
  };
  const file = (title = 'Map.png') => {
    const found = library.getSnapshot().files.find((each) => each.title === title);
    if (!found) throw new Error(`There is no ${title}`);
    return found;
  };
  /** How often something was downloaded that is not the folder. */
  const downloads = () =>
    drive.requests.filter(({ method, path }) => {
      const id = /\/files\/(\w+)$/.exec(path)?.[1];
      return method === 'GET' && id && drive.files.get(id)?.mimeType === 'image/png';
    }).length;

  it('are downloaded in the background', async () => {
    await start();
    add(10);
    await controller.syncNow();
    await settle();
    expect(library.hasData(file())).toBe(true);
    expect((await library.readData(file()))?.byteLength).toBe(10);
    drive.requests.length = 0;
    await pass(60 * SECOND);
    expect(downloads()).toBe(0);
  });

  it('are only downloaded when needed if they are very large', async () => {
    await start();
    add(21 * 2 ** 20, 'Film.mp4');
    add(10);
    await controller.syncNow();
    await settle();
    expect(library.hasData(file())).toBe(true);
    expect(library.hasData(file('Film.mp4'))).toBe(false);
    const film = controller.loadFile(file('Film.mp4'));
    await pass(SECOND);
    expect((await film).byteLength).toBe(21 * 2 ** 20);
    expect(library.hasData(file('Film.mp4'))).toBe(true);
  });

  it('are only downloaded once, even if they are in several places at the same time', async () => {
    await start();
    add(10);
    add(10, 'Copy.png');
    drive.requests.length = 0;
    await controller.syncNow();
    await Promise.all([1, 2, 3].map(() => controller.loadFile(file('Copy.png'))));
    await settle();
    expect(downloads()).toBe(1);
    expect(library.hasData(file())).toBe(true);
  });

  it('that Drive refuses to hand out don’t keep the others waiting', async () => {
    await start();
    const { id } = add(10, 'Virus.png');
    add(12);
    drive.fault = ({ path }) => (path.endsWith(id) ? 403 : null);
    await controller.syncNow();
    await settle();
    expect(phase()).toBe('idle');
    expect(library.hasData(file())).toBe(true);
    expect(library.hasData(file('Virus.png'))).toBe(false);
    drive.requests.length = 0;
    await pass(60 * SECOND);
    expect(downloads()).toBe(0);
    await expect(controller.loadFile(file('Virus.png'))).rejects.toThrow('Enable it');
  });

  it('go up one batch after the other, without a break', async () => {
    await start();
    // The time is up after the first few.
    drive.onRequest = ({ path }) => {
      if (path.startsWith('/upload/')) vi.setSystemTime(Date.now() + 30 * SECOND);
    };
    await library.addFiles(
      Array.from({ length: 10 }, (_, i) => ({
        title: `P${i}.png`,
        type: 'image/png',
        data: data(i + 1),
      })),
    );
    await controller.syncNow();
    expect(drive.paths().length).toBeLessThan(11);
    await pass(SECOND);
    expect(drive.paths()).toHaveLength(11);
    expect(phase()).toBe('idle');
  });
});

describe('earlier versions', () => {
  const note = () => {
    const found = library.getSnapshot().notes.find(({ title }) => title === 'Plan');
    if (!found) throw new Error('There is no plan');
    return found;
  };

  /** Two versions, an hour apart. */
  async function write(): Promise<void> {
    await start();
    const { id } = library.createNote({ title: 'Plan', content: 'one' });
    await controller.syncNow();
    await pass(4 * SECOND);
    vi.setSystemTime(Date.now() + 60 * 60 * SECOND);
    library.setContent(id, 'two');
    await controller.syncNow();
  }

  it('come from Drive', async () => {
    await write();
    const revisions = await controller.revisions(note());
    expect(revisions.map(({ size, isKept }) => [size, isKept])).toEqual([
      [3, true],
      [3, false],
    ]);
    expect(await controller.readRevision(note(), revisions[0]?.id ?? '')).toBe('one');
  });

  it('are nothing to ask Drive about before a note was uploaded or without a connection', async () => {
    session = async () => ({ ...CONNECTED, connected: false });
    await start();
    library.createNote({ title: 'Plan', content: 'one' });
    expect(await controller.revisions(note())).toEqual([]);
    expect(drive.requests).toEqual([]);
  });

  it('can’t be had while Drive is out of reach', async () => {
    await write();
    drive.fault = () => 'drop';
    await expect(controller.revisions(note())).rejects.toThrow('out of reach');
    drive.fault = () => null;
    isSignedOut = true;
    await controller.syncNow();
    expect(phase()).toBe('signed-out');
    await expect(controller.revisions(note())).rejects.toThrow('over');
  });

  it('are only asked for with a token that belongs to the right account', async () => {
    await write();
    token = 'renewed';
    drive.validTokens.add('renewed');
    drive.requests.length = 0;
    expect(await controller.revisions(note())).toHaveLength(2);
    expect(drive.requests[0]?.path).toBe('/drive/v3/about');

    token = 'of someone else';
    drive.validTokens.add('of someone else');
    drive.account = { permissionId: 'account-2', emailAddress: 'grace@example.com' };
    drive.requests.length = 0;
    await expect(controller.revisions(note())).rejects.toThrow();
    expect(phase()).toBe('other-account');
    expect(drive.requests.map(({ path }) => path)).toEqual(['/drive/v3/about']);
  });
});

describe('files that someone has picked in Drive', () => {
  const pick = (folderId: string | null = null) => {
    const { id } = drive.add({ name: 'README.md', content: 'read me' });
    return { fileIds: [id], folderId };
  };

  it('are opened with the first sync, and only then', async () => {
    await start(pick());
    expect(phase()).toBe('idle');
    expect(opened).toHaveLength(1);
    const [note] = library.getSnapshot().notes;
    expect(opened[0]?.ids).toEqual([note?.id]);
    expect(note).toMatchObject({ title: 'README', content: 'read me' });
    await pass(60 * SECOND);
    await controller.syncNow();
    expect(opened).toHaveLength(1);
  });

  it('wait for a connection', async () => {
    const picked = pick();
    let isOffline = true;
    drive.fault = () => (isOffline ? 'drop' : null);
    await start(picked);
    expect(phase()).toBe('offline');
    expect(opened).toEqual([]);
    isOffline = false;
    await pass(5 * SECOND);
    expect(phase()).toBe('idle');
    expect(opened).toHaveLength(1);
  });

  it('wait until the folder is there again', async () => {
    library.createNote({ title: 'a', content: 'one' });
    await start();
    controller.stop();
    drive.trash(drive.find('NoteSync').id);
    await start(pick());
    expect(phase()).toBe('root-missing');
    expect(opened).toEqual([]);
    await controller.recreateFolder();
    expect(opened).toHaveLength(1);
    expect(drive.paths()).toEqual(['NoteSync/', 'NoteSync/a.md', 'README.md']);
  });

  it('are not uploaded a second time when the folder has to be made again', async () => {
    await start(pick());
    library.createNote({ title: 'a', content: 'one' });
    await controller.syncNow();
    drive.trash(drive.find('NoteSync').id);
    await controller.syncNow();
    expect(phase()).toBe('root-missing');
    await controller.recreateFolder();
    expect(phase()).toBe('idle');
    expect(drive.paths()).toEqual(['NoteSync/', 'NoteSync/a.md', 'README.md']);
    const note = library.getSnapshot().notes.find(({ title }) => title === 'README');
    library.setContent(note?.id ?? '', 'changed');
    await controller.syncNow();
    expect(drive.find('README.md').content).toBe('changed');
  });

  it('are forgotten when someone signs out instead', async () => {
    drive.fault = () => 'drop';
    await start(pick());
    drive.fault = () => null;
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
    await controller.disconnect();
    vi.unstubAllGlobals();
    await pass(60 * SECOND);
    expect(phase()).toBe('disconnected');
    expect(opened).toEqual([]);
    expect(library.notes.size).toBe(0);
  });
});

describe('when something is wrong', () => {
  it('retries soon without a connection, then less often', async () => {
    await start();
    drive.fault = () => 'drop';
    await controller.syncNow();
    expect(phase()).toBe('offline');
    const attempts: number[] = [];
    let seen = drive.requests.length;
    for (let second = 1; second <= 60; second++) {
      await pass(SECOND);
      if (drive.requests.length > seen) attempts.push(second);
      seen = drive.requests.length;
    }
    expect(attempts).toEqual([4, 12, 28, 58]);
  });

  it('syncs at once when the connection is back', async () => {
    await start();
    drive.fault = () => 'drop';
    await controller.syncNow();
    drive.fault = () => null;
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(phase()).toBe('idle');
  });

  it('shows why Drive refuses, and recovers by itself', async () => {
    await start();
    drive.fault = () => 429;
    void controller.syncNow();
    await pass(45 * SECOND);
    expect(phase()).toBe('error');
    expect(controller.getSnapshot().message).toContain('asked for a break');
    drive.fault = () => null;
    await pass(31 * SECOND);
    expect(phase()).toBe('idle');
    expect(controller.getSnapshot().message).toBeNull();
  });

  it('stops when the Google session ends, until someone signs in again', async () => {
    await start();
    isSignedOut = true;
    await controller.syncNow();
    expect(phase()).toBe('signed-out');
    const { length } = drive.requests;
    library.createNote({ title: 'a' });
    await pass(5 * 60 * SECOND);
    expect(drive.requests).toHaveLength(length);
    expect(library.notes.size).toBe(1);
  });

  it('goes on when the missing folder was taken out of the trash', async () => {
    library.createNote({ title: 'a', content: 'one' });
    await start();
    const root = drive.find('NoteSync').id;
    drive.trash(root);
    await controller.syncNow();
    expect(phase()).toBe('root-missing');
    show('visible');
    await settle();
    expect(phase()).toBe('root-missing');
    drive.untrash(root);
    show('visible');
    await settle();
    expect(phase()).toBe('idle');
    expect(drive.paths()).toEqual(['NoteSync/', 'NoteSync/a.md']);
  });

  it('reports conflicts', async () => {
    await start();
    const note = library.createNote({ title: 'a', content: 'one' });
    await controller.syncNow();
    drive.write(drive.find('a.md').id, 'two');
    library.setContent(note.id, 'three');
    await controller.syncNow();
    expect(conflicts).toEqual([['a']]);
  });
});

describe('another Google account', () => {
  beforeEach(async () => {
    library.createNote({ title: 'a', content: 'one' });
    await start();
    drive.account = { permissionId: 'account-2', emailAddress: 'grace@example.com' };
    drive.remove('NoteSync');
    controller.stop();
    controller = new SyncController({
      library,
      onConflicts: () => {},
      getSession: () => session(),
      fetcher: drive.fetch as typeof fetch,
      tokens: { get: async () => 'token', invalidate: () => {} },
    });
    await start();
  });

  it('touches nothing before the question is answered', async () => {
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'other-account',
      email: 'grace@example.com',
      previousEmail: 'ada@example.com',
    });
    await pass(60 * SECOND);
    expect(drive.files.size).toBe(0);
    expect(library.notes.size).toBe(1);
  });

  it('can take the notes along', async () => {
    await controller.acceptAccount('upload');
    expect(phase()).toBe('idle');
    expect(drive.paths()).toEqual(['NoteSync/', 'NoteSync/a.md']);
  });

  it('can replace them', async () => {
    await controller.acceptAccount('remove');
    expect(phase()).toBe('idle');
    expect(library.notes.size).toBe(0);
    expect(drive.paths()).toEqual(['NoteSync/']);
  });
});

describe('a second window', () => {
  /** Whom the session cookie belongs to, which all windows share. Null after signing out. */
  let cookie: 'ada' | 'grace' | null;
  let drives: Record<'ada' | 'grace', FakeDrive>;
  let windows: { library: Library; controller: SyncController; expireToken: () => void }[];
  let name: string;

  /** Opens the app. Like in the browser, a token is used until it expires. */
  async function openWindow(): Promise<(typeof windows)[number]> {
    let token: string | null = null;
    const expireToken = () => {
      token = null;
    };
    const opened = { library: await Library.open(name), expireToken } as (typeof windows)[number];
    opened.controller = new SyncController({
      library: opened.library,
      onConflicts: () => {},
      getSession: async () => ({ ...CONNECTED, connected: cookie !== null }),
      fetcher: ((url: string, init?: RequestInit) => {
        const owner = new Headers(init?.headers).get('authorization')?.replace('Bearer ', '');
        return drives[owner as 'ada' | 'grace'].fetch(url, init);
      }) as typeof fetch,
      tokens: {
        get: async () => {
          token ??= cookie;
          if (!token) throw new SignedOutError('over');
          return token;
        },
        invalidate: expireToken,
      },
    });
    windows.push(opened);
    await opened.controller.start();
    await settle();
    return opened;
  }

  beforeEach(async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
    name = `test-${newId()}`;
    cookie = 'ada';
    windows = [];
    drives = { ada: new FakeDrive(), grace: new FakeDrive() };
    for (const drive of Object.values(drives)) drive.validTokens = new Set(['ada', 'grace']);
    drives.grace.account = { permissionId: 'account-2', emailAddress: 'grace@example.com' };
  });

  afterEach(() => {
    for (const { library, controller } of windows) {
      controller.stop();
      library.close();
    }
    vi.unstubAllGlobals();
  });

  it('never sends notes to the account that was used before', async () => {
    const first = await openWindow();
    first.library.createNote({ title: 'Mine', content: 'one' });
    await first.controller.syncNow();
    const second = await openWindow();
    expect(second.library.notes.size).toBe(1);

    // Someone else signs in, in the first window only, and starts over.
    await first.controller.disconnect({ removeNotes: true });
    first.controller.stop();
    cookie = 'grace';
    const third = await openWindow();
    third.library.createNote({ title: 'Secret', content: 'two' });
    await third.controller.syncNow();
    expect(drives.grace.paths()).toEqual(['NoteSync/', 'NoteSync/Secret.md']);

    await pass(40 * SECOND);
    await second.controller.syncNow();
    await pass(5 * SECOND);
    expect(drives.ada.paths()).toEqual(['NoteSync/', 'NoteSync/Mine.md']);
    expect(drives.grace.paths()).toEqual(['NoteSync/', 'NoteSync/Secret.md']);
    expect([...second.library.notes.values()].map(({ title }) => title)).toEqual(['Secret']);
    expect(second.controller.getSnapshot()).toMatchObject({
      phase: 'idle',
      email: 'grace@example.com',
    });
  });

  it.each(['/changes', '/files'])(
    'checks again when the session changes during a sync, at %s',
    async (moment) => {
      const first = await openWindow();
      first.library.createNote({ title: 'Mine' });
      await first.controller.syncNow();
      first.library.createNote({ title: 'Also mine' });
      drives.ada.onRequest = ({ path }) => {
        if (!path.endsWith(moment)) return;
        cookie = 'grace';
        first.expireToken();
      };
      await first.controller.syncNow();
      await pass(5 * SECOND);
      expect(first.controller.getSnapshot().phase).toBe('other-account');
      expect(drives.grace.files.size).toBe(0);
      expect(first.library.notes.size).toBe(2);
    },
  );

  it('stops when the first one disconnects', async () => {
    const first = await openWindow();
    const second = await openWindow();
    cookie = null;
    await first.controller.disconnect();
    second.library.createNote({ title: 'Later' });
    await pass(40 * SECOND);
    expect(second.controller.getSnapshot().phase).toBe('disconnected');
    expect(drives.ada.paths()).toEqual(['NoteSync/']);
  });

  it('goes on when someone signs in again elsewhere', async () => {
    const second = await openWindow();
    cookie = null;
    const first = await openWindow();
    expect(first.controller.getSnapshot().phase).toBe('signed-out');
    cookie = 'ada';
    first.library.createNote({ title: 'Kept' });
    show('visible');
    await settle();
    expect(first.controller.getSnapshot().phase).toBe('idle');
    expect(drives.ada.paths()).toContain('NoteSync/Kept.md');
    expect(second.controller.getSnapshot().phase).toBe('idle');
  });
});
