import { devices, type Locator } from '@playwright/test';
import type { FakeDrive } from '../support/fake-drive.ts';
import { type Device, expect, test } from './fixtures.ts';

const HOUR = 60 * 60_000;

async function openVersions({ note, page }: Device): Promise<Locator> {
  await note.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Earlier versions…' }).click();
  const dialog = page.getByRole('dialog', { name: /^Earlier versions of/ });
  await expect(dialog).toBeVisible();
  return dialog;
}

const listed = (dialog: Locator): Locator =>
  dialog.getByRole('navigation', { name: 'Versions' }).getByRole('button');

/** Puts versions into the past of a file, the first one first. */
function addVersions(
  drive: FakeDrive,
  name: string,
  versions: { hours: number; content: string; author?: string }[],
): void {
  const { revisions } = drive.find(name);
  const earlier = versions.map(({ hours, content, author = null }, i) => ({
    id: `earlier${i}`,
    content,
    author,
    modifiedTime: new Date(Date.now() - hours * HOUR).toISOString(),
    keepForever: true,
  }));
  revisions.unshift(...earlier);
}

test('brings back what a note said before a break', async ({ newDevice }) => {
  const app = await newDevice();
  await app.page.clock.install({ time: new Date('2026-03-01T10:00:00') });
  await app.open();
  await app.write('Plan', 'We leave on Friday.\n\nTake the small bag.');
  let dialog = await openVersions(app);
  await expect(dialog).toContainText('There are none yet.');
  await app.page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await app.page.clock.fastForward(HOUR);
  await app.text.press('Control+a');
  await app.page.keyboard.type('We leave on Monday.');
  dialog = await openVersions(app);
  await expect(listed(dialog)).toHaveText([/^10:00/]);
  await expect(dialog.locator('.comparison ins')).toHaveText([
    'Friday',
    /^\s*Take the small bag\.\s*$/,
  ]);
  await expect(dialog.locator('.comparison del')).toHaveText(['Monday']);
  await dialog.getByRole('button', { name: 'Restore' }).click();
  await expect(dialog).toBeHidden();
  expect(await app.source()).toBe('We leave on Friday.\n\nTake the small bag.');

  await app.page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(await app.source()).toBe('We leave on Monday.');
  // Both are safe now, whatever comes next.
  await app.page.clock.fastForward(HOUR);
  await app.text.press('Control+a');
  await app.page.keyboard.type('Nothing');
  dialog = await openVersions(app);
  await expect(listed(dialog)).toHaveCount(2);
});

test('shows what Google Drive remembers, and who has written it', async ({
  app,
  newDevice,
  google,
}) => {
  await app.write('Plan', '# Trip\n\nWe leave on Monday.');
  await app.write('Hotel', 'Alfama');
  await app.connect();
  addVersions(google.drive, 'Plan.md', [
    { hours: 50, content: '# Ideas\n\nSee [[Hotel]].\n\n- [ ] Ask Ada', author: 'Grace Hopper' },
    { hours: 3, content: '# Trip\n\nWe leave on Friday.' },
  ]);

  // It has never seen the note before.
  const laptop = await newDevice();
  await laptop.open();
  await laptop.connect();
  await laptop.openNote('Plan');
  const dialog = await openVersions(laptop);
  await expect(listed(dialog)).toHaveText([/^\d+:\d\d/, /^\d+:\d\d.*Grace Hopper$/]);
  await expect(dialog.locator('.comparison ins')).toHaveText(['Friday']);

  await listed(dialog).last().click();
  await expect(dialog.locator('.comparison')).toContainText('Ideas');
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await expect(dialog.getByRole('heading', { name: 'Ideas' })).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'Ask Ada' })).toBeDisabled();

  await dialog.getByRole('button', { name: 'Copy as new note' }).click();
  await expect(laptop.title).toHaveValue(/^Plan \(version \d{4}-\d\d-\d\d \d\d\.\d\d\)$/);
  expect(await laptop.source()).toBe('# Ideas\n\nSee [[Hotel]].\n\n- [ ] Ask Ada');
  await laptop.openNote('Plan');
  expect(await laptop.source()).toBe('# Trip\n\nWe leave on Monday.');
});

test('a link in an earlier version leads out of the dialog', async ({ app, google }) => {
  await app.write('Hotel', 'Alfama');
  await app.write('Plan', 'Nothing yet');
  await app.connect();
  addVersions(google.drive, 'Plan.md', [{ hours: 3, content: 'See [[Hotel]].' }]);
  await app.openNote('Plan');
  const dialog = await openVersions(app);
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await dialog.getByRole('link', { name: 'Hotel' }).click();
  await expect(dialog).toBeHidden();
  await expect(app.title).toHaveValue('Hotel');
});

test('works without a connection as far as possible', async ({ newDevice, google }) => {
  const app = await newDevice();
  await app.page.clock.install();
  await app.open();
  await app.write('Plan', 'one');
  await app.connect();
  await app.openNote('Plan');
  addVersions(google.drive, 'Plan.md', [{ hours: 5, content: 'zero' }]);
  await app.page.clock.fastForward(HOUR);
  await app.text.press('Control+a');
  await app.page.keyboard.type('two');
  await app.synced();

  const dialog = await openVersions(app);
  await expect(listed(dialog)).toHaveCount(2);
  await expect(dialog.locator('.comparison ins')).toHaveText(['one']);
  await app.setOffline(true);
  await listed(dialog).last().click();
  await expect(dialog).toContainText('could not be loaded');
  await expect(dialog.getByRole('button', { name: 'Restore' })).toBeDisabled();
  await app.setOffline(false);
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.locator('.comparison ins')).toHaveText(['zero']);
  await app.page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await app.setOffline(true);
  await openVersions(app);
  await expect(listed(dialog)).toHaveCount(1);
  await expect(dialog).toContainText('Google Drive can’t be asked right now.');
});

test('can be used with the keyboard', async ({ app, google }) => {
  await app.write('Plan', 'four');
  await app.connect();
  addVersions(google.drive, 'Plan.md', [
    { hours: 3, content: 'one' },
    { hours: 2, content: 'two' },
    { hours: 1, content: 'three' },
  ]);
  await app.openNote('Plan');
  const dialog = await openVersions(app);
  await expect(listed(dialog)).toHaveCount(3);
  await app.page.keyboard.press('Tab');
  await expect(listed(dialog).first()).toBeFocused();
  await app.page.keyboard.press('ArrowDown');
  await app.page.keyboard.press('ArrowDown');
  await expect(listed(dialog).last()).toBeFocused();
  await expect(dialog.locator('.comparison ins')).toHaveText(['one']);
  await app.page.keyboard.press('ArrowUp');
  await expect(dialog.locator('.comparison ins')).toHaveText(['two']);
});

test('fits on a phone, one after the other', async ({ newDevice, google }) => {
  const laptop = await newDevice();
  await laptop.open();
  await laptop.write('Plan', 'three');
  await laptop.connect();
  addVersions(google.drive, 'Plan.md', [
    { hours: 3, content: 'one' },
    { hours: 2, content: 'two' },
  ]);

  const { defaultBrowserType: _, ...options } = devices['iPhone 14'];
  const phone = await newDevice(options);
  await phone.open();
  await phone.page.getByRole('button', { name: 'Library' }).click();
  await phone.sidebar.getByRole('button', { name: 'Connect Google Drive' }).click();
  const settings = phone.page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Connect Google Drive' }).click();
  await phone.list.filter({ hasText: 'Plan' }).getByRole('link').click();
  await expect(phone.title).toHaveValue('Plan');

  const dialog = await openVersions(phone);
  await expect(listed(dialog)).toHaveCount(2);
  await expect(dialog.getByRole('button', { name: 'Restore' })).toBeHidden();
  await listed(dialog).last().click();
  await expect(dialog.locator('.comparison ins')).toHaveText(['one']);
  await expect(listed(dialog).first()).toBeHidden();
  await dialog.getByRole('button', { name: 'Back to all versions' }).click();
  await listed(dialog).first().click();
  await dialog.getByRole('button', { name: 'Restore' }).click();
  await expect(phone.text).toHaveText('two');
});
