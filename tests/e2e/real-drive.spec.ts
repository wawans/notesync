import path from 'node:path';
import { type BrowserContext, test as base } from '@playwright/test';
import { Sealer } from '../../server/seal.ts';
import type { RootFolder } from '../../src/sync/drive.ts';
import { RealDrive } from '../support/real-drive.ts';
import { Device, expect, startServer } from './fixtures.ts';

/**
 * Runs in the page. Makes the app use the folder of the test, and stops it from ever finding the
 * one that belongs to the person whose Drive this is.
 */
function stayInside(root: RootFolder): void {
  const original = window.fetch;
  window.fetch = (input, init) => {
    const url = new URL(String(input), window.location.href);
    if (url.hostname !== 'www.googleapis.com') return original(input, init);
    const q = url.searchParams.get('q');
    if (q) url.searchParams.set('q', q.replace("value='root'", `value='${root.mark}'`));
    let body = init?.body;
    if (init?.method === 'POST' && url.pathname === '/drive/v3/files') {
      const metadata = JSON.parse(String(body));
      if (metadata.appProperties?.notesync === 'root') {
        metadata.appProperties.notesync = root.mark;
        metadata.parents = [root.parentId];
        body = JSON.stringify(metadata);
      } else if (!metadata.parents) throw new Error('This does not belong to the test');
    }
    if (url.searchParams.get('q')?.includes("'root'")) throw new Error('These are real notes');
    return original(url, { ...init, body });
  };
}

interface Fixtures {
  drive: RealDrive;
  newDevice: () => Promise<Device>;
}

const test = base.extend<Fixtures>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright insists on a pattern here
  drive: async ({}, use) => {
    const drive = await RealDrive.open();
    await use(drive);
    await drive.close();
  },

  newDevice: async ({ browser, drive }, use) => {
    const { GOOGLE_CLIENT_SECRET = '', DRIVE_REFRESH_TOKEN = '', ...env } = process.env;
    const secret = GOOGLE_CLIENT_SECRET.trim();
    const server = await startServer(path.resolve(import.meta.dirname, '../../dist'), {
      ...env,
      GOOGLE_CLIENT_SECRET: secret,
    });
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext();
      contexts.push(context);
      // As if this browser had just come back from signing in.
      const value = new Sealer(env.SESSION_SECRET?.trim() || secret).seal(DRIVE_REFRESH_TOKEN);
      const url = new URL('/api/auth/', server.url).href;
      await context.addCookies([{ name: 'notesync_session', value, url, httpOnly: true }]);
      await context.addInitScript(stayInside, drive.root);
      const device = new Device(await context.newPage(), `${server.url}/app`);
      await device.open();
      await device.synced();
      return device;
    });
    for (const context of contexts) await context.close();
    server.stop();
  },
});

/** What the simulated Drive cannot tell: whether browsers are allowed to do all of this. */
test('all browsers keep the same notes', async ({ drive, newDevice }) => {
  test.setTimeout(150_000);
  const laptop = await newDevice();
  const problems: string[] = [];
  const hosts = new Set(['127.0.0.1']);
  laptop.page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  laptop.page.on('response', (response) => hosts.add(new URL(response.url()).hostname));

  const title = 'Grüße: “one” & two';
  await laptop.write(title, 'Für\nmorgen\n\n- [ ] Äpfel 🍏\n- two');
  await laptop.synced();
  expect(await drive.paths()).toEqual([
    'NoteSync/',
    `NoteSync/${title}.md`,
    'NoteSync/Welcome to NoteSync.md',
  ]);
  expect((await drive.find(`${title}.md`)).content).toBe('Für\nmorgen\n\n- [ ] Äpfel 🍏\n- two');

  const phone = await newDevice();
  await phone.openNote(title);
  await phone.text.press('Control+End');
  await phone.page.keyboard.type('\nthree');
  await phone.synced();
  await laptop.syncNow();
  await expect(laptop.text).toContainText('three');

  // Google Docs joins lines. A browser that is new here finds out from an earlier version.
  await drive.write(`${title}.md`, 'Für morgen früh\n\n- [ ] Äpfel 🍏  \n- two  \n- three');
  const tablet = await newDevice();
  await tablet.openNote(title);
  expect(await tablet.source()).toBe('Für\nmorgen früh\n\n- [ ] Äpfel 🍏\n- two\n- three');

  // Someone works on the file with another program, and it is a long one.
  const long = `${'A line of text with some words in it. '.repeat(10)}\n`.repeat(4000);
  await drive.write(`${title}.md`, `- [x] Äpfel 🍏\n- two\n- three\n\n${long}`);
  await laptop.syncNow();
  await laptop.openNote(title);
  expect(await laptop.source()).toBe(`- [x] Äpfel 🍏\n- two\n- three\n\n${long}`);

  expect(problems).toEqual([]);
  expect([...hosts].sort()).toEqual(['127.0.0.1', 'www.googleapis.com']);
});
