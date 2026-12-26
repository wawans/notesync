import { lookup } from 'node:dns/promises';
import { cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from './fixtures.ts';

test.describe('installed or not', () => {
  test.use({ contextOptions: { serviceWorkers: 'allow' } });

  test('starts and works without a connection', async ({ app, server }) => {
    await app.write('Offline', '```python\nprint("hi")\n```');
    await app.page.evaluate(() => navigator.serviceWorker.ready);
    server.stop();
    await app.page.reload();
    await expect(app.title).toHaveValue('Offline');
    // This part of the program is only loaded when it is needed.
    await app.view('Preview');
    await expect(app.preview.locator('.tok-string')).toHaveText('"hi"');
    await expect(app.status).toHaveText('Offline, changes are kept');

    // The address after signing in, and the one behind the shortcut in the app menu.
    await app.page.goto(`${app.url}?new`);
    await expect(app.title).toBeFocused();
    await expect(app.title).toHaveValue('');

    // Older versions of NoteSync were installed with this address.
    await app.page.goto(server.url);
    await expect(app.list.filter({ hasText: 'Offline' })).toBeVisible();
  });

  test('never answers for the server', async ({ app, server }) => {
    await app.page.evaluate(() => navigator.serviceWorker.ready);
    await app.page.reload();
    const session = await app.page.evaluate(async () => (await fetch('/api/auth/session')).json());
    expect(session).toMatchObject({ configured: true, connected: false });
    const response = await app.page.goto(`${server.url}/api/unknown`);
    expect(response?.status()).toBe(404);
  });
});

test.describe('a new version on the server', () => {
  test.use({
    contextOptions: { serviceWorkers: 'allow' },
    clientDir: async ({ clientDir }, use, testInfo) => {
      const copy = testInfo.outputPath('client');
      await cp(clientDir, copy, { recursive: true });
      await use(copy);
    },
  });

  test('is offered, and used from then on', async ({ app, clientDir }) => {
    await app.write('Draft', 'text');
    await app.page.evaluate(() => navigator.serviceWorker.ready);
    const replace = async (file: string, from: RegExp, to: string) => {
      const text = await readFile(path.join(clientDir, file), 'utf8');
      expect(text).toMatch(from);
      await writeFile(path.join(clientDir, file), text.replace(from, to));
    };
    await replace('index.html', /<html /, '<html data-version="2" ');
    await replace('sw.js', /(index\.html",revision:")\w+/, '$1new');

    // The first visit after that still gets the old one, but notices.
    const html = app.page.locator('html');
    await app.page.reload();
    await expect(app.page.getByText('A new version of NoteSync is ready')).toBeVisible();
    await expect(html).not.toHaveAttribute('data-version', '2');
    await app.text.press('Control+End');
    await app.page.keyboard.type(' and more');
    await app.page.getByRole('button', { name: 'Reload' }).click();
    await expect(html).toHaveAttribute('data-version', '2');
    await expect(app.text).toHaveText('text and more');
    await expect(app.page.getByText('A new version of NoteSync is ready')).toHaveCount(0);
  });
});

test('describes itself so that browsers can install it', async ({ app }) => {
  const href = await app.page.locator('link[rel=manifest]').getAttribute('href');
  const manifest = await (await app.page.request.get(new URL(href ?? '', app.url).href)).json();
  expect(manifest).toMatchObject({ name: 'NoteSync', display: 'standalone', start_url: '/app' });
  for (const { src, sizes, type } of manifest.icons) {
    const response = await app.page.request.get(new URL(src, app.url).href);
    expect(response.headers()['content-type']).toBe(type);
    const png = await response.body();
    // Width and height are at a fixed place in every PNG.
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(sizes);
  }
});

test('works on an address without https', async ({ newDevice, server, browserName }) => {
  const isKnown = await lookup('notes.test').then(
    ({ address }) => address === '127.0.0.1',
    () => false,
  );
  test.skip(browserName === 'webkit' && !isKnown, 'WebKit takes "notes.test" from /etc/hosts');
  const device = await newDevice();
  const errors: string[] = [];
  device.page.on('pageerror', (error) => errors.push(error.message));
  await device.page.goto(server.url.replace('127.0.0.1', 'notes.test'));
  expect(await device.page.evaluate(() => window.isSecureContext)).toBe(false);
  await device.write('Plain', 'text');
  await device.page.reload();
  await expect(device.title).toHaveValue('Plain');
  await device.connect();
  await device.sidebar.getByRole('button', { name: 'Settings' }).click();
  await expect(device.page.getByText('need an address that starts with https://')).toBeVisible();
  expect(errors).toEqual([]);
});
