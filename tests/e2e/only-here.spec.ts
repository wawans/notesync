import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import { type Device, expect, test } from './fixtures.ts';

const LONG = 'Something that took a while to write, and nobody would want to do that again. ';
const DAY = 24 * 60 * 60 * 1000;

const warning = (device: Device, name: string | RegExp = 'Your notes are only in this browser') =>
  device.page.getByRole('region', { name });

test('warns when there is something to lose, until Google Drive is connected', async ({
  app,
  browserName,
}) => {
  await app.write('Try', 'abc');
  await expect(app.list).toHaveCount(2);
  await expect(warning(app)).toHaveCount(0);
  await app.paste(LONG);
  await expect(warning(app)).toContainText(
    browserName === 'webkit' ? 'after 7 days without a visit' : 'If its data is cleared',
  );

  await warning(app).getByRole('button', { name: 'Connect Google Drive' }).click();
  await app.page.getByRole('dialog').getByRole('button', { name: 'Connect Google Drive' }).click();
  await app.synced();
  await expect(warning(app, /only in this browser/)).toHaveCount(0);

  // Afterwards, only what is new since then would be lost.
  await app.sidebar.getByRole('button', { name: 'Settings' }).click();
  await app.page.getByRole('button', { name: 'Disconnect…' }).click();
  await app.page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect' }).click();
  await expect(app.status).toHaveText('Connect Google Drive');
  await expect(app.page.getByRole('alertdialog')).toHaveCount(0);
  await app.page.keyboard.press('Escape');
  await expect(app.page.getByRole('dialog')).toHaveCount(0);
  await expect(warning(app, /only in this browser/)).toHaveCount(0);
  await app.write('Later', LONG);
  await expect(warning(app, 'One note is only in this browser')).toBeVisible();
});

test('can be told to wait', async ({ app }) => {
  const now = Date.now();
  const visitAfter = async (days: number) => {
    await app.page.clock.setFixedTime(now + days * DAY);
    await app.page.reload();
    await expect(app.status).toHaveText('Connect Google Drive');
  };
  await app.write('Plan', LONG);
  await warning(app).getByRole('button', { name: 'Not now' }).click();
  await expect(warning(app)).toHaveCount(0);
  await visitAfter(13);
  await expect(warning(app)).toHaveCount(0);
  await visitAfter(15);
  await warning(app).getByRole('button', { name: 'Not now' }).click();
  await visitAfter(100);
  await expect(warning(app)).toHaveCount(0);
  await visitAfter(106);
  await expect(warning(app)).toBeVisible();
});

test('offers a backup, also where the server knows nothing about Google', async ({ app }) => {
  await app.page.route('**/api/auth/session', (route) =>
    route.fulfill({ json: { configured: false, connected: false, redirectUri: '' } }),
  );
  await app.write('Plan', LONG);
  await app.page.reload();
  await expect(app.status).toHaveText('Saved on this device');
  await expect(warning(app).getByRole('button', { name: 'Connect Google Drive' })).toHaveCount(0);
  const download = app.page.waitForEvent('download');
  await warning(app).getByRole('button', { name: 'Save a backup' }).click();
  const files = unzipSync(await readFile(await (await download).path()));
  expect(Object.keys(files)).toContain('Plan.md');
  await expect(warning(app)).toHaveCount(0);
});
